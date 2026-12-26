import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { sendDailySalesSummaries } from '@/lib/server/daily-sales-summary';

// Cron ringkasan penjualan harian toko retail: dikirim dari nomor
// WhatsApp tiap toko lewat MiraHub (pengganti Cloud Function
// sendDailySalesSummary yang memakai gateway nomor pusat).
// Lindungi dengan env CRON_SECRET: panggil dengan header
// Authorization: Bearer <CRON_SECRET> dari penjadwal hosting,
// sekali sehari sesudah tengah malam Asia/Jakarta. Idempoten per
// toko+tanggal+admin, jadi panggilan ulang tidak mengirim dobel.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: 'CRON_SECRET belum dipasang di server.' },
      { status: 503 },
    );
  }
  if (req.headers.get('Authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Tidak sah.' }, { status: 401 });
  }
  try {
    const { db } = getFirebaseAdmin();
    const result = await sendDailySalesSummaries(db);
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('Cron daily sales summary failed:', error);
    return NextResponse.json(
      { error: 'Gagal menjalankan ringkasan harian.' },
      { status: 500 },
    );
  }
}
