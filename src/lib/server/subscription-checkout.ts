import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  CHECKOUT_TTL_MINUTES,
  CHECKOUT_TTL_MS,
  PLATFORM_QRIS_KOP,
  checkoutNewExpiry,
  signSubscriptionPayToken,
  subscriptionOrderCode,
  validateSubscriptionCheckout,
  verifySubscriptionPayToken,
} from '@/lib/subscription-checkout';
import { planById, type BillingCycle, type SubscriptionPlanId } from '@/lib/subscription-plans';
import { publicBaseUrl } from '@/lib/site-url';
import {
  createHubInvoice,
  getHubInvoice,
  missingPaymentHubEnv,
  paymentHubConfig,
  type HubInvoice,
} from '@/lib/server/payment-hub';
import { syncHubProvisioningForStore } from '@/lib/server/provisioning';

// Checkout QRIS langganan Chika POS retail sekali klik: pilih paket ->
// order + invoice QRIS payment hub platform (total persis + kode unik,
// berlaku 1x24 jam) -> webhook payment.paid bertanda tangan HMAC (atau
// polling status) mengaktifkan paket secara idempotent. Saldo token
// lama tetap pilihan kedua lewat /api/store/subscribe-catalog.
// Kode unik bukan pendapatan/saldo: saldo token tidak disentuh di sini.
// Kredensial hanya dari env server existing (PAYMENT_HUB_*); tanpa env
// lengkap checkout menolak 503 dengan daftar nama env yang kurang.

export const SUBSCRIPTION_ORDERS_COLLECTION = 'subscriptionOrders';

export type SubscriptionOrderStatus = 'pending' | 'paid' | 'expired' | 'failed';

export interface SubscriptionOrder {
  id: string;
  app: 'retail';
  storeId: string;
  storeName: string;
  planId: SubscriptionPlanId;
  billing: BillingCycle;
  outlets: number;
  months: number;
  amount: number;
  uniqueCode: number;
  amountPayable: number;
  status: SubscriptionOrderStatus;
  hubInvoiceId: string;
  qrisPayload: string;
  expiresAtMs: number;
  paidAtMs: number | null;
  appliedAtMs: number | null;
  newExpiry: string | null;
  createdByUid: string;
  createdAtMs: number;
  updatedAtMs: number;
}

export class CheckoutError extends Error {
  status: number;
  code: string;
  missingEnv?: string[];
  constructor(status: number, code: string, message: string, missingEnv?: string[]) {
    super(message);
    this.status = status;
    this.code = code;
    this.missingEnv = missingEnv;
  }
}

export function checkoutMissingEnv(): string[] {
  return missingPaymentHubEnv();
}

export function checkoutConfigured(): boolean {
  const config = paymentHubConfig();
  return Boolean(config && config.webhookSecret);
}

function payTokenMaterial(): string {
  return process.env.FIREBASE_PRIVATE_KEY || process.env.PAYMENT_HUB_WEBHOOK_SECRET || '';
}

export function orderDetailLabel(order: Pick<SubscriptionOrder, 'planId' | 'billing' | 'outlets'>): string {
  const plan = planById(order.planId);
  const billing = order.billing === 'yearly' ? 'tahunan (bayar 10 bulan)' : 'bulanan';
  const outlets = order.outlets > 1 ? ` · ${order.outlets} outlet` : '';
  return `Langganan Chika POS ${plan?.name || order.planId} ${billing}${outlets}`;
}

