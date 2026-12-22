import { NextRequest, NextResponse } from 'next/server';
import { FieldValue } from 'firebase-admin/firestore';
import { requireSuperAdmin, writeAuditLog } from '@/lib/server/superadmin';

// Aksi superadmin terhadap satu toko:
//   adjust-token        { amount, reason }   tambah/kurangi saldo token, tercatat
//   set-status          { status }           aktif/nonaktif (nonaktif = tidak bisa login)
//   extend-catalog      { months }           perpanjang langganan katalog
//   set-catalog-expiry  { expiry }           atur tanggal kedaluwarsa katalog
//   set-store-type      { storeType }        klasifikasi fnb|retail (null = kosongkan)
// Setiap aksi menulis superadminAuditLogs.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const { db, uid } = gate;
  const { id } = await params;

  const body = await req.json().catch(() => ({}));
  const storeRef = db.collection('stores').doc(id);
  const storeDoc = await storeRef.get();
  if (!storeDoc.exists) {
    return NextResponse.json({ error: 'Toko tidak ditemukan' }, { status: 404 });
  }
  const store = storeDoc.data() as any;

  try {
    switch (body.action) {
      case 'adjust-token': {
        const amount = Number(body.amount);
        const reason = String(body.reason || '').trim();
        if (!Number.isFinite(amount) || amount === 0) {
          return NextResponse.json({ error: 'Jumlah token tidak valid' }, { status: 400 });
        }
        if (!reason) {
          return NextResponse.json({ error: 'Alasan penyesuaian wajib diisi' }, { status: 400 });
        }
        // Transaksional: saldo dibaca ulang di dalam transaksi agar
        // penyesuaian bersamaan tidak saling menimpa dan saldo tidak
        // pernah negatif. Catatan masuk stores/{id}/tokenAdjustments
        // (rules: hanya server yang menulis).
        const result = await db.runTransaction(async (tx) => {
          const fresh = await tx.get(storeRef);
          if (!fresh.exists) return { error: 'Toko tidak ditemukan', status: 404 };
          const balanceBefore = Number(fresh.data()?.pradanaTokenBalance) || 0;
          if (balanceBefore + amount < 0) {
            return { error: 'Saldo token tidak boleh negatif', status: 400 };
          }
          tx.update(storeRef, { pradanaTokenBalance: FieldValue.increment(amount) });
          tx.set(storeRef.collection('tokenAdjustments').doc(), {
            amount,
            reason,
            balanceBefore,
            balanceAfter: balanceBefore + amount,
            actorUid: uid,
            createdAt: new Date().toISOString(),
          });
          return { balanceAfter: balanceBefore + amount };
        });
        if ('error' in result) {
          return NextResponse.json({ error: result.error }, { status: result.status });
        }
        await writeAuditLog(db, uid, 'adjust-token', { storeId: id, amount, reason });
        return NextResponse.json({ success: true, balanceAfter: result.balanceAfter });
      }

      case 'set-status': {
        if (body.status !== 'active' && body.status !== 'inactive') {
          return NextResponse.json({ error: 'Status tidak valid' }, { status: 400 });
        }
        // Toko nonaktif diblokir di auth-context saat sesi dimuat;
        // rules juga melindungi field status dari diubah klien toko.
        await storeRef.update({ status: body.status });
        await writeAuditLog(db, uid, 'set-store-status', { storeId: id, status: body.status });
        return NextResponse.json({ success: true });
      }

      case 'extend-catalog': {
        const months = Number(body.months);
        if (!Number.isInteger(months) || months < 1 || months > 36) {
          return NextResponse.json({ error: 'Jumlah bulan tidak valid (1-36)' }, { status: 400 });
        }
        const now = new Date();
        const current = store.catalogSubscriptionExpiry
          ? new Date(store.catalogSubscriptionExpiry)
          : null;
        const base = current && current > now ? current : now;
        base.setMonth(base.getMonth() + months);
        const expiry = base.toISOString();
        await storeRef.update({ catalogSubscriptionExpiry: expiry });
        await writeAuditLog(db, uid, 'extend-catalog', { storeId: id, months, expiry });
        return NextResponse.json({ success: true, catalogSubscriptionExpiry: expiry });
      }

      case 'set-catalog-expiry': {
        const expiry = body.expiry ? new Date(body.expiry) : null;
        if (!expiry || Number.isNaN(expiry.getTime())) {
          return NextResponse.json({ error: 'Tanggal tidak valid' }, { status: 400 });
        }
        await storeRef.update({ catalogSubscriptionExpiry: expiry.toISOString() });
        await writeAuditLog(db, uid, 'set-catalog-expiry', {
          storeId: id,
          expiry: expiry.toISOString(),
        });
        return NextResponse.json({ success: true, catalogSubscriptionExpiry: expiry.toISOString() });
      }

      case 'set-store-type': {
        // F&B + retail berbagi koleksi stores; toko lama tanpa
        // storeType diklasifikasi manual dari panel, tidak ditebak.
        if (body.storeType !== 'fnb' && body.storeType !== 'retail' && body.storeType !== null) {
          return NextResponse.json({ error: 'Jenis toko tidak valid' }, { status: 400 });
        }
        const previous = store.storeType === 'fnb' || store.storeType === 'retail' ? store.storeType : null;
        if (body.storeType === null) {
          await storeRef.update({ storeType: FieldValue.delete() });
        } else {
          await storeRef.update({ storeType: body.storeType });
        }
        await writeAuditLog(db, uid, 'set-store-type', {
          storeId: id, storeType: body.storeType, previousStoreType: previous,
        });
        return NextResponse.json({ success: true, storeType: body.storeType });
      }

      default:
        return NextResponse.json({ error: 'Aksi tidak dikenal' }, { status: 400 });
    }
  } catch (error) {
    console.error('Superadmin store action error:', error);
    return NextResponse.json({ error: 'Aksi gagal dijalankan' }, { status: 500 });
  }
}
