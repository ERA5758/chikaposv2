import { createHash } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import type { Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { requireAuth } from '@/lib/server/auth';
import { getHubConnection, hubCredentials } from '@/lib/server/hub-connection';
import { loadFollowUpActorContext } from '@/lib/server/follow-up-context';
import { getFollowUpConsent } from '@/lib/server/follow-up-billing';
import {
  checkFollowUpRateLimit,
  recordFollowUpUsage,
} from '@/lib/server/follow-up-usage';
import {
  MIRAHUB_SEND_WHATSAPP_URL,
  MIRAHUB_URL,
  followUpIdempotencyKey,
  followUpStatusMessage,
  mapMiraHubSendStatus,
  normalizeWhatsappPhone,
  type FollowUpSendStatus,
} from '@/lib/order-follow-up-core';

// Follow Up Pesanan Cerdas Retail — kirim WhatsApp (26 Des 2026).
//
// Pengirim = nomor WhatsApp toko itu sendiri yang terhubung di
// MiraHub: server memanggil API MiraHub memakai API key koneksi
// aplikasi toko (hubConnections terenkripsi, hanya server, tidak
// pernah ke browser). BUKAN nomor pusat platform dan bukan
// device gateway bersama. Nomor pelanggan diambil server dari
// dokumen pelanggan toko, tidak dipercaya dari klien. Kuota
// WhatsApp terhitung kuota WhatsApp MiraHub; di sini tidak
// dipotong token lokal agar tidak dobel.
//
// Belum terhubung/pairing -> status jelas "WhatsApp belum
// terhubung ke MiraHub" + tautan dashboard; tidak ada pengiriman
// cadangan dari nomor mana pun. Operator tetap bisa wa.me manual
// dari perangkatnya (tombol berlabel manual di dialog).
//
// Idempoten per toko+transaksi+jenis: catatan server-only
// orderFollowUpSends diklaim dalam transaksi Firestore dan kunci
// yang sama diteruskan ke MiraHub.

const SENDS_COLLECTION = 'orderFollowUpSends';
const STALE_SENDING_MS = 5 * 60_000;

type StoreData = Record<string, unknown>;

function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status });
}

function statusBody(status: FollowUpSendStatus, extra: Record<string, unknown> = {}) {
  return {
    ok: status === 'sent' || status === 'already_sent',
    status,
    message: followUpStatusMessage(status),
    miraHubUrl: MIRAHUB_URL,
    ...extra,
  };
}

async function customerPhoneFor(
  db: Firestore,
  storeId: string,
  transaction: StoreData,
): Promise<string> {
  const direct = normalizeWhatsappPhone(transaction.customerPhone);
  if (direct) return direct;
  const customerId = typeof transaction.customerId === 'string' ? transaction.customerId : '';
  if (!customerId || customerId === 'N/A') return '';
  const snap = await db
    .collection('stores')
    .doc(storeId)
    .collection('customers')
    .doc(customerId)
    .get();
  if (!snap.exists) return '';
  return normalizeWhatsappPhone((snap.data() as StoreData).phone);
}

function sendDocId(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex');
}

