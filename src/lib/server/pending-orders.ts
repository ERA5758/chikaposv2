// Operasi pending order retail di server (Admin SDK).
//
// Semua mutasi pending order (buat + reservasi stok, transisi status,
// DP, klaim kasir, batal, kedaluwarsa) berjalan di sini dalam
// transaksi Firestore, bukan dari klien. Rules Firestore hanya
// mengizinkan klien toko MEMBACA pending tokonya.

import { createHash, randomBytes } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  CatalogOrderError,
  validateCatalogOrder,
  type CatalogProductData,
} from '@/lib/server/catalog-order';
import { sendStoreWhatsapp, type StoreWhatsappResult } from '@/lib/server/store-whatsapp';
import {
  canTransitionPending,
  claimState,
  computeExpiresAt,
  isActivePendingStatus,
  isPendingExpired,
  paidAmountOf,
  pendingExpiryDays,
  readyStatusFor,
  remainingAmountOf,
  validateDownPayment,
  type PendingOrderStatus,
} from '@/lib/pending-order';
import type { PendingOrder } from '@/lib/types';
import { applyStockDeltas, type MemberTier, type StockDelta } from '@/lib/pricing';
import { recordStockLedger, type StockActor } from '@/lib/server/stock-ledger';
import { recordCashMovements, resolveShiftForMoneyInTx, type OpenShift } from '@/lib/server/shift';
import { validateCashTender } from '@/lib/cashier';

export { PendingOrderApiError } from '@/lib/server/api-error';
import { PendingOrderApiError } from '@/lib/server/api-error';

export type StoreCaller = {
  uid: string;
  name: string;
  role: string;
  storeId: string | null;
  isSuperAdmin: boolean;
};

/** Verifikasi ID token + keanggotaan toko pemanggil. */
export async function requireStoreCaller(req: Request, storeId?: string): Promise<StoreCaller> {
  const { auth, db } = getFirebaseAdmin();
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    throw new PendingOrderApiError('Sesi tidak sah. Silakan login ulang.', 401);
  }
  let uid: string;
  try {
    uid = (await auth.verifyIdToken(authorization.split('Bearer ')[1])).uid;
  } catch {
    throw new PendingOrderApiError('Sesi tidak sah. Silakan login ulang.', 401);
  }
  const userSnap = await db.collection('users').doc(uid).get();
  if (!userSnap.exists) throw new PendingOrderApiError('Pengguna tidak ditemukan.', 403);
  const user = userSnap.data() ?? {};
  if (user.status !== 'active') throw new PendingOrderApiError('Akun tidak aktif.', 403);
  const caller: StoreCaller = {
    uid,
    name: typeof user.name === 'string' && user.name ? user.name : 'Petugas',
    role: typeof user.role === 'string' ? user.role : '',
    storeId: typeof user.storeId === 'string' ? user.storeId : null,
    isSuperAdmin: user.role === 'superadmin',
  };
  if (storeId && !caller.isSuperAdmin && caller.storeId !== storeId) {
    // Admin lama mungkin belum punya storeId di dokumen user:
    // keanggotaan lewat adminUids toko.
    let member = false;
    if (caller.role === 'admin') {
      const storeSnap = await db.collection('stores').doc(storeId).get();
      const adminUids = storeSnap.data()?.adminUids;
      member = Array.isArray(adminUids) && adminUids.includes(uid);
    }
    if (!member) throw new PendingOrderApiError('Anda bukan anggota toko ini.', 403);
  }
  return caller;
}

export function generateOrderCode(): string {
  // Kode pendek yang enak disebut pelanggan, mis. PO-7K3QX9.
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(6);
  let code = '';
  for (const byte of bytes) code += alphabet[byte % alphabet.length];
  return `PO-${code}`;
}

export function generateStatusToken(): string {
  return randomBytes(24).toString('base64url');
}

export function hashStatusToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

