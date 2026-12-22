import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { autoVerifyQrisTopUps } from '@/lib/server/topup-auto-verify';

// Cek mutasi berkala untuk top-up QRIS pending, dipanggil cron
// eksternal/Vercel Cron dengan header Authorization: Bearer CRON_SECRET.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('Authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { db } = getFirebaseAdmin();
  const summary = await autoVerifyQrisTopUps(db);
  return NextResponse.json(summary);
}
