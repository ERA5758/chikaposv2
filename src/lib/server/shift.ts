// Shift kasir + buku kas di server, di dalam transaksi pemanggil.
//
// Satu kasir maksimal satu shift terbuka: pointer
// stores/{storeId}/cashierShiftState/{uid} menunjuk shift terbukanya
// dan hanya diubah dalam transaksi buka/tutup shift, jadi dua buka
// bersamaan tidak bisa menghasilkan dua shift terbuka.
//
// Setiap kejadian uang kasir (penjualan, pelunasan, DP, retur,
// refund, pembayaran piutang) menulis satu baris cashMovements dan
// memperbarui total per metode di dokumen shift — dalam transaksi
// Firestore yang sama dengan mutasi uang/stoknya. Tanpa shift
// terbuka gerakan tetap tercatat (tanpa shiftId) kecuali toko
// menyalakan shiftSettings.requireShift, yang menolak mutasi uang
// kasir tanpa shift. Admin bisa mematikan pengaturan itu lagi atau
// menutup paksa shift kasir lain: tidak ada kunci permanen.

import type { Firestore } from 'firebase-admin/firestore';
import {
  addMovementToTotals,
  normalizeShiftTotals,
  type CashMovementKind,
  type CashierShift,
  type MoneyMethod,
  type ShiftTotals,
} from '@/lib/cashier';
import { PendingOrderApiError } from '@/lib/server/api-error';
import type { StoreCaller } from '@/lib/server/pending-orders';

export type OpenShift = {
  id: string;
  ref: FirebaseFirestore.DocumentReference;
  data: CashierShift;
};

export function shiftsRef(db: Firestore, storeId: string) {
  return db.collection('stores').doc(storeId).collection('cashierShifts');
}

export function shiftPointerRef(db: Firestore, storeId: string, uid: string) {
  return db.collection('stores').doc(storeId).collection('cashierShiftState').doc(uid);
}

/** Baca shift terbuka kasir ini (fase baca transaksi pemanggil). */
export async function readOpenShiftInTx(
  tx: FirebaseFirestore.Transaction,
  db: Firestore,
  storeId: string,
  uid: string,
): Promise<OpenShift | null> {
  const pointerSnap = await tx.get(shiftPointerRef(db, storeId, uid));
  const openShiftId = pointerSnap.data()?.openShiftId;
  if (typeof openShiftId !== 'string' || !openShiftId) return null;
  const ref = shiftsRef(db, storeId).doc(openShiftId);
  const snap = await tx.get(ref);
  if (!snap.exists) return null;
  const data = { id: snap.id, ...snap.data() } as CashierShift;
  if (data.status !== 'terbuka' || data.cashierUid !== uid) return null;
  return { id: snap.id, ref, data };
}

/**
 * Shift untuk mutasi uang kasir. `requireShift` dari dokumen toko:
 * menyala + tidak ada shift terbuka = tolak dengan petunjuk buka
 * shift; mati = boleh jalan tanpa shift (gerakan tetap tercatat).
 */
export async function resolveShiftForMoneyInTx(
  tx: FirebaseFirestore.Transaction,
  db: Firestore,
  input: { storeId: string; caller: StoreCaller; storeData: Record<string, unknown> },
): Promise<OpenShift | null> {
  const shift = await readOpenShiftInTx(tx, db, input.storeId, input.caller.uid);
  const requireShift =
    (input.storeData.shiftSettings as { requireShift?: unknown } | undefined)?.requireShift ===
    true;
  if (!shift && requireShift) {
    throw new PendingOrderApiError(
      'Shift kasir belum dibuka. Buka shift dulu di menu Shift Kasir sebelum menerima/mengeluarkan uang.',
      409,
    );
  }
  return shift;
}

export type CashMovementInput = {
  kind: CashMovementKind;
  method: MoneyMethod;
  /** Bertanda: positif masuk, negatif keluar. Nol dilewati. */
  amount: number;
  refType?: string;
  refId?: string;
  note?: string;
};

/**
 * Tulis baris buku kas + perbarui total shift (bila ada) dalam
 * transaksi pemanggil. Panggil sekali dengan semua gerakan mutasi
 * ini agar dokumen shift hanya diperbarui satu kali.
 */
export function recordCashMovements(
  tx: FirebaseFirestore.Transaction,
  db: Firestore,
  input: {
    storeId: string;
    caller: StoreCaller;
    shift: OpenShift | null;
    movements: CashMovementInput[];
    at?: Date;
  },
): void {
  const movements = input.movements.filter((movement) => movement.amount !== 0);
  if (movements.length === 0) return;
  const createdAt = (input.at ?? new Date()).toISOString();
  const movementsRef = db.collection('stores').doc(input.storeId).collection('cashMovements');
  let totals: ShiftTotals = normalizeShiftTotals(input.shift?.data.totals);
  for (const movement of movements) {
    const doc: Record<string, unknown> = {
      cashierUid: input.caller.uid,
      cashierName: input.caller.name,
      kind: movement.kind,
      method: movement.method,
      amount: Math.round(movement.amount),
      createdAt,
    };
    if (input.shift) doc.shiftId = input.shift.id;
    if (movement.refType) doc.refType = movement.refType;
    if (movement.refId) doc.refId = movement.refId;
    if (movement.note) doc.note = movement.note.slice(0, 500);
    tx.set(movementsRef.doc(), doc);
    totals = addMovementToTotals(totals, movement.method, Math.round(movement.amount));
  }
  if (input.shift) {
    tx.update(input.shift.ref, {
      totals,
      movementCount: (input.shift.data.movementCount ?? 0) + movements.length,
    });
  }
}
