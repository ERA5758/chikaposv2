import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  applyPendingAction,
  notifyOrderReady,
  PendingOrderApiError,
  requireStoreCaller,
  type PendingActionInput,
} from '@/lib/server/pending-orders';

// Aksi kasir atas pending order: transisi status, batal beralasan,
// catat DP, klaim proses. Semua transaksional di server.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { db } = getFirebaseAdmin();
  try {
    const { id } = await params;
    const caller = await requireStoreCaller(req);
    const payload = (await req.json().catch(() => null)) as PendingActionInput | null;
    if (!payload || typeof payload.action !== 'string') {
      return NextResponse.json({ error: 'Aksi tidak sah.' }, { status: 400 });
    }

    const updated = await applyPendingAction(db, id, caller, payload);

    // WA "siap diambil/dikirim" otomatis dari nomor WhatsApp toko
    // lewat MiraHub; gagal/belum terhubung tidak menggagalkan
    // perubahan status yang sudah tersimpan, statusnya jelas
    // dikembalikan ke kasir (wa.me manual tetap tersedia).
    let whatsappSent = false;
    let whatsappStatus: string | null = null;
    let whatsappMessage: string | null = null;
    if (
      payload.action === 'transition' &&
      (updated.status === 'Siap Diambil' || updated.status === 'Siap Dikirim')
    ) {
      const wa = await notifyOrderReady(db, updated);
      whatsappSent = wa.sent;
      whatsappStatus = wa.status;
      whatsappMessage = wa.message;
    }

    return NextResponse.json({
      success: true,
      order: updated,
      whatsappSent,
      whatsappStatus,
      whatsappMessage,
    });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Error applying pending order action:', error);
    return NextResponse.json({ error: 'Gagal memproses pesanan. Coba lagi.' }, { status: 500 });
  }
}
