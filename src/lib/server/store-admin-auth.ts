import type { Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';

// Otorisasi admin toko untuk API langganan: pemilik/admin toko
// (adminUids atau pengguna admin toko itu) atau superadmin platform.
// Kasir tidak bisa checkout/melihat riwayat langganan.

export interface StoreAdminContext {
  uid: string;
  db: Firestore;
  store: Record<string, any>;
}

export async function requireStoreAdmin(
  req: Request,
  storeId: string,
): Promise<{ ok: true; ctx: StoreAdminContext } | { ok: false; status: number; error: string }> {
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Sesi tidak valid, silakan login lagi.' };
  }
  if (!storeId) return { ok: false, status: 400, error: 'storeId diperlukan.' };
  const { auth, db } = getFirebaseAdmin();
  let uid: string;
  let roleClaim: unknown;
  try {
    const decoded = await auth.verifyIdToken(authorization.split('Bearer ')[1]);
    uid = decoded.uid;
    roleClaim = (decoded as Record<string, unknown>).role;
  } catch {
    return { ok: false, status: 401, error: 'Sesi tidak valid, silakan login lagi.' };
  }
  const [userDoc, storeDoc] = await Promise.all([
    db.collection('users').doc(uid).get(),
    db.collection('stores').doc(storeId).get(),
  ]);
  if (!storeDoc.exists) return { ok: false, status: 404, error: 'Toko tidak ditemukan.' };
  const store = storeDoc.data() ?? {};
  if (store.storeType && store.storeType !== 'retail') {
    return { ok: false, status: 403, error: 'Toko ini bukan toko Chika POS retail.' };
  }
  const user = userDoc.data() ?? {};
  const isSuperadmin = roleClaim === 'superadmin' || user.role === 'superadmin';
  const isStoreAdmin =
    (Array.isArray(store.adminUids) && store.adminUids.includes(uid)) ||
    (user.storeId === storeId && user.role === 'admin');
  if (!isSuperadmin && (!userDoc.exists || user.status !== 'active' || !isStoreAdmin)) {
    return { ok: false, status: 403, error: 'Hanya admin toko yang bisa mengelola langganan.' };
  }
  return { ok: true, ctx: { uid, db, store } };
}
