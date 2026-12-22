import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/server/superadmin';

export async function GET(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const { db } = gate;

  try {
    const [storesSnap, usersCount, pendingTopUpsSnap] = await Promise.all([
      db.collection('stores').get(),
      db.collection('users').count().get(),
      db.collection('topUpRequests').where('status', '==', 'pending').get(),
    ]);

    const stores = storesSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as any[];
    const totalTokenBalance = stores.reduce(
      (sum, s) => sum + (typeof s.pradanaTokenBalance === 'number' ? s.pradanaTokenBalance : 0),
      0,
    );

    // Transaksi dibaca per subkoleksi toko, bukan collectionGroup:
    // query collectionGroup butuh index khusus yang belum tentu ada
    // di project Firebase, dan itu membuat ringkasan gagal total.
    const monthlyRevenue: { month: string; revenue: number; transactions: number }[] = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date();
      d.setMonth(d.getMonth() - i);
      monthlyRevenue.push({
        month: d.toLocaleDateString('id-ID', { month: 'short', year: 'numeric' }),
        revenue: 0,
        transactions: 0,
      });
    }
    let totalTransactions = 0;
    let totalRevenue = 0;
    const now = new Date();
    await Promise.all(
      storesSnap.docs.map(async (storeDoc) => {
        const txSnap = await storeDoc.ref
          .collection('transactions')
          .select('totalAmount', 'createdAt')
          .get();
        for (const doc of txSnap.docs) {
          const data = doc.data();
          const amount = typeof data.totalAmount === 'number' ? data.totalAmount : 0;
          totalTransactions += 1;
          totalRevenue += amount;
          const created = new Date(data.createdAt);
          if (Number.isNaN(created.getTime())) continue;
          const index = 5 - ((now.getFullYear() - created.getFullYear()) * 12 +
            (now.getMonth() - created.getMonth()));
          if (index >= 0 && index < 6) {
            monthlyRevenue[index].revenue += amount;
            monthlyRevenue[index].transactions += 1;
          }
        }
      }),
    );

    const storeTypeById = new Map(
      stores.map((s) => [s.id, s.storeType === 'fnb' || s.storeType === 'retail' ? s.storeType : null]),
    );
    const pendingTopUps = pendingTopUpsSnap.docs
      .map((doc) => ({ id: doc.id, ...doc.data(), storeType: storeTypeById.get(doc.data().storeId) ?? null }) as any)
      .sort((a, b) => String(b.requestedAt).localeCompare(String(a.requestedAt)))
      .slice(0, 5);

    const recentStores = [...stores]
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))
      .slice(0, 5)
      .map((s) => ({
        id: s.id,
        name: s.name,
        location: s.location,
        pradanaTokenBalance: s.pradanaTokenBalance ?? 0,
        catalogSlug: s.catalogSlug ?? null,
        catalogSubscriptionExpiry: s.catalogSubscriptionExpiry ?? null,
        status: s.status ?? 'active',
        storeType: s.storeType === 'fnb' || s.storeType === 'retail' ? s.storeType : null,
        createdAt: s.createdAt ?? null,
      }));

    return NextResponse.json({
      totalStores: stores.length,
      // Satu panel untuk F&B + retail (Firestore bersama).
      storeTypeCounts: {
        fnb: stores.filter((s) => s.storeType === 'fnb').length,
        retail: stores.filter((s) => s.storeType === 'retail').length,
        unclassified: stores.filter((s) => s.storeType !== 'fnb' && s.storeType !== 'retail').length,
      },
      activeStores: stores.filter((s) => (s.status ?? 'active') === 'active').length,
      totalUsers: usersCount.data().count,
      totalTokenBalance,
      totalTransactions,
      totalRevenue,
      monthlyRevenue,
      pendingTopUpCount: pendingTopUpsSnap.size,
      pendingTopUps,
      recentStores,
    });
  } catch (error) {
    console.error('Superadmin overview error:', error);
    return NextResponse.json(
      { error: `Gagal memuat ringkasan platform: ${(error as Error).message}` },
      { status: 500 },
    );
  }
}
