'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { CheckCircle, Copy, Download, ExternalLink, Loader, QrCode, Star } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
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

type CheckoutOrder = {
  id: string;
  code: string;
  planName: string;
  detailLabel: string;
  amount: number;
  uniqueCode: number;
  amountPayable: number;
  status: 'pending' | 'paid' | 'expired' | 'failed';
  expiresAtMs: number;
  paidAtMs: number | null;
  newExpiry: string | null;
  createdAtMs: number;
  payUrl: string;
  qrImageUrl: string;
};

/**
 * Kartu paket resmi Starter/Growth/Bisnis + trial 14 hari.
 * Pilihan utama: checkout QRIS sekali klik
 * (/api/store/subscription-checkout) — pilih paket, scan QRIS
 * berbingkai kop Chika POS, paket aktif otomatis sesudah lunas.
 * Pilihan kedua: bayar memakai saldo token bersama (token lama
 * terkonversi Rp1.000/token, tidak hangus) lewat
 * /api/store/subscribe-catalog.
 */
export function SubscriptionPlansCard() {
  const { activeStore, updateActiveStore, refreshActiveStore } = useAuth();
  const { toast } = useToast();
  const [billing, setBilling] = React.useState<BillingCycle>('monthly');
  const [bisnisOutlets, setBisnisOutlets] = React.useState(1);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [checkoutConfigured, setCheckoutConfigured] = React.useState<boolean | null>(null);
  const [missingEnv, setMissingEnv] = React.useState<string[]>([]);
  const [orders, setOrders] = React.useState<CheckoutOrder[]>([]);
  const [checkoutOrder, setCheckoutOrder] = React.useState<CheckoutOrder | null>(null);


  const authedFetch = React.useCallback(async (url: string, init?: RequestInit) => {
    const idToken = await auth.currentUser?.getIdToken(true);
    if (!idToken) throw new Error('Sesi tidak valid, silakan login lagi.');
    return fetch(url, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
        ...(init?.headers || {}),
      },
    });
  }, []);

  const loadOrders = React.useCallback(async () => {
    if (!activeStore) return;
    try {
      const response = await authedFetch(
        `/api/store/subscription-checkout?storeId=${encodeURIComponent(activeStore.id)}`,
      );
      const result = await response.json().catch(() => ({}));
      if (!response.ok) return;
      setCheckoutConfigured(Boolean(result.checkoutConfigured));
      setMissingEnv(Array.isArray(result.missingEnv) ? result.missingEnv : []);
      setOrders(Array.isArray(result.orders) ? result.orders : []);
    } catch {
      /* riwayat gagal dimuat tidak memblokir pilihan paket */
    }
  }, [activeStore, authedFetch]);

  React.useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  const checkoutQris = async (planId: SubscriptionPlanId, outlets = 1) => {
    if (!activeStore) return;
    setBusy(`qris-${planId}`);
    try {
      const response = await authedFetch('/api/store/subscription-checkout', {
        method: 'POST',
        body: JSON.stringify({ storeId: activeStore.id, planId, billing, outlets }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (Array.isArray(result.missingEnv)) {
          setCheckoutConfigured(false);
          setMissingEnv(result.missingEnv);
        }
        throw new Error(result.error || 'Gagal membuat checkout QRIS.');
      }
      setCheckoutOrder(result.order);
      loadOrders();
    } catch (error) {
      toast({ variant: 'destructive', title: 'Checkout QRIS Gagal', description: (error as Error).message });
    } finally {
      setBusy(null);
    }
  };

  // Polling status order yang sedang ditampilkan sampai lunas/kedaluwarsa.
  React.useEffect(() => {
    if (!checkoutOrder || checkoutOrder.status !== 'pending' || !activeStore) return;
    let cancelled = false;
    const check = async () => {
      try {
        const response = await authedFetch(
          `/api/store/subscription-checkout?storeId=${encodeURIComponent(activeStore.id)}&orderId=${encodeURIComponent(checkoutOrder.id)}`,
        );
        const result = await response.json().catch(() => ({}));
        if (cancelled || !response.ok || !result.order) return;
        if (result.order.status !== checkoutOrder.status) {
          setCheckoutOrder(result.order);
          loadOrders();
          if (result.order.status === 'paid') {
            toast({
              title: 'Pembayaran Lunas!',
              description: `Paket ${result.order.planName} aktif otomatis${result.order.newExpiry ? ` sampai ${new Date(result.order.newExpiry).toLocaleDateString('id-ID')}` : ''}.`,
            });
            refreshActiveStore();
          }
        }
      } catch {
        /* cek berikutnya 5 detik lagi */
      }
    };
    const timer = setInterval(check, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [checkoutOrder, activeStore, authedFetch, loadOrders, refreshActiveStore, toast]);

  const downloadReceipt = async (order: CheckoutOrder) => {
    if (!activeStore) return;
    try {
      const response = await authedFetch(
        `/api/store/subscription-checkout/orders/${encodeURIComponent(order.id)}/pdf?storeId=${encodeURIComponent(activeStore.id)}`,
      );
      if (!response.ok) {
        const result = await response.json().catch(() => ({}));
        throw new Error(result.error || 'Kuitansi belum bisa diunduh.');
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `kuitansi-${order.code}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal Mengunduh Kuitansi', description: (error as Error).message });
    }
  };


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
    <>
    <Card>
      <CardHeader className="text-center">
        <CardTitle className="font-headline tracking-wider">Paket Langganan</CardTitle>
        <CardDescription>
          Harga per outlet. Tahunan bayar 10 bulan saja. Bayar sekali klik memakai QRIS,
          atau memakai saldo token lama Anda ({rp(balanceRp)}, tidak hangus).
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
        {checkoutConfigured === false && (
          <p className="mx-auto max-w-xl rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-left text-sm">
            <strong>Checkout QRIS belum aktif di server.</strong> Admin platform perlu
            mengisi env {missingEnv.join(', ') || 'PAYMENT_HUB_URL, PAYMENT_HUB_API_KEY, PAYMENT_HUB_WEBHOOK_SECRET'}{' '}
            di Vercel lalu redeploy. Sementara itu paket tetap bisa dibayar memakai saldo token.
          </p>
        )}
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
              <CardFooter className="flex-col gap-2">
                <Button
                  className="w-full"
                  variant={plan.id === 'growth' ? 'default' : 'outline'}
                  disabled={busy !== null || checkoutConfigured === false}
                  onClick={() => checkoutQris(plan.id, outlets)}
                >
                  {busy === `qris-${plan.id}` ? (
                    <Loader className="mr-2 h-4 w-4 animate-spin" />
                  ) : (
                    <QrCode className="mr-2 h-4 w-4" />
                  )}
                  Bayar QRIS {rp(price)}
                </Button>
                <Button
                  className="w-full"
                  variant="ghost"
                  size="sm"
                  disabled={busy !== null}
                  onClick={() => subscribe(plan.id, outlets)}
                >
                  {busy === plan.id ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : null}
                  atau bayar pakai saldo token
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
        {orders.length > 0 && (
          <div className="w-full max-w-2xl space-y-2 text-left">
            <p className="text-sm font-semibold">Riwayat order langganan</p>
            {orders.map((order) => (
              <div
                key={order.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm"
              >
                <div>
                  <p className="font-medium">
                    {order.detailLabel} · {rp(order.amountPayable || order.amount)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {order.code} · {new Date(order.createdAtMs).toLocaleString('id-ID')} ·{' '}
                    {order.status === 'paid'
                      ? 'Lunas'
                      : order.status === 'pending'
                        ? 'Menunggu pembayaran'
                        : order.status === 'expired'
                          ? 'Kedaluwarsa'
                          : 'Gagal'}
                  </p>
                </div>
                <div className="flex gap-2">
                  {order.status === 'pending' && (
                    <Button size="sm" variant="outline" onClick={() => setCheckoutOrder(order)}>
                      <QrCode className="mr-1 h-4 w-4" /> Bayar
                    </Button>
                  )}
                  {order.status === 'paid' && (
                    <Button size="sm" variant="outline" onClick={() => downloadReceipt(order)}>
                      <Download className="mr-1 h-4 w-4" /> Kuitansi PDF
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </CardFooter>
    </Card>
    <Dialog open={Boolean(checkoutOrder)} onOpenChange={(open) => !open && setCheckoutOrder(null)}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="text-center">Bayar Langganan Chika POS</DialogTitle>
          <DialogDescription className="text-center">
            {checkoutOrder?.detailLabel} · order {checkoutOrder?.code}
          </DialogDescription>
        </DialogHeader>
        {checkoutOrder?.status === 'paid' ? (
          <div className="py-6 text-center">
            <CheckCircle className="mx-auto mb-3 h-14 w-14 text-green-600" />
            <p className="text-lg font-bold">Pembayaran Lunas</p>
            <p className="text-sm text-muted-foreground">
              Paket {checkoutOrder.planName} aktif otomatis
              {checkoutOrder.newExpiry
                ? ` sampai ${new Date(checkoutOrder.newExpiry).toLocaleDateString('id-ID')}`
                : ''}
              . Kuitansi PDF ada di riwayat order.
            </p>
            <Button className="mt-4" onClick={() => setCheckoutOrder(null)}>
              Selesai
            </Button>
          </div>
        ) : checkoutOrder?.status === 'expired' || checkoutOrder?.status === 'failed' ? (
          <div className="py-6 text-center">
            <p className="text-lg font-bold">QRIS Sudah Kedaluwarsa</p>
            <p className="text-sm text-muted-foreground">
              QRIS berlaku 1x24 jam sejak dibuat. Tutup dialog ini lalu buat checkout baru.
            </p>
            <Button className="mt-4" onClick={() => setCheckoutOrder(null)}>
              Tutup
            </Button>
          </div>
        ) : checkoutOrder ? (
          <div className="space-y-3 text-center">
            <p className="text-sm">
              Total bayar persis
              <br />
              <strong className="text-3xl">{rp(checkoutOrder.amountPayable)}</strong>
              <br />
              <span className="text-muted-foreground">
                harga paket {rp(checkoutOrder.amount)} termasuk kode unik {checkoutOrder.uniqueCode}
              </span>
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={checkoutOrder.qrImageUrl}
              alt={`QRIS ${checkoutOrder.detailLabel} total ${rp(checkoutOrder.amountPayable)}`}
              className="mx-auto w-[min(320px,80vw)] rounded-2xl"
            />
            <p className="flex items-center justify-center gap-2 text-xs text-muted-foreground">
              <Loader className="h-3 w-3 animate-spin" />
              Menunggu pembayaran… berlaku 1x24 jam s.d.{' '}
              {new Date(checkoutOrder.expiresAtMs).toLocaleString('id-ID')}. Paket aktif
              otomatis sesudah lunas, tanpa unggah bukti.
            </p>
            <div className="flex justify-center gap-2">
              <Button size="sm" variant="outline" asChild>
                <a href={checkoutOrder.payUrl} target="_blank" rel="noreferrer">
                  <ExternalLink className="mr-1 h-4 w-4" /> Halaman bayar
                </a>
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  navigator.clipboard.writeText(checkoutOrder.payUrl);
                  toast({ title: 'Tautan halaman bayar disalin.' });
                }}
              >
                <Copy className="mr-1 h-4 w-4" /> Salin tautan
              </Button>
              <Button size="sm" variant="outline" asChild>
                <a href={`${checkoutOrder.qrImageUrl}?unduh=1`}>
                  <Download className="mr-1 h-4 w-4" /> Unduh QR
                </a>
              </Button>
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
    </>
  );
}
