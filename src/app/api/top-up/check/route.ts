import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { autoVerifyQrisTopUps } from '@/lib/server/topup-auto-verify';
import { checkHubTopUp } from '@/lib/server/topup-hub-verify';

// Dipanggil dialog top-up toko setelah membayar QRIS: memicu cek
// mutasi GoPay (ter-throttle global 15 detik) untuk pengajuan pending
// toko sendiri, lalu mengembalikan status pengajuan terbaru.
// Pengajuan payment hub platform dicek status invoicenya ke hub
// (yang ikut memicu poller hub); sisanya jalur legacy.
export async function POST(req: NextRequest) {
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { auth, db } = getFirebaseAdmin();

  try {
    const decoded = await auth.verifyIdToken(authorization.split('Bearer ')[1]);
    const { storeId, requestId } = await req.json().catch(() => ({}));
    if (!storeId || !requestId) {
      return NextResponse.json({ error: 'Data tidak lengkap' }, { status: 400 });
    }

    const userDoc = await db.collection('users').doc(decoded.uid).get();
    const user = userDoc.data();
    const isMember = user?.storeId === storeId || user?.role === 'superadmin';
    if (!isMember) {
      return NextResponse.json({ error: 'Bukan anggota toko ini' }, { status: 403 });
    }

    const requestDoc = await db.collection('topUpRequests').doc(requestId).get();
    if (!requestDoc.exists || requestDoc.data()?.storeId !== storeId) {
      return NextResponse.json({ error: 'Pengajuan tidak ditemukan' }, { status: 404 });
    }

    if (requestDoc.data()?.hubInvoiceId) {
      const hubResult = await checkHubTopUp(db, requestId, requestDoc.data()!.hubInvoiceId);
      return NextResponse.json({
        status: hubResult.status,
        throttled: false,
        ...(hubResult.error ? { checkError: hubResult.error } : {}),
      });
    }

    const summary = await autoVerifyQrisTopUps(db, { storeId });
    const freshDoc = await db.collection('topUpRequests').doc(requestId).get();
    return NextResponse.json({
      status: freshDoc.data()?.status || 'pending',
      throttled: summary.throttled,
      ...(summary.error ? { checkError: summary.error } : {}),
    });
  } catch (error) {
    console.error('Top-up check error:', error);
    return NextResponse.json({ error: 'Cek pembayaran gagal' }, { status: 500 });
  }
}
