// Penyimpanan koneksi MiraHub toko retail (server saja).
//
// API key + webhook secret toko disimpan TERENKRIPSI AES-256-GCM
// (kunci HKDF dari FIREBASE_PRIVATE_KEY — lihat hub-core.ts) di
// koleksi hubConnections, satu dokumen per toko. Koleksi ini
// server-only di firestore.rules; dokumen tidak pernah dikembalikan
// utuh ke klien, route hanya mengembalikan publicHubConnection().

import type { Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from './firebase-admin.ts';
import {
  decryptSecret, encryptSecret, secretFingerprint,
} from '../hub-core.ts';

export const HUB_CONNECTIONS_COLLECTION = 'hubConnections';

export interface HubConnection {
  storeId: string;
  apiKeyEnc: string;
  webhookSecretEnc: string;
  apiKeyLast4: string;
  webhookSecretFingerprint?: string;
  /** Sumber koneksi: 'provisioning' (otomatis mengikuti paket) atau
   * 'manual' (ditempel admin toko; data lama tanpa field = manual
   * dan tidak pernah ditimpa provisioning diam-diam). */
  source?: 'provisioning' | 'manual';
  provisionedPlan?: string;
  provisionedQuotaWhatsapp?: number;
  provisionedQuotaAi?: number;
  /** Id tenant/aplikasi di MiraHub hasil provisioning (bukan secret). */
  provisionedHubTenantId?: string;
  provisionedHubAppId?: string;
  provisionedOwnerEmail?: string;
  /** Sinkron kuota terakhir gagal/tertunda; koneksi lama tetap dipakai. */
  provisioningSyncPending?: boolean;
  provisioningSyncError?: string;
  lastProvisionedAtMs?: number;
  lastProvisioningAttemptAtMs?: number;
  connectedAtMs: number;
  updatedAtMs: number;
  lastWebhookAtMs: number;
}

function hubKeyMaterial(): string {
  const material = process.env.FIREBASE_PRIVATE_KEY || '';
  if (!material) throw new Error('FIREBASE_NOT_CONFIGURED');
  return material;
}

function dbOr(db?: Firestore): Firestore {
  return db ?? getFirebaseAdmin().db;
}

export async function getHubConnection(
  storeId: string, db?: Firestore,
): Promise<HubConnection | null> {
  const snap = await dbOr(db).collection(HUB_CONNECTIONS_COLLECTION).doc(storeId).get();
  if (!snap.exists) return null;
  const data = snap.data() as HubConnection;
  if (data.storeId && data.storeId !== storeId) return null;
  return data;
}

/** Simpan manual (fallback): admin toko menempel API key + webhook
 * secret dari dashboard MiraHub. Metadata provisioning dibersihkan
 * agar sinkron otomatis tidak menimpa koneksi ini diam-diam. */
export async function saveHubConnection(
  storeId: string, apiKey: string, webhookSecret: string, db?: Firestore,
): Promise<HubConnection> {
  const material = hubKeyMaterial();
  const existing = await getHubConnection(storeId, db);
  const now = Date.now();
  const doc: HubConnection = {
    storeId,
    apiKeyEnc: encryptSecret(apiKey, material),
    webhookSecretEnc: encryptSecret(webhookSecret, material),
    apiKeyLast4: apiKey.slice(-4),
    webhookSecretFingerprint: secretFingerprint(webhookSecret),
    source: 'manual',
    provisionedPlan: '',
    provisionedQuotaWhatsapp: 0,
    provisionedQuotaAi: 0,
    provisionedHubTenantId: '',
    provisionedHubAppId: '',
    provisionedOwnerEmail: '',
    provisioningSyncPending: false,
    provisioningSyncError: '',
    lastProvisionedAtMs: 0,
    lastProvisioningAttemptAtMs: existing?.lastProvisioningAttemptAtMs || 0,
    connectedAtMs: existing?.connectedAtMs || now,
    updatedAtMs: now,
    lastWebhookAtMs: existing?.lastWebhookAtMs || 0,
  };
  await dbOr(db).collection(HUB_CONNECTIONS_COLLECTION).doc(storeId).set(doc);
  return doc;
}

export interface ProvisionedHubMeta {
  plan: string;
  quotaWhatsapp: number;
  quotaAi: number;
  hubTenantId: string;
  hubAppId: string;
  ownerEmail: string;
  syncPending?: boolean;
  syncError?: string;
}

/**
 * Simpan kredensial hasil provisioning: SATU dokumen ditimpa utuh
 * dalam transaksi (atomik) — tidak ada keadaan setengah tersimpan
 * (apiKey baru + webhook secret lama). Setiap respons provisioning
 * sukses merotasi kredensial di MiraHub, jadi fungsi ini wajib
 * dipanggil untuk setiap respons sukses sebelum koneksi dipakai.
 */
export async function saveProvisionedHubConnection(
  storeId: string, apiKey: string, webhookSecret: string,
  meta: ProvisionedHubMeta, db?: Firestore,
): Promise<HubConnection> {
  const material = hubKeyMaterial();
  const firestore = dbOr(db);
  const ref = firestore.collection(HUB_CONNECTIONS_COLLECTION).doc(storeId);
  const now = Date.now();
  return firestore.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const existing = snap.exists ? snap.data() as HubConnection : null;
    const next: HubConnection = {
      storeId,
      apiKeyEnc: encryptSecret(apiKey, material),
      webhookSecretEnc: encryptSecret(webhookSecret, material),
      apiKeyLast4: apiKey.slice(-4),
      webhookSecretFingerprint: secretFingerprint(webhookSecret),
      source: 'provisioning',
      provisionedPlan: meta.plan,
      provisionedQuotaWhatsapp: meta.quotaWhatsapp,
      provisionedQuotaAi: meta.quotaAi,
      provisionedHubTenantId: meta.hubTenantId,
      provisionedHubAppId: meta.hubAppId,
      provisionedOwnerEmail: meta.ownerEmail,
      provisioningSyncPending: Boolean(meta.syncPending),
      provisioningSyncError: meta.syncError || '',
      lastProvisionedAtMs: now,
      lastProvisioningAttemptAtMs: now,
      connectedAtMs: existing?.connectedAtMs || now,
      updatedAtMs: now,
      lastWebhookAtMs: existing?.lastWebhookAtMs || 0,
    };
    tx.set(ref, next);
    return next;
  });
}

