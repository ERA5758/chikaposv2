import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { getTransactionFeeSettings } from '@/lib/server/app-settings';
import { addDays, addMonths } from 'date-fns';
import {
  clampOutlets,
  planById,
  planPriceLegacyTokens,
  planPriceRp,
  TRIAL_DAYS,
  TRIAL_PLAN_ID,
  type BillingCycle,
} from '@/lib/subscription-plans';
import { syncHubProvisioningForStore } from '@/lib/server/provisioning';

/**
 * Langganan paket resmi (Starter/Growth/Bisnis + trial 14 hari),
 * dibayar dari saldo token bersama: token lama tenant terkonversi
 * Rp1.000/token dan tidak hangus, jadi Starter = 49 token lama.
 * planId lama (1/6/12/'trial' katalog) tetap diterima untuk
 * kompatibilitas, tetapi UI hanya menawarkan paket resmi.
 */
export async function POST(req: NextRequest) {
  const { auth, db } = getFirebaseAdmin();
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized: Missing or invalid token' }, { status: 401 });
  }
  const idToken = authorization.split('Bearer ')[1];

  try {
    const decodedToken = await auth.verifyIdToken(idToken);
    const body = await req.json();
    const { storeId, planId } = body;
    if (!storeId || !planId) {
      return NextResponse.json({ error: 'Data tidak valid: storeId dan planId diperlukan.' }, { status: 400 });
    }

    const plan = planById(planId);
    const isTrial14 = planId === 'trial14';
    const isLegacy = ['trial', 1, 6, 12].includes(planId);
    if (!plan && !isTrial14 && !isLegacy) {
      return NextResponse.json(
        { error: 'Paket tidak dikenal. Pilih starter, growth, bisnis, atau trial14.' },
        { status: 400 },
      );
    }
    const billing: BillingCycle = body.billing === 'yearly' ? 'yearly' : 'monthly';
    const outlets = plan ? clampOutlets(plan, body.outlets) : 1;

    let feeTokens = 0;
    let priceRp = 0;
    let monthsToAdd = 0;
    if (plan) {
      priceRp = planPriceRp(plan, outlets, billing);
      feeTokens = planPriceLegacyTokens(plan, outlets, billing);
      monthsToAdd = billing === 'yearly' ? 12 : 1;
    } else if (isLegacy) {
      const feeSettings = await getTransactionFeeSettings();
      if (planId === 'trial') { feeTokens = feeSettings.catalogTrialFee; monthsToAdd = feeSettings.catalogTrialDurationMonths; }
      if (planId === 1) { feeTokens = feeSettings.catalogMonthlyFee; monthsToAdd = 1; }
      if (planId === 6) { feeTokens = feeSettings.catalogSixMonthFee; monthsToAdd = 6; }
      if (planId === 12) { feeTokens = feeSettings.catalogYearlyFee; monthsToAdd = 12; }
    }

    const storeRef = db.collection('stores').doc(storeId);
    const result = await db.runTransaction(async (transaction) => {
      const storeDoc = await transaction.get(storeRef);
      if (!storeDoc.exists) throw new Error('Toko tidak ditemukan.');
      const storeData = storeDoc.data() ?? {};
      const isOwner = Array.isArray(storeData.adminUids) && storeData.adminUids.includes(decodedToken.uid);
      if (!isOwner && decodedToken.role !== 'superadmin') {
        throw new Error('Anda tidak berhak mengubah langganan toko ini.');
      }
      const currentBalance =
        typeof storeData.pradanaTokenBalance === 'number' ? storeData.pradanaTokenBalance : 0;
      if (currentBalance < feeTokens) {
        throw new Error(
          `Saldo token tidak cukup. Saldo Anda setara Rp${(currentBalance * 1000).toLocaleString('id-ID')}, dibutuhkan Rp${(feeTokens * 1000).toLocaleString('id-ID')}. Silakan top up dulu.`,
        );
      }
      if ((isTrial14 || planId === 'trial') && (storeData.hasUsedTrial14 || storeData.hasUsedCatalogTrial)) {
        throw new Error('Trial hanya berlaku satu kali untuk setiap toko.');
      }

      const now = new Date();
      const currentExpiry = storeData.subscriptionExpiry
        ? new Date(storeData.subscriptionExpiry)
        : storeData.catalogSubscriptionExpiry
          ? new Date(storeData.catalogSubscriptionExpiry)
          : now;
      const base = currentExpiry > now && !isTrial14 ? currentExpiry : now;
      const newExpiryDate = isTrial14 ? addDays(now, TRIAL_DAYS) : addMonths(base, monthsToAdd);

      const updateData: Record<string, unknown> = {
        pradanaTokenBalance: currentBalance - feeTokens,
        catalogSubscriptionExpiry: newExpiryDate.toISOString(),
        isCatalogPublished: true,
      };
      if (plan || isTrial14) {
        updateData.subscriptionPlan = plan ? plan.id : TRIAL_PLAN_ID;
        updateData.subscriptionBilling = isTrial14 ? 'trial' : billing;
        updateData.subscriptionOutlets = outlets;
        updateData.subscriptionExpiry = newExpiryDate.toISOString();
        updateData.usagePeriod = now.toISOString().slice(0, 7);
        updateData.whatsappUsedThisPeriod = 0;
        updateData.aiUsedThisPeriod = 0;
      }
      if (isTrial14) updateData.hasUsedTrial14 = true;
      if (planId === 'trial') updateData.hasUsedCatalogTrial = true;
      transaction.update(storeRef, updateData);
      return {
        newExpiryDate: newExpiryDate.toISOString(),
        newBalance: currentBalance - feeTokens,
        planId: plan ? plan.id : planId,
        billing: isTrial14 ? 'trial' : billing,
        outlets,
        priceRp,
      };
    });

    // Paket berubah -> sinkron kuota MiraHub best-effort (koneksi
    // manual tidak ditimpa; gagal sinkron tidak menggagalkan paket).
    if (plan || isTrial14) {
      await syncHubProvisioningForStore(db, storeId).catch(() => null);
    }
    return NextResponse.json({ success: true, ...result });
  } catch (error) {
    console.error('Error processing subscription:', error);
    const errorMessage = error instanceof Error ? error.message : 'An unknown error occurred.';
    return NextResponse.json({ error: errorMessage }, { status: 500 });
  }
}
