import { NextRequest, NextResponse } from 'next/server';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { getFirebaseAdmin } from './firebase-admin';

// Penjaga auth API route server: wajib header
// Authorization: Bearer <idToken> Firebase yang valid. Tanpa
// header -> 401 tanpa menyentuh Admin SDK.

export type AuthResult =
  | { ok: true; uid: string; decoded: DecodedIdToken }
  | { ok: false; response: NextResponse };

export async function requireAuth(req: NextRequest): Promise<AuthResult> {
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unauthorized: token login diperlukan.' },
        { status: 401 },
      ),
    };
  }
  const idToken = authorization.slice('Bearer '.length).trim();
  if (!idToken) {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unauthorized: token login diperlukan.' },
        { status: 401 },
      ),
    };
  }
  try {
    const { auth } = getFirebaseAdmin();
    const decoded = await auth.verifyIdToken(idToken);
    return { ok: true, uid: decoded.uid, decoded };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { error: 'Unauthorized: token login tidak valid.' },
        { status: 401 },
      ),
    };
  }
}