// Status koneksi/pengiriman untuk dialog, tanpa mengirim apa pun.
export async function GET(request: NextRequest) {
  const authResult = await requireAuth(request);
  if (!authResult.ok) return authResult.response;
  const storeId = request.nextUrl.searchParams.get('storeId') || '';
  const transactionId = request.nextUrl.searchParams.get('transactionId') || '';
  if (!storeId || !transactionId) {
    return json({ error: 'storeId dan transactionId wajib diisi.' }, 400);
  }
  try {
    const { db } = getFirebaseAdmin();
    const loaded = await loadFollowUpActorContext(db, authResult.uid, storeId, transactionId);
    if (!loaded.ok) return json({ error: loaded.error }, loaded.status);
    const { store, transaction } = loaded.ctx;
    const idempotencyKey = followUpIdempotencyKey({ storeId, transactionId });
    const [conn, sendSnap, customerPhone, consent] = await Promise.all([
      getHubConnection(storeId, db),
      db.collection(SENDS_COLLECTION).doc(sendDocId(idempotencyKey)).get(),
      customerPhoneFor(db, storeId, transaction),
      getFollowUpConsent(db, storeId),
    ]);
    const connected = Boolean(conn && hubCredentials(conn));
    const alreadySent = sendSnap.exists && sendSnap.data()?.state === 'sent';
    return json({
      ok: true,
      connected,
      alreadySent,
      hasCustomerPhone: Boolean(customerPhone),
      consentEnabled: consent.enabled,
      needsReconsent: consent.needsReconsent,
      storeName: String(store.name || 'Toko'),
      miraHubUrl: MIRAHUB_URL,
      message: alreadySent
        ? followUpStatusMessage('already_sent')
        : !customerPhone
          ? followUpStatusMessage('no_phone')
          : !connected
            ? followUpStatusMessage('not_connected')
            : 'WhatsApp akan dikirim dari nomor WhatsApp toko yang terhubung di MiraHub.',
    });
  } catch (error) {
    console.error('Gagal membaca status follow up WhatsApp:', error);
    return json({ error: 'Gagal membaca status follow up WhatsApp.' }, 500);
  }
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth(request);
  if (!authResult.ok) return authResult.response;
  const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const storeId = typeof payload?.storeId === 'string' ? payload.storeId.trim() : '';
  const transactionId =
    typeof payload?.transactionId === 'string' ? payload.transactionId.trim() : '';
  const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
  if (!storeId || !transactionId || !message || message.length > 4096) {
    return json({ error: 'Data follow up tidak lengkap.' }, 400);
  }
  const rate = checkFollowUpRateLimit('whatsapp', authResult.uid);
  if (!rate.allowed) {
    return json(
      { error: `Terlalu banyak permintaan kirim WhatsApp. Coba lagi dalam ${rate.retryAfterSeconds} detik.` },
      429,
    );
  }

  try {
    const { db } = getFirebaseAdmin();
    const loaded = await loadFollowUpActorContext(db, authResult.uid, storeId, transactionId);
    if (!loaded.ok) return json({ error: loaded.error }, loaded.status);
    const { transaction } = loaded.ctx;

    const customerPhone = await customerPhoneFor(db, storeId, transaction);
    if (!customerPhone) {
      return json(statusBody('no_phone'), 422);
    }

    const conn = await getHubConnection(storeId, db);
    const creds = hubCredentials(conn);
    if (!creds) {
      // Belum terhubung: jangan kirim dari nomor pusat/gateway.
      return json(statusBody('not_connected'), 409);
    }

    const idempotencyKey = followUpIdempotencyKey({ storeId, transactionId });
    const sendRef = db.collection(SENDS_COLLECTION).doc(sendDocId(idempotencyKey));

    const claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(sendRef);
      const now = Date.now();
      if (snap.exists) {
        const data = snap.data() as StoreData;
        if (data.state === 'sent') return 'already_sent' as const;
        if (
          data.state === 'sending' &&
          now - Number(data.updatedAtMs || 0) < STALE_SENDING_MS
        ) {
          return 'in_progress' as const;
        }
      }
      tx.set(
        sendRef,
        {
          storeId,
          transactionId,
          kind: 'order_follow_up',
          state: 'sending',
          attempts: (snap.exists ? Number(snap.data()?.attempts || 0) : 0) + 1,
          updatedAtMs: now,
          createdAtMs: snap.exists ? Number(snap.data()?.createdAtMs || now) : now,
        },
        { merge: true },
      );
      return 'proceed' as const;
    });
    if (claim === 'already_sent') {
      return json(statusBody('already_sent'));
    }
    if (claim === 'in_progress') {
      return json(
        { ...statusBody('error'), message: 'Follow up sedang dikirim, tunggu sebentar.' },
        409,
      );
    }

    let hubStatus: FollowUpSendStatus = 'error';
    let duplicate = false;
    try {
      const response = await fetch(MIRAHUB_SEND_WHATSAPP_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${creds.apiKey}`,
        },
        body: JSON.stringify({
          to: customerPhone,
          message,
          idempotencyKey,
          kind: 'order_follow_up',
        }),
      });
      const body = (await response.json().catch(() => null)) as Record<string, unknown> | null;
      hubStatus = mapMiraHubSendStatus(body?.status);
      duplicate = body?.duplicate === true;
      if (hubStatus === 'sent' && body?.ok !== true) hubStatus = 'error';
    } catch (error) {
      console.error('Gagal menghubungi MiraHub untuk follow up WhatsApp:', error);
      hubStatus = 'error';
    }

    await sendRef.set(
      {
        state: hubStatus === 'sent' ? 'sent' : 'failed',
        lastStatus: hubStatus,
        updatedAtMs: Date.now(),
        ...(hubStatus === 'sent' ? { sentAtMs: Date.now() } : {}),
      },
      { merge: true },
    );
    if (hubStatus === 'sent' && !duplicate) {
      await recordFollowUpUsage(db, storeId, 'whatsapp', message.length);
    }

    const httpStatus =
      hubStatus === 'sent'
        ? 200
        : hubStatus === 'not_paired'
          ? 409
          : hubStatus === 'quota_exceeded'
            ? 429
            : hubStatus === 'invalid_number'
              ? 422
              : hubStatus === 'unauthorized'
                ? 401
                : 502;
    return json(
      statusBody(duplicate && hubStatus === 'sent' ? 'already_sent' : hubStatus),
      httpStatus,
    );
  } catch (error) {
    console.error('Gagal mengirim follow up WhatsApp:', error);
    return json({ error: 'Gagal mengirim follow up WhatsApp.' }, 500);
  }
}
