import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from './firebase-admin';

// Gerbang semua API panel superadmin.
// Pengguna dinyatakan superadmin bila custom claim role-nya
// 'superadmin' ATAU dokumen users/{uid} berperan superadmin dan aktif.
// Custom claim diset lewat scripts/set-superadmin.mjs.
export async function requireSuperAdmin(req: NextRequest) {
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return { error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  const { auth, db } = getFirebaseAdmin();

  let decoded;
  try {
    decoded = await auth.verifyIdToken(authorization.split('Bearer ')[1]);
  } catch {
    return { error: NextResponse.json({ error: 'Token tidak valid' }, { status: 401 }) };
  }

  if (decoded.role !== 'superadmin') {
    const userDoc = await db.collection('users').doc(decoded.uid).get();
    const data = userDoc.data();
    if (!userDoc.exists || data?.role !== 'superadmin' || data?.status !== 'active') {
      return { error: NextResponse.json({ error: 'Khusus superadmin' }, { status: 403 }) };
    }
  }

  return { uid: decoded.uid, auth, db };
}

// Catatan audit setiap aksi superadmin yang mengubah data platform.
export async function writeAuditLog(
  db: FirebaseFirestore.Firestore,
  actorUid: string,
  action: string,
  details: Record<string, unknown>,
) {
  await db.collection('superadminAuditLogs').add({
    actorUid,
    action,
    details,
    createdAt: new Date().toISOString(),
  });
}
