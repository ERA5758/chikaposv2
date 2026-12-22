import { NextRequest, NextResponse } from 'next/server';
import { AggregateField } from 'firebase-admin/firestore';
import { requireSuperAdmin } from '@/lib/server/superadmin';

// Detail satu toko untuk panel superadmin: profil toko, karyawan,
// riwayat top-up & penyesuaian token, total transaksi/pendapatan.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const { db } = gate;
  const { id } = await params;

  try {
    const storeRef = db.collection('stores').doc(id);
    const [storeDoc, employeesSnap, topUpsSnap, txAggregate, adjustmentsSnap] = await Promise.all([
      storeRef.get(),
      db.collection('users').where('storeId', '==', id).get(),
      storeRef.collection('topUpRequests').get(),
      storeRef.collection('transactions')
        .aggregate({ count: AggregateField.count(), revenue: AggregateField.sum('totalAmount') })
        .get(),
      storeRef.collection('tokenAdjustments').get(),
    ]);

    if (!storeDoc.exists) {
      return NextResponse.json({ error: 'Toko tidak ditemukan' }, { status: 404 });
    }

    const byDateDesc = (field: string) => (a: any, b: any) =>
      String(b[field] || '').localeCompare(String(a[field] || ''));

    // Admin toko lama mungkin belum punya storeId di dokumen user-nya;
    // sertakan juga yang terdaftar di adminUids toko ini.
    const store = storeDoc.data() as any;
    const employees = employeesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as any[];
    const knownIds = new Set(employees.map((u) => u.id));
    const missingAdminUids = ((store.adminUids || []) as string[]).filter((uid) => !knownIds.has(uid));
    if (missingAdminUids.length > 0) {
      const adminDocs = await Promise.all(
        missingAdminUids.map((uid) => db.collection('users').doc(uid).get()),
      );
      for (const doc of adminDocs) {
        if (doc.exists) employees.push({ id: doc.id, ...doc.data() });
      }
    }

    return NextResponse.json({
      store: { id: storeDoc.id, ...store },
      // Hanya field tampilan; jangan kirim seluruh dokumen user.
      employees: employees.map((u) => ({
        id: u.id,
        name: u.name ?? null,
        email: u.email ?? null,
        whatsapp: u.whatsapp ?? null,
        role: u.role ?? null,
        status: u.status ?? null,
      })),
      topUps: topUpsSnap.docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .sort(byDateDesc('requestedAt'))
        .slice(0, 20),
      tokenAdjustments: adjustmentsSnap.docs
        .map((doc) => ({ id: doc.id, ...doc.data() }))
        .sort(byDateDesc('createdAt'))
        .slice(0, 20),
      totalTransactions: txAggregate.data().count,
      totalRevenue: txAggregate.data().revenue ?? 0,
    });
  } catch (error) {
    console.error('Superadmin store detail error:', error);
    return NextResponse.json({ error: 'Gagal memuat detail toko' }, { status: 500 });
  }
}
