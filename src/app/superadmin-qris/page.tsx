'use client';

// Halaman minimal superadmin untuk QRIS platform + deteksi mutasi
// GoPay top-up token retail. Panel superadmin penuh adalah sprint
// berikutnya; halaman ini hanya tampil untuk role superadmin dan
// semua aksinya lewat API terautentikasi role superadmin.
//
// Catatan jujur: deteksi mutasi memakai API privat GoPay Merchant
// (jalur tidak resmi, bisa berubah/dibatasi). QR tampil bukan bukti
// pembayaran lunas otomatis — itu baru terbukti setelah uji bayar
// kecil sungguhan terdeteksi mutasinya.

import * as React from 'react';
import Link from 'next/link';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { auth } from '@/lib/firebase';
import { isValidQrisPayload, parseQrisInfo } from '@/lib/qris';
import { decodeQrisImage } from '@/lib/qris-image';
import { Loader } from 'lucide-react';

type GopayStatus = {
  hasSession: boolean;
  sessionUpdatedAt: string | null;
  merchantIdConfigured: boolean;
  lastPollAt: string | null;
  lastPollError: string;
};

type PendingTopUp = {
  id: string;
  storeName: string;
  amount: number;
  uniqueCode: number;
  totalAmount: number;
  tokensToAdd: number;
  paymentMethod?: string;
  proofUrl?: string | null;
  requestedAt: string;
};