/** Tandai/batalkan status sinkron provisioning tertunda tanpa
 * menyentuh kredensial tersimpan (koneksi lama tetap dipakai).
 * Hanya untuk koneksi sumber provisioning. */
export async function markProvisioningSyncPending(
  storeId: string, pending: boolean, safeError: string, db?: Firestore,
): Promise<void> {
  const existing = await getHubConnection(storeId, db);
  if (!existing || existing.source !== 'provisioning') return;
  const now = Date.now();
  await dbOr(db).collection(HUB_CONNECTIONS_COLLECTION).doc(storeId).set({
    provisioningSyncPending: pending,
    provisioningSyncError: pending ? safeError.slice(0, 300) : '',
    lastProvisioningAttemptAtMs: now,
    updatedAtMs: now,
  }, { merge: true });
}

export async function deleteHubConnection(
  storeId: string, db?: Firestore,
): Promise<boolean> {
  const existing = await getHubConnection(storeId, db);
  if (!existing) return false;
  await dbOr(db).collection(HUB_CONNECTIONS_COLLECTION).doc(storeId).delete();
  return true;
}

export async function markHubWebhook(storeId: string, db?: Firestore) {
  await dbOr(db).collection(HUB_CONNECTIONS_COLLECTION).doc(storeId)
    .set({ lastWebhookAtMs: Date.now(), updatedAtMs: Date.now() }, { merge: true });
}

/** Dekripsi kredensial toko; null bila belum terhubung/gagal dekripsi
 * (mis. FIREBASE_PRIVATE_KEY dirotasi — hubungkan ulang). */
export function hubCredentials(conn: HubConnection | null):
  { apiKey: string; webhookSecret: string } | null {
  if (!conn) return null;
  const material = hubKeyMaterial();
  const apiKey = decryptSecret(conn.apiKeyEnc, material);
  const webhookSecret = decryptSecret(conn.webhookSecretEnc, material);
  if (!apiKey || !webhookSecret) return null;
  return { apiKey, webhookSecret };
}
