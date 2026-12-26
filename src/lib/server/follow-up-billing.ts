// Persetujuan + potongan tarif gabungan 0,25 Pradana Token
// Follow Up Cerdas Retail (server saja, 26 Des 2026): teks
// 0,1 + suara 0,15. Versi persetujuan 2; persetujuan tarif
// lama harus menyetujui ulang sebelum aksi berbayar jalan.
//
// - Persetujuan owner/admin disimpan server-only di root
//   followUpConsents/{storeId} (default deny di firestore.rules;
//   kasir tidak bisa menyalakan lewat klien langsung). Toko lama
//   tanpa dokumen = MATI sampai disetujui di Pengaturan.
// - Potongan memakai saldo Pradana Token toko yang sudah ada
//   (stores/{id}.pradanaTokenBalance), tepat 0,1 per aksi yang
//   benar-benar dibuat. Klaim idempoten root
//   followUpCharges/{hash(store+jenis+actionKey)} + riwayat
//   terlihat tenant di stores/{id}/tokenAdjustments (anggota toko
//   boleh membaca, tulis hanya server) dalam SATU transaksi
//   Firestore bersama pemotongan saldo: klik dobel/retry dengan
//   actionKey sama tidak memotong dua kali, saldo kurang untuk
//   aksi itu ditolak utuh, saldo tidak pernah negatif.
// - Aksi gagal dibuat (AI/TTS error) -> refundFollowUpCharge
//   mengembalikan persis nominal yang dipotong + riwayat
//   pembalik, idempoten juga.

import { createHash } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  FOLLOW_UP_CONSENT_VERSION,
  decideFollowUpCharge,
  followUpTokenCost,
  isFollowUpConsentCurrent,
  needsFollowUpReconsent,
  type FollowUpActionKind,
} from '../order-follow-up-core.ts';

export const FOLLOW_UP_CONSENTS_COLLECTION = 'followUpConsents';
export const FOLLOW_UP_CHARGES_COLLECTION = 'followUpCharges';
const STALE_RESERVED_MS = 5 * 60_000;

type StoreData = Record<string, unknown>;

export interface FollowUpConsent {
  /** Efektif: aktif DAN versi tarif sekarang. */
  enabled: boolean;
  /** Pernah menyetujui tarif lama, belum menyetujui ulang. */
  needsReconsent: boolean;
  consentVersion: number;
  approvedByUid: string;
  approvedAtMs: number;
  updatedAtMs: number;
}

export async function getFollowUpConsent(
  db: Firestore,
  storeId: string,
): Promise<FollowUpConsent> {
  const snap = await db.collection(FOLLOW_UP_CONSENTS_COLLECTION).doc(storeId).get();
  const data = snap.exists ? (snap.data() as StoreData) : null;
  const rawEnabled = data?.enabled === true;
  const consentVersion = Number(data?.consentVersion || 0);
  return {
    enabled: isFollowUpConsentCurrent({ enabled: rawEnabled, consentVersion }),
    needsReconsent: needsFollowUpReconsent({ enabled: rawEnabled, consentVersion }),
    consentVersion,
    approvedByUid: typeof data?.approvedByUid === 'string' ? data.approvedByUid : '',
    approvedAtMs: Number(data?.approvedAtMs || 0),
    updatedAtMs: Number(data?.updatedAtMs || 0),
  };
}

export async function setFollowUpConsent(
  db: Firestore,
  storeId: string,
  enabled: boolean,
  uid: string,
): Promise<FollowUpConsent> {
  const now = Date.now();
  const consent: FollowUpConsent = {
    enabled,
    needsReconsent: false,
    consentVersion: FOLLOW_UP_CONSENT_VERSION,
    approvedByUid: enabled ? uid : '',
    approvedAtMs: enabled ? now : 0,
    updatedAtMs: now,
  };
  await db
    .collection(FOLLOW_UP_CONSENTS_COLLECTION)
    .doc(storeId)
    .set({ storeId, ...consent, updatedByUid: uid }, { merge: true });
  return consent;
}

export function followUpChargeId(params: {
  storeId: string;
  kind: FollowUpActionKind;
  actionKey: string;
}): string {
  return createHash('sha256')
    .update(`${params.storeId}:${params.kind}:${params.actionKey}`)
    .digest('hex');
}

