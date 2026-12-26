import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { writeAuditLog } from '@/lib/server/superadmin';
import { pushToUser } from '@/lib/server/web-push';
import { sendStoreWhatsapp } from '@/lib/server/store-whatsapp';
import { internalSendWhatsapp } from '@/lib/server/whatsapp';
import { syncTopUpHistoryInTx } from './topup-history.ts';

// Satu-satunya jalur approve/reject top-up, dipakai panel superadmin
// dan verifikasi otomatis mutasi GoPay. Transaksional: status pending
// diperiksa di dalam transaksi sehingga saldo token bertambah tepat
// satu kali, dan satu mutasi GoPay hanya melunaskan satu top-up
// (klaim di qrisMutationClaims). Notifikasi WhatsApp hasil top-up
// ke owner toko retail dikirim di sini dari nomor WhatsApp toko
// sendiri lewat MiraHub (26 Des 2026; sebelumnya Cloud Function
// onTopUpRequestUpdate dari gateway nomor pusat — function itu
// diganti jalur API ini sepenuhnya, termasuk sinkron riwayat
// subkoleksi toko, tanpa Blaze). Grup admin platform
// tetap pengecualian nomor pusat. Belum terhubung/pairing =
// tidak dikirim dari nomor pusat; hasil top-up tetap terlihat di
// dashboard + Web Push. Idempoten per pengajuan+status.

export interface TopUpDecisionResult {
  status: number;
  error?: string;
  storeId?: string;
  tokensToAdd?: number;
  newStatus?: string;
  userId?: string;
  totalAmount?: number;
  storeName?: string;
  storeType?: string;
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
    if (!request.storeId) {
      return { status: 422, error: 'Pengajuan tidak memiliki toko' } as TopUpDecisionResult;
    }
    if (request.status !== 'pending') {
      // Sudah diproses (retry webhook/polling/superadmin): saldo
      // tidak disentuh lagi, tetapi riwayat toko disinkronkan dari
      // dokumen root agar riwayat yang hilang/basi (mis. sinkron
      // Cloud Function lama gagal) ikut terperbaiki, idempoten.
      syncTopUpHistoryInTx(tx, db, requestId, {
        ...request,
        processedAt: request.processedAt ?? processedAt,
      });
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
    // Riwayat toko dalam transaksi yang sama (pengganti sinkron
    // onTopUpRequestUpdate): status + processedAt terbaca dialog
    // riwayat dashboard toko pemilik pengajuan saja.
    syncTopUpHistoryInTx(tx, db, requestId, { ...request, ...update });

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
      storeType: storeDoc.data()?.storeType,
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
  // Notifikasi WhatsApp hasil top-up. Owner toko retail: dari
  // nomor WhatsApp toko sendiri lewat MiraHub (idempoten per
  // pengajuan+status; belum terhubung = gagal jelas tercatat,
  // tanpa kiriman nomor pusat/kuota). Toko non-retail tidak
  // dikirimi dari sini (koneksi MiraHub-nya milik aplikasi
  // produknya sendiri). Grup admin platform: pengecualian nomor
  // pusat, sama seperti sebelumnya.
  if (result.status === 200 && result.storeId) {
    const approved = decision === 'approve';
    const formattedTokens = (Number(result.tokensToAdd) || 0).toLocaleString('id-ID');
    const storeName = result.storeName || 'toko Anda';
    if (!result.storeType || result.storeType === 'retail') {
      try {
        let ownerWhatsapp = '';
        let ownerName = 'Pelanggan';
        if (result.userId) {
          const userDoc = await db.collection('users').doc(result.userId).get();
          if (userDoc.exists) {
            ownerWhatsapp = String(userDoc.data()?.whatsapp || '');
            ownerName = String(userDoc.data()?.name || ownerName);
          }
        }
        if (ownerWhatsapp) {
          const message = approved
            ? `✅ *Top-up Disetujui!*\n\nHalo ${ownerName},\nPermintaan top-up Anda untuk toko *${storeName}* telah disetujui.\n\nSejumlah *${formattedTokens} token* telah ditambahkan ke saldo Anda.\n\nTerima kasih!`
            : `❌ *Top-up Ditolak*\n\nHalo ${ownerName},\nMohon maaf, permintaan top-up Anda untuk toko *${storeName}* sejumlah ${formattedTokens} token telah ditolak.\n\nSilakan periksa bukti transfer Anda dan coba lagi, atau hubungi admin jika ada pertanyaan.`;
          const wa = await sendStoreWhatsapp(db, {
            storeId: result.storeId,
            to: ownerWhatsapp,
            message,
            kind: 'topup_decided',
            eventId: `${requestId}:${result.newStatus || decision}`,
          });
          if (!wa.sent) {
            console.info(
              `Notifikasi hasil top-up ke owner tidak terkirim (${wa.status}) untuk toko ${result.storeId}.`,
            );
          }
        }
      } catch (error) {
        console.error('Gagal mengirim notifikasi hasil top-up ke owner:', error);
      }
    }
    try {
      const adminMessage = approved
        ? `✅ *Top-up Disetujui*\n\nPermintaan dari: *${storeName}*\nJumlah: *${formattedTokens} token*\n\nStatus berhasil diperbarui dan saldo toko telah ditambahkan.`
        : `❌ *Top-up Ditolak*\n\nPermintaan dari: *${storeName}*\nJumlah: *${formattedTokens} token*\n\nStatus berhasil diperbarui. Tidak ada perubahan pada saldo toko.`;
      await internalSendWhatsapp(adminMessage, undefined, true);
    } catch (error) {
      console.error('Gagal mengirim notifikasi hasil top-up ke grup admin:', error);
    }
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
