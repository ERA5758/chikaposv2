import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { requireAuth } from '@/lib/server/auth';
import { isStoreOwnerAdmin } from '@/lib/server/follow-up-context';
import {
  getFollowUpConsent,
  setFollowUpConsent,
} from '@/lib/server/follow-up-billing';
import {
  FOLLOW_UP_TEXT_TOKEN_COST,
  FOLLOW_UP_TOKEN_COST_TOTAL,
  FOLLOW_UP_TTS_TOKEN_COST,
} from '@/lib/order-follow-up-core';

// Persetujuan Follow Up Cerdas toko (26 Des 2026): hanya
// owner/admin toko yang bisa melihat/menyetujui/mematikan.
// Default MATI untuk toko lama; persetujuan tarif lama harus
// menyetujui ulang tarif gabungan 0,25 (teks 0,1 + suara
// 0,15). Selama belum, teks AI + Panggil Suara server tidak
// jalan dan tidak ada potongan. Kirim WhatsApp terhitung
// kuota WhatsApp MiraHub.

async function requireOwnerAdmin(request: NextRequest, storeId: string) {
  const authResult = await requireAuth(request);
  if (!authResult.ok) return { response: authResult.response };
  if (!storeId) {
    return {
      response: NextResponse.json({ error: 'storeId wajib diisi.' }, { status: 400 }),
    };
  }
  const { db } = getFirebaseAdmin();
  const [userSnap, storeSnap] = await Promise.all([
    db.collection('users').doc(authResult.uid).get(),
    db.collection('stores').doc(storeId).get(),
  ]);
  if (!storeSnap.exists) {
    return {
      response: NextResponse.json({ error: 'Toko tidak ditemukan.' }, { status: 404 }),
    };
  }
  const user = userSnap.exists ? (userSnap.data() as Record<string, unknown>) : null;
  const store = storeSnap.data() as Record<string, unknown>;
  if (store.storeType && store.storeType !== 'retail') {
    return {
      response: NextResponse.json(
        { error: 'Toko ini bukan toko Chika POS retail.' },
        { status: 403 },
      ),
    };
  }
  if (!isStoreOwnerAdmin(user, store, authResult.uid, storeId)) {
    return {
      response: NextResponse.json(
        { error: 'Hanya owner/admin toko yang bisa mengatur persetujuan Follow Up Cerdas.' },
        { status: 403 },
      ),
    };
  }
  return { db, uid: authResult.uid, store };
}

export async function GET(request: NextRequest) {
  const storeId = request.nextUrl.searchParams.get('storeId') || '';
  try {
    const ctx = await requireOwnerAdmin(request, storeId);
    if ('response' in ctx) return ctx.response;
    const consent = await getFollowUpConsent(ctx.db, storeId);
    return NextResponse.json({
      ok: true,
      enabled: consent.enabled,
      needsReconsent: consent.needsReconsent,
      consentVersion: consent.consentVersion,
      approvedAtMs: consent.approvedAtMs,
      tokenCostText: FOLLOW_UP_TEXT_TOKEN_COST,
      tokenCostTts: FOLLOW_UP_TTS_TOKEN_COST,
      tokenCostTotal: FOLLOW_UP_TOKEN_COST_TOTAL,
      tokenBalance: Number(ctx.store.pradanaTokenBalance || 0),
    });
  } catch (error) {
    console.error('Gagal membaca persetujuan Follow Up Cerdas:', error);
    return NextResponse.json(
      { error: 'Gagal membaca persetujuan Follow Up Cerdas.' },
      { status: 500 },
    );
  }
}

export async function POST(request: NextRequest) {
  const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const storeId = typeof payload?.storeId === 'string' ? payload.storeId.trim() : '';
  const enabled = payload?.enabled;
  try {
    const ctx = await requireOwnerAdmin(request, storeId);
    if ('response' in ctx) return ctx.response;
    if (typeof enabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled wajib boolean.' }, { status: 400 });
    }
    const consent = await setFollowUpConsent(ctx.db, storeId, enabled, ctx.uid);
    return NextResponse.json({
      ok: true,
      enabled: consent.enabled,
      needsReconsent: consent.needsReconsent,
      consentVersion: consent.consentVersion,
      approvedAtMs: consent.approvedAtMs,
      tokenCostText: FOLLOW_UP_TEXT_TOKEN_COST,
      tokenCostTts: FOLLOW_UP_TTS_TOKEN_COST,
      tokenCostTotal: FOLLOW_UP_TOKEN_COST_TOTAL,
      message: enabled
        ? 'Follow Up Cerdas disetujui: tarif gabungan 0,25 Pradana Token (teks AI 0,1 + Panggil Suara 0,15, cache/putar ulang gratis).'
        : 'Follow Up Cerdas dimatikan: teks AI dan Panggil Suara server tidak jalan, tidak ada potongan.',
    });
  } catch (error) {
    console.error('Gagal menyimpan persetujuan Follow Up Cerdas:', error);
    return NextResponse.json(
      { error: 'Gagal menyimpan persetujuan Follow Up Cerdas.' },
      { status: 500 },
    );
  }
}