async function api(path: string, init: RequestInit = {}) {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error('Sesi berakhir, silakan login lagi.');
  const res = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}`, ...(init.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || `Permintaan gagal (HTTP ${res.status})`);
  return data;
}

export default function SuperadminQrisPage() {
  const { currentUser, isLoading } = useAuth();
  const { toast } = useToast();
  const [payload, setPayload] = React.useState('');
  const [merchantId, setMerchantId] = React.useState('');
  const [merchantName, setMerchantName] = React.useState('');
  const [gopay, setGopay] = React.useState<GopayStatus | null>(null);
  const [phone, setPhone] = React.useState('');
  const [otp, setOtp] = React.useState('');
  const [pending, setPending] = React.useState<PendingTopUp[]>([]);
  const [busy, setBusy] = React.useState('');

  const isSuperAdmin = currentUser?.role === 'superadmin';

  const refresh = React.useCallback(async () => {
    const [config, status, topUps] = await Promise.all([
      api('/api/superadmin/qris-config'),
      api('/api/superadmin/gopay'),
      api('/api/superadmin/top-ups'),
    ]);
    setPayload(config.payload || '');
    setMerchantId(config.merchantId || '');
    setMerchantName(config.merchantName || '');
    setGopay(status);
    setPending(topUps.requests || []);
  }, []);

  React.useEffect(() => {
    if (isSuperAdmin) refresh().catch((e) => toast({ variant: 'destructive', title: 'Gagal memuat', description: e.message }));
  }, [isSuperAdmin, refresh, toast]);

  if (isLoading) return <main className="mx-auto max-w-3xl p-6">Memuat…</main>;
  if (!currentUser) {
    return (
      <main className="mx-auto max-w-3xl space-y-4 p-6">
        <h1 className="text-2xl font-bold">QRIS Platform (Superadmin)</h1>
        <p>Silakan <Link className="text-primary underline" href="/login">login</Link> dengan akun superadmin.</p>
      </main>
    );
  }
  if (!isSuperAdmin) {
    return (
      <main className="mx-auto max-w-3xl space-y-4 p-6">
        <h1 className="text-2xl font-bold">QRIS Platform (Superadmin)</h1>
        <p>Halaman ini khusus superadmin platform.</p>
      </main>
    );
  }

  const payloadInfo = payload.trim() ? parseQrisInfo(payload.trim()) : null;
  const payloadValid = !payload.trim() || isValidQrisPayload(payload.trim());

  const saveConfig = async (nextPayload = payload, nextMerchantId = merchantId) => {
    setBusy('config');
    try {
      const result = await api('/api/superadmin/qris-config', {
        method: 'PUT',
        body: JSON.stringify({ payload: nextPayload.trim(), merchantId: nextMerchantId.trim() }),
      });
      setMerchantName(result.merchantName || '');
      toast({ title: 'QRIS platform tersimpan', description: result.merchantName ? `Merchant: ${result.merchantName}` : undefined });
      await refresh();
    } catch (e) {
      toast({ variant: 'destructive', title: 'Gagal menyimpan', description: (e as Error).message });
    } finally { setBusy(''); }
  };

  const onImage = async (file: File | undefined) => {
    if (!file) return;
    const decoded = await decodeQrisImage(file);
    if (!decoded) {
      toast({ variant: 'destructive', title: 'Payload tidak terbaca', description: 'Tempel payload teksnya manual.' });
      return;
    }
    setPayload(decoded);
    await saveConfig(decoded, merchantId);
  };

  const gopayAction = async (body: Record<string, unknown>, label: string) => {
    setBusy(label);
    try {
      const result = await api('/api/superadmin/gopay', { method: 'POST', body: JSON.stringify(body) });
      toast({ title: result.message || 'Berhasil', description: result.approved ? `${result.approved.length} top-up terverifikasi.` : undefined });
      await refresh();
    } catch (e) {
      toast({ variant: 'destructive', title: 'Gagal', description: (e as Error).message });
    } finally { setBusy(''); }
  };

  const decide = async (requestId: string, decision: 'approve' | 'reject') => {
    setBusy(requestId);
    try {
      await api('/api/superadmin/top-ups', { method: 'POST', body: JSON.stringify({ requestId, decision }) });
      toast({ title: decision === 'approve' ? 'Top-up disetujui, token ditambahkan' : 'Top-up ditolak' });
      await refresh();
    } catch (e) {
      toast({ variant: 'destructive', title: 'Gagal', description: (e as Error).message });
    } finally { setBusy(''); }
  };

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-6">
      <div>
        <h1 className="text-2xl font-bold">QRIS Platform &amp; Top-Up Token</h1>
        <p className="text-sm text-muted-foreground">
          Khusus superadmin. Merchant GoPay yang sama dipakai MiraTrade dan Chika POS F&amp;B;
          kode unik retail memakai rentang 7000–7999 agar mutasi tidak salah kredit.
          Deteksi mutasi adalah jalur tidak resmi (API privat GoPay Merchant).
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Payload QRIS Platform</CardTitle>
          <CardDescription>
            Unggah gambar QRIS merchant platform (payload terbaca &amp; tersimpan otomatis) atau tempel payload teks.
            {merchantName ? <> Merchant terdaftar: <span className="font-semibold text-foreground">{merchantName}</span>.</> : null}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <Input type="file" accept="image/png, image/jpeg, image/webp" onChange={(e) => onImage(e.target.files?.[0])} />
          <Textarea value={payload} onChange={(e) => setPayload(e.target.value)} rows={3} className="font-mono text-xs" placeholder="Payload QRIS statis platform" />
          {payload.trim() && (
            <p className="text-sm">
              {payloadValid
                ? <>Payload sah{payloadInfo?.merchantName ? <> — merchant <span className="font-semibold">{payloadInfo.merchantName}</span></> : null}.</>
                : <span className="text-destructive">Payload tidak sah (struktur/CRC tidak cocok).</span>}
            </p>
          )}
          <div className="space-y-1">
            <Label htmlFor="merchant-id">Merchant ID GoPay (untuk deteksi mutasi)</Label>
            <Input id="merchant-id" value={merchantId} onChange={(e) => setMerchantId(e.target.value)} onBlur={() => saveConfig()} placeholder="Diisi superadmin, tidak ditampilkan ke toko" />
          </div>
          <Button disabled={busy === 'config' || !payloadValid} onClick={() => saveConfig()}>
            {busy === 'config' && <Loader className="mr-2 h-4 w-4 animate-spin" />} Simpan QRIS Platform
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sesi GoPay Merchant</CardTitle>
          <CardDescription>
            {gopay?.hasSession ? 'Sesi login tersimpan di server.' : 'Belum login. Minta OTP SMS (utama; WhatsApp ditolak API GoPay), lalu verifikasi.'}
            {gopay?.lastPollAt ? ` Cek mutasi terakhir ${new Date(gopay.lastPollAt).toLocaleString('id-ID')}.` : ''}
            {gopay?.lastPollError ? ` Galat terakhir: ${gopay.lastPollError}` : ''}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <Badge variant={gopay?.hasSession ? 'secondary' : 'outline'}>{gopay?.hasSession ? 'Sesi aktif' : 'Belum login'}</Badge>
            <Badge variant={gopay?.merchantIdConfigured ? 'secondary' : 'outline'}>{gopay?.merchantIdConfigured ? 'Merchant ID terisi' : 'Merchant ID kosong'}</Badge>
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto]">
            <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="No. HP GoPay Merchant" inputMode="tel" />
            <Button disabled={busy === 'otp-sms' || !phone} onClick={() => gopayAction({ action: 'request-otp', phone, channel: 'sms' }, 'otp-sms')}>
              Kirim OTP SMS
            </Button>
            <Button variant="outline" disabled={busy === 'otp-wa' || !phone} onClick={() => gopayAction({ action: 'request-otp', phone, channel: 'whatsapp' }, 'otp-wa')}>
              OTP WhatsApp
            </Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto]">
            <Input value={otp} onChange={(e) => setOtp(e.target.value)} placeholder="Kode OTP" inputMode="numeric" />
            <Button disabled={busy === 'verify' || !otp} onClick={() => gopayAction({ action: 'verify-otp', code: otp }, 'verify')}>
              Verifikasi OTP
            </Button>
          </div>
          <Button variant="secondary" disabled={busy === 'check'} onClick={() => gopayAction({ action: 'check-now' }, 'check')}>
            Cek Mutasi Sekarang
          </Button>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Top-Up Pending (Verifikasi Manual)</CardTitle>
          <CardDescription>Fallback bila deteksi mutasi belum jalan. Approve menambahkan token tepat satu kali.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {pending.length === 0 && <p className="text-sm text-muted-foreground">Tidak ada pengajuan pending.</p>}
          {pending.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-3">
              <div className="text-sm">
                <span className="font-semibold">{r.storeName}</span> — Rp {r.totalAmount.toLocaleString('id-ID')}
                {' '}(+{r.tokensToAdd.toLocaleString('id-ID')} token, kode {r.uniqueCode}, {r.paymentMethod === 'qris' ? 'QRIS' : 'Transfer Bank'})
                <br />
                <span className="text-muted-foreground">{new Date(r.requestedAt).toLocaleString('id-ID')}</span>
                {r.proofUrl ? <> — <a className="text-primary underline" href={r.proofUrl} target="_blank" rel="noreferrer">lihat bukti</a></> : null}
              </div>
              <div className="flex gap-2">
                <Button size="sm" disabled={busy === r.id} onClick={() => decide(r.id, 'approve')}>Setujui</Button>
                <Button size="sm" variant="destructive" disabled={busy === r.id} onClick={() => decide(r.id, 'reject')}>Tolak</Button>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </main>
  );
}
