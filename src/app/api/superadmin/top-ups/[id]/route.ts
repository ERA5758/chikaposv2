import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/server/superadmin';
import { decideTopUp } from '@/lib/server/topup-approval';

// Verifikasi manual top-up oleh superadmin. Logika transaksionalnya
// sama dengan verifikasi otomatis mutasi GoPay (topup-approval.ts):
// status pending diperiksa di dalam transaksi, token bertambah tepat
// satu kali, audit log tertulis di sana.
export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const { db, uid } = gate;
  const { id } = await params;

  const body = await req.json().catch(() => ({}));
  if (body.action !== 'approve' && body.action !== 'reject') {
    return NextResponse.json({ error: 'Aksi tidak dikenal' }, { status: 400 });
  }

  try {
    const result = await decideTopUp(db, id, body.action, uid);
    if (result.status !== 200) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return NextResponse.json({
      success: true,
      // Istilah status retail, bukan completed/rejected ala F&B.
      status: body.action === 'approve' ? 'disetujui' : 'ditolak',
    });
  } catch (error) {
    console.error('Superadmin top-up action error:', error);
    return NextResponse.json({ error: 'Verifikasi top-up gagal' }, { status: 500 });
  }
}
