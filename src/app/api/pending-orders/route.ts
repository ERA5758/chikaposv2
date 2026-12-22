import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { sanitizeCatalogCustomer } from '@/lib/server/catalog-order';
import {
  createPendingOrderWithReservation,
  PendingOrderApiError,
  requireStoreCaller,
} from '@/lib/server/pending-orders';

// Hold order dari kasir: keranjang ditahan jadi pending order retail
// (stok direservasi, tenggat ambil berlaku). Hanya anggota toko.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = await req.json().catch(() => null);
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data pesanan tidak sah.' }, { status: 400 });
    }
    const { storeId, customer, customerId, cart, deliveryMethod, notes, expiryDays } = payload as Record<
      string,
      unknown
    >;
    if (typeof storeId !== 'string' || !storeId.trim()) {
      return NextResponse.json({ error: 'Toko tidak sah.' }, { status: 400 });
    }
    const caller = await requireStoreCaller(req, storeId);

    if (deliveryMethod !== 'Ambil Sendiri' && deliveryMethod !== 'Dikirim Toko') {
      return NextResponse.json({ error: 'Metode pengambilan tidak sah.' }, { status: 400 });
    }
    const sanitizedCustomer = sanitizeCatalogCustomer(customer);

    const created = await createPendingOrderWithReservation(db, {
      storeId,
      customer: sanitizedCustomer,
      cart,
      deliveryMethod,
      paymentMethod: 'Bayar di Kasir',
      notes: typeof notes === 'string' ? notes : '',
      source: 'kasir',
      createdBy: { uid: caller.uid, name: caller.name },
      expiryDaysOverride: typeof expiryDays === 'number' ? expiryDays : undefined,
      customerId: typeof customerId === 'string' ? customerId : undefined,
    });

    return NextResponse.json({
      success: true,
      orderId: created.orderId,
      orderCode: created.orderCode,
      expiresAt: created.expiresAt,
      totalAmount: created.validated.totalAmount,
    });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error creating hold order:', error);
    return NextResponse.json({ error: 'Gagal menahan pesanan. Coba lagi.' }, { status: 500 });
  }
}
