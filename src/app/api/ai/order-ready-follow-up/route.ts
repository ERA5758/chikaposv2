import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/server/auth';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { loadFollowUpActorContext } from '@/lib/server/follow-up-context';
import {
  checkFollowUpRateLimit,
  recordFollowUpUsage,
} from '@/lib/server/follow-up-usage';
import {
  completeFollowUpCharge,
  refundFollowUpCharge,
  reserveFollowUpCharge,
} from '@/lib/server/follow-up-billing';
import { orderReadyFollowUpFlow } from '@/ai/flows/order-ready-follow-up';
import {
  FOLLOW_UP_CONSENT_OFF_MESSAGE,
  FOLLOW_UP_INSUFFICIENT_MESSAGE,
  FOLLOW_UP_TEXT_TOKEN_COST,
  fallbackFollowUpMessage,
} from '@/lib/order-follow-up-core';

// Follow Up AI teks pantun/fakta Retail (26 Des 2026): model
// OpenAI gpt-4o, data diambil server dari transaksi toko aktor.
// Tarif gabungan 0,25: teks 0,1 Pradana Token per teks yang
// benar-benar dibuat, hanya sesudah owner/admin menyetujui
// tarif ini di Pengaturan (default mati/persetujuan lama ->
// ditolak tanpa potong, modal
// mengarahkan ke Pengaturan). Teks cache per transaksi tidak
// dipotong lagi. AI gagal -> potongan dikembalikan dan teks
// cadangan template diberikan gratis. Rate-limit 12/menit/
// pengguna, pemakaian dicatat agregat per toko.

function validActionKey(value: unknown): string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(value) ? value : '';
}

export async function POST(request: NextRequest) {
  const authResult = await requireAuth(request);
  if (!authResult.ok) return authResult.response;
  const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const storeId = typeof payload?.storeId === 'string' ? payload.storeId.trim() : '';
  const transactionId =
    typeof payload?.transactionId === 'string' ? payload.transactionId.trim() : '';
  const actionKey = validActionKey(payload?.actionKey);
  const force = payload?.force === true;
  if (!storeId || !transactionId) {
    return NextResponse.json(
      { error: 'Konteks pesanan (storeId, transactionId) wajib diisi.' },
      { status: 400 },
    );
  }
  const rate = checkFollowUpRateLimit('text', authResult.uid);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: `Terlalu banyak permintaan Follow Up AI. Coba lagi dalam ${rate.retryAfterSeconds} detik.` },
      { status: 429 },
    );
  }
  try {
    const { db } = getFirebaseAdmin();
    const loaded = await loadFollowUpActorContext(db, authResult.uid, storeId, transactionId);
    if (!loaded.ok) {
      return NextResponse.json({ error: loaded.error }, { status: loaded.status });
    }
    const { store, transaction } = loaded.ctx;

    const cachedText =
      typeof transaction.generatedFollowUpText === 'string'
        ? transaction.generatedFollowUpText
        : '';
    if (cachedText && !force) {
      return NextResponse.json({
        followUpMessage: cachedText,
        charged: false,
        cacheHit: true,
        tokenCost: 0,
      });
    }
    if (!actionKey) {
      return NextResponse.json(
        { error: 'actionKey wajib untuk membuat teks Follow Up AI.' },
        { status: 400 },
      );
    }

    const reserve = await reserveFollowUpCharge(db, {
      storeId,
      kind: 'text',
      actionKey,
      uid: authResult.uid,
      transactionId,
    });
    if (reserve.outcome === 'consent_off') {
      return NextResponse.json(
        { error: FOLLOW_UP_CONSENT_OFF_MESSAGE, code: 'consent_off', charged: false },
        { status: 403 },
      );
    }
    if (reserve.outcome === 'insufficient_balance') {
      return NextResponse.json(
        {
          error: FOLLOW_UP_INSUFFICIENT_MESSAGE,
          code: 'insufficient_balance',
          charged: false,
          tokenBalance: reserve.balance,
        },
        { status: 402 },
      );
    }
    if (reserve.outcome === 'in_progress') {
      return NextResponse.json(
        { error: 'Teks Follow Up AI sedang dibuat, tunggu sebentar.', code: 'in_progress' },
        { status: 409 },
      );
    }
    if (reserve.outcome === 'already_charged') {
      return NextResponse.json({
        followUpMessage: reserve.resultText || cachedText,
        charged: false,
        duplicate: true,
        tokenCost: 0,
      });
    }

    const items = Array.isArray(transaction.items) ? transaction.items : [];
    const receiptSettings = (store.receiptSettings || {}) as Record<string, unknown>;
    const customerName = String(transaction.customerName || 'Pelanggan');
    const storeName = String(store.name || 'Toko');
    const currentTime = new Date().toLocaleTimeString('id-ID', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Jakarta',
    });
    try {
      const result = await orderReadyFollowUpFlow({
        customerName,
        storeName,
        itemsOrdered: items
          .map((item) => String((item as Record<string, unknown>)?.productName || ''))
          .filter(Boolean)
          .slice(0, 20),
        currentTime,
        notificationStyle: receiptSettings.notificationStyle === 'pantun' ? 'pantun' : 'fakta',
      });
      await completeFollowUpCharge(db, reserve.chargeId, result.followUpMessage);
      // Cache per transaksi di server: buka modal lagi tidak
      // membuat ulang dan tidak memotong lagi.
      await db
        .collection('stores')
        .doc(storeId)
        .collection('transactions')
        .doc(transactionId)
        .set({ generatedFollowUpText: result.followUpMessage }, { merge: true })
        .catch((error) => console.error('Gagal cache teks follow up:', error));
      await recordFollowUpUsage(db, storeId, 'text', result.followUpMessage.length);
      return NextResponse.json({
        followUpMessage: result.followUpMessage,
        charged: true,
        tokenCost: FOLLOW_UP_TEXT_TOKEN_COST,
        tokenBalance: reserve.balanceAfter,
      });
    } catch (aiError) {
      console.error('Follow Up AI gagal, potongan dikembalikan:', aiError);
      await refundFollowUpCharge(db, {
        storeId,
        chargeId: reserve.chargeId,
        uid: authResult.uid,
      }).catch((error) => console.error('Gagal refund follow up:', error));
      return NextResponse.json({
        followUpMessage: fallbackFollowUpMessage({ customerName, storeName, currentTime }),
        charged: false,
        fallback: true,
        tokenCost: 0,
      });
    }
  } catch (error) {
    console.error('Error calling orderReadyFollowUp API route:', error);
    return NextResponse.json(
      { error: 'Failed to get order ready follow-up message' },
      { status: 500 },
    );
  }
}
