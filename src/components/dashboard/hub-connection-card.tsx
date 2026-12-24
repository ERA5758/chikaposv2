'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { auth } from '@/lib/firebase';
import { ExternalLink, Loader, PlugZap } from 'lucide-react';

type HubConnection = {
  connected: boolean;
  apiKeyMasked: string;
  webhookUrl: string;
  source: string;
  provisionedPlan: string;
  provisionedQuotaWhatsapp: number;
  provisionedQuotaAi: number;
  provisioningSyncPending: boolean;
  provisioningSyncError: string;
  provisioningAvailable: boolean;
  provisioningMessage: string;
  ownerEmail: string;
  hubDashboardUrl: string;
};

/**
 * Kartu Koneksi MiraHub (MiraQRIS + WhatsApp AI CS) toko retail.
 * Membuka kartu ini memicu provisioning otomatis mengikuti paket
 * Chika (sudah termasuk harga paket, tanpa langganan MiraHub
 * terpisah) dan sinkron kuota. Koneksi manual existing tidak
 * ditimpa diam-diam: pindah ke otomatis hanya tombol eksplisit
 * dengan peringatan kredensial lama berhenti berlaku. Kredensial
 * tidak pernah tampil di sini — hanya status + 4 karakter terakhir.
 */
export function HubConnectionCard() {
  const { activeStore } = useAuth();
  const { toast } = useToast();
  const [conn, setConn] = React.useState<HubConnection | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState(false);
  const [showManual, setShowManual] = React.useState(false);
  const [apiKey, setApiKey] = React.useState('');
  const [webhookSecret, setWebhookSecret] = React.useState('');
  const storeId = activeStore?.id || '';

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

  React.useEffect(() => {
    if (!storeId) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await authedFetch(
          `/api/hub/connection?storeId=${encodeURIComponent(storeId)}`,
        );
        const data = await res.json().catch(() => ({}));
        if (!cancelled && res.ok) setConn(data.connection);
      } catch {
        // Kartu menampilkan keadaan belum terhubung + cara manual.
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [storeId, authedFetch]);

  const provision = async () => {
    setBusy('provision');
    try {
      const res = await authedFetch('/api/hub/connection/provision', {
        method: 'POST',
        body: JSON.stringify({ storeId, confirm: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (data.connection) setConn(data.connection);
      toast({
        title: data.ok ? 'Koneksi MiraHub' : 'Provisioning belum berhasil',
        description: data.message || data.error || '',
        variant: data.ok ? undefined : 'destructive',
      });
    } catch (e) {
      toast({
        title: 'Provisioning belum berhasil',
        description: e instanceof Error ? e.message : 'Coba lagi.',
        variant: 'destructive',
      });
    } finally {
      setBusy(null);
      setConfirming(false);
    }
  };

  const saveManual = async () => {
    setBusy('manual');
    try {
      const res = await authedFetch('/api/hub/connection', {
        method: 'PUT',
        body: JSON.stringify({ storeId, apiKey, webhookSecret }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Koneksi manual gagal disimpan.');
      setConn(data.connection);
      setApiKey('');
      setWebhookSecret('');
      setShowManual(false);
      toast({ title: 'Koneksi MiraHub manual tersimpan.' });
    } catch (e) {
      toast({
        title: 'Koneksi manual gagal',
        description: e instanceof Error ? e.message : 'Coba lagi.',
        variant: 'destructive',
      });
    } finally {
      setBusy(null);
    }
  };

  if (!storeId) return null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-headline tracking-wider flex items-center gap-2">
          <PlugZap className="h-5 w-5" /> Koneksi MiraHub
        </CardTitle>
        <CardDescription>
          MiraQRIS + WhatsApp AI CS sudah termasuk paket Chika POS Anda —
          tidak ada langganan MiraHub terpisah. Kuota WhatsApp/AI mengikuti
          paket toko; kelebihan kuota memakai saldo token bersama.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <p className="text-sm text-muted-foreground flex items-center gap-2">
            <Loader className="h-4 w-4 animate-spin" /> Memeriksa koneksi…
          </p>
        ) : conn?.connected ? (
          <div className="space-y-1 text-sm">
            <p className="font-semibold">
              Terhubung {conn.source === 'provisioning' ? 'otomatis' : 'manual'}
              {' '}({conn.apiKeyMasked})
            </p>
            {conn.source === 'provisioning' && (
              <p className="text-muted-foreground">
                Paket {conn.provisionedPlan}: kuota{' '}
                {conn.provisionedQuotaWhatsapp.toLocaleString('id-ID')} pesan
                WhatsApp + {conn.provisionedQuotaAi.toLocaleString('id-ID')}{' '}
                balasan AI per bulan.
              </p>
            )}
            {conn.provisioningSyncPending && (
              <p className="text-amber-600">
                {conn.provisioningSyncError
                  || 'Sinkron kuota tertunda; koneksi lama tetap dipakai.'}
              </p>
            )}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Belum terhubung.</p>
        )}

        {conn?.provisioningMessage && (
          <p className="text-sm text-amber-600">{conn.provisioningMessage}</p>
        )}

        {conn && (
          <p className="text-sm text-muted-foreground">
            Pairing WhatsApp + atur QRIS di{' '}
            <a
              className="underline inline-flex items-center gap-1"
              href={conn.hubDashboardUrl}
              target="_blank"
              rel="noreferrer"
            >
              dashboard MiraHub <ExternalLink className="h-3 w-3" />
            </a>{' '}
            — login dengan email terverifikasi yang sama
            {conn.ownerEmail ? <> (<span className="font-medium">{conn.ownerEmail}</span>)</> : null}.
          </p>
        )}

        {confirming ? (
          <div className="space-y-2 rounded-md border border-amber-300 p-3 text-sm">
            <p>
              Hubungkan otomatis membuat kredensial MiraHub baru mengikuti
              paket Chika Anda. <strong>Kredensial lama (termasuk koneksi
              manual) berhenti berlaku.</strong> Lanjutkan?
            </p>
            <div className="flex gap-2">
              <Button size="sm" onClick={provision} disabled={busy !== null}>
                {busy === 'provision' && <Loader className="mr-2 h-4 w-4 animate-spin" />}
                Ya, hubungkan otomatis
              </Button>
              <Button
                size="sm" variant="outline"
                onClick={() => setConfirming(false)} disabled={busy !== null}
              >
                Batal
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm" variant="outline"
              onClick={() => setConfirming(true)} disabled={busy !== null || loading}
            >
              {conn?.connected && conn.source === 'provisioning'
                ? 'Sinkronkan sekarang'
                : 'Hubungkan otomatis'}
            </Button>
            <Button
              size="sm" variant="ghost"
              onClick={() => setShowManual((v) => !v)} disabled={busy !== null}
            >
              Cara manual
            </Button>
          </div>
        )}

        {showManual && (
          <div className="space-y-3 rounded-md border p-3">
            <p className="text-sm text-muted-foreground">
              Tempel API key + webhook secret aplikasi Chika POS retail dari
              dashboard MiraHub. Webhook URL yang dipasang di MiraHub:{' '}
              <span className="font-mono text-xs">{conn?.webhookUrl}</span>
            </p>
            <div className="space-y-1">
              <Label htmlFor="hub-api-key">API key MiraHub</Label>
              <Input
                id="hub-api-key" type="password" autoComplete="off"
                value={apiKey} onChange={(e) => setApiKey(e.target.value)}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="hub-webhook-secret">Webhook secret</Label>
              <Input
                id="hub-webhook-secret" type="password" autoComplete="off"
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(e.target.value)}
              />
            </div>
            <Button size="sm" onClick={saveManual} disabled={busy !== null}>
              {busy === 'manual' && <Loader className="mr-2 h-4 w-4 animate-spin" />}
              Simpan koneksi manual
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
