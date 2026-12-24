// Provisioning MiraHub otomatis untuk toko Chika POS retail.
//
// Pemicu (semuanya best-effort, tidak pernah menggagalkan aksi utama):
// 1. Toko baru dibuat (POST /api/register, trial 14 hari kuota Growth).
// 2. Admin toko pertama membuka Pengaturan -> Koneksi MiraHub
//    (GET /api/hub/connection) bila belum terhubung.
// 3. Sinkron kuota: paket berubah (checkout QRIS lunas / bayar saldo
//    token), dan lazy check saat koneksi dibuka (menangkap
//    trial/paket habis -> kuota 0/0).
// 4. Tombol eksplisit admin toko (pindah dari manual / sinkron ulang).
//
// Keamanan rotasi: setiap panggilan provisioning yang sah merotasi
// kredensial di MiraHub. Karena itu panggilan hanya dilakukan bila
// keputusan provisioning-core bilang perlu, respons sukses selalu
// ditimpa utuh terenkripsi (satu dokumen, transaksi), kegagalan
// respons tidak menyentuh simpanan lama, dan panggilan bersamaan
// untuk toko yang sama diserialkan (lock per toko dalam proses).
// Koneksi manual existing tidak pernah ditimpa diam-diam.
//
// Env server (diisi pemilik platform di Vercel, jangan lewat chat):
// - CHIKA_PROVISIONING_SECRET: secret bersama provisioning (nilai
//   sama dengan MIRAHUB_PROVISIONING_SECRET di server MiraHub).
// - MIRAHUB_BASE_URL: base URL MiraHub (default hub.era5758.biz.id).
// Tanpa secret, provisioning otomatis nonaktif dan cara manual tetap
// jalan dengan pesan jujur; registrasi toko tidak pernah gagal
// karena provisioning.

import type { Firestore } from 'firebase-admin/firestore';
import {
  PROVISIONING_FAILED_MESSAGE, PROVISIONING_SYNC_PENDING_MESSAGE,
  PROVISIONING_UNAVAILABLE_MESSAGE, buildProvisioningPayload,
  parseProvisioningResponse, provisioningDecision, provisioningTarget,
  targetMatchesConnection,
  type ProvisioningConnectionLike, type ProvisioningTenantLike,
} from '../provisioning-core.ts';
import { publicHubConnection } from '../hub-core.ts';

export const DEFAULT_MIRAHUB_BASE_URL = 'https://hub.era5758.biz.id';

export function mirahubBaseUrl(): string {
  const raw = (process.env.MIRAHUB_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return DEFAULT_MIRAHUB_BASE_URL;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:'
      || (url.protocol === 'http:'
        && (url.hostname === 'localhost' || url.hostname === '127.0.0.1'))) {
      return raw;
    }
  } catch { /* jatuh ke default */ }
  return DEFAULT_MIRAHUB_BASE_URL;
}

export function provisioningConfigured(): boolean {
  return Boolean((process.env.CHIKA_PROVISIONING_SECRET || '').trim());
}

export interface ProvisioningConnectionRecord
  extends ProvisioningConnectionLike {
  storeId?: string;
  apiKeyLast4?: string;
  connectedAtMs?: number;
  lastWebhookAtMs?: number;
  lastProvisionedAtMs?: number;
  provisioningSyncError?: string;
}

export interface ProvisioningDeps {
  fetchFn: typeof fetch;
  secret: string;
  baseUrl: string;
  loadConnection: (storeId: string) =>
    Promise<ProvisioningConnectionRecord | null>;
  saveProvisioned: (
    tenant: ProvisioningTenantLike,
    credentials: { apiKey: string; webhookSecret: string },
    meta: {
      plan: string; quotaWhatsapp: number; quotaAi: number;
      hubTenantId: string; hubAppId: string; ownerEmail: string;
      syncPending: boolean; syncError: string;
    },
  ) => Promise<ProvisioningConnectionRecord>;
  markSyncPending: (
    storeId: string, pending: boolean, safeError: string,
  ) => Promise<void>;
  now: () => number;
}