type CreatePendingInput = {
  storeId: string;
  customer: PendingOrder['customer'];
  cart: unknown;
  deliveryMethod: 'Ambil Sendiri' | 'Dikirim Toko';
  paymentMethod: 'Bayar di Kasir' | 'QRIS';
  notes?: string;
  source: 'katalog' | 'kasir';
  createdBy?: { uid: string; name: string };
  /** Katalog publik: langganan katalog toko harus aktif. */
  requireCatalogSubscription?: boolean;
  /** Tenggat khusus (hari) dari kasir; kosong = pengaturan toko. */
  expiryDaysOverride?: number;
  /** Id pelanggan terdaftar (hold kasir); tier member diverifikasi
   * dari dokumen pelanggan + kecocokan nomor HP, bukan klaim klien. */
  customerId?: string;
};

function normalizePhone(phone: string): string {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

/**
 * Buat pending order + reservasi stok dalam satu transaksi.
 * Harga/stok/total selalu dari database.
 */
export async function createPendingOrderWithReservation(db: Firestore, input: CreatePendingInput) {
  const productIds = Array.isArray(input.cart)
    ? [
        ...new Set(
          input.cart
            .map((item: { productId?: unknown }) =>
              typeof item?.productId === 'string' ? item.productId.trim() : '',
            )
            .filter(Boolean),
        ),
      ]
    : [];

  const orderRef = db.collection('pendingOrders').doc();
  const orderCode = generateOrderCode();
  const statusToken = generateStatusToken();
  const now = new Date();

  const result = await db.runTransaction(async (tx) => {
    const storeRef = db.collection('stores').doc(input.storeId);
    const storeSnap = await tx.get(storeRef);
    if (!storeSnap.exists) throw new PendingOrderApiError('Toko tidak ditemukan.', 404);
    const storeData = storeSnap.data() ?? {};

    if (input.requireCatalogSubscription) {
      const expiry = storeData.catalogSubscriptionExpiry
        ? new Date(storeData.catalogSubscriptionExpiry)
        : null;
      if (!expiry || Number.isNaN(expiry.getTime()) || expiry < now) {
        throw new PendingOrderApiError(
          'Katalog saat ini tidak tersedia atau langganan telah berakhir.',
          403,
        );
      }
    }

    const productRefs = productIds.map((id) =>
      db.collection('stores').doc(input.storeId).collection('products').doc(id),
    );
    const productSnaps = productRefs.length ? await tx.getAll(...productRefs) : [];
    const productsById = new Map<string, CatalogProductData>();
    productSnaps.forEach((snap, i) => {
      if (snap.exists) productsById.set(productIds[i], snap.data() as CatalogProductData);
    });

    // Harga member hanya untuk pelanggan terdaftar yang terbukti:
    // dokumen pelanggan toko ini ada dan nomor HP-nya cocok dengan
    // pesanan. Tier/poin diambil dari database, bukan kiriman klien.
    let memberTier: MemberTier | null = null;
    let customerSnapshot = input.customer;
    const registeredId = input.customerId || input.customer.id;
    if (registeredId) {
      const customerSnap = await tx.get(
        db.collection('stores').doc(input.storeId).collection('customers').doc(registeredId),
      );
      if (customerSnap.exists) {
        const registered = customerSnap.data() ?? {};
        const registeredPhone =
          typeof registered.phone === 'string' ? normalizePhone(registered.phone) : '';
        if (registeredPhone && registeredPhone === normalizePhone(input.customer.phone)) {
          const verifiedTier: MemberTier =
            registered.memberTier === 'Silver' || registered.memberTier === 'Gold'
              ? registered.memberTier
              : 'Bronze';
          memberTier = verifiedTier;
          customerSnapshot = {
            ...input.customer,
            id: registeredId,
            memberTier: verifiedTier,
            loyaltyPoints:
              typeof registered.loyaltyPoints === 'number' ? registered.loyaltyPoints : 0,
          };
        }
      }
    }

    let validated;
    try {
      validated = validateCatalogOrder(input.cart, productsById, storeData.financialSettings, {
        memberTier,
      });
    } catch (error) {
      if (error instanceof CatalogOrderError) {
        throw new PendingOrderApiError(error.message, error.status);
      }
      throw error;
    }

    // Reservasi per unit jual: reservedStock varian/produk naik;
    // stok fisik belum berkurang. Agregat produk disinkronkan.
    const reserveByProduct = new Map<string, StockDelta[]>();
    for (const item of validated.items) {
      const deltas = reserveByProduct.get(item.productId) ?? [];
      deltas.push({ variantId: item.variantId ?? null, reservedDelta: item.quantity });
      reserveByProduct.set(item.productId, deltas);
    }
    for (const [productId, deltas] of reserveByProduct) {
      const ref = db.collection('stores').doc(input.storeId).collection('products').doc(productId);
      tx.update(ref, applyStockDeltas(productsById.get(productId) ?? {}, deltas));
      recordStockLedger(tx, db, {
        storeId: input.storeId,
        productId,
        productData: (productsById.get(productId) ?? {}) as Record<string, unknown>,
        groups: [
          {
            source: 'reservasi',
            reason: `Reservasi pending ${orderCode} (${input.source === 'katalog' ? 'katalog publik' : 'hold kasir'})`,
            deltas,
          },
        ],
        actor: {
          uid: input.createdBy?.uid ?? '',
          name: input.createdBy?.name ?? 'Katalog publik',
        },
        refType: 'pendingOrder',
        refId: orderRef.id,
        at: now,
      });
    }

    const expiryDays =
      input.expiryDaysOverride && input.expiryDaysOverride >= 1 && input.expiryDaysOverride <= 30
        ? Math.floor(input.expiryDaysOverride)
        : pendingExpiryDays(storeData);
    const expiresAt = computeExpiresAt(now, expiryDays);

    const doc: Omit<PendingOrder, 'id'> = {
      storeId: input.storeId,
      customer: customerSnapshot,
      items: validated.items,
      subtotal: validated.subtotal,
      taxAmount: validated.taxAmount,
      serviceFeeAmount: validated.serviceFeeAmount,
      totalAmount: validated.totalAmount,
      deliveryMethod: input.deliveryMethod,
      paymentMethod: input.paymentMethod,
      notes: (input.notes ?? '').slice(0, 1000),
      status: 'Baru',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      source: input.source,
      orderCode,
      statusTokenHash: hashStatusToken(statusToken),
      expiresAt,
      statusHistory: [
        {
          status: 'Baru',
          at: now.toISOString(),
          byUid: input.createdBy?.uid,
          byName: input.createdBy?.name ?? 'Katalog publik',
        },
      ],
      downPayments: [],
      paidAmount: 0,
      stockReserved: true,
      createdByUid: input.createdBy?.uid,
      createdByName: input.createdBy?.name,
    };
    // Firestore menolak nilai undefined.
    tx.set(orderRef, JSON.parse(JSON.stringify(doc)));
    return { validated, expiresAt };
  });

  return {
    orderId: orderRef.id,
    orderCode,
    statusToken,
    expiresAt: result.expiresAt,
    validated: result.validated,
  };
}

/**
 * Lepas reservasi stok pending per unit jual (di dalam transaksi
 * pemanggil). Semua dokumen produk dibaca dulu sebelum menulis,
 * sesuai aturan transaksi Firestore.
 */
async function releaseReservationInTx(
  tx: FirebaseFirestore.Transaction,
  db: Firestore,
  order: PendingOrder,
  actor: StockActor,
  reason: string,
) {
  if (!order.stockReserved) return;
  const deltasByProduct = new Map<string, StockDelta[]>();
  for (const item of order.items ?? []) {
    const deltas = deltasByProduct.get(item.productId) ?? [];
    deltas.push({ variantId: item.variantId ?? null, reservedDelta: -item.quantity });
    deltasByProduct.set(item.productId, deltas);
  }
  const productIds = [...deltasByProduct.keys()];
  if (productIds.length === 0) return;
  const refs = productIds.map((id) =>
    db.collection('stores').doc(order.storeId).collection('products').doc(id),
  );
  const snaps = await tx.getAll(...refs);
  snaps.forEach((snap, i) => {
    if (!snap.exists) return;
    const deltas = deltasByProduct.get(productIds[i])!;
    tx.update(refs[i], applyStockDeltas(snap.data() ?? {}, deltas));
    recordStockLedger(tx, db, {
      storeId: order.storeId,
      productId: productIds[i],
      productData: snap.data() ?? {},
      groups: [{ source: 'pelepasan-reservasi', reason, deltas }],
      actor,
      refType: 'pendingOrder',
      refId: order.id,
    });
  });
}

export type PendingActionInput = {
  action: 'transition' | 'cancel' | 'down-payment' | 'claim';
  toStatus?: string;
  reason?: string;
  amount?: number;
  method?: string;
  /** Uang diterima DP tunai (kembalian dihitung server). */
  cashReceived?: number;
};

/**
 * Jalankan aksi kasir atas pending order secara transaksional.
 * Mengembalikan pesanan sesudah aksi + info untuk notifikasi WA.
 */
export async function applyPendingAction(
  db: Firestore,
  orderId: string,
  caller: StoreCaller,
  input: PendingActionInput,
) {
  const orderRef = db.collection('pendingOrders').doc(orderId);
  const now = new Date();

  const updated = await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) throw new PendingOrderApiError('Pesanan tidak ditemukan.', 404);
    const order = { id: snap.id, ...snap.data() } as PendingOrder;
    if (!caller.isSuperAdmin && caller.storeId !== order.storeId) {
      // Admin via adminUids sudah diverifikasi di route bila storeId
      // diketahui; di sini storeId baru diketahui dari dokumennya,
      // jadi cek ulang keanggotaan admin.
      let member = false;
      if (caller.role === 'admin') {
        const storeSnap = await tx.get(db.collection('stores').doc(order.storeId));
        const adminUids = storeSnap.data()?.adminUids;
        member = Array.isArray(adminUids) && adminUids.includes(caller.uid);
      }
      if (!member) throw new PendingOrderApiError('Pesanan ini milik toko lain.', 403);
    }

    const history = Array.isArray(order.statusHistory) ? [...order.statusHistory] : [];
    const patch: Record<string, unknown> = { updatedAt: now.toISOString() };
    let dpMovement: {
      shift: OpenShift | null;
      amount: number;
      method: 'Cash' | 'Card' | 'QRIS' | 'Transfer';
    } | null = null;

    if (input.action === 'claim') {
      if (!isActivePendingStatus(order.status)) {
        throw new PendingOrderApiError(`Pesanan berstatus ${order.status}, tidak bisa diproses.`);
      }
      const state = claimState(order, caller.uid, now);
      if (state === 'other') {
        throw new PendingOrderApiError(
          `Pesanan sedang diproses ${order.claimedByName ?? 'kasir lain'}. Coba lagi nanti.`,
          409,
        );
      }
      patch.claimedBy = caller.uid;
      patch.claimedByName = caller.name;
      patch.claimedAt = now.toISOString();
    } else if (input.action === 'transition') {
      const to = input.toStatus as PendingOrderStatus;
      if (!to || to === 'Selesai' || to === 'Batal' || to === 'Kedaluwarsa') {
        throw new PendingOrderApiError('Status tujuan tidak sah lewat jalur ini.');
      }
      if (!canTransitionPending(order.status, to)) {
        throw new PendingOrderApiError(
          `Status tidak bisa berubah dari ${order.status} ke ${to}.`,
        );
      }
      if ((to === 'Siap Diambil' || to === 'Siap Dikirim') && to !== readyStatusFor(order.deliveryMethod)) {
        throw new PendingOrderApiError(
          `Metode ${order.deliveryMethod} memakai status ${readyStatusFor(order.deliveryMethod)}.`,
        );
      }
      patch.status = to;
      history.push({ status: to, at: now.toISOString(), byUid: caller.uid, byName: caller.name });
      patch.statusHistory = history;
    } else if (input.action === 'cancel') {
      const reason = (input.reason ?? '').trim();
      if (!reason) throw new PendingOrderApiError('Alasan pembatalan wajib diisi.');
      if (!canTransitionPending(order.status, 'Batal')) {
        throw new PendingOrderApiError(`Pesanan berstatus ${order.status} tidak bisa dibatalkan.`);
      }
      await releaseReservationInTx(tx, db, order, { uid: caller.uid, name: caller.name }, `Pembatalan pending ${order.orderCode ?? ''}: ${reason.slice(0, 200)}`);
      patch.status = 'Batal';
      patch.cancelReason = reason.slice(0, 500);
      patch.stockReserved = false;
      patch.claimedBy = null;
      patch.claimedByName = null;
      patch.claimedAt = null;
      history.push({
        status: 'Batal',
        at: now.toISOString(),
        byUid: caller.uid,
        byName: caller.name,
        note: reason.slice(0, 500),
      });
      patch.statusHistory = history;
    } else if (input.action === 'down-payment') {
      if (!isActivePendingStatus(order.status)) {
        throw new PendingOrderApiError(`Pesanan berstatus ${order.status}, DP tidak bisa dicatat.`);
      }
      const method = input.method;
      if (method !== 'Cash' && method !== 'Card' && method !== 'QRIS' && method !== 'Transfer') {
        throw new PendingOrderApiError('Metode pembayaran DP tidak sah.');
      }
      const check = validateDownPayment(order, input.amount);
      if (!check.ok) throw new PendingOrderApiError(check.error);
      // DP adalah uang kasir: terikat shift terbuka (wajib bila
      // toko menyalakan requireShift) + buku kas; DP tunai mencatat
      // uang diterima dan kembalian.
      const storeSnap = await tx.get(db.collection('stores').doc(order.storeId));
      const shift: OpenShift | null = await resolveShiftForMoneyInTx(tx, db, {
        storeId: order.storeId,
        caller,
        storeData: storeSnap.data() ?? {},
      });
      let cashReceived: number | undefined;
      let changeAmount: number | undefined;
      if (method === 'Cash') {
        const tender = validateCashTender(check.amount, input.cashReceived);
        if (!tender.ok) throw new PendingOrderApiError(tender.error);
        cashReceived = tender.cashReceived;
        changeAmount = tender.changeAmount;
      }
      const downPayments = [
        ...(Array.isArray(order.downPayments) ? order.downPayments : []),
        {
          amount: check.amount,
          method,
          at: now.toISOString(),
          byUid: caller.uid,
          byName: caller.name,
          ...(shift ? { shiftId: shift.id } : {}),
          ...(cashReceived !== undefined ? { cashReceived, changeAmount } : {}),
        },
      ];
      patch.downPayments = downPayments;
      patch.paidAmount = paidAmountOf({ downPayments });
      // Ditulis sesudah patch pesanan di akhir transaksi.
      dpMovement = { shift, amount: check.amount, method };
    } else {
      throw new PendingOrderApiError('Aksi tidak dikenal.');
    }

    tx.update(orderRef, patch);
    if (dpMovement) {
      recordCashMovements(tx, db, {
        storeId: order.storeId,
        caller,
        shift: dpMovement.shift,
        movements: [
          {
            kind: 'dp-pending',
            method: dpMovement.method,
            amount: dpMovement.amount,
            refType: 'pendingOrder',
            refId: order.id,
            note: `DP ${order.orderCode ?? 'pending order'}`,
          },
        ],
        at: now,
      });
    }
    return { ...order, ...patch } as PendingOrder;
  });

  return updated;
}

