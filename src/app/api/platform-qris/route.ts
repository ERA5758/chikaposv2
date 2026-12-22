import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { parseQrisInfo } from '@/lib/qris';
import { paymentHubConfig } from '@/lib/server/payment-hub';

// Payload QRIS platform untuk dialog top-up toko. Dokumen
// appSettings/qrisConfig tidak bisa dibaca klien langsung (ada
// Merchant ID GoPay di dalamnya); endpoint ini hanya mengembalikan
// payload + nama merchant ke pengguna login yang aktif. Bila
// payment hub MiraPay aktif, payload QRIS datang dari invoice hub,
// jadi dialog cukup diberi tahu paymentHub=true walau payload lokal
// kosong.
export async function GET(req: NextRequest) {
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { auth, db } = getFirebaseAdmin();
  try {
    const decoded = await auth.verifyIdToken(authorization.split('Bearer ')[1]);
    const userDoc = await db.collection('users').doc(decoded.uid).get();
    if (!userDoc.exists || userDoc.data()?.status !== 'active') {
      return NextResponse.json({ error: 'Akun tidak aktif' }, { status: 403 });
    }
    const paymentHub = Boolean(paymentHubConfig());
    const snap = await db.collection('appSettings').doc('qrisConfig').get();
    const payload = String(snap.data()?.payload || '');
    if (!payload) return NextResponse.json({ payload: null, merchantName: '', paymentHub });
    const merchantName = snap.data()?.merchantName || parseQrisInfo(payload)?.merchantName || '';
    return NextResponse.json({ payload, merchantName, paymentHub });
  } catch {
    return NextResponse.json({ error: 'Token tidak valid' }, { status: 401 });
  }
}
