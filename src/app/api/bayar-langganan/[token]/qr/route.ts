import { NextRequest, NextResponse } from 'next/server';
import QRCode from 'qrcode';
import {
  qrisExpiresLabel,
  qrisFrameSvg,
  subscriptionOrderCode,
} from '@/lib/subscription-checkout';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  loadSubscriptionPayPage,
  orderDetailLabel,
} from '@/lib/server/subscription-checkout';

// Gambar QRIS berbingkai checkout langganan (SVG siap unduh/scan):
// kop "Chika POS", total bayar persis + kode unik, berlaku 1x24 jam,
// footer "System SaaS by MiraHub". Hanya order pending pada token
// bertanda tangan; sesudah lunas/kedaluwarsa QR tidak disajikan lagi.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  let data;
  try {
    const { db } = getFirebaseAdmin();
    data = await loadSubscriptionPayPage(db, token);
  } catch {
    return NextResponse.json({ error: 'Gambar QR belum bisa dibuat.' }, { status: 503 });
  }
  if (!data) return NextResponse.json({ error: 'Tautan bayar tidak valid.' }, { status: 404 });
  const { order, state } = data;
  if (state !== 'menunggu' || !order.qrisPayload) {
    return NextResponse.json(
      {
        error:
          state === 'lunas'
            ? 'Order langganan sudah lunas.'
            : 'QRIS sudah kedaluwarsa. Buat checkout baru di dashboard.',
      },
      { status: 410 },
    );
  }
  const qrMarkup = (
    await QRCode.toString(order.qrisPayload, {
      type: 'svg',
      margin: 2,
      width: 560,
      color: { dark: '#000000', light: '#ffffff' },
    })
  )
    .replace(/ width="\d+" height="\d+"/, '')
    .replace('<svg', '<svg x="170" y="282" width="560" height="560"');
  const svg = qrisFrameSvg(
    {
      storeName: order.storeName,
      detailLabel: orderDetailLabel(order),
      orderCode: subscriptionOrderCode(order.id),
      amount: order.amount,
      amountPayable: order.amountPayable,
      uniqueCode: order.uniqueCode,
      expiresLabel: qrisExpiresLabel(order.expiresAtMs),
    },
    qrMarkup,
  );
  const download = new URL(req.url).searchParams.get('unduh') === '1';
  return new NextResponse(svg, {
    headers: {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'no-store',
      ...(download
        ? {
            'Content-Disposition': `attachment; filename="qris-${subscriptionOrderCode(order.id)}.svg"`,
          }
        : {}),
    },
  });
}
