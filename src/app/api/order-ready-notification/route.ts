import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { requireAuth } from '@/lib/server/auth';
import { getOrderReadyFollowUp } from '@/ai/flows/order-ready-follow-up';
import { loadFollowUpActorContext } from '@/lib/server/follow-up-context';
import { sendStoreWhatsapp } from '@/lib/server/store-whatsapp';
import { normalizeWhatsappPhone } from '@/lib/order-follow-up-core';

// Notifikasi "pesanan siap" lama dari daftar transaksi (26 Des
// 2026 dimigrasikan): pengirim nomor WhatsApp toko sendiri lewat
// MiraHub, bukan gateway nomor pusat. Data toko/transaksi/nomor
// pelanggan diambil server dan hanya anggota toko pemilik
// transaksi yang boleh memicu (isolasi antar-toko); badan lama
// { transaction, customer, store } hanya dibaca id-nya. Kuota
// terhitung kuota WhatsApp MiraHub toko sekali — potongan kuota
// lokal lama dihapus agar tidak dobel. Belum terhubung/pairing =
// status gagal jelas, tidak dikirim dari nomor mana pun.
// Idempoten per transaksi.

export async function POST(req: NextRequest) {
  const authResult = await requireAuth(req);
  if (!authResult.ok) return authResult.response;
  const payload = (await req.json().catch(() => null)) as
    | Record<string, any>
    | null;
  const storeId = String(payload?.storeId || payload?.store?.id || '').trim();
  const transactionId = String(
    payload?.transactionId || payload?.transaction?.id || '',
  ).trim();
  if (!storeId || !transactionId) {
    return NextResponse.json(
      { error: 'storeId dan transactionId wajib diisi.' },
      { status: 400 },
    );
  }

  try {
    const { db } = getFirebaseAdmin();
    const loaded = await loadFollowUpActorContext(
      db,
      authResult.uid,
      storeId,
      transactionId,
    );
    if (!loaded.ok) {
      return NextResponse.json({ error: loaded.error }, { status: loaded.status });
    }
    const { store, transaction } = loaded.ctx;

    let customerPhone = normalizeWhatsappPhone(transaction.customerPhone);
    const customerId =
      typeof transaction.customerId === 'string' ? transaction.customerId : '';
    if (!customerPhone && customerId && customerId !== 'N/A') {
      const snap = await db
        .collection('stores')
        .doc(storeId)
        .collection('customers')
        .doc(customerId)
        .get();
      if (snap.exists) {
        customerPhone = normalizeWhatsappPhone(snap.data()?.phone);
      }
    }
    if (!customerPhone) {
      return NextResponse.json(
        {
          success: false,
          status: 'no_phone',
          error: `Pelanggan "${String(transaction.customerName || '')}" tidak memiliki nomor WhatsApp.`,
        },
        { status: 412 },
      );
    }

    const now = new Date();
    const currentTime = `${now.getHours().toString().padStart(2, '0')}:${now
      .getMinutes()
      .toString()
      .padStart(2, '0')}`;
    const items = Array.isArray(transaction.items) ? transaction.items : [];
    const { followUpMessage: text } = await getOrderReadyFollowUp({
      customerName: String(transaction.customerName || 'Pelanggan'),
      storeName: String(store.name || 'Toko'),
      itemsOrdered: items.map((item: any) => String(item?.productName || '')),
      currentTime,
      notificationStyle:
        (store.receiptSettings as any)?.notificationStyle || 'fakta',
    });

    const wa = await sendStoreWhatsapp(db, {
      storeId,
      to: customerPhone,
      message: text,
      kind: 'order_ready_notification',
      eventId: transactionId,
    });
    const httpStatus = wa.sent
      ? 200
      : wa.status === 'not_connected' || wa.status === 'not_paired'
        ? 409
        : wa.status === 'quota_exceeded'
          ? 429
          : wa.status === 'invalid_number' || wa.status === 'no_phone'
            ? 422
            : 502;
    return NextResponse.json(
      {
        success: wa.sent,
        status: wa.status,
        message: wa.message,
        ...(wa.sent ? {} : { error: wa.message }),
      },
      { status: httpStatus },
    );
  } catch (error) {
    console.error('Error in sendOrderReadyNotification:', error);
    return NextResponse.json(
      { error: 'Gagal mengirim notifikasi WhatsApp.' },
      { status: 500 },
    );
  }
}
