import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { loadSubscriptionPayPage } from '@/lib/server/subscription-checkout';

// Polling status halaman bayar publik bertanda tangan. Sekalian cek
// status invoice ke payment hub agar aktivasi tidak menunggu webhook.
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  try {
    const { db } = getFirebaseAdmin();
    const data = await loadSubscriptionPayPage(db, token);
    if (!data) return NextResponse.json({ error: 'Tautan bayar tidak valid.' }, { status: 404 });
    return NextResponse.json(
      { state: data.state, status: data.order.status },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch {
    return NextResponse.json({ error: 'Status pembayaran belum bisa dicek.' }, { status: 503 });
  }
}
