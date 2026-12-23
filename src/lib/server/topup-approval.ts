import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { writeAuditLog } from '@/lib/server/superadmin';
import { pushToUser } from '@/lib/server/web-push';

// Satu-satunya jalur approve/reject top-up, dipakai panel superadmin
// dan verifikasi otomatis mutasi GoPay. Transaksional: status pending
// diperiksa di dalam transaksi sehingga saldo token bertambah tepat
// satu kali, dan satu mutasi GoPay hanya melunaskan satu top-up
// (klaim di qrisMutationClaims). Cloud Function onTopUpRequestUpdate
// mengirim notifikasi WhatsApp setelah status berubah.

export interface TopUpDecisionResult {
  status: number;
  error?: string;
  storeId?: string;
  tokensToAdd?: number;
  newStatus?: string;
  userId?: string;
  totalAmount?: number;
  storeName?: string;
}

export async function decideTopUp(
  db: Firestore,
  requestId: string,
  decision: 'approve' | 'reject',
  actorUid: string,
  extra: { mutationId?: string } = {},
): Promise<TopUpDecisionResult> {
  const processedAt = new Date().toISOString();

  const result = await db.runTransaction(async (tx) => {
    const requestRef = db.collection('topUpRequests').doc(requestId);
    const requestDoc = await tx.get(requestRef);
    if (!requestDoc.exists) {
      return { status: 404, error: 'Pengajuan tidak ditemukan' } as TopUpDecisionResult;
    }
    const request = requestDoc.data() as any;
    if (request.status !== 'pending') {
      return { status: 409, error: `Pengajuan sudah diproses (${request.status})` } as TopUpDecisionResult;
    }

    const storeRef = db.collection('stores').doc(request.storeId);
    const storeDoc = await tx.get(storeRef);
    if (!storeDoc.exists) {
      return { status: 404, error: 'Toko pengajuan tidak ditemukan' } as TopUpDecisionResult;
    }

    // Satu panel/koleksi untuk F&B + retail, tetapi kosakata status
    // berbeda: retail 'disetujui'/'ditolak' (UI riwayat + Cloud
    // Function notifikasi WA mengenalnya), F&B 'completed'/'rejected'.
    // Status mengikuti jenis toko agar approve dari panel aplikasi
    // mana pun tetap terbaca UI produk pemilik top-up.
    const newStatus = storeDoc.data()?.storeType === 'fnb'
      ? (decision === 'approve' ? 'completed' : 'rejected')
      : (decision === 'approve' ? 'disetujui' : 'ditolak');

    let claimRef = null;
    if (decision === 'approve' && extra.mutationId) {
      claimRef = db.collection('qrisMutationClaims').doc(extra.mutationId);
      const claimDoc = await tx.get(claimRef);
      if (claimDoc.exists) {
        return { status: 409, error: 'Mutasi ini sudah dipakai melunaskan top-up lain' } as TopUpDecisionResult;
      }
    }

    const update: Record<string, unknown> = {
      status: newStatus,
      processedAt,
      processedBy: actorUid,
    };
    if (extra.mutationId) update.autoVerifiedMutationId = extra.mutationId;
    tx.update(requestRef, update);
    // Lepas kunci nominal unik: pengajuan tidak lagi pending.
    tx.delete(db.collection('topUpAmountLocks').doc(String(request.totalAmount)));
    tx.set(storeRef.collection('topUpRequests').doc(requestId), { ...request, ...update }, { merge: true });

    if (decision === 'approve') {
      const tokens = Number(request.tokensToAdd) || 0;
      tx.update(storeRef, { pradanaTokenBalance: FieldValue.increment(tokens) });
      if (claimRef) {
        tx.set(claimRef, {
          topUpRequestId: requestId,
          storeId: request.storeId,
          totalAmount: request.totalAmount,
          claimedAt: processedAt,
        });
      }
    }
    return {
      status: 200,
      storeId: request.storeId,
      tokensToAdd: request.tokensToAdd,
      newStatus,
      userId: request.userId,
      totalAmount: request.totalAmount,
      storeName: request.storeName,
    } as TopUpDecisionResult;
  });

  if (result.status === 200) {
    await writeAuditLog(db, actorUid, `top-up-${decision}`, {
      requestId,
      storeId: result.storeId,
      tokensToAdd: result.tokensToAdd,
      ...(extra.mutationId ? { mutationId: extra.mutationId, autoVerified: true } : {}),
    });
  }
  // Web Push ke pengaju top-up (di samping notifikasi WhatsApp yang
  // sudah ada). Env VAPID kosong = dilewati diam-diam di pushToUser.
  if (result.status === 200 && decision === 'approve' && result.userId) {
    await pushToUser(db, result.userId, {
      title: 'Top-up token berhasil',
      body:
        `Top-up Rp ${(Number(result.totalAmount) || 0).toLocaleString('id-ID')} lunas, ` +
        `+${(Number(result.tokensToAdd) || 0).toLocaleString('id-ID')} token masuk` +
        (result.storeName ? ` untuk ${result.storeName}.` : '.'),
      url: '/dashboard',
      tag: `topup-${requestId}`,
    });
  }
  return result;
}
