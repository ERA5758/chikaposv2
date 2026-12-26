import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { getTransactionFeeSettings } from '@/lib/server/app-settings';
import { internalSendWhatsapp } from '@/lib/server/whatsapp';
import { formatWhatsappNumber } from '@/lib/utils';
import { siteUrl } from '@/lib/site-url';
import { ensureHubProvisioning } from '@/lib/server/provisioning';


export async function POST(req: NextRequest) {
  const { auth, db } = getFirebaseAdmin();
  
  const { storeName, storeLocation, adminName, email, whatsapp, password, referralCode, catalogSlug } = await req.json();
  if (!storeName || !storeLocation || !adminName || !email || !whatsapp || !password || !catalogSlug) {
    return NextResponse.json({ error: 'Missing required registration data.' }, { status: 400 });
  }

  let newUser: { uid: string } | null = null;

  try {
    const feeSettings = await getTransactionFeeSettings();
    const bonusTokens = feeSettings.newStoreBonusTokens || 0;

    const userRecord = await auth.createUser({ email, password, displayName: adminName });
    newUser = userRecord;
    const uid = newUser.uid;
    
    await auth.setCustomUserClaims(uid, { role: 'admin' });

    const batch = db.batch();
    const storeId = uid;
    const storeRef = db.collection('stores').doc(storeId);
    batch.set(storeRef, {
      name: storeName,
      location: storeLocation,
      pradanaTokenBalance: bonusTokens,
      // Trial 14 hari fitur Growth untuk toko baru.
      subscriptionPlan: 'growth',
      subscriptionBilling: 'trial',
      subscriptionOutlets: 1,
      subscriptionExpiry: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
      catalogSubscriptionExpiry: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
      isCatalogPublished: true,
      hasUsedTrial14: true,
      usagePeriod: new Date().toISOString().slice(0, 7),
      whatsappUsedThisPeriod: 0,
      aiUsedThisPeriod: 0,
      adminUids: [uid],
      createdAt: new Date().toISOString(),
      transactionCounter: 0,
      firstTransactionDate: null,
      referralCode: referralCode || '',
      catalogSlug: catalogSlug,
      storeType: 'retail',
    });

    const userRef = db.collection('users').doc(uid);
    batch.set(userRef, {
      name: adminName,
      email: email,
      whatsapp: whatsapp,
      role: 'admin',
      status: 'active',
      storeId: storeRef.id,
    });

    await batch.commit();
    console.info(`New store and admin created successfully for ${email}`);

    // Provisioning MiraHub otomatis (tipe chika-retail, kuota trial
    // Growth) — best-effort: env kosong/gagal TIDAK menggagalkan
    // registrasi; admin toko bisa menghubungkan dari Pengaturan
    // (otomatis dicoba lagi / cara manual) dengan pesan jujur.
    const provisioning = await ensureHubProvisioning({
      storeId,
      storeName,
      ownerEmail: email,
      subscriptionPlan: 'growth',
      subscriptionBilling: 'trial',
      subscriptionExpiry: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
    }, { db }).catch(() => null);

    // --- Handle WhatsApp notifications directly ---
    // Pengecualian nomor pusat yang disengaja (audit 26 Des
    // 2026): selamat datang owner baru (toko baru dibuat, nomor
    // WhatsApp toko belum terhubung/pairing di MiraHub sehingga
    // belum bisa mengirim dari nomor toko) dan grup admin
    // platform (penerima internal platform). Notifikasi toko
    // berikutnya dikirim dari nomor toko lewat MiraHub.
    (async () => {
        try {
            // Notify User
            const welcomeMessage = `🎉 *Selamat Datang di Chika POS, ${adminName}!* 🎉\n\nToko Anda *"${storeName}"* telah berhasil dibuat dengan bonus *${bonusTokens} Pradana Token*.\n\nSilakan login untuk mulai mengelola bisnis Anda: ${siteUrl()}/login`;
            const formattedPhone = formatWhatsappNumber(whatsapp);
            if (formattedPhone) {
                await internalSendWhatsapp(welcomeMessage, formattedPhone);
            }

            // Notify Platform Admin
            const adminMessage = `*PENDAFTARAN TOKO BARU*\n\n*Nama Toko:* ${storeName}\n*Lokasi:* ${storeLocation}\n*Admin:* ${adminName}\n*Email:* ${email}\n*WhatsApp:* ${whatsapp}\n\nBonus ${bonusTokens} token telah diberikan.`;
            await internalSendWhatsapp(adminMessage, undefined, true);
        } catch (whatsappError) {
            console.error("Error sending registration WhatsApp notifications:", whatsappError);
        }
    })();
    
    return NextResponse.json({
      success: true,
      storeId,
      provisioning: provisioning
        ? { status: provisioning.status, message: provisioning.message }
        : { status: 'failed', message: '' },
    });

  } catch (error: any) {
    if (newUser) {
      await auth.deleteUser(newUser.uid).catch(delErr => console.error(`Failed to clean up orphaned user ${newUser?.uid}`, delErr));
    }
    console.error('Error in registerNewStore function:', error);
    
    let errorMessage = 'An unknown error occurred during registration.';
    if (error.code === 'auth/email-already-exists') {
        errorMessage = 'Email ini sudah terdaftar. Silakan gunakan email lain.';
    } else {
        errorMessage = error.message || errorMessage;
    }
    
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
