import { NextRequest, NextResponse } from 'next/server';
import { handleWaSignup } from '@/lib/server/wa-signup';
import { siteUrl } from '@/lib/site-url';

// POST /api/wa-signup — server-to-server untuk AI CS Mira Hub:
// buat akun + toko trial Chika POS Retail dari chat WhatsApp,
// pelanggan set password sendiri lewat tautan yang dikembalikan.
// Kontrak + keamanan: lihat src/lib/server/wa-signup.ts.
export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const dailyLimit = Number.parseInt(process.env.WA_SIGNUP_DAILY_LIMIT || '', 10);
  const result = await handleWaSignup(body, {
    secretHeader: req.headers.get('x-wa-signup-secret'),
    envSecret: process.env.WA_SIGNUP_SECRET,
    loginUrl: `${siteUrl()}/login`,
    dailyLimit: Number.isFinite(dailyLimit) && dailyLimit > 0
      ? dailyLimit
      : undefined,
  });
  return NextResponse.json(result.body, { status: result.httpStatus });
}
