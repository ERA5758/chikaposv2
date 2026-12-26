// Otorisasi aktor Follow Up Pesanan Cerdas Retail (server saja):
// hanya anggota aktif toko pemilik transaksi (karyawan toko itu
// atau admin di adminUids). Isolasi antar-toko dijaga storeId
// transaksi; data pelanggan/item diambil server dari transaksi,
// tidak dipercaya dari klien.

import type { Firestore } from 'firebase-admin/firestore';

type StoreData = Record<string, unknown>;

export interface FollowUpActorContext {
  store: StoreData;
  transaction: StoreData;
  user: StoreData;
  isStoreAdmin: boolean;
}

export function isStoreMember(
  user: StoreData | null,
  store: StoreData,
  uid: string,
  storeId: string,
): boolean {
  if (!user || user.status !== 'active') return false;
  return (
    user.storeId === storeId ||
    (Array.isArray(store.adminUids) && store.adminUids.includes(uid))
  );
}

/** Owner/admin toko: peran admin anggota toko, atau terdaftar di
 * adminUids. Kasir tidak termasuk; superadmin platform juga tidak
 * (persetujuan tarif adalah keputusan pemilik toko). */
export function isStoreOwnerAdmin(
  user: StoreData | null,
  store: StoreData,
  uid: string,
  storeId: string,
): boolean {
  if (!user || user.status !== 'active') return false;
  if (Array.isArray(store.adminUids) && store.adminUids.includes(uid)) return true;
  return user.storeId === storeId && user.role === 'admin';
}

export async function loadFollowUpActorContext(
  db: Firestore,
  uid: string,
  storeId: string,
  transactionId: string,
): Promise<
  | { ok: true; ctx: FollowUpActorContext }
  | { ok: false; status: number; error: string }
> {
  const [userSnap, txSnap, storeSnap] = await Promise.all([
    db.collection('users').doc(uid).get(),
    db.collection('stores').doc(storeId).collection('transactions').doc(transactionId).get(),
    db.collection('stores').doc(storeId).get(),
  ]);
  const user = userSnap.exists ? (userSnap.data() as StoreData) : null;
  if (!user || user.status !== 'active') {
    return { ok: false, status: 403, error: 'Akun tidak aktif atau tidak ditemukan.' };
  }
  if (!txSnap.exists || !storeSnap.exists) {
    return { ok: false, status: 404, error: 'Transaksi tidak ditemukan.' };
  }
  const transaction = txSnap.data() as StoreData;
  const store = storeSnap.data() as StoreData;
  if (transaction.storeId && transaction.storeId !== storeId) {
    return { ok: false, status: 404, error: 'Transaksi tidak ditemukan.' };
  }
  if (store.storeType && store.storeType !== 'retail') {
    return { ok: false, status: 403, error: 'Toko ini bukan toko Chika POS retail.' };
  }
  if (!isStoreMember(user, store, uid, storeId)) {
    return {
      ok: false,
      status: 403,
      error: 'Anda tidak berhak memakai follow up untuk pesanan toko lain.',
    };
  }
  return {
    ok: true,
    ctx: {
      store,
      transaction,
      user,
      isStoreAdmin: isStoreOwnerAdmin(user, store, uid, storeId),
    },
  };
}
