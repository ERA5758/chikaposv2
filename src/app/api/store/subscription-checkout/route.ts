import { NextRequest, NextResponse } from 'next/server';
import { requireStoreAdmin } from '@/lib/server/store-admin-auth';
import {
  CheckoutError,
  checkSubscriptionOrder,
  checkoutConfigured,
  checkoutMissingEnv,
  createSubscriptionCheckout,
  getSubscriptionOrder,
  listSubscriptionOrders,
  publicSubscriptionOrder,
} from '@/lib/server/subscription-checkout';

// Checkout QRIS langganan sekali klik (pilihan utama) + riwayat order.
// POST {storeId, planId, billing, outlets} -> order QRIS berlaku 1x24 jam.
// GET ?storeId= -> status konfigurasi + riwayat order toko.
// GET ?storeId=&orderId= -> polling status satu order (sekalian cek hub).
// Bayar memakai saldo token lama tetap di /api/store/subscribe-catalog.

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const storeId = String(body.storeId || '');
  const auth = await requireStoreAdmin(req, storeId);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  try {
    const order = await createSubscriptionCheckout(auth.ctx.db, {
      storeId,
      storeName: String(auth.ctx.store.name || ''),
      createdByUid: auth.ctx.uid,
      body,
      origin: new URL(req.url).origin,
    });
    return NextResponse.json(
      { success: true, order: publicSubscriptionOrder(order, new URL(req.url).origin) },
      { status: 201 },
    );
  } catch (error) {
    if (error instanceof CheckoutError) {
      return NextResponse.json(
        { error: error.message, code: error.code, missingEnv: error.missingEnv },
        { status: error.status },
      );
    }
    console.error('Subscription checkout error:', error);
    return NextResponse.json({ error: 'Checkout langganan gagal. Coba lagi sebentar.' }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const storeId = url.searchParams.get('storeId') || '';
  const orderId = url.searchParams.get('orderId') || '';
  const auth = await requireStoreAdmin(req, storeId);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const origin = url.origin;
  try {
    if (orderId) {
      const existing = await getSubscriptionOrder(auth.ctx.db, orderId);
      if (!existing || existing.storeId !== storeId) {
        return NextResponse.json({ error: 'Order langganan tidak ditemukan.' }, { status: 404 });
      }
      const order = await checkSubscriptionOrder(auth.ctx.db, orderId);
      return NextResponse.json({
        success: true,
        checkoutConfigured: checkoutConfigured(),
        missingEnv: checkoutMissingEnv(),
        order: order ? publicSubscriptionOrder(order, origin) : null,
      });
    }
    const orders = await listSubscriptionOrders(auth.ctx.db, storeId);
    return NextResponse.json({
      success: true,
      checkoutConfigured: checkoutConfigured(),
      missingEnv: checkoutMissingEnv(),
      orders: orders.map((o) => publicSubscriptionOrder(o, origin)),
    });
  } catch (error) {
    console.error('Subscription checkout list error:', error);
    return NextResponse.json({ error: 'Gagal memuat riwayat langganan.' }, { status: 500 });
  }
}
