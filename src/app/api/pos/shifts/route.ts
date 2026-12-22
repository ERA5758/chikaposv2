import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PendingOrderApiError, requireStoreCaller } from '@/lib/server/pending-orders';
import {
  emptyShiftTotals,
  normalizeShiftTotals,
  shiftReconciliation,
  type CashierShift,
} from '@/lib/cashier';
import { readOpenShiftInTx, shiftPointerRef, shiftsRef } from '@/lib/server/shift';

// Shift kasir: buka (modal awal), tutup (hitung uang fisik +
// rekonsiliasi per metode), tutup paksa oleh admin, dan pengaturan
// wajib-shift toko. Semua transaksional; satu kasir satu shift
// terbuka lewat pointer cashierShiftState/{uid}.
export async function POST(req: NextRequest) {
  const { db } = getFirebaseAdmin();
  try {
    const payload = (await req.json().catch(() => null)) as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json({ error: 'Data shift tidak sah.' }, { status: 400 });
    }
    const storeId = typeof payload.storeId === 'string' ? payload.storeId.trim() : '';
    const action = typeof payload.action === 'string' ? payload.action : '';
    if (!storeId) return NextResponse.json({ error: 'Toko tidak sah.' }, { status: 400 });
    const caller = await requireStoreCaller(req, storeId);
    const isAdmin = caller.role === 'admin' || caller.isSuperAdmin;
    const now = new Date();

    if (action === 'open') {
      const openingCash = payload.openingCash;
      if (
        typeof openingCash !== 'number' ||
        !Number.isInteger(openingCash) ||
        openingCash < 0
      ) {
        return NextResponse.json(
          { error: 'Modal awal kas harus bilangan bulat ≥ 0.' },
          { status: 400 },
        );
      }
      const note = typeof payload.note === 'string' ? payload.note.trim().slice(0, 500) : '';
      const shift = await db.runTransaction(async (tx) => {
        const storeSnap = await tx.get(db.collection('stores').doc(storeId));
        if (!storeSnap.exists) throw new PendingOrderApiError('Toko tidak ditemukan.', 404);
        const existing = await readOpenShiftInTx(tx, db, storeId, caller.uid);
        if (existing) {
          throw new PendingOrderApiError(
            `Shift Anda sudah terbuka sejak ${new Date(existing.data.openedAt).toLocaleString('id-ID')}. Tutup shift itu dulu.`,
            409,
          );
        }
        const ref = shiftsRef(db, storeId).doc();
        const data: CashierShift = {
          id: ref.id,
          cashierUid: caller.uid,
          cashierName: caller.name,
          status: 'terbuka',
          openingCash,
          openedAt: now.toISOString(),
          totals: emptyShiftTotals(),
          movementCount: 0,
          ...(note ? { note } : {}),
        };
        tx.set(ref, JSON.parse(JSON.stringify(data)));
        tx.set(shiftPointerRef(db, storeId, caller.uid), {
          openShiftId: ref.id,
          updatedAt: now.toISOString(),
        });
        return data;
      });
      return NextResponse.json({ success: true, shift });
    }

    if (action === 'close' || action === 'force-close') {
      const countedCash = payload.countedCash;
      if (
        typeof countedCash !== 'number' ||
        !Number.isInteger(countedCash) ||
        countedCash < 0
      ) {
        return NextResponse.json(
          { error: 'Uang fisik hasil hitung harus bilangan bulat ≥ 0.' },
          { status: 400 },
        );
      }
      const closeNote =
        typeof payload.closeNote === 'string' ? payload.closeNote.trim().slice(0, 500) : '';
      const targetShiftId =
        action === 'force-close' && typeof payload.shiftId === 'string'
          ? payload.shiftId.trim()
          : '';
      if (action === 'force-close') {
        if (!isAdmin) {
          return NextResponse.json(
            { error: 'Hanya admin yang boleh menutup paksa shift kasir lain.' },
            { status: 403 },
          );
        }
        if (!targetShiftId) {
          return NextResponse.json({ error: 'Shift tidak sah.' }, { status: 400 });
        }
        if (!closeNote) {
          return NextResponse.json(
            { error: 'Catatan wajib diisi untuk tutup paksa oleh admin.' },
            { status: 400 },
          );
        }
      }
      const shift = await db.runTransaction(async (tx) => {
        let ref: FirebaseFirestore.DocumentReference;
        let data: CashierShift;
        if (action === 'force-close') {
          ref = shiftsRef(db, storeId).doc(targetShiftId);
          const snap = await tx.get(ref);
          if (!snap.exists) throw new PendingOrderApiError('Shift tidak ditemukan.', 404);
          data = { id: snap.id, ...snap.data() } as CashierShift;
        } else {
          const open = await readOpenShiftInTx(tx, db, storeId, caller.uid);
          if (!open) {
            throw new PendingOrderApiError('Tidak ada shift terbuka untuk Anda.', 409);
          }
          ref = open.ref;
          data = open.data;
        }
        if (data.status !== 'terbuka') {
          throw new PendingOrderApiError('Shift ini sudah ditutup.', 409);
        }
        const totals = normalizeShiftTotals(data.totals);
        const reconciliation = shiftReconciliation({
          openingCash: data.openingCash ?? 0,
          totals,
          countedCash,
        });
        if (reconciliation.cashDifference !== 0 && !closeNote) {
          throw new PendingOrderApiError(
            `Ada selisih tunai Rp ${reconciliation.cashDifference.toLocaleString('id-ID')}. Isi catatan selisih sebelum menutup shift.`,
            409,
          );
        }
        const patch: Record<string, unknown> = {
          status: 'ditutup',
          totals,
          countedCash,
          expectedCash: reconciliation.expectedCash,
          cashDifference: reconciliation.cashDifference,
          closedAt: now.toISOString(),
          closedByUid: caller.uid,
          closedByName: caller.name,
        };
        if (closeNote) patch.closeNote = closeNote;
        tx.update(ref, patch);
        // Lepaskan pointer pemilik shift (kasirnya sendiri / force-close).
        tx.set(shiftPointerRef(db, storeId, data.cashierUid), {
          openShiftId: null,
          updatedAt: now.toISOString(),
        });
        return { ...data, ...patch } as CashierShift;
      });
      return NextResponse.json({ success: true, shift });
    }

    if (action === 'settings') {
      if (!isAdmin) {
        return NextResponse.json(
          { error: 'Hanya admin yang boleh mengubah kebijakan shift toko.' },
          { status: 403 },
        );
      }
      const requireShift = payload.requireShift === true;
      await db
        .collection('stores')
        .doc(storeId)
        .update({ shiftSettings: { requireShift } });
      return NextResponse.json({ success: true, requireShift });
    }

    return NextResponse.json({ error: 'Aksi shift tidak dikenal.' }, { status: 400 });
  } catch (error) {
    if (error instanceof PendingOrderApiError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    console.error('Shift action failed:', error);
    return NextResponse.json({ error: 'Aksi shift gagal. Coba lagi.' }, { status: 500 });
  }
}
