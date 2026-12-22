import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { expirePendingOrders } from '@/lib/server/pending-orders';

// Cron kedaluwarsa pending order semua toko.
// Lindungi dengan env CRON_SECRET: panggil dengan header
// Authorization: Bearer <CRON_SECRET> dari penjadwal hosting.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json({ error: 'CRON_SECRET belum dipasang di server.' }, { status: 503 });
  }
  if (req.headers.get('Authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Tidak sah.' }, { status: 401 });
  }
  try {
    const { db } = getFirebaseAdmin();
    const expired = await expirePendingOrders(db);
    return NextResponse.json({ success: true, expired });
  } catch (error) {
    console.error('Cron expire pending orders failed:', error);
    return NextResponse.json({ error: 'Gagal menjalankan kedaluwarsa pesanan.' }, { status: 500 });
  }
}