/**
 * Kedaluwarsakan pending aktif yang melewati tenggat: status jadi
 * Kedaluwarsa dan reservasi stok dilepas. Dipakai cron (semua toko)
 * dan pengecekan malas saat daftar pending dibuka (satu toko).
 */
export async function expirePendingOrders(db: Firestore, storeId?: string): Promise<number> {
  // Query satu field saja agar tidak butuh composite index baru;
  // penyaringan status/tenggat dilakukan di kode.
  const query: FirebaseFirestore.Query = storeId
    ? db.collection('pendingOrders').where('storeId', '==', storeId)
    : db
        .collection('pendingOrders')
        .where('status', 'in', ['Baru', 'Disiapkan', 'Siap Diambil', 'Siap Dikirim']);
  const snap = await query.limit(500).get();
  const now = new Date();
  let expired = 0;

  for (const docSnap of snap.docs) {
    const order = { id: docSnap.id, ...docSnap.data() } as PendingOrder;
    if (!isPendingExpired(order, now)) continue;
    const didExpire = await db.runTransaction(async (tx) => {
      const fresh = await tx.get(docSnap.ref);
      if (!fresh.exists) return false;
      const freshOrder = { id: fresh.id, ...fresh.data() } as PendingOrder;
      if (!isPendingExpired(freshOrder, new Date())) return false;
      await releaseReservationInTx(tx, db, freshOrder, { uid: '', name: 'Sistem (tenggat ambil lewat)' }, `Pending ${freshOrder.orderCode ?? ''} kedaluwarsa, reservasi dilepas`);
      const history = Array.isArray(freshOrder.statusHistory) ? [...freshOrder.statusHistory] : [];
      history.push({
        status: 'Kedaluwarsa',
        at: new Date().toISOString(),
        byName: 'Sistem (tenggat ambil lewat)',
      });
      tx.update(docSnap.ref, {
        status: 'Kedaluwarsa',
        stockReserved: false,
        claimedBy: null,
        claimedByName: null,
        claimedAt: null,
        statusHistory: history,
        updatedAt: new Date().toISOString(),
      });
      return true;
    });
    if (didExpire) expired += 1;
  }
  return expired;
}

