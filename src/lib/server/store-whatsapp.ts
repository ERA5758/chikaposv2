// Kirim notifikasi WhatsApp dari nomor toko sendiri lewat MiraHub
// (server saja, 26 Des 2026). Dipakai notifikasi pesanan siap,
// top-up, dan ringkasan harian — pola yang sama dengan Follow Up
// Cerdas (src/app/api/order-follow-up/whatsapp/route.ts):
//
// - API key diambil dari koneksi MiraHub toko itu sendiri
//   (hubConnections/<storeId> terenkripsi, hanya server), jadi
//   pengirimnya nomor WhatsApp toko yang terhubung/pairing di
//   MiraHub dan kuota yang terhitung kuota WhatsApp toko sekali.
//   Isolasi antar-toko mutlak: kredensial toko lain tidak pernah
//   dibaca untuk toko ini.
// - Belum terhubung (tidak ada koneksi/kredensial): MiraHub TIDAK
//   dipanggil, tidak ada kuota terpotong, tidak ada kiriman
//   cadangan dari nomor pusat/gateway. Hasilnya status
//   'not_connected' + catatan gagal di storeWhatsappSends agar
//   terlihat owner/admin; peristiwa asalnya tetap terlihat di
//   dashboard/push seperti sebelumnya.
// - Idempoten per peristiwa: catatan server-only
//   storeWhatsappSends (default-deny di firestore.rules) diklaim
//   dalam transaksi Firestore dan kunci yang sama diteruskan ke
//   MiraHub, jadi retry tidak mengirim/memotong dua kali.

import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { getHubConnection, hubCredentials } from './hub-connection.ts';
import {
  MIRAHUB_SEND_WHATSAPP_URL,
  mapStoreWhatsappStatus,
  normalizeWhatsappPhone,
  storeWhatsappIdempotencyKey,
  storeWhatsappStatusMessage,
  type StoreWhatsappKind,
  type StoreWhatsappStatus,
} from '../store-whatsapp-core.ts';

export const STORE_WHATSAPP_SENDS_COLLECTION = 'storeWhatsappSends';
const STALE_SENDING_MS = 5 * 60_000;

export interface StoreWhatsappResult {
  status: StoreWhatsappStatus;
  /** true hanya bila pesan benar-benar terkirim (atau sudah pernah). */
  sent: boolean;
  message: string;
  idempotencyKey: string;
}

export interface StoreWhatsappDeps {
  /** Override untuk tes: ambil API key koneksi toko (null = belum terhubung). */
  resolveApiKey?: (storeId: string) => Promise<string | null>;
  /** Override untuk tes: pengganti fetch global. */
  fetchFn?: typeof fetch;
  nowMs?: () => number;
}

function result(
  status: StoreWhatsappStatus,
  idempotencyKey: string,
): StoreWhatsappResult {
  return {
    status,
    sent: status === 'sent' || status === 'already_sent',
    message: storeWhatsappStatusMessage(status),
    idempotencyKey,
  };
}

async function defaultResolveApiKey(
  db: Firestore,
  storeId: string,
): Promise<string | null> {
  const conn = await getHubConnection(storeId, db);
  // getHubConnection menolak dokumen yang storeId-nya tidak cocok,
  // jadi kredensial toko lain tidak bisa terpakai di sini.
  return hubCredentials(conn)?.apiKey ?? null;
}

