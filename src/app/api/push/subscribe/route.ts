import { NextRequest, NextResponse } from 'next/server';
import {
  PUSH_APP_ID,
} from '@/lib/vapid-public';
import {
  PushAuthError,
  requirePushUser,
  subscriptionDocId,
} from '@/lib/server/web-push';

// Daftarkan perangkat ini untuk Web Push. Dokumen di koleksi root
// pushSubscriptions, id = hash endpoint agar subscribe ulang dari
// perangkat yang sama menimpa dokumen yang sama.
export async function POST(req: NextRequest) {
  try {
    const { db, uid, role, storeId: userStoreId } = await requirePushUser(req);
    const body = await req.json().catch(() => null);
    const subscription = body?.subscription;
    const endpoint = subscription?.endpoint;
    const p256dh = subscription?.keys?.p256dh;
    const authKey = subscription?.keys?.auth;
    if (
      typeof endpoint !== 'string' ||
      !endpoint.startsWith('https://') ||
      typeof p256dh !== 'string' ||
      typeof authKey !== 'string'
    ) {
      return NextResponse.json({ error: 'Data subscription tidak sah.' }, { status: 400 });
    }

    // storeId dari klien hanya diterima bila pengguna memang anggota
    // toko itu (dokumen user atau adminUids toko); selain itu pakai
    // storeId dokumen user.
    let storeId = userStoreId;
    const requestedStoreId = typeof body?.storeId === 'string' ? body.storeId : null;
    if (requestedStoreId && requestedStoreId !== userStoreId) {
      const storeDoc = await db.collection('stores').doc(requestedStoreId).get();
      const adminUids = storeDoc.data()?.adminUids;
      if (role === 'superadmin' || (Array.isArray(adminUids) && adminUids.includes(uid))) {
        storeId = requestedStoreId;
      } else {
        return NextResponse.json({ error: 'Bukan anggota toko ini.' }, { status: 403 });
      }
    }

    await db
      .collection('pushSubscriptions')
      .doc(subscriptionDocId(endpoint))
      .set(
        {
          uid,
          storeId,
          role,
          app: PUSH_APP_ID,
          endpoint,
          keys: { p256dh, auth: authKey },
          updatedAt: new Date().toISOString(),
        },
        { merge: true },
      );
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof PushAuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error push subscribe:', error);
    return NextResponse.json({ error: 'Gagal mendaftarkan notifikasi.' }, { status: 500 });
  }
}
