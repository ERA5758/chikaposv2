import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';

// Data supplier retail lewat server (admin saja). Koleksi
// stores/{storeId}/suppliers; rules: anggota toko membaca, tulis
// hanya server. Supplier yang sudah punya riwayat pembelian tidak
// bisa dihapus (jejak hutang), ubah datanya saja.

type Payload = Record<string, unknown>;

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function fail(message: string, status = 400): never {
  throw new PendingOrderApiError(message, status);
}

export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as Payload | null;
    if (!payload || typeof payload !== 'object') fail('Data supplier tidak sah.');
    const storeId = str(payload.storeId, 128);
    const action = str(payload.action, 32);
    if (!storeId) fail('Toko tidak sah.');
    const caller = await requireStoreCaller(req, storeId);
    if (caller.role !== 'admin' && !caller.isSuperAdmin) {
      fail('Hanya admin yang boleh mengelola supplier.', 403);
    }
    const storeRef = db.collection('stores').doc(storeId);
    const suppliersRef = storeRef.collection('suppliers');
    const now = new Date().toISOString();

    if (action === 'create' || action === 'update') {
      const name = str(payload.name, 200);
      if (name.length < 2) fail('Nama supplier minimal 2 karakter.');
      const doc: Record<string, unknown> = {
        name,
        contactName: str(payload.contactName, 100),
        whatsapp: str(payload.whatsapp, 32),
        address: str(payload.address, 500),
        notes: str(payload.notes, 1000),
        updatedAt: now,
      };
      if (action === 'create') {
        const ref = suppliersRef.doc();
        await ref.set({ ...doc, createdAt: now });
        return NextResponse.json({ success: true, supplierId: ref.id });
      }
      const supplierId = str(payload.supplierId, 128);
      if (!supplierId) fail('Supplier tidak sah.');
      const ref = suppliersRef.doc(supplierId);
      const snap = await ref.get();
      if (!snap.exists) fail('Supplier tidak ditemukan.', 404);
      await ref.update(doc);
      // Nama supplier di pembelian lama adalah snapshot; tidak diubah.
      return NextResponse.json({ success: true, supplierId });
    }

    if (action === 'delete') {
      const supplierId = str(payload.supplierId, 128);
      if (!supplierId) fail('Supplier tidak sah.');
      await db.runTransaction(async (tx) => {
        const ref = suppliersRef.doc(supplierId);
        const snap = await tx.get(ref);
        if (!snap.exists) fail('Supplier tidak ditemukan.', 404);
        const purchases = await tx.get(
          storeRef.collection('purchases').where('supplierId', '==', supplierId).limit(1),
        );
        if (!purchases.empty) {
          fail(
            'Supplier ini sudah punya riwayat pembelian/hutang, tidak bisa dihapus.',
            409,
          );
        }
        tx.delete(ref);
      });
      return NextResponse.json({ success: true });
    }

    fail('Aksi tidak dikenal.');
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Supplier mutation failed:', error);
    return NextResponse.json({ error: 'Gagal menyimpan supplier. Coba lagi.' }, { status: 500 });
  }
}
