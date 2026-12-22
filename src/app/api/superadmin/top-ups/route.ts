import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/server/superadmin';
import { decideTopUp } from '@/lib/server/topup-approval';

// Daftar pengajuan top-up untuk panel superadmin.
// GET ?status=pending|disetujui|ditolak (tanpa parameter = semua).
// Koleksi bersama F&B + retail: status F&B 'completed'/'rejected'
// ikut terbaca pada filter disetujui/ditolak.
// POST { requestId, decision } dipertahankan dari halaman
// /superadmin-qris lama; panel memakai POST /top-ups/[id].
// Keduanya lewat decideTopUp yang sama (transaksional anti-dobel,
// audit log di dalamnya).
const STATUS_GROUPS: Record<string, string[]> = {
  pending: ['pending'],
  disetujui: ['disetujui', 'completed'],
  completed: ['disetujui', 'completed'],
  ditolak: ['ditolak', 'rejected'],
  rejected: ['ditolak', 'rejected'],
};

export async function GET(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const { db } = gate;

  const status = req.nextUrl.searchParams.get('status');
  try {
    const [snap, storesSnap] = await Promise.all([
      db.collection('topUpRequests').get(),
      db.collection('stores').select('storeType').get(),
    ]);
    // Asal top-up diturunkan dari jenis tokonya (koleksi bersama
    // F&B + retail); toko tak ditemukan/belum terklasifikasi = null.
    // Kode unik dipertahankan per produk: retail 7000-7999, F&B 100-999.
    const storeTypeById = new Map(
      storesSnap.docs.map((doc) => {
        const t = doc.data().storeType;
        return [doc.id, t === 'fnb' || t === 'retail' ? t : null] as const;
      }),
    );
    const topUps = snap.docs
      .map((doc) => ({
        id: doc.id,
        ...doc.data(),
        storeType: storeTypeById.get(doc.data().storeId) ?? null,
      }) as any)
      .filter((t) => !status || !STATUS_GROUPS[status] || STATUS_GROUPS[status].includes(t.status))
      .sort((a, b) => {
        // Pending paling atas, lalu terbaru.
        if ((a.status === 'pending') !== (b.status === 'pending')) {
          return a.status === 'pending' ? -1 : 1;
        }
        return String(b.requestedAt || '').localeCompare(String(a.requestedAt || ''));
      });
    return NextResponse.json({ topUps });
  } catch (error) {
    console.error('Superadmin top-ups error:', error);
    return NextResponse.json({ error: 'Gagal memuat pengajuan top-up' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const body = await req.json().catch(() => ({}));
  const decision = body.decision === 'reject' ? 'reject' : 'approve';
  if (!body.requestId) {
    return NextResponse.json({ error: 'requestId diperlukan' }, { status: 400 });
  }
  const result = await decideTopUp(gate.db, String(body.requestId), decision, gate.uid);
  return NextResponse.json(result, { status: result.status });
}
