import Link from 'next/link';
import { Store, CheckCircle } from 'lucide-react';
import {
  SUBSCRIPTION_PLANS, OVERAGE_RP, TOPUP_MIN_RP, TRIAL_DAYS,
} from '@/lib/subscription-plans';

const rp = (n: number) => `Rp${n.toLocaleString('id-ID')}`;

export default function LandingPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col items-center gap-10 px-4 py-12">
      <div className="flex flex-col items-center gap-4 text-center">
        <div className="flex items-center justify-center rounded-lg bg-primary/20 p-4">
          <Store className="h-16 w-16 text-primary" />
        </div>
        <h1 className="font-headline text-3xl font-bold tracking-wider">CHIKA POS</h1>
        <p className="text-muted-foreground">Kasir, stok, katalog digital & QRIS untuk toko retail.</p>
        <p className="font-semibold">Coba gratis {TRIAL_DAYS} hari, tanpa kartu kredit.</p>
        <div className="flex gap-3">
          <Link href="/register" className="rounded-md bg-primary px-5 py-2 font-semibold text-primary-foreground">Daftar Toko Baru</Link>
          <Link href="/login" className="rounded-md border px-5 py-2 font-semibold">Login</Link>
        </div>
      </div>
      <section className="grid w-full gap-6 md:grid-cols-3">
        {SUBSCRIPTION_PLANS.map((plan) => (
          <div key={plan.id} className={plan.id === 'growth' ? 'rounded-xl border-2 border-primary p-6 shadow-lg' : 'rounded-xl border p-6'}>
            <h2 className="text-xl font-bold">{plan.name}</h2>
            <p className="mt-2 text-3xl font-bold">{rp(plan.pricePerOutletMonthlyRp)}<span className="text-sm font-normal text-muted-foreground">/outlet/bulan</span></p>
            <p className="text-sm text-muted-foreground">Tahunan bayar 10 bulan: {rp(plan.pricePerOutletMonthlyRp * 10)}/outlet</p>
            <ul className="mt-4 space-y-2 text-sm">
              {plan.features.map((f) => (
                <li key={f} className="flex items-start gap-2">
                  <CheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-primary" /><span>{f}</span>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      <p className="text-center text-sm text-muted-foreground">
        Kuota habis? Kelebihan memakai saldo token bersama: WhatsApp {rp(OVERAGE_RP.whatsapp)}/pesan,
        balasan AI {rp(OVERAGE_RP.ai)}/balasan. Top up mulai {rp(TOPUP_MIN_RP)}.
      </p>
    </main>
  );
}