/** Bentuk order yang aman keluar ke tenant/publik (tanpa merchant hub). */
export function publicSubscriptionOrder(order: SubscriptionOrder, origin = '') {
  // Tautan bayar selalu subdomain resmi walau request masuk lewat
  // domain lama; origin localhost (dev) dipertahankan.
  const base = publicBaseUrl(origin);
  const material = payTokenMaterial();
  const token =
    order.status === 'pending' && material
      ? signSubscriptionPayToken(order.id, order.expiresAtMs, material)
      : '';
  return {
    id: order.id,
    code: subscriptionOrderCode(order.id),
    planId: order.planId,
    planName: planById(order.planId)?.name || order.planId,
    billing: order.billing,
    outlets: order.outlets,
    detailLabel: orderDetailLabel(order),
    amount: order.amount,
    uniqueCode: order.uniqueCode,
    amountPayable: order.amountPayable,
    status: order.status,
    merchantName: PLATFORM_QRIS_KOP,
    expiresAtMs: order.expiresAtMs,
    paidAtMs: order.paidAtMs,
    newExpiry: order.newExpiry,
    createdAtMs: order.createdAtMs,
    payUrl: token ? `${base}/bayar-langganan/${token}` : '',
    qrImageUrl: token ? `${base}/api/bayar-langganan/${token}/qr` : '',
  };
}

async function expireIfStale(db: Firestore, order: SubscriptionOrder): Promise<SubscriptionOrder> {
  if (order.status === 'pending' && order.expiresAtMs > 0 && order.expiresAtMs < Date.now()) {
    const expired = { ...order, status: 'expired' as const, updatedAtMs: Date.now() };
    await db
      .collection(SUBSCRIPTION_ORDERS_COLLECTION)
      .doc(order.id)
      .update({ status: 'expired', updatedAtMs: expired.updatedAtMs })
      .catch(() => {});
    return expired;
  }
  return order;
}

export async function getSubscriptionOrder(
  db: Firestore,
  orderId: string,
): Promise<SubscriptionOrder | null> {
  const snap = await db.collection(SUBSCRIPTION_ORDERS_COLLECTION).doc(orderId).get();
  if (!snap.exists) return null;
  const order = { ...(snap.data() as SubscriptionOrder), id: snap.id };
  if (order.app !== 'retail') return null;
  return expireIfStale(db, order);
}

export async function listSubscriptionOrders(
  db: Firestore,
  storeId: string,
  limit = 20,
): Promise<SubscriptionOrder[]> {
  const snap = await db
    .collection(SUBSCRIPTION_ORDERS_COLLECTION)
    .where('storeId', '==', storeId)
    .get();
  const orders = snap.docs
    .map((d) => ({ ...(d.data() as SubscriptionOrder), id: d.id }))
    .filter((o) => o.app === 'retail' && o.storeId === storeId)
    .sort((a, b) => b.createdAtMs - a.createdAtMs)
    .slice(0, limit);
  return Promise.all(orders.map((o) => expireIfStale(db, o)));
}

