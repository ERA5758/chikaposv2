import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { hashStatusToken } from '@/lib/server/pending-orders';
import { remainingAmountOf } from '@/lib/pending-order';
import type { PendingOrder } from '@/lib/types';

// Cek status pesanan untuk pelanggan katalog.
//
// Pelanggan membuktikan kepemilikan pesanan dengan token acak yang
// diterima saat pesanan dibuat (server hanya menyimpan hash-nya).
// Tanpa token yang cocok, jawabannya selalu "tidak ditemukan" agar
// keberadaan pesanan orang lain tidak bocor.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = await req.json().catch(() => null);
    const orderId = typeof payload?.orderId === 'string' ? payload.orderId.trim() : '';
    const token = typeof payload?.token === 'string' ? payload.token : '';
    if (!orderId || !token) {
      return NextResponse.json({ error: 'Pesanan tidak ditemukan.' }, { status: 404 });
    }

    const snap = await db.collection('pendingOrders').doc(orderId).get();
    if (!snap.exists) {
      return NextResponse.json({ error: 'Pesanan tidak ditemukan.' }, { status: 404 });
    }
    const order = { id: snap.id, ...snap.data() } as PendingOrder;
    const expected = Buffer.from(order.statusTokenHash ?? '', 'hex');
    const actual = Buffer.from(hashStatusToken(token), 'hex');
    if (expected.length === 0 || expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
      return NextResponse.json({ error: 'Pesanan tidak ditemukan.' }, { status: 404 });
    }

    return NextResponse.json({
      orderId: order.id,
      orderCode: order.orderCode ?? null,
      status: order.status,
      deliveryMethod: order.deliveryMethod,
      paymentMethod: order.paymentMethod,
      items: order.items,
      subtotal: order.subtotal,
      taxAmount: order.taxAmount,
      serviceFeeAmount: order.serviceFeeAmount,
      totalAmount: order.totalAmount,
      paidAmount: order.paidAmount ?? 0,
      remainingAmount: remainingAmountOf(order),
      expiresAt: order.expiresAt ?? null,
      createdAt: order.createdAt,
      cancelReason: order.status === 'Batal' ? order.cancelReason ?? null : null,
    });
  } catch (error) {
    console.error('Error checking order status:', error);
    return NextResponse.json({ error: 'Gagal memeriksa status pesanan.' }, { status: 500 });
  }
}
