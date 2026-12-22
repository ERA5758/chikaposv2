// Logika murni pending order retail (dipakai klien, server, dan unit test).
//
// Desain reservasi stok: produk punya `stock` (stok fisik) dan
// `reservedStock` (unit yang ditahan pending order aktif). Stok yang
// bisa dijual/dipesan = stock - reservedStock. Saat pending dibuat,
// reservedStock naik secara transaksional; saat batal/kedaluwarsa,
// reservasi dilepas; saat pelunasan di kasir, stock dan reservedStock
// sama-sama turun sehingga tidak ada pengurangan ganda.

export const pendingOrderStatuses = [
  'Baru',
  'Disiapkan',
  'Siap Diambil',
  'Siap Dikirim',
  'Selesai',
  'Batal',
  'Kedaluwarsa',
] as const;

export type PendingOrderStatus = (typeof pendingOrderStatuses)[number];

export const activePendingStatuses: PendingOrderStatus[] = [
  'Baru',
  'Disiapkan',
  'Siap Diambil',
  'Siap Dikirim',
];

export function isActivePendingStatus(status: string): boolean {
  return (activePendingStatuses as string[]).includes(status);
}

export function isTerminalPendingStatus(status: string): boolean {
  return status === 'Selesai' || status === 'Batal' || status === 'Kedaluwarsa';
}

/**
 * Transisi status yang sah. 'Selesai' hanya lewat pelunasan kasir
 * (checkout), bukan tombol status biasa, jadi tidak ada di peta ini
 * kecuali dari status siap. Batal boleh dari status aktif mana pun
 * (alasan wajib, dicek pemanggil). Kedaluwarsa hanya dari sistem.
 */
const transitions: Record<string, PendingOrderStatus[]> = {
  Baru: ['Disiapkan', 'Siap Diambil', 'Siap Dikirim', 'Batal', 'Kedaluwarsa'],
  Disiapkan: ['Siap Diambil', 'Siap Dikirim', 'Batal', 'Kedaluwarsa'],
  'Siap Diambil': ['Selesai', 'Batal', 'Kedaluwarsa'],
  'Siap Dikirim': ['Selesai', 'Batal', 'Kedaluwarsa'],
  Selesai: [],
  Batal: [],
  Kedaluwarsa: [],
};

export function canTransitionPending(from: string, to: string): boolean {
  return (transitions[from] ?? []).includes(to as PendingOrderStatus);
}

/** Status "siap" yang sesuai metode pengambilan. */
export function readyStatusFor(deliveryMethod: string): PendingOrderStatus {
  return deliveryMethod === 'Dikirim Toko' ? 'Siap Dikirim' : 'Siap Diambil';
}

export function availableStock(product: { stock?: unknown; reservedStock?: unknown }): number {
  const stock = typeof product.stock === 'number' && Number.isFinite(product.stock) ? product.stock : 0;
  const reserved =
    typeof product.reservedStock === 'number' && Number.isFinite(product.reservedStock)
      ? product.reservedStock
      : 0;
  return Math.max(0, Math.floor(stock) - Math.max(0, Math.floor(reserved)));
}

export type DownPaymentLike = { amount?: unknown };

export function paidAmountOf(order: {
  downPayments?: DownPaymentLike[] | null;
  paidAmount?: unknown;
}): number {
  if (Array.isArray(order.downPayments)) {
    return order.downPayments.reduce((sum, dp) => {
      const amount = typeof dp?.amount === 'number' && Number.isFinite(dp.amount) ? dp.amount : 0;
      return sum + Math.max(0, amount);
    }, 0);
  }
  return typeof order.paidAmount === 'number' && Number.isFinite(order.paidAmount)
    ? Math.max(0, order.paidAmount)
    : 0;
}

export function remainingAmountOf(order: {
  totalAmount?: unknown;
  downPayments?: DownPaymentLike[] | null;
  paidAmount?: unknown;
}): number {
  const total =
    typeof order.totalAmount === 'number' && Number.isFinite(order.totalAmount) ? order.totalAmount : 0;
  return Math.max(0, Math.round(total - paidAmountOf(order)));
}

/** DP baru sah bila positif dan tidak melebihi sisa bayar. */
export function validateDownPayment(
  order: { totalAmount?: unknown; downPayments?: DownPaymentLike[] | null; paidAmount?: unknown },
  amount: unknown,
): { ok: true; amount: number; remainingAfter: number } | { ok: false; error: string } {
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    return { ok: false, error: 'Nominal DP harus lebih dari 0.' };
  }
  const rounded = Math.round(amount);
  const remaining = remainingAmountOf(order);
  if (remaining <= 0) {
    return { ok: false, error: 'Pesanan ini sudah lunas, tidak bisa menambah DP.' };
  }
  if (rounded > remaining) {
    return {
      ok: false,
      error: `DP melebihi sisa bayar (Rp ${remaining.toLocaleString('id-ID')}).`,
    };
  }
  return { ok: true, amount: rounded, remainingAfter: remaining - rounded };
}

export const DEFAULT_PENDING_EXPIRY_DAYS = 3;

export function pendingExpiryDays(store: { pendingOrderExpiryDays?: unknown } | null | undefined): number {
  const days = store?.pendingOrderExpiryDays;
  if (typeof days === 'number' && Number.isFinite(days) && days >= 1 && days <= 30) {
    return Math.floor(days);
  }
  return DEFAULT_PENDING_EXPIRY_DAYS;
}

export function computeExpiresAt(createdAt: Date, expiryDays: number): string {
  return new Date(createdAt.getTime() + expiryDays * 24 * 60 * 60 * 1000).toISOString();
}

export function isPendingExpired(
  order: { status?: string; expiresAt?: string | null; createdAt?: string },
  now: Date,
  fallbackExpiryDays = DEFAULT_PENDING_EXPIRY_DAYS,
): boolean {
  if (!order.status || !isActivePendingStatus(order.status)) return false;
  let expiryMs: number | null = null;
  if (order.expiresAt) {
    const parsed = new Date(order.expiresAt).getTime();
    if (!Number.isNaN(parsed)) expiryMs = parsed;
  }
  if (expiryMs === null && order.createdAt) {
    // Pending lama sebelum sprint ini tidak punya expiresAt: hitung
    // dari createdAt + tenggat default agar tetap bisa dibersihkan.
    const created = new Date(order.createdAt).getTime();
    if (!Number.isNaN(created)) expiryMs = created + fallbackExpiryDays * 24 * 60 * 60 * 1000;
  }
  return expiryMs !== null && expiryMs <= now.getTime();
}

/** Klaim kasir berlaku 30 menit; sesudah itu kasir lain boleh mengambil alih. */
export const CLAIM_TTL_MS = 30 * 60 * 1000;

export function claimState(
  order: { claimedBy?: string | null; claimedAt?: string | null },
  uid: string,
  now: Date,
): 'free' | 'mine' | 'other' {
  if (!order.claimedBy) return 'free';
  const claimedAt = order.claimedAt ? new Date(order.claimedAt).getTime() : NaN;
  const stillValid = !Number.isNaN(claimedAt) && now.getTime() - claimedAt < CLAIM_TTL_MS;
  if (!stillValid) return 'free';
  return order.claimedBy === uid ? 'mine' : 'other';
}
