// Normalisasi & pencocokan mutasi GoPay Merchant (merchant-analytics).
// Dipakai verifikasi otomatis top-up token QRIS. Jalur tidak resmi:
// GoPay Merchant tidak menyediakan API pembayaran publik, jadi mutasi
// dibaca memakai sesi merchant admin sendiri seperti di MiraTrade.

export interface GopayMerchantMutation {
  id: string;
  amountIdr: number;
  timeMs: number;
  status: string;
  paymentType: string;
}

/**
 * Normalisasi satu baris merchant-analytics. gross_amount dalam satuan
 * minor (sen): 5012300 = Rp50.123. Hanya settlement/capture yang
 * dianggap uang masuk.
 */
export function normalizeGopayMerchantMutation(raw: unknown): GopayMerchantMutation | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const status = String(r.transaction_status || r.status || '').trim().toUpperCase();
  if (status !== 'SETTLEMENT' && status !== 'CAPTURE') return null;
  // gross_amount GoPay selalu satuan minor (sen), termasuk nominal
  // kecil seperti promo Rp1.119 -> 111900. Ambang lama membuat
  // pembayaran di bawah Rp10.000 terbaca 100x lipat dan tak cocok.
  const hasGross = r.gross_amount !== undefined && r.gross_amount !== null;
  const gross = Number(hasGross ? r.gross_amount : (r.amount ?? NaN));
  if (!Number.isFinite(gross) || gross <= 0) return null;
  const amountIdr = hasGross ? Math.round(gross / 100) : Math.round(gross);
  const timeRaw = String(r.transaction_time || r.settlement_time || r.time || '');
  const timeMs = Date.parse(timeRaw);
  if (!Number.isFinite(timeMs)) return null;
  const id = String(r.id || r.order_id || r.wallstreet_transaction_id || '').trim();
  if (!id) return null;
  return {
    id,
    amountIdr,
    timeMs,
    status,
    paymentType: String(r.payment_type || '').trim().toUpperCase(),
  };
}

export interface TopUpMatchTarget {
  totalAmount: number;
  requestedAtMs: number;
}

/** Mutasi cocok bila nominal persis sama dan waktu masuk akal. */
export function mutationMatchesTopUp(
  mutation: GopayMerchantMutation,
  topUp: TopUpMatchTarget,
  windowMs = 7 * 24 * 60 * 60_000,
): boolean {
  if (mutation.amountIdr !== topUp.totalAmount) return false;
  // Toleransi jam pelanggan membayar sesaat sebelum pengajuan tercatat.
  if (mutation.timeMs < topUp.requestedAtMs - 2 * 60_000) return false;
  if (mutation.timeMs > topUp.requestedAtMs + windowMs) return false;
  return true;
}