async function defaultDeps(db?: Firestore): Promise<ProvisioningDeps> {
  // Impor dinamis: modul ini juga diimpor jalur registrasi/langganan
  // dan dites dengan dependensi mock tanpa Firestore.
  const store = await import('./hub-connection');
  return {
    fetchFn: fetch,
    secret: (process.env.CHIKA_PROVISIONING_SECRET || '').trim(),
    baseUrl: mirahubBaseUrl(),
    loadConnection: (storeId) => store.getHubConnection(storeId, db),
    saveProvisioned: (tenant, credentials, meta) =>
      store.saveProvisionedHubConnection(
        tenant.storeId, credentials.apiKey, credentials.webhookSecret,
        meta, db,
      ),
    markSyncPending: (storeId, pending, safeError) =>
      store.markProvisioningSyncPending(storeId, pending, safeError, db),
    now: () => Date.now(),
  };
}

export type ProvisioningStatus =
  | 'provisioned'   // baru saja provisioning/sinkron sukses tersimpan
  | 'already'       // sudah tersinkron, tidak ada panggilan/rotasi
  | 'manual'        // koneksi manual existing dibiarkan
  | 'unavailable'   // env kosong / MiraHub provisioning nonaktif
  | 'failed'        // panggilan gagal; koneksi lama tetap dipakai
  | 'skipped';      // ownerEmail tidak valid

export interface ProvisioningResult {
  status: ProvisioningStatus;
  connection: ProvisioningConnectionRecord | null;
  /** Pesan jujur aman untuk tenant ('' bila tidak perlu ditampilkan). */
  message: string;
  syncPending: boolean;
}

// Serialisasi per toko dalam satu proses: dua pemicu bersamaan
// (mis. registrasi + membuka Pengaturan) tidak boleh sama-sama
// merotasi lalu menyimpan kredensial yang sudah mati.
const storeLocks = new Map<string, Promise<unknown>>();
function withStoreLock<T>(storeId: string, fn: () => Promise<T>): Promise<T> {
  const previous = storeLocks.get(storeId) || Promise.resolve();
  const run = previous.catch(() => undefined).then(fn);
  storeLocks.set(storeId, run.catch(() => undefined));
  return run;
}

export interface EnsureProvisioningOptions {
  /** true = tombol eksplisit admin toko (boleh menimpa manual,
   * melewati jeda retry, dan memaksa rotasi/sinkron ulang). */
  explicit?: boolean;
  /** Koneksi yang sudah dibaca pemanggil (hindari baca ulang). */
  knownConnection?: ProvisioningConnectionRecord | null;
  db?: Firestore;
  deps?: ProvisioningDeps;
}

/**
 * Pastikan toko terhubung MiraHub otomatis + kuota tersinkron
 * mengikuti paket. Tidak pernah melempar: semua kegagalan menjadi
 * status + pesan jujur, koneksi lama tidak diubah.
 */