export async function sendStoreWhatsapp(
  db: Firestore,
  input: {
    storeId: string;
    /** Nomor penerima mentah; dinormalisasi 628xx di sini. */
    to: unknown;
    message: string;
    kind: StoreWhatsappKind;
    /** Id peristiwa unik di toko ini (order/request/tanggal+admin). */
    eventId: string;
  },
  deps: StoreWhatsappDeps = {},
): Promise<StoreWhatsappResult> {
  const idempotencyKey = storeWhatsappIdempotencyKey({
    storeId: input.storeId,
    kind: input.kind,
    eventId: input.eventId,
  });
  const now = deps.nowMs ?? Date.now;
  const sendRef = db
    .collection(STORE_WHATSAPP_SENDS_COLLECTION)
    .doc(createHash('sha256').update(idempotencyKey).digest('hex'));

  const recordFailure = async (status: StoreWhatsappStatus) => {
    // Catatan gagal-jelas untuk owner/admin (server-only). Kegagalan
    // mencatat tidak boleh mengubah hasil kirim, dan catatan yang
    // sudah 'sent' tidak pernah diturunkan jadi gagal oleh retry.
    await db
      .runTransaction(async (tx) => {
        const snap = await tx.get(sendRef);
        if (snap.exists && snap.data()?.state === 'sent') return;
        tx.set(
          sendRef,
          {
            storeId: input.storeId,
            kind: input.kind,
            eventId: input.eventId,
            state: 'failed',
            lastStatus: status,
            updatedAtMs: now(),
          },
          { merge: true },
        );
      })
      .catch(() => undefined);
  };

  // Sudah pernah terkirim: jawab idempoten tanpa memanggil
  // MiraHub/memotong kuota lagi, apa pun keadaan koneksi sekarang.
  const existing = await sendRef.get().catch(() => null);
  if (existing?.exists && existing.data()?.state === 'sent') {
    return result('already_sent', idempotencyKey);
  }

  const phone = normalizeWhatsappPhone(input.to);
  if (!phone) {
    const status = String(input.to ?? '').trim() ? 'invalid_number' : 'no_phone';
    await recordFailure(status);
    return result(status, idempotencyKey);
  }
  if (!input.message.trim()) {
    await recordFailure('error');
    return result('error', idempotencyKey);
  }

  let apiKey: string | null = null;
  try {
    apiKey = deps.resolveApiKey
      ? await deps.resolveApiKey(input.storeId)
      : await defaultResolveApiKey(db, input.storeId);
  } catch (error) {
    console.error('Gagal membaca koneksi MiraHub toko untuk notifikasi WhatsApp:', error);
    await recordFailure('error');
    return result('error', idempotencyKey);
  }
  if (!apiKey) {
    // Belum terhubung: jangan panggil MiraHub, jangan potong kuota,
    // jangan kirim dari nomor pusat.
    await recordFailure('not_connected');
    return result('not_connected', idempotencyKey);
  }

  // Klaim idempoten sebelum memanggil MiraHub.
  const claim = await db.runTransaction(async (tx) => {
    const snap = await tx.get(sendRef);
    const at = now();
    if (snap.exists) {
      const data = snap.data() as Record<string, unknown>;
      if (data.state === 'sent') return 'already_sent' as const;
      if (
        data.state === 'sending' &&
        at - Number(data.updatedAtMs || 0) < STALE_SENDING_MS
      ) {
        return 'in_progress' as const;
      }
    }
    tx.set(
      sendRef,
      {
        storeId: input.storeId,
        kind: input.kind,
        eventId: input.eventId,
        state: 'sending',
        attempts: (snap.exists ? Number(snap.data()?.attempts || 0) : 0) + 1,
        // Hanya 4 digit terakhir penerima; nomor penuh tidak disimpan.
        recipientLast4: phone.slice(-4),
        updatedAtMs: at,
        createdAtMs: snap.exists ? Number(snap.data()?.createdAtMs || at) : at,
      },
      { merge: true },
    );
    return 'proceed' as const;
  });
  if (claim !== 'proceed') return result(claim, idempotencyKey);

  let status: StoreWhatsappStatus = 'error';
  let duplicate = false;
  try {
    const fetchFn = deps.fetchFn ?? fetch;
    const response = await fetchFn(MIRAHUB_SEND_WHATSAPP_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        to: phone,
        message: input.message,
        idempotencyKey,
        kind: input.kind,
      }),
    });
    const body = (await response.json().catch(() => null)) as
      | Record<string, unknown>
      | null;
    status = mapStoreWhatsappStatus(body?.status);
    duplicate = body?.duplicate === true;
    if (status === 'sent' && body?.ok !== true) status = 'error';
  } catch (error) {
    console.error('Gagal menghubungi MiraHub untuk notifikasi WhatsApp toko:', error);
    status = 'error';
  }

  await sendRef
    .set(
      {
        state: status === 'sent' ? 'sent' : 'failed',
        lastStatus: status,
        updatedAtMs: now(),
        ...(status === 'sent' ? { sentAtMs: now() } : {}),
      },
      { merge: true },
    )
    .catch(() => undefined);

  return result(
    duplicate && status === 'sent' ? 'already_sent' : status,
    idempotencyKey,
  );
}
