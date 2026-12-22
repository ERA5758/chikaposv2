import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  CatalogOrderError,
  sanitizeCatalogCustomer,
  validateCatalogOrder,
  type CatalogProductData,
} from '@/lib/server/catalog-order';
import type { PendingOrder } from '@/lib/types';

// Pesanan katalog publik → pending order retail.
//
// Keamanan: harga, nama produk, stok, pajak, biaya layanan, dan
// total dihitung ulang di server dari database. Klien hanya
// mengirim productId + quantity; angka kiriman klien diabaikan.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = await req.json().catch(() => null);
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data pesanan tidak sah.' }, { status: 400 });
    }
    const { storeId, customer, cart, deliveryMethod, paymentMethod, notes } = payload as Record<string, unknown>;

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

    // Toko harus ada dan langganan katalognya masih aktif — aturan
    // yang sama dengan /api/catalog-data.
    const storeSnap = await db.collection('stores').doc(storeId).get();
    if (!storeSnap.exists) {
      return NextResponse.json({ error: 'Toko tidak ditemukan.' }, { status: 404 });
    }
    const storeData = storeSnap.data() ?? {};
    const expiryDate = storeData.catalogSubscriptionExpiry
      ? new Date(storeData.catalogSubscriptionExpiry)
      : null;
    if (!expiryDate || Number.isNaN(expiryDate.getTime()) || expiryDate < new Date()) {
      return NextResponse.json(
        { error: 'Katalog saat ini tidak tersedia atau langganan telah berakhir.' },
        { status: 403 },
      );
    }

    // Ambil produk asli toko untuk item yang dipesan.
    const productIds = Array.isArray(cart)
      ? [...new Set(cart.map((item: { productId?: unknown }) =>
          typeof item?.productId === 'string' ? item.productId.trim() : '',
        ).filter(Boolean))]
      : [];
    const productsById = new Map<string, CatalogProductData>();
    if (productIds.length > 0) {
      const refs = productIds.map((id) =>
        db.collection('stores').doc(storeId).collection('products').doc(id),
      );
      const snaps = await db.getAll(...refs);
      snaps.forEach((snap, i) => {
        if (snap.exists) productsById.set(productIds[i], snap.data() as CatalogProductData);
      });
    }

    const validated = validateCatalogOrder(cart, productsById, storeData.financialSettings);

    const newPendingOrder: Omit<PendingOrder, 'id'> = {
      storeId,
      customer: sanitizedCustomer,
      items: validated.items,
      subtotal: validated.subtotal,
      taxAmount: validated.taxAmount,
      serviceFeeAmount: validated.serviceFeeAmount,
      totalAmount: validated.totalAmount,
      deliveryMethod,
      paymentMethod,
      notes: typeof notes === 'string' ? notes.slice(0, 1000) : '',
      status: 'Baru',
      createdAt: new Date().toISOString(),
    };

    const newOrderRef = await db.collection('pendingOrders').add(newPendingOrder);

    return NextResponse.json({
      success: true,
      message: 'Pesanan berhasil dikirim ke kasir.',
      orderId: newOrderRef.id,
      // Total hasil hitung server, agar tampilan pelanggan sinkron
      // dengan yang tercatat di kasir.
      subtotal: validated.subtotal,
      taxAmount: validated.taxAmount,
      serviceFeeAmount: validated.serviceFeeAmount,
      totalAmount: validated.totalAmount,
      items: validated.items,
    });
  } catch (error) {
    if (error instanceof CatalogOrderError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error creating pending order:', error);
    return NextResponse.json({ error: 'Gagal membuat pesanan. Coba lagi.' }, { status: 500 });
  }
}
