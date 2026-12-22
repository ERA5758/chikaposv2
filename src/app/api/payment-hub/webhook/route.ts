import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { paymentHubConfig, verifyPaymentHubWebhook } from '@/lib/server/payment-hub';
import { approveHubPaidTopUp } from '@/lib/server/topup-hub-verify';

// Penerima webhook payment.paid dari MiraPay (payment hub pusat).
// Tanda tangan HMAC diverifikasi atas body mentah dengan
// PAYMENT_HUB_WEBHOOK_SECRET; kredit token idempotent lewat
// decideTopUp + klaim `hub:<invoice_id>`, jadi webhook berulang
// atau balapan dengan polling dialog tidak mengkredit dua kali.
export async function POST(req: NextRequest) {
  const config = paymentHubConfig();
  if (!config || !config.webhookSecret) {
    return NextResponse.json({ error: 'Payment hub tidak terkonfigurasi.' }, { status: 503 });
  }

  const rawBody = await req.text();
  const signature = req.headers.get('x-mirapay-signature') || '';
  if (!verifyPaymentHubWebhook(rawBody, signature, config.webhookSecret)) {
    return NextResponse.json({ error: 'Tanda tangan webhook tidak valid.' }, { status: 401 });
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Body webhook tidak valid.' }, { status: 400 });
  }
  if (payload.event !== 'payment.paid' || !payload.external_id || !payload.invoice_id) {
    return NextResponse.json({ ok: true, ignored: true });
  }

  const { db } = getFirebaseAdmin();
  const requestDoc = await db.collection('topUpRequests').doc(String(payload.external_id)).get();
  if (!requestDoc.exists) {
    // 404 agar hub me-retry; pengajuan mungkin belum tersimpan.
    return NextResponse.json({ error: 'Pengajuan tidak ditemukan.' }, { status: 404 });
  }

  const result = await approveHubPaidTopUp(db, String(payload.external_id), {
    invoice_id: String(payload.invoice_id),
    external_id: String(payload.external_id),
    status: 'paid',
    amount: Number(payload.amount) || 0,
    unique_code: 0,
    amount_payable: Number(payload.amount_payable) || 0,
    merchant_name: '',
    qris_payload: null,
    expires_at: '',
    paid_at: payload.paid_at || null,
  });

  if (result.error && result.status === 'pending') {
    return NextResponse.json({ error: result.error }, { status: 400 });
  }
  // Sudah diproses pun 200, supaya hub berhenti me-retry.
  return NextResponse.json({ ok: true, status: result.status });
}
