import { NextRequest, NextResponse } from 'next/server';
import {
  PushAuthError,
  requirePushUser,
  subscriptionDocId,
} from '@/lib/server/web-push';

// Hapus subscription perangkat ini (hanya milik pengguna sendiri).
export async function POST(req: NextRequest) {
  try {
    const { db, uid } = await requirePushUser(req);
    const body = await req.json().catch(() => null);
    const endpoint = body?.endpoint;
    if (typeof endpoint !== 'string' || !endpoint) {
      return NextResponse.json({ error: 'Endpoint wajib diisi.' }, { status: 400 });
    }
    const ref = db.collection('pushSubscriptions').doc(subscriptionDocId(endpoint));
    const doc = await ref.get();
    if (doc.exists && doc.data()?.uid === uid) {
      await ref.delete();
    }
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof PushAuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error push unsubscribe:', error);
    return NextResponse.json({ error: 'Gagal menghapus notifikasi.' }, { status: 500 });
  }
}
