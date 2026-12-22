import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin } from '@/lib/server/superadmin';
import { getR2Config, parseRetailProofKey, presignR2Url, signProofUrl } from '@/lib/server/r2';

// URL baca sementara (10 menit) untuk bukti top-up privat di
// Cloudflare R2. Satu panel untuk Chika POS F&B + retail
// (Firestore bersama), jadi dua pola kunci bukti top-up diterima:
//   retail/topups/{storeId}/...   bukti retail (signProofUrl)
//   top-up-proofs/...             bukti F&B (pola panel F&B lama)
// Selain itu ditolak. Bukti lama berupa URL Firebase Storage
// dibuka panel langsung, tidak lewat endpoint ini.
// Tanpa env R2_* balas 501 jujur.
const FNB_PROOF_KEY_PATTERN = /^top-up-proofs\/[A-Za-z0-9][A-Za-z0-9._/-]*$/;

export async function GET(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;

  const cfg = getR2Config();
  if (!cfg) {
    return NextResponse.json({ error: 'Cloudflare R2 belum dikonfigurasi.' }, { status: 501 });
  }

  const key = req.nextUrl.searchParams.get('key') || '';

  // Bukti retail: validasi + tanda tangan dari modul R2 retail.
  if (parseRetailProofKey(key)) {
    const url = signProofUrl(key, 600);
    if (!url) {
      return NextResponse.json({ error: 'Cloudflare R2 belum dikonfigurasi.' }, { status: 501 });
    }
    return NextResponse.json({ url });
  }

  // Bukti F&B: hanya folder bukti top-up F&B, tanpa traversal.
  if (
    key.length <= 512 &&
    !key.includes('..') &&
    !key.includes('\\') &&
    FNB_PROOF_KEY_PATTERN.test(key)
  ) {
    return NextResponse.json({ url: presignR2Url(cfg, 'GET', key, 600) });
  }

  return NextResponse.json({ error: 'Kunci tidak valid' }, { status: 400 });
}
