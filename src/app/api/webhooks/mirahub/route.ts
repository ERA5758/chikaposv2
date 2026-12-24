import { NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { verifyMiraHubSignature } from '@/lib/hub-core';
import {
  getHubConnection, hubCredentials, markHubWebhook,
} from '@/lib/server/hub-connection';

// Webhook MiraHub toko retail (URL yang didaftarkan saat provisioning
// otomatis / dipasang manual di dashboard MiraHub).
// Urutan aman:
// 1. Body mentah dibaca apa adanya (tanda tangan atas body mentah).
// 2. external_id format retail-<storeId>-... hanya dipakai MENEMUKAN
//    toko pemilik secret; isi body tidak dipercaya sebelum tanda
//    tangan HMAC valid.
// 3. Tanda tangan salah -> 401. Toko/external_id tidak dikenal -> 404.
// Belum ada konsumen pelunasan invoice tenant di retail; event sah
// dicatat waktunya (lastWebhookAtMs) dan di-ack agar MiraHub tidak
// mengulang kirim. Checkout langganan platform tetap lewat
// /api/payment-hub/webhook yang terpisah.

export async function POST(req: Request) {
  const rawBody = await req.text().catch(() => '');
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(rawBody) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Body webhook tidak dikenal.' }, { status: 400 });
  }
  const externalId = String(body.external_id || body.externalId || '');
  const match = /^retail-([A-Za-z0-9]+)-/.exec(externalId);
  if (!match) {
    return NextResponse.json({ error: 'Invoice tidak dikenal.' }, { status: 404 });
  }
  const storeId = match[1];
  try {
    const { db } = getFirebaseAdmin();
    const conn = await getHubConnection(storeId, db);
    const creds = conn ? hubCredentials(conn) : null;
    const signature = req.headers.get('x-mirahub-signature');
    if (!creds || !verifyMiraHubSignature(creds.webhookSecret, rawBody, signature)) {
      return NextResponse.json(
        { error: 'Tanda tangan webhook tidak valid.' }, { status: 401 },
      );
    }
    await markHubWebhook(storeId, db).catch(() => undefined);
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: 'Webhook gagal diproses.' }, { status: 500 },
    );
  }
}
