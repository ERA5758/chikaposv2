import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/server/superadmin';

export async function GET(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const { db } = gate;

  try {
    const [storesSnap, usersSnap] = await Promise.all([
      db.collection('stores').get(),
      db.collection('users').select('name', 'email', 'role', 'status', 'storeId').get(),
    ]);

    const users = usersSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as any[];
    const userById = new Map(users.map((u) => [u.id, u]));

    const stores = storesSnap.docs.map((doc) => {
      const s = doc.data() as any;
      const employees = users.filter((u) => u.storeId === doc.id);
      const admin = (s.adminUids || []).map((uid: string) => userById.get(uid)).find(Boolean);
      return {
        id: doc.id,
        name: s.name,
        location: s.location,
        status: s.status ?? 'active',
        // Satu Firestore F&B + retail; kosong = belum terklasifikasi.
        storeType: s.storeType === 'fnb' || s.storeType === 'retail' ? s.storeType : null,
        pradanaTokenBalance: s.pradanaTokenBalance ?? 0,
        catalogSlug: s.catalogSlug ?? null,
        catalogSubscriptionExpiry: s.catalogSubscriptionExpiry ?? null,
        createdAt: s.createdAt ?? null,
        adminName: admin?.name ?? null,
        adminEmail: admin?.email ?? null,
        employeeCount: employees.length,
      };
    });

    stores.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
    return NextResponse.json({ stores });
  } catch (error) {
    console.error('Superadmin stores error:', error);
    return NextResponse.json({ error: 'Gagal memuat daftar toko' }, { status: 500 });
  }
}
