import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  expirePendingOrders,
  PendingOrderApiError,
  requireStoreCaller,
} from '@/lib/server/pending-orders';

// Pengecekan malas kedaluwarsa untuk satu toko, dipanggil saat daftar
// pending dibuka — jadi tenggat tetap ditegakkan walau cron belum
// dipasang di hosting.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = await req.json().catch(() => null);
    const storeId = typeof payload?.storeId === 'string' ? payload.storeId : '';
    if (!storeId) return NextResponse.json({ error: 'Toko tidak sah.' }, { status: 400 });
    await requireStoreCaller(req, storeId);
    const expired = await expirePendingOrders(db, storeId);
    return NextResponse.json({ success: true, expired });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error expiring pending orders:', error);
    return NextResponse.json({ error: 'Gagal memeriksa tenggat pesanan.' }, { status: 500 });
  }
}
