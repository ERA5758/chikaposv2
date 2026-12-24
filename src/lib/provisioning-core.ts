// Inti provisioning MiraHub otomatis untuk Chika POS retail — fungsi
// murni tanpa Firestore/jaringan agar bisa dites langsung.
//
// Kontrak API MiraHub (sisi MiraHub sudah live):
// - POST {base}/api/provisioning/tenants
//   Header X-MiraHub-Provisioning-Secret: <secret bersama env server>
//   Body { product:'chika-retail', externalTenantId, tenantName,
//          ownerEmail, plan:'trial|starter|growth|bisnis',
//          quota:{ whatsapp, ai }, webhookUrl }
// - Respons 201/200 { ok, created,
//     tenant:{ tenantId, plan, quota, status, billing:'included' },
//     app:{ appId, appType:'chika_pos_retail', webhookUrl },
//     credentials:{ apiKey, webhookSecret }, credentialsRotated:true }
// - Idempotent per product+externalTenantId (toko yang sama selalu
//   tenant MiraHub yang sama), TETAPI setiap panggilan sah MEROTASI
//   kredensial; kredensial lama langsung tidak berlaku. Karena itu
//   pemanggil wajib menimpa simpanan terenkripsi dari setiap respons
//   sukses dan tidak boleh memanggil provisioning berulang tanpa
//   kebutuhan (kuota/paket berubah, koneksi belum ada, atau
//   permintaan eksplisit admin toko).
// - Env secret kosong di MiraHub -> 503; secret salah -> 401.
// Harga paket Chika sudah termasuk MiraHub: tenant provisioning tidak
// melihat harga paket MiraHub, hanya kuota + top-up. Admin toko login
// dashboard MiraHub dengan email terverifikasi = ownerEmail toko
// untuk pairing WhatsApp + mengatur QRIS.

import { planById, TRIAL_PLAN_ID } from './subscription-plans.ts';
import { HUB_WEBHOOK_URL } from './hub-core.ts';

export type ProvisioningPlanId = 'trial' | 'starter' | 'growth' | 'bisnis';

export interface ProvisioningQuota { whatsapp: number; ai: number }
export interface ProvisioningTarget {
  plan: ProvisioningPlanId;
  quota: ProvisioningQuota;
  /** Paket/trial habis: kuota 0/0. */
  expired: boolean;
}

/** Keadaan langganan toko seperti tersimpan di dokumen stores. */
export interface StorePlanState {
  subscriptionPlan?: unknown;
  subscriptionBilling?: unknown;
  subscriptionExpiry?: unknown;
}

/**
 * Target provisioning toko saat ini, kuota mengikuti paket Chika
 * (subscription-plans.ts): Starter 300 WA tanpa AI, Growth
 * 1.500/1.000, Bisnis 4.500/3.000, trial 14 hari kuota Growth.
 * Paket/trial habis atau toko belum berpaket -> kuota 0/0 agar
 * WhatsApp/AI berhenti; label paket tetap paket terakhir (trial
 * bila billing trial) supaya sinkron berikutnya terdeteksi berubah.
 */
export function provisioningTarget(
  store: StorePlanState, nowMs = Date.now(),
): ProvisioningTarget {
  const isTrial = store.subscriptionBilling === 'trial';
  const plan = planById(isTrial ? TRIAL_PLAN_ID : store.subscriptionPlan);
  const expiryMs = store.subscriptionExpiry
    ? Date.parse(String(store.subscriptionExpiry)) : NaN;
  const active = Boolean(plan) && Number.isFinite(expiryMs) && expiryMs > nowMs;
  const label: ProvisioningPlanId = isTrial
    ? 'trial'
    : (plan?.id ?? 'starter');
  if (!active || !plan) {
    return { plan: label, quota: { whatsapp: 0, ai: 0 }, expired: true };
  }
  return {
    plan: label,
    quota: { whatsapp: plan.whatsappQuotaMonthly, ai: plan.aiQuotaMonthly },
    expired: false,
  };
}

export interface ProvisioningTenantLike extends StorePlanState {
  storeId: string;
  storeName: string;
  ownerEmail: string;
}

export function buildProvisioningPayload(
  tenant: ProvisioningTenantLike, target: ProvisioningTarget,
): Record<string, unknown> {
  return {
    product: 'chika-retail',
    externalTenantId: tenant.storeId,
    tenantName: (tenant.storeName || 'Toko saya').slice(0, 120),
    ownerEmail: tenant.ownerEmail,
    plan: target.plan,
    quota: { whatsapp: target.quota.whatsapp, ai: target.quota.ai },
    webhookUrl: HUB_WEBHOOK_URL,
  };
}

export interface ProvisioningCredentials {
  apiKey: string;
  webhookSecret: string;
}

export interface ProvisioningSuccess {
  ok: true;
  created: boolean;
  hubTenantId: string;
  hubAppId: string;
  plan: string;
  quota: ProvisioningQuota | null;
  credentials: ProvisioningCredentials;
}

export type ProvisioningFailureCode =
  | 'disabled' | 'unauthorized' | 'rejected' | 'invalid_response';

export interface ProvisioningFailure {
  ok: false;
  code: ProvisioningFailureCode;
  /** Pesan jujur aman untuk tenant: tanpa secret/error mentah. */
  message: string;
}

export const PROVISIONING_UNAVAILABLE_MESSAGE =
  'Provisioning otomatis belum aktif. Pakai cara manual di bawah: '
  + 'tempel API key + webhook secret dari dashboard MiraHub.';