export async function ensureHubProvisioning(
  tenant: ProvisioningTenantLike,
  options: EnsureProvisioningOptions = {},
): Promise<ProvisioningResult> {
  const deps = options.deps || await defaultDeps(options.db).catch(() => null);
  if (!deps) {
    return {
      status: 'failed', connection: options.knownConnection ?? null,
      message: PROVISIONING_FAILED_MESSAGE, syncPending: false,
    };
  }
  return withStoreLock(tenant.storeId, async () => {
    const now = deps.now();
    const target = provisioningTarget(tenant, now);
    // Baca ulang di dalam lock: pemicu bersamaan yang antre tidak
    // boleh memakai potret lama lalu merotasi kredensial sia-sia.
    let connection = await deps.loadConnection(tenant.storeId)
      .catch(() => options.knownConnection ?? null);
    const decision = provisioningDecision({
      tenant, target, connection,
      explicit: Boolean(options.explicit), nowMs: now,
    });

    if (decision === 'no-owner-email') {
      return {
        status: 'skipped' as const, connection,
        message: connection ? '' : PROVISIONING_UNAVAILABLE_MESSAGE,
        syncPending: false,
      };
    }
    if (decision === 'manual') {
      return { status: 'manual' as const, connection, message: '', syncPending: false };
    }
    if (decision === 'already') {
      // Paket kembali ke keadaan tersimpan sesudah sinkron tertunda:
      // bersihkan tanda tertunda tanpa merotasi kredensial.
      if (connection?.provisioningSyncPending
        && targetMatchesConnection(target, connection)) {
        await deps.markSyncPending(tenant.storeId, false, '')
          .catch(() => undefined);
        connection = {
          ...connection, provisioningSyncPending: false,
          provisioningSyncError: '',
        };
      }
      return { status: 'already' as const, connection, message: '', syncPending: false };
    }
    if (decision === 'retry-later') {
      return {
        status: 'failed' as const, connection,
        message: PROVISIONING_SYNC_PENDING_MESSAGE, syncPending: true,
      };
    }

    // decision === 'provision'
    if (!deps.secret) {
      if (connection?.source === 'provisioning') {
        await deps.markSyncPending(
          tenant.storeId, true, PROVISIONING_SYNC_PENDING_MESSAGE,
        ).catch(() => undefined);
        return {
          status: 'unavailable' as const,
          connection: { ...connection, provisioningSyncPending: true },
          message: PROVISIONING_SYNC_PENDING_MESSAGE, syncPending: true,
        };
      }
      return {
        status: 'unavailable' as const, connection,
        message: PROVISIONING_UNAVAILABLE_MESSAGE, syncPending: false,
      };
    }

    let status = 0;
    let json: Record<string, unknown> = {};
    try {
      const res = await deps.fetchFn(
        `${deps.baseUrl.replace(/\/+$/, '')}/api/provisioning/tenants`,
        {
          method: 'POST',
          signal: AbortSignal.timeout(10_000),
          headers: {
            'Content-Type': 'application/json',
            'X-MiraHub-Provisioning-Secret': deps.secret,
          },
          body: JSON.stringify(buildProvisioningPayload(tenant, target)),
        },
      );
      status = res.status;
      json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    } catch {
      status = 0;
    }

    const parsed = status === 0
      ? {
        ok: false as const, code: 'rejected' as const,
        message: PROVISIONING_FAILED_MESSAGE,
      }
      : parseProvisioningResponse(status, json);

    if (!parsed.ok) {
      // Respons gagal: simpanan lama TIDAK disentuh. Untuk koneksi
      // provisioning tandai sinkron tertunda agar tampil jujur dan
      // dicoba lagi sesudah jeda / tombol eksplisit.
      if (connection?.source === 'provisioning') {
        await deps.markSyncPending(
          tenant.storeId, true, PROVISIONING_SYNC_PENDING_MESSAGE,
        ).catch(() => undefined);
        return {
          status: parsed.code === 'disabled'
            ? 'unavailable' as const : 'failed' as const,
          connection: {
            ...connection, provisioningSyncPending: true,
            provisioningSyncError: PROVISIONING_SYNC_PENDING_MESSAGE,
            lastProvisioningAttemptAtMs: now,
          },
          message: PROVISIONING_SYNC_PENDING_MESSAGE, syncPending: true,
        };
      }
      return {
        status: parsed.code === 'disabled'
          ? 'unavailable' as const : 'failed' as const,
        connection, message: parsed.message, syncPending: false,
      };
    }

    // Sukses = kredensial sudah terotasi di MiraHub. Simpan utuh
    // sekarang; bila simpan gagal, tandai tertunda dan minta coba
    // lagi (percobaan berikutnya merotasi + menyimpan yang baru).
    const quotaMismatch = parsed.quota !== null
      && (parsed.quota.whatsapp !== target.quota.whatsapp
        || parsed.quota.ai !== target.quota.ai
        || (parsed.plan !== '' && parsed.plan !== target.plan));
    try {
      const saved = await deps.saveProvisioned(
        tenant, parsed.credentials,
        {
          plan: target.plan,
          quotaWhatsapp: target.quota.whatsapp,
          quotaAi: target.quota.ai,
          hubTenantId: parsed.hubTenantId,
          hubAppId: parsed.hubAppId,
          ownerEmail: tenant.ownerEmail,
          syncPending: quotaMismatch,
          syncError: quotaMismatch ? PROVISIONING_SYNC_PENDING_MESSAGE : '',
        },
      );
      return {
        status: 'provisioned' as const, connection: saved,
        message: quotaMismatch ? PROVISIONING_SYNC_PENDING_MESSAGE : '',
        syncPending: quotaMismatch,
      };
    } catch {
      await deps.markSyncPending(
        tenant.storeId, true, PROVISIONING_SYNC_PENDING_MESSAGE,
      ).catch(() => undefined);
      return {
        status: 'failed' as const,
        connection: connection
          ? { ...connection, provisioningSyncPending: true }
          : connection,
        message: 'Koneksi otomatis dibuat tetapi gagal disimpan. '
          + 'Tekan Hubungkan otomatis / Sinkronkan sekarang untuk '
          + 'mencoba lagi, atau pakai cara manual.',
        syncPending: true,
      };
    }
  });
}

