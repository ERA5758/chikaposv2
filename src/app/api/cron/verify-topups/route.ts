import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { autoVerifyQrisTopUps } from '@/lib/server/topup-auto-verify';
import { checkPendingHubTopUps } from '@/lib/server/topup-hub-verify';

// Cek mutasi berkala untuk top-up QRIS pending, dipanggil cron
// eksternal/Vercel Cron dengan header Authorization: Bearer CRON_SECRET.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('Authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { db } = getFirebaseAdmin();
  const summary = await autoVerifyQrisTopUps(db);
  // Pengajuan payment hub MiraPay dicek ke hub (jaring pengaman bila
  // webhook gagal dan dialog sudah ditutup).
  const hub = await checkPendingHubTopUps(db).catch(() => ({ checked: 0, approved: 0 }));
  return NextResponse.json({ ...summary, hub });
}
