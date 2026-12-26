'use client';

import * as React from 'react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Loader, Sparkles } from 'lucide-react';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/contexts/auth-context';
import { auth, db } from '@/lib/firebase';
import { collection, getDocs } from 'firebase/firestore';

// Kartu persetujuan Follow Up Cerdas di Pengaturan toko
// (26 Des 2026). Hanya tampil untuk admin; server juga menolak
// selain owner/admin. Default MATI untuk toko lama dan
// persetujuan tarif lama harus menyetujui ulang tarif
// gabungan 0,25 (teks 0,1 + suara 0,15): selama belum, teks
// AI + Panggil Suara server tidak jalan dan tidak ada
// potongan. Cache/putar ulang gratis, Kirim WhatsApp
// terhitung kuota WhatsApp MiraHub. Riwayat potongan dibaca
// dari tokenAdjustments toko (terlihat tenant).

type HistoryEntry = {
  id: string;
  description: string;
  amount: number;
  balanceAfter?: number;
  createdAtMs: number;
};

export function FollowUpConsentCard() {
  const { activeStore } = useAuth();
  const { toast } = useToast();
  const [enabled, setEnabled] = React.useState<boolean | null>(null);
  const [needsReconsent, setNeedsReconsent] = React.useState(false);
  const [tokenBalance, setTokenBalance] = React.useState<number | null>(null);
  const [isSaving, setIsSaving] = React.useState(false);
  const [history, setHistory] = React.useState<HistoryEntry[]>([]);

  const load = React.useCallback(async () => {
    if (!activeStore) return;
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) return;
      const response = await fetch(
        `/api/store/follow-up-consent?storeId=${encodeURIComponent(activeStore.id)}`,
        { headers: { Authorization: `Bearer ${idToken}` } },
      );
      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        setEnabled(body.enabled === true);
        setNeedsReconsent(body.needsReconsent === true);
        setTokenBalance(typeof body.tokenBalance === 'number' ? body.tokenBalance : null);
      } else {
        setEnabled(false);
      }
    } catch {
      setEnabled(false);
    }
    try {
      const snap = await getDocs(
        collection(db, 'stores', activeStore.id, 'tokenAdjustments'),
      );
      const entries = snap.docs
        .map((docSnap) => {
          const data = docSnap.data() as Record<string, unknown>;
          return {
            id: docSnap.id,
            type: String(data.type || ''),
            description: String(data.description || 'Penyesuaian token'),
            amount: Number(data.amount || 0),
            balanceAfter:
              typeof data.balanceAfter === 'number' ? data.balanceAfter : undefined,
            createdAtMs: Number(data.createdAtMs || 0),
          };
        })
        .filter((entry) => entry.type.startsWith('follow_up'))
        .sort((a, b) => b.createdAtMs - a.createdAtMs)
        .slice(0, 10);
      setHistory(entries);
    } catch {
      setHistory([]);
    }
  }, [activeStore]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const handleToggle = async (next: boolean) => {
    if (!activeStore || isSaving) return;
    setIsSaving(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sesi login tidak tersedia.');
      const response = await fetch('/api/store/follow-up-consent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ storeId: activeStore.id, enabled: next }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Gagal menyimpan persetujuan.');
      setEnabled(body.enabled === true);
      setNeedsReconsent(body.needsReconsent === true);
      toast({
        title: next ? 'Follow Up Cerdas Disetujui' : 'Follow Up Cerdas Dimatikan',
        description: body.message,
      });
      void load();
    } catch (e) {
      toast({
        variant: 'destructive',
        title: 'Gagal Menyimpan',
        description: (e as Error).message,
      });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-headline tracking-wider flex items-center gap-2">
          <Sparkles className="h-5 w-5" /> Follow Up Cerdas
        </CardTitle>
        <CardDescription>
          Persetujuan owner/admin untuk fitur Follow Up Pesanan Cerdas di modal pesanan.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center space-x-2 rounded-md border p-3">
          {enabled === null ? (
            <Skeleton className="h-6 w-full" />
          ) : (
            <>
              <Switch
                id="follow-up-consent-switch"
                checked={enabled}
                disabled={isSaving}
                onCheckedChange={(checked) => void handleToggle(checked)}
              />
              <Label htmlFor="follow-up-consent-switch" className="font-normal">
                {enabled
                  ? 'Follow Up Cerdas aktif untuk toko ini'
                  : 'Setujui Follow Up Cerdas untuk toko ini'}
              </Label>
              {isSaving && <Loader className="h-4 w-4 animate-spin" />}
            </>
          )}
        </div>
        {needsReconsent && (
          <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-100">
            Tarif berubah menjadi gabungan <strong>0,25 Pradana Token</strong> (teks AI 0,1 +
            Panggil Suara 0,15). Nyalakan lagi untuk menyetujui tarif baru; selama belum,
            teks AI dan Panggil Suara tidak jalan dan tidak ada potongan.
          </p>
        )}
        <div className="space-y-1 text-sm text-muted-foreground">
          <p>
            Tarif gabungan <strong>0,25 Pradana Token</strong>: teks AI{' '}
            <strong>0,1 token</strong> + Panggil Suara <strong>0,15 token</strong> per aksi
            yang benar-benar dibuat. Teks/suara dari cache dan putar ulang gratis.
          </p>
          <p>
            Kirim WhatsApp terhitung kuota WhatsApp MiraHub. WhatsApp manual (wa.me) dari
            perangkat kasir tetap bisa dipakai.
          </p>
          <p>
            Selama belum disetujui, teks AI dan Panggil Suara tidak jalan dan tidak ada
            potongan. Saldo tidak cukup: aksi ditolak dengan arahan top-up, saldo tidak
            menjadi negatif.
          </p>
          {tokenBalance !== null && (
            <p>
              Saldo Pradana Token toko saat ini:{' '}
              <strong>
                {tokenBalance.toLocaleString('id-ID', {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}
              </strong>
            </p>
          )}
        </div>
        {history.length > 0 && (
          <div className="space-y-2">
            <p className="text-sm font-semibold">Riwayat potongan Follow Up Cerdas</p>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {history.map((entry) => (
                <li key={entry.id} className="flex flex-wrap justify-between gap-2 border-b pb-1">
                  <span>
                    {entry.description}
                    {entry.createdAtMs
                      ? ` — ${new Date(entry.createdAtMs).toLocaleString('id-ID')}`
                      : ''}
                  </span>
                  <span>
                    {entry.amount > 0 ? '+' : ''}
                    {entry.amount.toLocaleString('id-ID', {
                      minimumFractionDigits: 1,
                      maximumFractionDigits: 2,
                    })}{' '}
                    token
                    {entry.balanceAfter !== undefined
                      ? ` (saldo ${entry.balanceAfter.toLocaleString('id-ID', {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 2,
                        })})`
                      : ''}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
