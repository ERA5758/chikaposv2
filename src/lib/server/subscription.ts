import { getFirebaseAdmin } from './firebase-admin';
import {
  decideUsage,
  legacyTokensToRp,
  planById,
  usageBlockedMessage,
  LEGACY_TOKEN_VALUE_RP,
  type UsageKind,
} from '../subscription-plans';

/**
 * Gerbang kuota server: catat 1 pemakaian WhatsApp/AI untuk toko.
 * Kuota paket aktif dipakai dulu; kelebihan memotong saldo token
 * bersama (token lama terkonversi Rp1.000/token, tidak hangus).
 * Melempar Error berbahasa Indonesia bila ditolak.
 * Toko tanpa id (pemanggil lama) dilewatkan agar tidak memutus layanan.
 */
export async function consumeUsage(storeId: string | null | undefined, kind: UsageKind) {
  if (!storeId) return { source: 'skipped' as const, chargeRp: 0 };
  const { db } = getFirebaseAdmin();
  const storeRef = db.collection('stores').doc(storeId);
  const period = new Date().toISOString().slice(0, 7); // YYYY-MM
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(storeRef);
    if (!snap.exists) return { source: 'skipped' as const, chargeRp: 0 };
    const data = snap.data() ?? {};
    const plan = planById(data.subscriptionPlan);
    const expiry = data.subscriptionExpiry ? new Date(data.subscriptionExpiry) : null;
    const planActive = !!plan && !!expiry && expiry > new Date();
    const samePeriod = data.usagePeriod === period;
    const usedField = kind === 'whatsapp' ? 'whatsappUsedThisPeriod' : 'aiUsedThisPeriod';
    const used = samePeriod && typeof data[usedField] === 'number' ? data[usedField] : 0;
    const balanceRp = legacyTokensToRp(
      typeof data.pradanaTokenBalance === 'number' ? data.pradanaTokenBalance : 0,
    );
    const decision = decideUsage({ plan, planActive, kind, usedThisPeriod: used, balanceRp });
    if (!decision.allowed) {
      throw new Error(usageBlockedMessage(kind, decision.reason));
    }
    const update: Record<string, unknown> = {
      usagePeriod: period,
      whatsappUsedThisPeriod: samePeriod ? data.whatsappUsedThisPeriod ?? 0 : 0,
      aiUsedThisPeriod: samePeriod ? data.aiUsedThisPeriod ?? 0 : 0,
    };
    if (decision.source === 'quota') {
      update[usedField] = used + 1;
    } else {
      update.pradanaTokenBalance =
        (typeof data.pradanaTokenBalance === 'number' ? data.pradanaTokenBalance : 0) -
        decision.chargeRp / LEGACY_TOKEN_VALUE_RP;
    }
    tx.update(storeRef, update);
    return { source: decision.source, chargeRp: decision.chargeRp };
  });
}