/**
 * Baca toko + email admin pemilik untuk provisioning. Email diambil
 * dari dokumen users admin pertama toko (atau field email toko bila
 * ada); toko tidak ditemukan -> null. Tidak pernah melempar.
 */
export async function loadProvisioningTenant(
  db: Firestore, storeId: string,
): Promise<ProvisioningTenantLike | null> {
  try {
    const snap = await db.collection('stores').doc(storeId).get();
    if (!snap.exists) return null;
    const store = snap.data() ?? {};
    if (store.storeType && store.storeType !== 'retail') return null;
    let ownerEmail = String(store.ownerEmail || store.email || '').trim();
    if (!ownerEmail && Array.isArray(store.adminUids) && store.adminUids[0]) {
      const userSnap = await db.collection('users').doc(String(store.adminUids[0])).get();
      ownerEmail = String(userSnap.data()?.email || '').trim();
    }
    return {
      storeId,
      storeName: String(store.name || 'Toko saya'),
      ownerEmail,
      subscriptionPlan: store.subscriptionPlan,
      subscriptionBilling: store.subscriptionBilling,
      subscriptionExpiry: store.subscriptionExpiry,
    };
  } catch {
    return null;
  }
}

/** Sinkron provisioning best-effort sesudah paket toko berubah.
 * Tidak pernah melempar dan tidak menggagalkan aksi utama. */
export async function syncHubProvisioningForStore(
  db: Firestore, storeId: string,
): Promise<ProvisioningResult | null> {
  const tenant = await loadProvisioningTenant(db, storeId);
  if (!tenant) return null;
  return ensureHubProvisioning(tenant, { db }).catch(() => null);
}

/** Bentuk koneksi untuk klien: status aman publicHubConnection +
 * info provisioning (ketersediaan, pesan jujur, email owner untuk
 * login dashboard MiraHub, tautan dashboard). Tanpa secret apa pun. */
export function publicProvisioningConnection(
  conn: ProvisioningConnectionRecord | null,
  extra: { ownerEmail: string; provisioningMessage?: string },
) {
  return {
    ...publicHubConnection(conn),
    provisioningAvailable: provisioningConfigured(),
    provisioningMessage: extra.provisioningMessage || '',
    ownerEmail: extra.ownerEmail,
    hubDashboardUrl: mirahubBaseUrl(),
  };
}
