import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/server/superadmin';
import { decideTopUp } from '@/lib/server/topup-approval';

// Verifikasi manual top-up (fallback bila deteksi mutasi GoPay
// belum jalan): GET daftar pending, POST { requestId, decision }.
export async function GET(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const snap = await gate.db
    .collection('topUpRequests')
    .where('status', '==', 'pending')
    .get();
  const requests = snap.docs
    .map((d) => ({ id: d.id, ...(d.data() as any) }))
    .sort((a, b) => String(a.requestedAt).localeCompare(String(b.requestedAt)));
  return NextResponse.json({ requests });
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