export const PROVISIONING_FAILED_MESSAGE =
  'Provisioning otomatis gagal. Pakai cara manual di bawah, atau coba '
  + 'lagi beberapa saat. Koneksi yang sudah ada tidak diubah.';
export const PROVISIONING_SYNC_PENDING_MESSAGE =
  'Sinkron kuota MiraHub tertunda. Koneksi lama tetap dipakai; '
  + 'sinkron akan dicoba lagi otomatis.';

function validCredential(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 16
    && value.length <= 500 && !/\s/.test(value);
}

/** Parse respons provisioning. Kredensial hanya diterima utuh dari
 * respons 200/201 ok; status lain dipetakan ke pesan aman. */
export function parseProvisioningResponse(
  status: number, json: Record<string, unknown>,
): ProvisioningSuccess | ProvisioningFailure {
  if (status === 503) {
    return { ok: false, code: 'disabled', message: PROVISIONING_UNAVAILABLE_MESSAGE };
  }
  if (status === 401 || status === 403) {
    return { ok: false, code: 'unauthorized', message: PROVISIONING_FAILED_MESSAGE };
  }
  if ((status !== 200 && status !== 201) || json.ok !== true) {
    return { ok: false, code: 'rejected', message: PROVISIONING_FAILED_MESSAGE };
  }
  const credentials = (json.credentials || {}) as Record<string, unknown>;
  if (!validCredential(credentials.apiKey)
    || !validCredential(credentials.webhookSecret)) {
    // Respons sukses tanpa kredensial utuh tidak boleh menimpa
    // simpanan lama.
    return { ok: false, code: 'invalid_response', message: PROVISIONING_FAILED_MESSAGE };
  }
  const tenant = (json.tenant || {}) as Record<string, unknown>;
  const app = (json.app || {}) as Record<string, unknown>;
  const quotaRaw = (tenant.quota || {}) as Record<string, unknown>;
  const whatsapp = Number(quotaRaw.whatsapp);
  const ai = Number(quotaRaw.ai);
  return {
    ok: true,
    created: json.created === true,
    hubTenantId: typeof tenant.tenantId === 'string' ? tenant.tenantId : '',
    hubAppId: typeof app.appId === 'string' ? app.appId : '',
    plan: typeof tenant.plan === 'string' ? tenant.plan : '',
    quota: Number.isFinite(whatsapp) && Number.isFinite(ai)
      ? { whatsapp, ai } : null,
    credentials: {
      apiKey: credentials.apiKey,
      webhookSecret: credentials.webhookSecret,
    },
  };
}

/** Bentuk koneksi tersimpan yang relevan untuk keputusan provisioning. */
export interface ProvisioningConnectionLike {
  source?: string;
  provisionedPlan?: string;
  provisionedQuotaWhatsapp?: number;
  provisionedQuotaAi?: number;
  provisioningSyncPending?: boolean;
  lastProvisioningAttemptAtMs?: number;
}

export function targetMatchesConnection(
  target: ProvisioningTarget, conn: ProvisioningConnectionLike | null,
): boolean {
  return Boolean(conn)
    && conn?.source === 'provisioning'
    && conn.provisionedPlan === target.plan
    && Number(conn.provisionedQuotaWhatsapp ?? -1) === target.quota.whatsapp
    && Number(conn.provisionedQuotaAi ?? -1) === target.quota.ai;
}

export type ProvisioningDecision =
  | 'provision'        // panggil API provisioning sekarang
  | 'already'          // sudah tersinkron, jangan rotasi kredensial
  | 'retry-later'      // sinkron tertunda, jeda percobaan ulang belum lewat
  | 'manual'           // koneksi manual existing, jangan timpa diam-diam
  | 'no-owner-email';  // ownerEmail kosong/tidak valid

/** Jeda minimal percobaan ulang otomatis sesudah gagal, agar membuka
 * halaman berulang tidak memanggil provisioning terus-menerus.
 * Permintaan eksplisit admin toko melewati jeda ini. */
export const PROVISIONING_RETRY_MIN_INTERVAL_MS = 5 * 60_000;

export function provisioningDecision(args: {
  tenant: ProvisioningTenantLike;
  target: ProvisioningTarget;
  connection: ProvisioningConnectionLike | null;
  explicit: boolean;
  nowMs?: number;
}): ProvisioningDecision {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(args.tenant.ownerEmail || '')) {
    return 'no-owner-email';
  }
  const conn = args.connection;
  if (conn && conn.source !== 'provisioning' && !args.explicit) {
    // Koneksi manual (termasuk data lama tanpa field source) tidak
    // pernah ditimpa diam-diam: kredensial manualnya akan mati.
    return 'manual';
  }
  if (!args.explicit && targetMatchesConnection(args.target, conn)) {
    // Sudah tersinkron (termasuk paket kembali ke keadaan tersimpan
    // sesudah sinkron tertunda): jangan rotasi kredensial.
    return 'already';
  }
  if (!args.explicit && conn?.provisioningSyncPending) {
    const last = Number(conn.lastProvisioningAttemptAtMs || 0);
    const now = args.nowMs ?? Date.now();
    if (last > 0 && now - last < PROVISIONING_RETRY_MIN_INTERVAL_MS) {
      // Sinkron tertunda baru saja gagal: tunggu jeda sebelum coba
      // lagi otomatis (status tertunda tetap ditampilkan jujur).
      return 'retry-later';
    }
  }
  return 'provision';
}
