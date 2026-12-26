import { NextRequest, NextResponse } from 'next/server';
import { requireAuth } from '@/lib/server/auth';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  isStoreOwnerAdmin,
  loadFollowUpActorContext,
} from '@/lib/server/follow-up-context';
import {
  checkFollowUpRateLimit,
  recordFollowUpUsage,
} from '@/lib/server/follow-up-usage';
import {
  completeFollowUpCharge,
  getFollowUpConsent,
  refundFollowUpCharge,
  reserveFollowUpCharge,
} from '@/lib/server/follow-up-billing';
import { getCachedTtsAudio, synthesizeTtsAudio } from '@/lib/server/tts';
import { buildOrderReadySpeechLines } from '@/lib/tts-voice';
import {
  FOLLOW_UP_CONSENT_OFF_MESSAGE,
  FOLLOW_UP_INSUFFICIENT_MESSAGE,
  FOLLOW_UP_TTS_TOKEN_COST,
} from '@/lib/order-follow-up-core';

// Panggil Suara Retail: suara AI konsisten dari server (26 Des
// 2026) — OpenAI gpt-4o-mini-tts voice coral speed 0,95, satu
// suara perempuan Bahasa Indonesia hangat semua toko, nama +
// nomor nota jelas di awal/akhir, jeda antarbaris. API key hanya
// env server yang sudah ada di aplikasi (OPENAI_API_KEY); tanpa
// key route ini gagal 502 dan klien fallback TTS lokal.
//
// Tarif gabungan 0,25: suara 0,15 Pradana Token per suara yang
// benar-benar dibuat, hanya sesudah owner/admin menyetujui
// tarif ini di Pengaturan (default mati/persetujuan lama ->
// ditolak tanpa potong). Cache privat
// TTL 10 menit / putar ulang tidak dipotong; server gagal ->
// potongan dikembalikan, fallback lokal tidak dipotong.
// Rate-limit 12/menit/pengguna, pemakaian dicatat per toko.
// Sampel suara Pengaturan mengikuti aturan yang sama (admin).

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
  const message = typeof payload?.message === 'string' ? payload.message.trim() : '';
  const sampleText = typeof payload?.text === 'string' ? payload.text.trim() : '';
  const actionKey = validActionKey(payload?.actionKey);
  if (!storeId || !actionKey) {
    return NextResponse.json(
      { error: 'storeId dan actionKey wajib diisi untuk Panggil Suara.' },
      { status: 400 },
    );
  }

  const rate = checkFollowUpRateLimit('tts', authResult.uid);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: `Terlalu banyak permintaan suara. Coba lagi dalam ${rate.retryAfterSeconds} detik.` },
      { status: 429 },
    );
  }

  try {
    const { db } = getFirebaseAdmin();
    let speechText = '';

    if (transactionId) {
      if (!message || message.length > 1200) {
        return NextResponse.json({ error: 'Teks panggilan tidak valid.' }, { status: 400 });
      }
      const loaded = await loadFollowUpActorContext(db, authResult.uid, storeId, transactionId);
      if (!loaded.ok) {
        return NextResponse.json({ error: loaded.error }, { status: loaded.status });
      }
      const { transaction } = loaded.ctx;
      speechText = buildOrderReadySpeechLines({
        customerName: String(transaction.customerName || 'Pelanggan'),
        receiptNumber: transaction.receiptNumber as number | string | undefined,
        message,
      }).join('\n');
    } else {
      // Sampel suara Pengaturan: owner/admin toko saja, teks pendek.
      if (!sampleText || sampleText.length > 200) {
        return NextResponse.json({ error: 'Teks sampel tidak valid.' }, { status: 400 });
      }
      const [userSnap, storeSnap] = await Promise.all([
        db.collection('users').doc(authResult.uid).get(),
        db.collection('stores').doc(storeId).get(),
      ]);
      const user = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : null;
      const store = storeSnap.exists ? (storeSnap.data() as Record<string, unknown>) : null;
      if (!store || !isStoreOwnerAdmin(user, store, authResult.uid, storeId)) {
        return NextResponse.json(
          { error: 'Hanya owner/admin toko yang bisa memutar sampel suara.' },
          { status: 403 },
        );
      }
      speechText = sampleText;
    }

    const consent = await getFollowUpConsent(db, storeId);
    if (!consent.enabled) {
      return NextResponse.json(
        { error: FOLLOW_UP_CONSENT_OFF_MESSAGE, code: 'consent_off', charged: false },
        { status: 403 },
      );
    }

    const cached = getCachedTtsAudio(speechText);
    if (cached) {
      await recordFollowUpUsage(db, storeId, 'ttsCacheHit', speechText.length);
      return NextResponse.json({
        audioDataUri: cached,
        cacheHit: true,
        charged: false,
        tokenCost: 0,
      });
    }

    const reserve = await reserveFollowUpCharge(db, {
      storeId,
      kind: 'tts',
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
        { error: 'Suara sedang dibuat, tunggu sebentar.', code: 'in_progress' },
        { status: 409 },
      );
    }

    try {
      const { audioDataUri, cacheHit } = await synthesizeTtsAudio(speechText);
      if (cacheHit && reserve.outcome === 'reserved') {
        // Cache terisi permintaan lain di tengah jalan: tidak
        // dibuat baru untuk permintaan ini, kembalikan potongan.
        await refundFollowUpCharge(db, {
          storeId,
          chargeId: reserve.chargeId,
          uid: authResult.uid,
        }).catch((error) => console.error('Gagal refund TTS cache:', error));
        await recordFollowUpUsage(db, storeId, 'ttsCacheHit', speechText.length);
        return NextResponse.json({
          audioDataUri,
          cacheHit: true,
          charged: false,
          tokenCost: 0,
        });
      }
      if (reserve.outcome === 'reserved') {
        await completeFollowUpCharge(db, reserve.chargeId);
        await recordFollowUpUsage(db, storeId, 'tts', speechText.length);
      }
      return NextResponse.json({
        audioDataUri,
        cacheHit,
        charged: reserve.outcome === 'reserved',
        tokenCost: reserve.outcome === 'reserved' ? FOLLOW_UP_TTS_TOKEN_COST : 0,
        ...(reserve.outcome === 'reserved'
          ? { tokenBalance: reserve.balanceAfter }
          : { duplicate: true }),
      });
    } catch (ttsError) {
      console.error('TTS server gagal, potongan dikembalikan:', ttsError);
      if (reserve.outcome === 'reserved') {
        await refundFollowUpCharge(db, {
          storeId,
          chargeId: reserve.chargeId,
          uid: authResult.uid,
        }).catch((error) => console.error('Gagal refund TTS:', error));
      }
      return NextResponse.json(
        { error: 'Suara server tidak tersedia saat ini.', code: 'tts_unavailable', charged: false },
        { status: 502 },
      );
    }
  } catch (error) {
    console.error('Error in text-to-speech API route:', error);
    return NextResponse.json(
      { error: 'Suara server tidak tersedia saat ini.' },
      { status: 502 },
    );
  }
}
