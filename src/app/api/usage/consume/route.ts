import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { consumeUsage } from '@/lib/server/subscription';
import type { UsageKind } from '@/lib/subscription-plans';

/** Catat 1 pemakaian kuota (whatsapp|ai) sebelum fitur dijalankan. */
export async function POST(req: NextRequest) {
  const { auth } = getFirebaseAdmin();
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  try {
    await auth.verifyIdToken(authorization.split('Bearer ')[1]);
    const { storeId, kind } = await req.json();
    if (!storeId || !['whatsapp', 'ai'].includes(kind)) {
      return NextResponse.json({ error: 'storeId dan kind (whatsapp|ai) diperlukan.' }, { status: 400 });
    }
    const result = await consumeUsage(storeId, kind as UsageKind);
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Gagal mencatat pemakaian.';
    return NextResponse.json({ error: message }, { status: 402 });
  }
}
