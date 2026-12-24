'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { CheckCircle, Loader, Star } from 'lucide-react';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { auth } from '@/lib/firebase';
import {
  SUBSCRIPTION_PLANS,
  OVERAGE_RP,
  TOPUP_MIN_RP,
  TRIAL_DAYS,
  legacyTokensToRp,
  planById,
  planPriceRp,
  type BillingCycle,
  type SubscriptionPlanId,
} from '@/lib/subscription-plans';

const rp = (n: number) => `Rp${n.toLocaleString('id-ID')}`;

/**
 * Kartu paket resmi Starter/Growth/Bisnis + trial 14 hari.
 * Pembayaran memakai saldo token bersama (token lama terkonversi
 * Rp1.000/token, tidak hangus) lewat /api/store/subscribe-catalog.
 */
export function SubscriptionPlansCard() {
  const { activeStore, updateActiveStore, refreshActiveStore } = useAuth();
  const { toast } = useToast();
  const [billing, setBilling] = React.useState<BillingCycle>('monthly');
  const [bisnisOutlets, setBisnisOutlets] = React.useState(1);
  const [busy, setBusy] = React.useState<string | null>(null);

  if (!activeStore) return null;
  const currentPlan = planById(activeStore.subscriptionPlan);
  const expiry = activeStore.subscriptionExpiry ? new Date(activeStore.subscriptionExpiry) : null;
  const isActive = !!currentPlan && !!expiry && expiry > new Date();
  const balanceRp = legacyTokensToRp(activeStore.pradanaTokenBalance ?? 0);
  const trialAvailable = !activeStore.hasUsedTrial14 && !activeStore.hasUsedCatalogTrial;

  const subscribe = async (planId: SubscriptionPlanId | 'trial14', outlets = 1) => {
    setBusy(planId);
    try {
      const idToken = await auth.currentUser?.getIdToken(true);
      if (!idToken) throw new Error('Sesi tidak valid, silakan login lagi.');
      const response = await fetch('/api/store/subscribe-catalog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({ storeId: activeStore.id, planId, billing, outlets }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Gagal memproses langganan.');
      toast({
        title: 'Langganan Berhasil!',
        description:
          planId === 'trial14'
            ? `Trial ${TRIAL_DAYS} hari aktif. Selamat mencoba!`
            : `Paket ${planById(planId)?.name} aktif sampai ${new Date(result.newExpiryDate).toLocaleDateString('id-ID')}.`,
      });
      updateActiveStore({
        subscriptionPlan: result.planId,
        subscriptionBilling: result.billing,
        subscriptionOutlets: result.outlets,
        subscriptionExpiry: result.newExpiryDate,
        catalogSubscriptionExpiry: result.newExpiryDate,
        pradanaTokenBalance: result.newBalance,
        whatsappUsedThisPeriod: 0,
        aiUsedThisPeriod: 0,
        hasUsedTrial14: planId === 'trial14' ? true : activeStore.hasUsedTrial14,
      });
      refreshActiveStore();
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal Berlangganan', description: (error as Error).message });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <CardHeader className="text-center">
        <CardTitle className="font-headline tracking-wider">Paket Langganan</CardTitle>
        <CardDescription>
          Harga per outlet. Tahunan bayar 10 bulan saja. Saldo token lama Anda terkonversi
          menjadi {rp(balanceRp)} dan tidak hangus — bisa langsung dipakai membayar paket.
        </CardDescription>
        {isActive && currentPlan && expiry && (
          <p className="text-sm">
            Paket aktif: <Badge>{currentPlan.name}</Badge>{' '}
            {activeStore.subscriptionBilling === 'trial' ? '(trial) ' : ''}
            sampai {expiry.toLocaleDateString('id-ID')} · WhatsApp terpakai{' '}
            {activeStore.whatsappUsedThisPeriod ?? 0}/{currentPlan.whatsappQuotaMonthly} · AI
            terpakai {activeStore.aiUsedThisPeriod ?? 0}/{currentPlan.aiQuotaMonthly}
          </p>
        )}
        <div className="flex justify-center gap-2 pt-2">
          <Button size="sm" variant={billing === 'monthly' ? 'default' : 'outline'} onClick={() => setBilling('monthly')}>
            Bulanan
          </Button>
          <Button size="sm" variant={billing === 'yearly' ? 'default' : 'outline'} onClick={() => setBilling('yearly')}>
            Tahunan (bayar 10 bulan)
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-6 md:grid-cols-3">
        {SUBSCRIPTION_PLANS.map((plan) => {
          const outlets = plan.id === 'bisnis' ? bisnisOutlets : 1;
          const price = planPriceRp(plan, outlets, billing);
          return (
            <Card key={plan.id} className={plan.id === 'growth' ? 'relative flex flex-col border-primary shadow-lg' : 'flex flex-col'}>
              {plan.id === 'growth' && (
                <div className="absolute top-0 left-1/2 -translate-x-1/2 -translate-y-1/2">
                  <div className="flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-xs font-semibold text-primary-foreground">
                    <Star className="h-3 w-3" /> Paling Populer
                  </div>
                </div>
              )}
              <CardHeader className="text-center">
                <CardTitle className="text-xl">{plan.name}</CardTitle>
                <CardDescription>{rp(plan.pricePerOutletMonthlyRp)}/outlet/bulan</CardDescription>
              </CardHeader>
              <CardContent className="flex-grow space-y-3">
                <p className="text-center text-3xl font-bold">
                  {rp(price)}
                  <span className="text-base font-normal text-muted-foreground">
                    /{billing === 'yearly' ? 'tahun' : 'bulan'}
                  </span>
                </p>
                {plan.id === 'bisnis' && (
                  <div className="flex items-center justify-center gap-2 text-sm">
                    <span>Outlet:</span>
                    {[1, 2, 3].map((n) => (
                      <Button key={n} size="sm" variant={bisnisOutlets === n ? 'default' : 'outline'} onClick={() => setBisnisOutlets(n)}>
                        {n}
                      </Button>
                    ))}
                  </div>
                )}
                <ul className="space-y-2 text-sm">
                  {plan.features.map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </CardContent>
              <CardFooter>
                <Button className="w-full" variant={plan.id === 'growth' ? 'default' : 'outline'} disabled={busy !== null} onClick={() => subscribe(plan.id, outlets)}>
                  {busy === plan.id ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : null}
                  Pilih {plan.name}
                </Button>
              </CardFooter>
            </Card>
          );
        })}
      </CardContent>
      <CardFooter className="flex-col gap-3 text-center">
        {trialAvailable && (
          <Button variant="secondary" disabled={busy !== null} onClick={() => subscribe('trial14')}>
            {busy === 'trial14' ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : null}
            Coba Gratis {TRIAL_DAYS} Hari (fitur Growth)
          </Button>
        )}
        <p className="text-xs text-muted-foreground">
          Kuota habis? Kelebihan memakai saldo token bersama: WhatsApp {rp(OVERAGE_RP.whatsapp)}/pesan,
          balasan AI {rp(OVERAGE_RP.ai)}/balasan. Top up mulai {rp(TOPUP_MIN_RP)}.
        </p>
      </CardFooter>
    </Card>
  );
}