/**
 * Kirim WA "pesanan siap" ke pelanggan dari nomor WhatsApp toko
 * sendiri lewat MiraHub (26 Des 2026; sebelumnya gateway nomor
 * pusat). Belum terhubung/pairing = status gagal jelas, tidak
 * dikirim dari nomor pusat, kuota tidak terpotong; kasir tetap
 * bisa wa.me manual. Idempoten per order+status siap. Kegagalan
 * tidak melempar error ke pemanggil: perubahan status tidak
 * boleh ikut gagal.
 */
export async function notifyOrderReady(
  db: Firestore,
  order: PendingOrder,
): Promise<StoreWhatsappResult> {
  try {
    const storeSnap = await db.collection('stores').doc(order.storeId).get();
    const storeName = storeSnap.data()?.name ?? 'toko kami';
    const remaining = remainingAmountOf(order);
    const readyText =
      order.status === 'Siap Dikirim'
        ? 'siap dikirim'
        : 'siap diambil';
    const remainingText =
      remaining > 0
        ? `\nSisa pembayaran: Rp ${remaining.toLocaleString('id-ID')} (dibayar saat ${order.status === 'Siap Dikirim' ? 'pengiriman' : 'pengambilan'}).`
        : '\nPesanan sudah lunas.';
    const message =
      `Halo ${order.customer.name}, pesanan Anda ${order.orderCode ? `(${order.orderCode}) ` : ''}` +
      `di *${storeName}* sudah ${readyText}.${remainingText}\nTerima kasih!`;
    return await sendStoreWhatsapp(db, {
      storeId: order.storeId,
      to: order.customer?.phone ?? '',
      message,
      kind: 'pending_order_ready',
      eventId: `${order.id}:${order.status}`,
    });
  } catch (error) {
    console.error('Gagal mengirim WA pesanan siap:', error);
    return {
      status: 'error',
      sent: false,
      message: 'Pengiriman WhatsApp gagal. Coba lagi, atau kirim manual lewat tombol wa.me.',
      idempotencyKey: '',
    };
  }
}