/** Buat order checkout + invoice QRIS hub. Harga dari server. */
export async function createSubscriptionCheckout(
  db: Firestore,
  input: {
    storeId: string;
    storeName: string;
    createdByUid: string;
    body: unknown;
    origin: string;
  },
): Promise<SubscriptionOrder> {
  const validated = validateSubscriptionCheckout(input.body);
  if (!validated.ok) throw new CheckoutError(400, 'VALIDATION', validated.error);

  const config = paymentHubConfig();
  if (!config || !config.webhookSecret) {
    const missing = checkoutMissingEnv();
    throw new CheckoutError(
      503,
      'CHECKOUT_NOT_CONFIGURED',
      `Checkout QRIS langganan belum aktif di server. Admin platform perlu mengisi env ${missing.join(', ')} di Vercel lalu redeploy. Sementara itu paket bisa dibayar memakai saldo token.`,
      missing,
    );
  }

  const now = Date.now();
  const orderId = `subr_${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  const order: SubscriptionOrder = {
    id: orderId,
    app: 'retail',
    storeId: input.storeId,
    storeName: input.storeName,
    planId: validated.planId,
    billing: validated.billing,
    outlets: validated.outlets,
    months: validated.months,
    amount: validated.amount,
    uniqueCode: 0,
    amountPayable: 0,
    status: 'pending',
    hubInvoiceId: '',
    qrisPayload: '',
    expiresAtMs: now + CHECKOUT_TTL_MS,
    paidAtMs: null,
    appliedAtMs: null,
    newExpiry: null,
    createdByUid: input.createdByUid,
    createdAtMs: now,
    updatedAtMs: now,
  };
  const ref = db.collection(SUBSCRIPTION_ORDERS_COLLECTION).doc(orderId);
  await ref.set(order);

  let invoice: HubInvoice;
  try {
    invoice = await createHubInvoice(config, {
      externalId: orderId,
      amount: validated.amount,
      description: `${orderDetailLabel(order)} — ${input.storeName}`.slice(0, 200),
      expiresInMinutes: CHECKOUT_TTL_MINUTES,
      // Callback webhook ke subdomain resmi; penerima webhook tetap
      // menerima domain lama+baru (verifikasi HMAC, bukan host).
      callbackUrl: `${publicBaseUrl(input.origin)}/api/payment-hub/webhook`,
    });
  } catch (e) {
    await ref.update({ status: 'failed', updatedAtMs: Date.now() }).catch(() => {});
    throw new CheckoutError(
      502,
      'PAYMENT_HUB_ERROR',
      `Gagal membuat QRIS pembayaran langganan: ${(e as Error).message}. Coba lagi sebentar, atau bayar memakai saldo token.`,
    );
  }

  const uniqueCode = Number(invoice.unique_code);
  const amountPayable = Number(invoice.amount_payable);
  if (
    !invoice.invoice_id ||
    !invoice.qris_payload ||
    Number(invoice.amount) !== validated.amount ||
    !Number.isInteger(uniqueCode) ||
    uniqueCode < 0 ||
    uniqueCode > 999 ||
    amountPayable !== validated.amount + uniqueCode
  ) {
    await ref.update({ status: 'failed', updatedAtMs: Date.now() }).catch(() => {});
    throw new CheckoutError(
      502,
      'PAYMENT_HUB_ERROR',
      'Invoice QRIS dari payment hub tidak cocok dengan harga paket; checkout dibatalkan agar tidak salah bayar. Coba lagi sebentar.',
    );
  }

  const hubExpiresMs = invoice.expires_at ? Date.parse(invoice.expires_at) : NaN;
  const updated: SubscriptionOrder = {
    ...order,
    hubInvoiceId: String(invoice.invoice_id),
    uniqueCode,
    amountPayable,
    qrisPayload: String(invoice.qris_payload),
    // Berlaku 1x24 jam: tidak pernah lebih lama dari itu, dan tidak
    // lebih lama dari kedaluwarsa invoice hub bila hub lebih singkat.
    expiresAtMs: Number.isFinite(hubExpiresMs)
      ? Math.min(order.expiresAtMs, hubExpiresMs)
      : order.expiresAtMs,
    updatedAtMs: Date.now(),
  };
  await ref.set(updated, { merge: true });
  return updated;
}

/**
 * Terapkan order yang lunas ke langganan toko. Idempotent: transaksi +
 * appliedAtMs, webhook/polling berulang tidak mengaktifkan dua kali.
 * Nominal wajib cocok persis (harga paket + total termasuk kode unik);
 * kode unik tidak dikreditkan ke saldo token.
 */
export async function applyPaidSubscriptionOrder(
  db: Firestore,
  args: {
    externalId: string;
    hubInvoiceId: string;
    amount: number;
    amountPayable?: number;
    paidAtMs: number;
  },
): Promise<{ applied: boolean; already: boolean; mismatch: boolean; order: SubscriptionOrder | null }> {
  const orderRef = db.collection(SUBSCRIPTION_ORDERS_COLLECTION).doc(args.externalId);
  const result = await db.runTransaction(async (tx) => {
    const snap = await tx.get(orderRef);
    if (!snap.exists) return { applied: false, already: false, mismatch: false, order: null };
    const order = { ...(snap.data() as SubscriptionOrder), id: snap.id };
    if (order.app !== 'retail') return { applied: false, already: false, mismatch: false, order: null };
    if (order.appliedAtMs) return { applied: false, already: true, mismatch: false, order };
    const mismatch =
      (order.hubInvoiceId && args.hubInvoiceId && order.hubInvoiceId !== args.hubInvoiceId) ||
      Number(args.amount) !== order.amount ||
      (args.amountPayable !== undefined &&
        Number(args.amountPayable) > 0 &&
        order.amountPayable > 0 &&
        Number(args.amountPayable) !== order.amountPayable);
    if (mismatch) return { applied: false, already: false, mismatch: true, order };

    const storeRef = db.collection('stores').doc(order.storeId);
    const storeSnap = await tx.get(storeRef);
    if (!storeSnap.exists) return { applied: false, already: false, mismatch: true, order };
    const store = storeSnap.data() ?? {};
    const now = new Date();
    const newExpiry = checkoutNewExpiry(
      store.subscriptionExpiry || store.catalogSubscriptionExpiry,
      order.months || (order.billing === 'yearly' ? 12 : 1),
      now,
    );
    tx.update(storeRef, {
      subscriptionPlan: order.planId,
      subscriptionBilling: order.billing,
      subscriptionOutlets: order.outlets,
      subscriptionExpiry: newExpiry,
      catalogSubscriptionExpiry: newExpiry,
      isCatalogPublished: true,
      usagePeriod: now.toISOString().slice(0, 7),
      whatsappUsedThisPeriod: 0,
      aiUsedThisPeriod: 0,
    });
    const paid: SubscriptionOrder = {
      ...order,
      status: 'paid',
      hubInvoiceId: order.hubInvoiceId || args.hubInvoiceId,
      paidAtMs: args.paidAtMs || now.getTime(),
      appliedAtMs: now.getTime(),
      newExpiry,
      updatedAtMs: now.getTime(),
    };
    tx.update(orderRef, {
      status: 'paid',
      hubInvoiceId: paid.hubInvoiceId,
      paidAtMs: paid.paidAtMs,
      appliedAtMs: paid.appliedAtMs,
      newExpiry,
      updatedAtMs: paid.updatedAtMs,
    });
    return { applied: true, already: false, mismatch: false, order: paid };
  });
  // Paket baru aktif -> sinkron kuota MiraHub best-effort. Hanya saat
  // benar-benar applied (webhook/polling dobel tidak merotasi
  // kredensial); koneksi manual tidak ditimpa, gagal sinkron tidak
  // menggagalkan pelunasan.
  if (result.applied && result.order) {
    await syncHubProvisioningForStore(db, result.order.storeId).catch(() => null);
  }
  return result;
}

/** Polling status satu order ke hub; menerapkan pelunasan bila lunas. */
export async function checkSubscriptionOrder(
  db: Firestore,
  orderId: string,
): Promise<SubscriptionOrder | null> {
  const order = await getSubscriptionOrder(db, orderId);
  if (!order || order.status !== 'pending' || !order.hubInvoiceId) return order;
  const config = paymentHubConfig();
  if (!config) return order;
  try {
    const invoice = await getHubInvoice(config, order.hubInvoiceId);
    if (invoice.status === 'paid') {
      const result = await applyPaidSubscriptionOrder(db, {
        externalId: order.id,
        hubInvoiceId: invoice.invoice_id,
        amount: Number(invoice.amount),
        amountPayable: Number(invoice.amount_payable),
        paidAtMs: invoice.paid_at ? Date.parse(invoice.paid_at) || Date.now() : Date.now(),
      });
      return result.order ?? order;
    }
    if (invoice.status === 'expired' || invoice.status === 'cancelled') {
      const status = invoice.status === 'expired' ? 'expired' : 'failed';
      await db
        .collection(SUBSCRIPTION_ORDERS_COLLECTION)
        .doc(order.id)
        .update({ status, updatedAtMs: Date.now() })
        .catch(() => {});
      return { ...order, status };
    }
  } catch {
    // Polling berikutnya / webhook tetap jadi jaring pengaman.
  }
  return order;
}

/** Untuk cron: cek order checkout pending (jaring pengaman webhook). */
export async function checkPendingSubscriptionOrders(db: Firestore) {
  if (!paymentHubConfig()) return { checked: 0, paid: 0 };
  const snap = await db
    .collection(SUBSCRIPTION_ORDERS_COLLECTION)
    .where('status', '==', 'pending')
    .get();
  const pending = snap.docs
    .map((d) => ({ ...(d.data() as SubscriptionOrder), id: d.id }))
    .filter((o) => o.app === 'retail' && o.hubInvoiceId);
  let paid = 0;
  for (const order of pending) {
    const result = await checkSubscriptionOrder(db, order.id);
    if (result?.status === 'paid') paid += 1;
  }
  return { checked: pending.length, paid };
}

// --- Halaman bayar publik ---------------------------------------------------

export type SubscriptionPayState = 'menunggu' | 'lunas' | 'kedaluwarsa' | 'gagal';

export async function loadSubscriptionPayPage(
  db: Firestore,
  token: string,
): Promise<{ order: SubscriptionOrder; state: SubscriptionPayState } | null> {
  const verified = verifySubscriptionPayToken(token, payTokenMaterial());
  if (!verified) return null;
  // Sekalian polling hub agar halaman publik ikut memicu aktivasi
  // bila webhook terlambat.
  const order = await checkSubscriptionOrder(db, verified.orderId);
  if (!order) return null;
  const state: SubscriptionPayState =
    order.status === 'paid'
      ? 'lunas'
      : order.status === 'failed'
        ? 'gagal'
        : order.status === 'expired' || verified.expired || Date.now() > order.expiresAtMs
          ? 'kedaluwarsa'
          : 'menunggu';
  return { order, state };
}

// --- Kuitansi PDF -------------------------------------------------------------
// PDF minimal satu halaman (Helvetica bawaan PDF, tanpa dependensi).

function pdfEscape(text: string): string {
  return text
    .replace(/[^\x20-\x7E]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

export function buildSubscriptionReceiptPdf(order: SubscriptionOrder): Buffer {
  const idr = (n: number) => `Rp${Math.round(n).toLocaleString('id-ID')}`;
  const paidLabel = order.paidAtMs
    ? new Date(order.paidAtMs).toLocaleString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZone: 'Asia/Jakarta',
      }) + ' WIB'
    : '-';
  const expiryLabel = order.newExpiry
    ? new Date(order.newExpiry).toLocaleDateString('id-ID', {
        day: 'numeric',
        month: 'long',
        year: 'numeric',
        timeZone: 'Asia/Jakarta',
      })
    : '-';
  const lines: { text: string; size: number; bold?: boolean; gap?: number }[] = [
    { text: 'Chika POS', size: 18, bold: true },
    { text: 'System SaaS by MiraHub', size: 10 },
    { text: 'KUITANSI LANGGANAN CHIKA POS', size: 13, bold: true, gap: 14 },
    { text: `Nomor order   : ${subscriptionOrderCode(order.id)}`, size: 11 },
    { text: `Toko          : ${order.storeName || '-'}`, size: 11 },
    { text: `Rincian       : ${orderDetailLabel(order)}`, size: 11 },
    { text: `Dibayar       : ${paidLabel}`, size: 11 },
    { text: `Aktif s.d.    : ${expiryLabel}`, size: 11 },
    { text: `Harga paket   : ${idr(order.amount)}`, size: 12, bold: true, gap: 10 },
    {
      text: `Total transfer: ${idr(order.amountPayable || order.amount)} (termasuk kode unik ${order.uniqueCode})`,
      size: 11,
    },
    { text: 'STATUS: LUNAS', size: 16, bold: true, gap: 18 },
    {
      text: 'Kode unik hanya penanda pembayaran otomatis, bukan biaya tambahan dan bukan saldo.',
      size: 9,
      gap: 12,
    },
    { text: 'Terima kasih. Kuitansi ini diterbitkan otomatis oleh Chika POS.', size: 9 },
  ];
  let y = 800;
  const ops: string[] = ['0.2 0.2 0.2 rg', '48 742 m 547 742 l S'];
  for (const line of lines) {
    y -= (line.gap ?? 6) + line.size;
    ops.push(
      `BT /${line.bold ? 'F2' : 'F1'} ${line.size} Tf 48 ${y} Td (${pdfEscape(line.text)}) Tj ET`,
    );
  }
  const stream = ops.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF`;
  return Buffer.from(pdf, 'utf8');
}
