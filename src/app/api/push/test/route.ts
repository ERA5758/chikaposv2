import { NextRequest, NextResponse } from 'next/server';
import {
  PushAuthError,
  isPushConfigured,
  pushToUser,
  requirePushUser,
} from '@/lib/server/web-push';

// Push uji ke perangkat pengguna sendiri. Env VAPID_PRIVATE_KEY
// kosong = error jelas (bukan diam-diam), supaya ketahuan saat setup.
export async function POST(req: NextRequest) {
  try {
    const { db, uid } = await requirePushUser(req);
    if (!isPushConfigured()) {
      return NextResponse.json(
        {
          error:
            'VAPID_PRIVATE_KEY belum diatur di server (env Vercel). Isi env itu lalu redeploy, baru notifikasi bisa terkirim.',
        },
        { status: 503 },
      );
    }
    const result = await pushToUser(db, uid, {
      title: 'Notifikasi uji Chika POS Retail',
      body: 'Web Push aktif. Pesanan katalog dan top-up lunas akan muncul di sini.',
      url: '/dashboard',
      tag: 'push-test',
    });
    if (result.total === 0) {
      return NextResponse.json(
        { error: 'Belum ada perangkat terdaftar. Tekan "Aktifkan Notifikasi" dulu.' },
        { status: 400 },
      );
    }
    return NextResponse.json({ success: result.sent > 0, ...result });
  } catch (error) {
    if (error instanceof PushAuthError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error push test:', error);
    return NextResponse.json({ error: 'Gagal mengirim notifikasi uji.' }, { status: 500 });
  }
}