function roundTokens(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export type ReserveFollowUpChargeResult =
  | { outcome: 'reserved'; chargeId: string; balanceAfter: number }
  | { outcome: 'already_charged'; chargeId: string; resultText: string }
  | { outcome: 'in_progress'; chargeId: string }
  | { outcome: 'consent_off'; chargeId: string }
  | { outcome: 'insufficient_balance'; chargeId: string; balance: number };

/**
 * Klaim + potong tarif aksi (teks 0,1 / suara 0,15) sebelum
 * aksi dibuat. Pemanggil wajib
 * completeFollowUpCharge sesudah aksi berhasil, atau
 * refundFollowUpCharge bila gagal dibuat.
 */
export async function reserveFollowUpCharge(
  db: Firestore,
  params: {
    storeId: string;
    kind: FollowUpActionKind;
    actionKey: string;
    uid: string;
    transactionId?: string;
  },
): Promise<ReserveFollowUpChargeResult> {
  const chargeId = followUpChargeId(params);
  const storeRef = db.collection('stores').doc(params.storeId);
  const consentRef = db.collection(FOLLOW_UP_CONSENTS_COLLECTION).doc(params.storeId);
  const chargeRef = db.collection(FOLLOW_UP_CHARGES_COLLECTION).doc(chargeId);

  return db.runTransaction(async (tx) => {
    const [consentSnap, storeSnap, chargeSnap] = await Promise.all([
      tx.get(consentRef),
      tx.get(storeRef),
      tx.get(chargeRef),
    ]);
    const charge = chargeSnap.exists ? (chargeSnap.data() as StoreData) : null;
    if (charge?.state === 'charged') {
      return {
        outcome: 'already_charged' as const,
        chargeId,
        resultText: typeof charge.resultText === 'string' ? charge.resultText : '',
      };
    }
    const now = Date.now();
    if (
      charge?.state === 'reserved' &&
      now - Number(charge.updatedAtMs || 0) < STALE_RESERVED_MS
    ) {
      return { outcome: 'in_progress' as const, chargeId };
    }
    // Klaim basi yang sudah terpotong: lanjutkan tanpa potong lagi.
    if (charge?.state === 'reserved') {
      tx.set(chargeRef, { updatedAtMs: now }, { merge: true });
      const balance = Number(storeSnap.data()?.pradanaTokenBalance || 0);
      return { outcome: 'reserved' as const, chargeId, balanceAfter: roundTokens(balance) };
    }

    const consentData = consentSnap.exists ? consentSnap.data() : null;
    const balance = Number(storeSnap.data()?.pradanaTokenBalance || 0);
    const decision = decideFollowUpCharge({
      consentEnabled: consentData?.enabled === true,
      consentVersion: Number(consentData?.consentVersion || 0),
      kind: params.kind,
      balanceTokens: balance,
      alreadyCharged: false,
      cacheHit: false,
    });
    if (decision.outcome === 'consent_off') {
      return { outcome: 'consent_off' as const, chargeId };
    }
    if (decision.outcome !== 'charge') {
      return {
        outcome: 'insufficient_balance' as const,
        chargeId,
        balance: roundTokens(balance),
      };
    }

    const cost = decision.costTokens;
    const balanceAfter = roundTokens(balance - cost);
    tx.update(storeRef, { pradanaTokenBalance: balanceAfter });
    tx.set(chargeRef, {
      storeId: params.storeId,
      kind: params.kind,
      transactionId: params.transactionId || '',
      state: 'reserved',
      costTokens: cost,
      createdByUid: params.uid,
      attempts: Number(charge?.attempts || 0) + 1,
      createdAtMs: Number(charge?.createdAtMs || now),
      updatedAtMs: now,
    });
    // Riwayat terlihat tenant (tokenAdjustments dibaca anggota
    // toko, ditulis server saja). Id deterministik per klaim.
    tx.set(storeRef.collection('tokenAdjustments').doc(`followup-${chargeId}`), {
      type: 'follow_up_charge',
      kind: params.kind,
      amount: -cost,
      balanceBefore: roundTokens(balance),
      balanceAfter,
      transactionId: params.transactionId || '',
      description:
        params.kind === 'text'
          ? 'Follow Up Cerdas — teks AI (0,1 Pradana Token)'
          : 'Follow Up Cerdas — Panggil Suara (0,15 Pradana Token)',
      createdByUid: params.uid,
      createdAtMs: now,
    });
    return { outcome: 'reserved' as const, chargeId, balanceAfter };
  });
}

/** Tandai aksi berhasil dibuat; resultText disimpan untuk retry
 * idempoten teks AI (audio tidak disimpan — cache TTS server). */
export async function completeFollowUpCharge(
  db: Firestore,
  chargeId: string,
  resultText?: string,
): Promise<void> {
  await db
    .collection(FOLLOW_UP_CHARGES_COLLECTION)
    .doc(chargeId)
    .set(
      {
        state: 'charged',
        ...(resultText ? { resultText } : {}),
        updatedAtMs: Date.now(),
      },
      { merge: true },
    );
}

/** Kembalikan persis nominal dipotong bila aksi gagal. Idempoten. */
export async function refundFollowUpCharge(
  db: Firestore,
  params: { storeId: string; chargeId: string; uid: string },
): Promise<void> {
  const storeRef = db.collection('stores').doc(params.storeId);
  const chargeRef = db.collection(FOLLOW_UP_CHARGES_COLLECTION).doc(params.chargeId);
  await db.runTransaction(async (tx) => {
    const [storeSnap, chargeSnap] = await Promise.all([
      tx.get(storeRef),
      tx.get(chargeRef),
    ]);
    const charge = chargeSnap.exists ? (chargeSnap.data() as StoreData) : null;
    if (!charge || charge.state === 'failed') return;
    const now = Date.now();
    const balance = Number(storeSnap.data()?.pradanaTokenBalance || 0);
    const cost =
      typeof charge.costTokens === 'number' && charge.costTokens > 0
        ? charge.costTokens
        : followUpTokenCost(charge.kind === 'tts' ? 'tts' : 'text');
    const balanceAfter = roundTokens(balance + cost);
    tx.update(storeRef, { pradanaTokenBalance: balanceAfter });
    tx.set(chargeRef, { state: 'failed', updatedAtMs: now }, { merge: true });
    tx.set(
      storeRef.collection('tokenAdjustments').doc(`followup-refund-${params.chargeId}`),
      {
        type: 'follow_up_refund',
        kind: charge.kind || '',
        amount: cost,
        balanceBefore: roundTokens(balance),
        balanceAfter,
        transactionId: charge.transactionId || '',
        description: `Follow Up Cerdas gagal dibuat — ${String(cost).replace('.', ',')} Pradana Token dikembalikan`,
        createdByUid: params.uid,
        createdAtMs: now,
      },
    );
  });
}
