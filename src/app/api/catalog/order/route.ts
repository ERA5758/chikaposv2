import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { CatalogOrderError, sanitizeCatalogCustomer } from '@/lib/server/catalog-order';
import {
  createPendingOrderWithReservation,
  PendingOrderApiError,
} from '@/lib/server/pending-orders';
import { pushToStore } from '@/lib/server/web-push';

// Pesanan katalog publik → pending order retail + reservasi stok.
//
// Keamanan: harga, nama produk, stok tersedia (fisik - reservasi),
// pajak, biaya layanan, dan total dihitung ulang di server dalam
// transaksi yang sama dengan reservasi stoknya. Klien hanya mengirim
// productId + quantity; angka kiriman klien diabaikan.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = await req.json().catch(() => null);
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data pesanan tidak sah.' }, { status: 400 });
    }
    const { storeId, customer, cart, deliveryMethod, paymentMethod, notes } = payload as Record<
      string,
      unknown
    >;

    if (typeof storeId !== 'string' || !storeId.trim()) {
      return NextResponse.json({ error: 'Data pesanan tidak lengkap.' }, { status: 400 });
    }
    if (deliveryMethod !== 'Ambil Sendiri' && deliveryMethod !== 'Dikirim Toko') {
      return NextResponse.json({ error: 'Metode pengambilan tidak sah.' }, { status: 400 });
    }
    if (paymentMethod !== 'Bayar di Kasir' && paymentMethod !== 'QRIS') {
      return NextResponse.json({ error: 'Metode pembayaran tidak sah.' }, { status: 400 });
    }

    const sanitizedCustomer = sanitizeCatalogCustomer(customer);
    if (deliveryMethod === 'Dikirim Toko' && !sanitizedCustomer.address) {
      return NextResponse.json(
        { error: 'Alamat pengiriman harus diisi untuk metode "Dikirim Toko".' },
        { status: 400 },
      );
    }

    const created = await createPendingOrderWithReservation(db, {
      storeId,
      customer: sanitizedCustomer,
      cart,
      deliveryMethod,
      paymentMethod,
      notes: typeof notes === 'string' ? notes : '',
      source: 'katalog',
      requireCatalogSubscription: true,
    });

    // Web Push ke staf toko tujuan (admin/kasir yang mengaktifkan
    // notifikasi). Env VAPID kosong = dilewati diam-diam.
    await pushToStore(db, storeId, {
      title: 'Pesanan katalog baru',
      body: `${sanitizedCustomer.name} \u2022 Rp ${created.validated.totalAmount.toLocaleString('id-ID')}${created.orderCode ? ` (${created.orderCode})` : ''}`,
      url: '/dashboard',
      tag: `order-${created.orderId}`,
    });

    return NextResponse.json({
      success: true,
      message: 'Pesanan berhasil dikirim ke kasir.',
      orderId: created.orderId,
      orderCode: created.orderCode,
      // Token status hanya diberikan sekali ke pelanggan pemesan;
      // server menyimpan hash-nya untuk endpoint cek status.
      statusToken: created.statusToken,
      expiresAt: created.expiresAt,
      subtotal: created.validated.subtotal,
      taxAmount: created.validated.taxAmount,
      serviceFeeAmount: created.validated.serviceFeeAmount,
      totalAmount: created.validated.totalAmount,
      items: created.validated.items,
    });
  } catch (error) {
    if (error instanceof CatalogOrderError || error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error creating pending order:', error);
    return NextResponse.json({ error: 'Gagal membuat pesanan. Coba lagi.' }, { status: 500 });
  }
}
