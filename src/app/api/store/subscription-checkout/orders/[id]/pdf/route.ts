import { NextRequest, NextResponse } from 'next/server';
import { subscriptionOrderCode } from '@/lib/subscription-checkout';
import { requireStoreAdmin } from '@/lib/server/store-admin-auth';
import {
  buildSubscriptionReceiptPdf,
  getSubscriptionOrder,
} from '@/lib/server/subscription-checkout';

// Kuitansi PDF order langganan yang sudah lunas (admin toko saja).
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  const storeId = new URL(req.url).searchParams.get('storeId') || '';
  const auth = await requireStoreAdmin(req, storeId);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const order = await getSubscriptionOrder(auth.ctx.db, id);
  if (!order || order.storeId !== storeId) {
    return NextResponse.json({ error: 'Order langganan tidak ditemukan.' }, { status: 404 });
  }
  if (order.status !== 'paid') {
    return NextResponse.json(
      { error: 'Kuitansi hanya tersedia sesudah order lunas.' },
      { status: 409 },
    );
  }
  const pdf = buildSubscriptionReceiptPdf(order);
  return new NextResponse(new Uint8Array(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Cache-Control': 'no-store',
      'Content-Disposition': `attachment; filename="kuitansi-${subscriptionOrderCode(order.id)}.pdf"`,
    },
  });
}
