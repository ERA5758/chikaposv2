import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { internalSendWhatsapp } from '@/lib/server/whatsapp';
import { getTransactionFeeSettings } from '@/lib/server/app-settings';
import { isRetailTopUpAmount, pickRetailUniqueCode } from '@/lib/topup-unique';
import { sendStoreWhatsapp } from '@/lib/server/store-whatsapp';
import { retailProofStoreId } from '@/lib/server/r2';
import { createHubInvoice, paymentHubConfig } from '@/lib/server/payment-hub';
import { syncTopUpHistoryInTx } from '@/lib/server/topup-history';

// Pengajuan top-up token. Server yang menentukan kode unik retail
// (7000..7999, lihat lib/topup-unique.ts — rentang terpisah dari
// MiraTrade 1..999 dan Chika POS F&B 100..999 karena merchant GoPay
// yang sama) dan mengunci nominal total selama pending
// (topUpAmountLocks), supaya pencocokan mutasi tidak ambigu. Token
// dihitung dari pengaturan platform, bukan dari klien.
//
// QRIS: pengajuan dibuat sebelum bayar, QR nominal unik ditampilkan
// dialog, verifikasi otomatis dari mutasi GoPay (/api/top-up/check
// + cron). Bila env payment hub terisi
// (PAYMENT_HUB_URL + PAYMENT_HUB_API_KEY), invoice QRIS top-up
// dibuat hub dengan nominal unik global dan pelunasan datang lewat
// webhook /api/payment-hub/webhook + polling status hub; bila env
// kosong jalur lama di bawah berjalan persis seperti sebelumnya.
// Transfer bank: wajib bukti, verifikasi manual superadmin.
// Keduanya tetap bisa di-approve/reject manual.
export async function POST(req: NextRequest) {
  const { auth, db } = getFirebaseAdmin();
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized: Missing or invalid token' }, { status: 401 });
  }
  try {
    const decodedToken = await auth.verifyIdToken(authorization.split('Bearer ')[1]);
    const { uid, name } = decodedToken;
    const body = await req.json().catch(() => ({}));
    const storeId = String(body.storeId || '');
    const amount = Math.round(Number(body.amount) || 0);
    const proofUrl = body.proofUrl ? String(body.proofUrl) : null;
    const method = body.paymentMethod === 'qris' ? 'qris' : 'bank-transfer';
        if (!Number.isFinite(Number(amount)) || Number(amount) < 25000) {
            return NextResponse.json({ error: 'Top up minimal Rp25.000.' }, { status: 400 });
        }

    // Bukti privat R2 harus milik toko ini sendiri (r2://retail/topups/
    // {storeId}/...); URL Firebase lama tetap diterima apa adanya.
    if (proofUrl?.startsWith('r2://') && retailProofStoreId(proofUrl) !== storeId) {
      return NextResponse.json(
        { error: 'Bukti pembayaran tidak valid untuk toko ini.' },
        { status: 400 },
      );
    }

    if (!storeId || !isRetailTopUpAmount(amount) || (method !== 'qris' && !proofUrl)) {
      return NextResponse.json(
        { error: 'Data top-up tidak lengkap. Nominal harus kelipatan Rp10.000 dan transfer bank wajib bukti.' },
        { status: 400 },
      );
    }

    const [userDoc, storeDoc, feeSettings] = await Promise.all([
      db.collection('users').doc(uid).get(),
      db.collection('stores').doc(storeId).get(),
      getTransactionFeeSettings(),
    ]);
    if (!storeDoc.exists) {
      return NextResponse.json({ error: 'Toko tidak ditemukan.' }, { status: 404 });
    }
    const user = userDoc.data();
    const store = storeDoc.data() as any;
    const isMember =
      user?.role === 'superadmin' ||
      user?.storeId === storeId ||
      (Array.isArray(store.adminUids) && store.adminUids.includes(uid));
    if (!userDoc.exists || user?.status !== 'active' || !isMember) {
      return NextResponse.json({ error: 'Bukan anggota toko ini.' }, { status: 403 });
    }

    const tokensToAdd = amount / feeSettings.tokenValueRp;
    const requestedAt = new Date().toISOString();

    // Jalur payment hub (bila env terisi). Invoice hub dibuat
    // lebih dulu dengan external_id = ID pengajuan, baru pengajuan
    // disimpan dengan nominal unik global dari hub — jadi tidak ada
    // pengajuan pending bernominal sementara yang bisa salah
    // dicocokkan poller legacy. Hub gagal = galat jelas ke pengguna,
    // bukan diam-diam jatuh ke jalur lama.
    const hubConfig = method === 'qris' ? paymentHubConfig() : null;
    if (hubConfig) {
      const requestRef = db.collection('topUpRequests').doc();
      let hubInvoice;
      try {
        hubInvoice = await createHubInvoice(hubConfig, {
          externalId: requestRef.id,
          amount,
          description: `Top-up token Chika POS Retail — ${store.name || storeId}`,
        });
      } catch (hubError) {
        return NextResponse.json(
          { error: `Payment hub tidak bisa membuat invoice QRIS: ${(hubError as Error).message}` },
          { status: 502 },
        );
      }
      const hubRequestData = {
        storeId,
        storeName: store.name || '',
        userId: uid,
        userName: name || user?.name || 'User',
        amount,
        tokensToAdd,
        uniqueCode: hubInvoice.unique_code,
        totalAmount: hubInvoice.amount_payable,
        proofUrl: null,
        paymentMethod: method,
        status: 'pending' as const,
        requestedAt,
        hubInvoiceId: hubInvoice.invoice_id,
      };
      await db.runTransaction(async (tx) => {
        tx.set(requestRef, hubRequestData);
        // Riwayat toko sekaligus (pengganti onTopUpRequestCreate).
        syncTopUpHistoryInTx(tx, db, requestRef.id, hubRequestData);
      });

      (async () => {
        // Hanya grup admin platform (pengecualian nomor pusat);
        // owner melihat status pengajuan + QRIS di dashboard.
        try {
          await internalSendWhatsapp(
            `*Permintaan Top-up Baru*\n\nToko: *${hubRequestData.storeName}*\nPengaju: *${hubRequestData.userName}*\nJumlah: *Rp ${hubInvoice.amount_payable.toLocaleString('id-ID')}* (top-up Rp ${amount.toLocaleString('id-ID')} ditambah kode unik Rp ${hubInvoice.unique_code.toLocaleString('id-ID')}, +${tokensToAdd.toLocaleString('id-ID')} Token)\nMetode: *QRIS*\nStatus: *Pending*\n\nVerifikasi otomatis dari mutasi GoPay lewat payment hub.`,
            undefined,
            true,
          );
        } catch (whatsappError) {
          console.error('Error sending top-up notifications:', whatsappError);
        }
      })();

      return NextResponse.json({
        success: true,
        id: requestRef.id,
        requestId: requestRef.id,
        uniqueCode: hubInvoice.unique_code,
        totalAmount: hubInvoice.amount_payable,
        tokensToAdd,
        hubInvoiceId: hubInvoice.invoice_id,
        qrisPayload: hubInvoice.qris_payload,
        // Kop platform selalu nama produk, bukan merchant hub.
        merchantName: 'Chika POS',
      });
    }

    const locksSnap = await db.collection('topUpAmountLocks').get();
    const usedTotals = new Set(
      locksSnap.docs
        .filter((d) => Date.parse(d.data()?.createdAt || '') > Date.now() - 7 * 24 * 60 * 60_000)
        .map((d) => Number(d.id)),
    );
    const picked = pickRetailUniqueCode(amount, usedTotals);
    if (!picked) {
      return NextResponse.json(
        { error: 'Nominal unik sedang penuh. Coba lagi sebentar.', code: 'unique-amount-clash' },
        { status: 409 },
      );
    }

    const requestRef = db.collection('topUpRequests').doc();
    const newRequestData = {
      storeId,
      storeName: store.name || '',
      userId: uid,
      userName: name || user?.name || 'User',
      amount,
      tokensToAdd,
      uniqueCode: picked.uniqueCode,
      totalAmount: picked.totalAmount,
      proofUrl,
      paymentMethod: method,
      status: 'pending' as const,
      requestedAt,
    };

    const lockRef = db.collection('topUpAmountLocks').doc(String(picked.totalAmount));
    const locked = await db.runTransaction(async (tx) => {
      const lockDoc = await tx.get(lockRef);
      const lockAge = Date.now() - Date.parse(lockDoc.data()?.createdAt || '');
      if (lockDoc.exists && lockAge < 7 * 24 * 60 * 60_000) return false;
      tx.set(lockRef, { requestId: requestRef.id, storeId, createdAt: requestedAt });
      tx.set(requestRef, newRequestData);
      // Riwayat toko sekaligus (pengganti onTopUpRequestCreate).
      syncTopUpHistoryInTx(tx, db, requestRef.id, newRequestData);
      return true;
    });
    if (!locked) {
      return NextResponse.json(
        { error: 'Nominal unik sedang dipakai pengajuan lain. Coba lagi untuk kode unik baru.', code: 'unique-amount-clash' },
        { status: 409 },
      );
    }

    const successResponse = NextResponse.json({
      success: true,
      id: requestRef.id,
      requestId: requestRef.id,
      uniqueCode: picked.uniqueCode,
      totalAmount: picked.totalAmount,
      tokensToAdd,
    });

    (async () => {
      // Grup admin platform = pengecualian nomor pusat (penerima
      // internal platform, bukan tenant). Konfirmasi ke owner
      // pengaju dikirim dari nomor WhatsApp toko sendiri lewat
      // MiraHub; belum terhubung = tidak dikirim dari nomor pusat
      // dan pengajuan tetap terlihat di dashboard/superadmin.
      try {
        const adminMessage = `*Permintaan Top-up Baru*\n\nToko: *${newRequestData.storeName}*\nPengaju: *${newRequestData.userName}*\nJumlah: *Rp ${picked.totalAmount.toLocaleString('id-ID')}* (+${tokensToAdd.toLocaleString('id-ID')} Token)\nMetode: *${method === 'qris' ? 'QRIS' : 'Transfer Bank'}*\nStatus: *Pending*\n\n${proofUrl ? (proofUrl.startsWith('r2://') ? 'Bukti pembayaran: lihat di panel Superadmin.' : `Lihat bukti: ${proofUrl}`) : 'Verifikasi otomatis dari mutasi GoPay.'}`;
        await internalSendWhatsapp(adminMessage, undefined, true);
      } catch (whatsappError) {
        console.error('Error sending top-up admin notification:', whatsappError);
      }
      try {
        const userWhatsapp = user?.whatsapp;
        if (userWhatsapp) {
          const userMessage = `Halo *${newRequestData.userName}*, pengajuan top up Pradana Token Anda untuk toko *${newRequestData.storeName}* sebesar *Rp ${picked.totalAmount.toLocaleString('id-ID')}* telah berhasil kami terima dan sedang dalam proses verifikasi.`;
          const wa = await sendStoreWhatsapp(db, {
            storeId,
            to: userWhatsapp,
            message: userMessage,
            kind: 'topup_submitted',
            eventId: requestRef.id,
          });
          if (!wa.sent) {
            console.info(`Notifikasi top-up ke owner tidak terkirim (${wa.status}) untuk toko ${storeId}.`);
          }
        }
      } catch (whatsappError) {
        console.error('Error sending top-up user notification:', whatsappError);
      }
    })();

    return successResponse;
  } catch (error) {
    console.error('Error in submitTopUpRequest:', error);
    return NextResponse.json({ error: (error as Error).message || 'An unknown error occurred.' }, { status: 500 });
  }
}
