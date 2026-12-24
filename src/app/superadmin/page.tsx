'use client';

// Panel superadmin SATU untuk Chika POS F&B + Retail (keduanya
// berbagi satu project Firebase/Firestore): Ringkasan / Toko /
// Top-Up / Pengaturan atas koleksi bersama (stores, users,
// topUpRequests, appSettings). Jenis toko dari field storeType
// ('fnb' | 'retail'); kosong = belum terklasifikasi, tidak
// ditebak, bisa ditetapkan manual dari detail toko. Status
// top-up 'disetujui'/'ditolak', kode unik QRIS retail 7000-7999
// vs F&B 100-999, device ID WhatsApp hanya dari env.
// Menggantikan halaman minimal /superadmin-qris (kini redirect
// ke sini); QRIS platform + sesi GoPay ada di tab Pengaturan,
// verifikasi top-up di tab Top-Up. Semua aksi lewat API
// /api/superadmin/** terautentikasi superadmin + audit log.

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { auth } from '@/lib/firebase';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { isValidQrisPayload, parseQrisInfo } from '@/lib/qris';
import { decodeQrisImage } from '@/lib/qris-image';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Textarea } from '@/components/ui/textarea';
import {
  Card, CardContent, CardDescription, CardHeader, CardTitle,
} from '@/components/ui/card';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Coins, Store as StoreIcon, Users, Receipt, TrendingUp,
  RefreshCw, LogOut, CheckCircle, XCircle, ExternalLink, ShieldCheck,
} from 'lucide-react';

const rupiah = (n: number) => `Rp ${(n ?? 0).toLocaleString('id-ID')}`;
const tanggal = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }) : '-';

async function apiFetch(path: string, init?: RequestInit) {
  const user = auth.currentUser;
  if (!user) throw new Error('Sesi berakhir, silakan login lagi.');
  const token = await user.getIdToken();
  const res = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.message || `Permintaan gagal (${res.status})`);
  return data;
}

export default function SuperadminPage() {
  const { currentUser, isLoading, logout } = useAuth();
  const router = useRouter();
  const { toast } = useToast();

  const [overview, setOverview] = React.useState<any>(null);
  const [stores, setStores] = React.useState<any[]>([]);
  const [topUps, setTopUps] = React.useState<any[]>([]);
  const [settings, setSettings] = React.useState<any>(null);
  const [loading, setLoading] = React.useState(true);
  const [storeSearch, setStoreSearch] = React.useState('');
  const [storeTypeFilter, setStoreTypeFilter] = React.useState('all');
  const [topUpFilter, setTopUpFilter] = React.useState('pending');
  const [detail, setDetail] = React.useState<any>(null);
  const [confirmTopUp, setConfirmTopUp] = React.useState<{ id: string; action: 'approve' | 'reject'; label: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (isLoading) return;
    if (!currentUser) router.replace('/login');
    else if (currentUser.role !== 'superadmin') router.replace('/dashboard');
  }, [currentUser, isLoading, router]);

  const loadAll = React.useCallback(async () => {
    setLoading(true);
    try {
      // Satu API gagal tidak boleh mengosongkan seluruh panel.
      const [ov, st, tu, se] = await Promise.allSettled([
        apiFetch('/api/superadmin/overview'),
        apiFetch('/api/superadmin/stores'),
        apiFetch('/api/superadmin/top-ups'),
        apiFetch('/api/superadmin/settings'),
      ]);
      if (ov.status === 'fulfilled') setOverview(ov.value);
      if (st.status === 'fulfilled') setStores(st.value.stores);
      if (tu.status === 'fulfilled') setTopUps(tu.value.topUps);
      if (se.status === 'fulfilled') setSettings(se.value);
      const failed = [ov, st, tu, se].find((r) => r.status === 'rejected') as
        | PromiseRejectedResult
        | undefined;
      if (failed) {
        toast({
          variant: 'destructive',
          title: 'Sebagian panel gagal dimuat',
          description: (failed.reason as Error).message,
        });
      }
    } finally {
      setLoading(false);
    }
  }, [toast]);

  React.useEffect(() => {
    if (currentUser?.role === 'superadmin') loadAll();
  }, [currentUser, loadAll]);

  const openDetail = async (storeId: string) => {
    try {
      setDetail(await apiFetch(`/api/superadmin/stores/${storeId}`));
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal memuat toko', description: (error as Error).message });
    }
  };

  const storeAction = async (storeId: string, body: any, successTitle: string) => {
    setBusy(true);
    try {
      await apiFetch(`/api/superadmin/stores/${storeId}/actions`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      toast({ title: successTitle });
      await loadAll();
      if (detail?.store?.id === storeId) await openDetail(storeId);
    } catch (error) {
      toast({ variant: 'destructive', title: 'Aksi gagal', description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const processTopUp = async () => {
    if (!confirmTopUp) return;
    setBusy(true);
    try {
      await apiFetch(`/api/superadmin/top-ups/${confirmTopUp.id}`, {
        method: 'POST',
        body: JSON.stringify({ action: confirmTopUp.action }),
      });
      toast({ title: confirmTopUp.action === 'approve' ? 'Top-up disetujui, saldo token ditambahkan' : 'Top-up ditolak' });
      setConfirmTopUp(null);
      await loadAll();
    } catch (error) {
      toast({ variant: 'destructive', title: 'Verifikasi gagal', description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (isLoading || !currentUser || currentUser.role !== 'superadmin') {
    return (
      <div className="flex min-h-screen w-full items-center justify-center bg-background">
        <div className="flex flex-col items-center gap-4">
          <ShieldCheck className="h-16 w-16 animate-pulse text-primary/50" />
          <p className="text-xl text-muted-foreground">Memuat panel superadmin...</p>
        </div>
      </div>
    );
  }

  const filteredStores = stores.filter((s) =>
    (storeTypeFilter === 'all' ||
      (storeTypeFilter === 'unclassified' ? !s.storeType : s.storeType === storeTypeFilter)) &&
    `${s.name} ${s.location} ${s.adminName || ''} ${s.catalogSlug || ''} ${storeTypeLabel(s.storeType)}`
      .toLowerCase().includes(storeSearch.toLowerCase()));
  // Status top-up retail 'disetujui'/'ditolak', F&B 'completed'/'rejected'.
  const topUpStatusGroup: Record<string, string[]> = {
    pending: ['pending'],
    disetujui: ['disetujui', 'completed'],
    ditolak: ['ditolak', 'rejected'],
  };
  const filteredTopUps = topUpFilter === 'all'
    ? topUps
    : topUps.filter((t) => (topUpStatusGroup[topUpFilter] || [topUpFilter]).includes(t.status));
  const maxMonthly = Math.max(1, ...(overview?.monthlyRevenue || []).map((m: any) => m.revenue));

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-3 py-4 sm:px-4">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-8 w-8 text-primary" />
            <div>
              <h1 className="text-xl font-bold">Panel Superadmin Chika POS (F&B + Retail)</h1>
              <p className="text-sm text-muted-foreground">{currentUser.name} · {currentUser.email}</p>
            </div>
          </div>
          <div className="flex gap-2">
            <Button variant="outline" onClick={loadAll} disabled={loading}>
              <RefreshCw className={`mr-2 h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Muat ulang
            </Button>
            <Button variant="ghost" onClick={logout}>
              <LogOut className="mr-2 h-4 w-4" /> Keluar
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto w-full min-w-0 max-w-7xl px-3 py-6 [&>*]:min-w-0 sm:px-4">
        <Tabs defaultValue="overview" className="w-full min-w-0">
          <TabsList className="max-w-full overflow-x-auto">
            <TabsTrigger value="overview">Ringkasan</TabsTrigger>
            <TabsTrigger value="stores">Toko ({stores.length})</TabsTrigger>
            <TabsTrigger value="topups">
              Top-Up{overview?.pendingTopUpCount ? ` (${overview.pendingTopUpCount} pending)` : ''}
            </TabsTrigger>
            <TabsTrigger value="settings">Pengaturan</TabsTrigger>
          </TabsList>

          {/* ---------- Ringkasan ---------- */}
          <TabsContent value="overview" className="space-y-6 pt-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
              {[
                { label: 'Total toko', value: overview?.totalStores ?? '-', sub: `${overview?.activeStores ?? '-'} aktif · F&B ${overview?.storeTypeCounts?.fnb ?? '-'} · Retail ${overview?.storeTypeCounts?.retail ?? '-'} · belum terklasifikasi ${overview?.storeTypeCounts?.unclassified ?? '-'}`, icon: StoreIcon },
                { label: 'Total pengguna', value: overview?.totalUsers ?? '-', sub: 'semua peran', icon: Users },
                { label: 'Saldo token platform', value: (overview?.totalTokenBalance ?? 0).toLocaleString('id-ID'), sub: 'Pradana Token', icon: Coins },
                { label: 'Total transaksi', value: (overview?.totalTransactions ?? 0).toLocaleString('id-ID'), sub: 'semua toko', icon: Receipt },
                { label: 'Total pendapatan', value: rupiah(overview?.totalRevenue ?? 0), sub: 'semua toko', icon: TrendingUp },
              ].map((card) => (
                <Card key={card.label}>
                  <CardHeader className="flex flex-row items-center justify-between pb-2">
                    <CardTitle className="text-sm font-medium text-muted-foreground">{card.label}</CardTitle>
                    <card.icon className="h-4 w-4 text-muted-foreground" />
                  </CardHeader>
                  <CardContent>
                    <div className="text-2xl font-bold">{card.value}</div>
                    <p className="text-xs text-muted-foreground">{card.sub}</p>
                  </CardContent>
                </Card>
              ))}
            </div>

            <div className="grid min-w-0 gap-4 [&>*]:min-w-0 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle>Pendapatan 6 bulan terakhir</CardTitle>
                  <CardDescription>Total nilai transaksi semua toko per bulan</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {(overview?.monthlyRevenue || []).map((m: any) => (
                    <div key={m.month}>
                      <div className="mb-1 flex justify-between text-sm">
                        <span>{m.month}</span>
                        <span className="font-medium">{rupiah(m.revenue)} · {m.transactions} trx</span>
                      </div>
                      <div className="h-2 rounded bg-muted">
                        <div className="h-2 rounded bg-primary" style={{ width: `${Math.round((m.revenue / maxMonthly) * 100)}%` }} />
                      </div>
                    </div>
                  ))}
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle>Top-up menunggu verifikasi</CardTitle>
                  <CardDescription>5 pengajuan pending terbaru</CardDescription>
                </CardHeader>
                <CardContent>
                  {(overview?.pendingTopUps || []).length === 0 && (
                    <p className="text-sm text-muted-foreground">Tidak ada pengajuan pending. 🎉</p>
                  )}
                  <div className="space-y-3">
                    {(overview?.pendingTopUps || []).map((t: any) => (
                      <div key={t.id} className="flex items-center justify-between gap-2">
                        <div>
                          <p className="font-medium">{t.storeName}</p>
                          <p className="text-xs text-muted-foreground">
                            {rupiah(t.totalAmount)} · +{(t.tokensToAdd ?? 0).toLocaleString('id-ID')} token · {tanggal(t.requestedAt)}
                          </p>
                          <StoreTypeBadge storeType={t.storeType} />
                        </div>
                        <div className="flex gap-1">
                          <Button size="sm" onClick={() => setConfirmTopUp({ id: t.id, action: 'approve', label: `${t.storeName} (+${t.tokensToAdd} token)` })}>
                            <CheckCircle className="mr-1 h-4 w-4" /> Setujui
                          </Button>
                          <Button size="sm" variant="outline" onClick={() => setConfirmTopUp({ id: t.id, action: 'reject', label: t.storeName })}>
                            <XCircle className="mr-1 h-4 w-4" /> Tolak
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </CardContent>
              </Card>
            </div>

            <Card>
              <CardHeader><CardTitle>Toko terbaru</CardTitle></CardHeader>
              <CardContent>
                <StoreTable stores={overview?.recentStores || []} onOpen={openDetail} compact />
              </CardContent>
            </Card>
          </TabsContent>

          {/* ---------- Toko ---------- */}
          <TabsContent value="stores" className="space-y-4 pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                placeholder="Cari nama toko, lokasi, admin, atau slug katalog..."
                value={storeSearch}
                onChange={(e) => setStoreSearch(e.target.value)}
                className="max-w-md"
              />
              {[['all', 'Semua'], ['fnb', 'F&B'], ['retail', 'Retail'], ['unclassified', 'Belum terklasifikasi']].map(([value, label]) => (
                <Button key={value} variant={storeTypeFilter === value ? 'default' : 'outline'} size="sm"
                  onClick={() => setStoreTypeFilter(value)}>{label}</Button>
              ))}
            </div>
            <Card>
              <CardContent className="pt-6">
                <StoreTable stores={filteredStores} onOpen={openDetail} />
              </CardContent>
            </Card>
          </TabsContent>

          {/* ---------- Top-Up ---------- */}
          <TabsContent value="topups" className="space-y-4 pt-4">
            <div className="flex gap-2">
              {[['pending', 'Pending'], ['disetujui', 'Disetujui'], ['ditolak', 'Ditolak'], ['all', 'Semua']].map(([value, label]) => (
                <Button key={value} variant={topUpFilter === value ? 'default' : 'outline'} size="sm"
                  onClick={() => setTopUpFilter(value)}>{label}</Button>
              ))}
            </div>
            <Card>
              <CardContent className="pt-6">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Toko</TableHead><TableHead>Pengajuan</TableHead>
                      <TableHead>Transfer</TableHead><TableHead>Token</TableHead>
                      <TableHead>Status</TableHead><TableHead>Bukti</TableHead><TableHead />
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredTopUps.map((t) => (
                      <TableRow key={t.id}>
                        <TableCell>
                          <p className="font-medium">{t.storeName}</p>
                          <p className="text-xs text-muted-foreground">
                            {t.userName} · {t.paymentMethod === 'qris' ? 'QRIS' : 'Transfer bank'}
                            {t.uniqueCode ? ` · kode unik ${t.uniqueCode}` : ''}
                          </p>
                          <StoreTypeBadge storeType={t.storeType} />
                        </TableCell>
                        <TableCell>{tanggal(t.requestedAt)}</TableCell>
                        <TableCell>{rupiah(t.totalAmount)}</TableCell>
                        <TableCell>+{(t.tokensToAdd ?? 0).toLocaleString('id-ID')}</TableCell>
                        <TableCell><StatusBadge status={t.status} /></TableCell>
                        <TableCell>
                          {t.proofUrl && (t.proofUrl.startsWith('r2://') ? (
                            <button
                              className="inline-flex items-center text-primary underline"
                              onClick={async () => {
                                try {
                                  const key = t.proofUrl!.slice('r2://'.length);
                                  const data = await apiFetch(`/api/superadmin/proof-url?key=${encodeURIComponent(key)}`);
                                  if (data.url) window.open(data.url, '_blank', 'noreferrer');
                                } catch (error) {
                                  toast({ variant: 'destructive', title: 'Bukti tidak bisa dibuka', description: (error as Error).message });
                                }
                              }}
                            >
                              Lihat <ExternalLink className="ml-1 h-3 w-3" />
                            </button>
                          ) : (
                            <a href={t.proofUrl} target="_blank" rel="noreferrer" className="inline-flex items-center text-primary underline">
                              Lihat <ExternalLink className="ml-1 h-3 w-3" />
                            </a>
                          ))}
                        </TableCell>
                        <TableCell>
                          {t.status === 'pending' && (
                            <div className="flex gap-1">
                              <Button size="sm" onClick={() => setConfirmTopUp({ id: t.id, action: 'approve', label: `${t.storeName} (+${t.tokensToAdd} token)` })}>Setujui</Button>
                              <Button size="sm" variant="outline" onClick={() => setConfirmTopUp({ id: t.id, action: 'reject', label: t.storeName })}>Tolak</Button>
                            </div>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                    {filteredTopUps.length === 0 && (
                      <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">Tidak ada pengajuan.</TableCell></TableRow>
                    )}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </TabsContent>

          {/* ---------- Pengaturan ---------- */}
          <TabsContent value="settings" className="pt-4">
            {settings && <SettingsForms settings={settings} onSaved={loadAll} />}
          </TabsContent>
        </Tabs>
      </main>

      {/* ---------- Detail toko ---------- */}
      <Dialog open={Boolean(detail)} onOpenChange={(open) => !open && setDetail(null)}>
        <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
          {detail && (
            <StoreDetail
              detail={detail}
              busy={busy}
              onAction={(body: any, title: string) => storeAction(detail.store.id, body, title)}
            />
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={Boolean(confirmTopUp)} onOpenChange={(open) => !open && setConfirmTopUp(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmTopUp?.action === 'approve' ? 'Setujui top-up ini?' : 'Tolak top-up ini?'}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmTopUp?.label}.{' '}
              {confirmTopUp?.action === 'approve'
                ? 'Saldo token toko langsung ditambahkan dan pelanggan menerima notifikasi WhatsApp.'
                : 'Saldo token tidak berubah dan pelanggan menerima notifikasi penolakan.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction onClick={processTopUp} disabled={busy}>
              {confirmTopUp?.action === 'approve' ? 'Ya, setujui' : 'Ya, tolak'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function storeTypeLabel(storeType?: string | null) {
  if (storeType === 'fnb') return 'F&B';
  if (storeType === 'retail') return 'Retail';
  return 'Belum terklasifikasi';
}

function StoreTypeBadge({ storeType }: { storeType?: string | null }) {
  return (
    <Badge variant={storeType ? 'outline' : 'secondary'} className="mt-1">
      {storeTypeLabel(storeType)}
    </Badge>
  );
}

function StatusBadge({ status }: { status: string }) {
  if (status === 'pending') return <Badge variant="secondary">Pending</Badge>;
  if (status === 'disetujui' || status === 'completed') return <Badge>Disetujui</Badge>;
  if (status === 'ditolak' || status === 'rejected') return <Badge variant="destructive">Ditolak</Badge>;
  if (status === 'active') return <Badge>Aktif</Badge>;
  if (status === 'inactive') return <Badge variant="destructive">Nonaktif</Badge>;
  return <Badge variant="outline">{status}</Badge>;
}

function StoreTable({ stores, onOpen, compact }: { stores: any[]; onOpen: (id: string) => void; compact?: boolean }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Toko</TableHead>
          {!compact && <TableHead>Admin</TableHead>}
          <TableHead>Saldo token</TableHead>
          <TableHead>Katalog</TableHead>
          <TableHead>Status</TableHead>
          <TableHead>Bergabung</TableHead>
          <TableHead />
        </TableRow>
      </TableHeader>
      <TableBody>
        {stores.map((s) => (
          <TableRow key={s.id}>
            <TableCell>
              <p className="font-medium">{s.name}</p>
              <p className="text-xs text-muted-foreground">{s.location}</p>
              <StoreTypeBadge storeType={s.storeType} />
            </TableCell>
            {!compact && (
              <TableCell>
                <p>{s.adminName || '-'}</p>
                <p className="text-xs text-muted-foreground">{s.adminEmail || ''} · {s.employeeCount ?? 0} karyawan</p>
              </TableCell>
            )}
            <TableCell>{(s.pradanaTokenBalance ?? 0).toLocaleString('id-ID')}</TableCell>
            <TableCell>
              {s.catalogSlug ? (
                <>
                  <p className="text-sm">/{s.catalogSlug}</p>
                  <p className="text-xs text-muted-foreground">s.d. {tanggal(s.catalogSubscriptionExpiry)}</p>
                </>
              ) : '-'}
            </TableCell>
            <TableCell><StatusBadge status={s.status ?? 'active'} /></TableCell>
            <TableCell>{tanggal(s.createdAt)}</TableCell>
            <TableCell>
              <Button size="sm" variant="outline" onClick={() => onOpen(s.id)}>Detail</Button>
            </TableCell>
          </TableRow>
        ))}
        {stores.length === 0 && (
          <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">Belum ada toko.</TableCell></TableRow>
        )}
      </TableBody>
    </Table>
  );
}

function StoreDetail({ detail, busy, onAction }: { detail: any; busy: boolean; onAction: (body: any, title: string) => void }) {
  const store = detail.store;
  const [tokenAmount, setTokenAmount] = React.useState('');
  const [tokenReason, setTokenReason] = React.useState('');
  const [catalogMonths, setCatalogMonths] = React.useState('1');
  const [storeType, setStoreType] = React.useState<string>(store.storeType || '');

  return (
    <>
      <DialogHeader>
        <DialogTitle>{store.name}</DialogTitle>
        <DialogDescription>
          {store.location} · bergabung {tanggal(store.createdAt)} ·{' '}
          {detail.totalTransactions} transaksi · {rupiah(detail.totalRevenue)}
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-6">
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <p className="text-sm text-muted-foreground">Saldo token</p>
            <p className="text-2xl font-bold">{(store.pradanaTokenBalance ?? 0).toLocaleString('id-ID')}</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Katalog</p>
            <p className="font-medium">{store.catalogSlug ? `/katalog/${store.catalogSlug}` : '-'}</p>
            <p className="text-xs text-muted-foreground">berlaku s.d. {tanggal(store.catalogSubscriptionExpiry)}</p>
          </div>
          <div>
            <p className="text-sm text-muted-foreground">Status toko</p>
            <StatusBadge status={store.status ?? 'active'} />
            <p className="mt-2 text-sm text-muted-foreground">Jenis toko</p>
            <StoreTypeBadge storeType={store.storeType} />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2">
          <Card>
            <CardHeader><CardTitle className="text-base">Sesuaikan saldo token</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label>Jumlah (negatif untuk mengurangi)</Label>
                <Input type="number" value={tokenAmount} onChange={(e) => setTokenAmount(e.target.value)} placeholder="mis. 100 atau -50" />
              </div>
              <div>
                <Label>Alasan (tercatat di log)</Label>
                <Input value={tokenReason} onChange={(e) => setTokenReason(e.target.value)} placeholder="mis. bonus promo, koreksi top-up" />
              </div>
              <Button disabled={busy || !tokenAmount || !tokenReason}
                onClick={() => onAction({ action: 'adjust-token', amount: Number(tokenAmount), reason: tokenReason }, 'Saldo token diperbarui')}>
                Simpan penyesuaian
              </Button>
            </CardContent>
          </Card>

          <Card>
            <CardHeader><CardTitle className="text-base">Langganan katalog & status</CardTitle></CardHeader>
            <CardContent className="space-y-3">
              <div>
                <Label>Perpanjang katalog (bulan)</Label>
                <Input type="number" min={1} max={36} value={catalogMonths} onChange={(e) => setCatalogMonths(e.target.value)} />
              </div>
              <Button disabled={busy}
                onClick={() => onAction({ action: 'extend-catalog', months: Number(catalogMonths) }, 'Langganan katalog diperpanjang')}>
                Perpanjang
              </Button>
              <div className="border-t pt-3">
                <Label>Jenis toko (F&B / Retail)</Label>
                <div className="mt-1 flex gap-2">
                  <select
                    className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                    value={storeType}
                    onChange={(e) => setStoreType(e.target.value)}
                  >
                    <option value="">Belum terklasifikasi</option>
                    <option value="fnb">F&B</option>
                    <option value="retail">Retail</option>
                  </select>
                  <Button variant="outline" disabled={busy || storeType === (store.storeType || '')}
                    onClick={() => onAction(
                      { action: 'set-store-type', storeType: storeType || null },
                      'Jenis toko diperbarui',
                    )}>
                    Simpan jenis
                  </Button>
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  Satu Firestore untuk kedua produk; klasifikasi manual ini tercatat di audit log.
                </p>
              </div>
              <div className="border-t pt-3">
                {(store.status ?? 'active') === 'active' ? (
                  <Button variant="destructive" disabled={busy}
                    onClick={() => onAction({ action: 'set-status', status: 'inactive' }, 'Toko dinonaktifkan')}>
                    Nonaktifkan toko
                  </Button>
                ) : (
                  <Button disabled={busy}
                    onClick={() => onAction({ action: 'set-status', status: 'active' }, 'Toko diaktifkan')}>
                    Aktifkan toko
                  </Button>
                )}
                <p className="mt-2 text-xs text-muted-foreground">Toko nonaktif tidak bisa login ke aplikasi kasir.</p>
              </div>
            </CardContent>
          </Card>
        </div>

        <div>
          <h3 className="mb-2 font-semibold">Karyawan ({detail.employees.length})</h3>
          <Table>
            <TableHeader><TableRow><TableHead>Nama</TableHead><TableHead>Email</TableHead><TableHead>Peran</TableHead><TableHead>Status</TableHead></TableRow></TableHeader>
            <TableBody>
              {detail.employees.map((u: any) => (
                <TableRow key={u.id}>
                  <TableCell>{u.name}</TableCell><TableCell>{u.email || '-'}</TableCell>
                  <TableCell>{u.role}</TableCell><TableCell>{u.status}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        {detail.tokenAdjustments.length > 0 && (
          <div>
            <h3 className="mb-2 font-semibold">Riwayat penyesuaian token</h3>
            <div className="space-y-1 text-sm">
              {detail.tokenAdjustments.map((a: any) => (
                <p key={a.id}>
                  {tanggal(a.createdAt)} · {a.amount > 0 ? '+' : ''}{a.amount} token · {a.reason}
                  <span className="text-muted-foreground"> (saldo {a.balanceBefore} → {a.balanceAfter})</span>
                </p>
              ))}
            </div>
          </div>
        )}

        {detail.topUps.length > 0 && (
          <div>
            <h3 className="mb-2 font-semibold">Riwayat top-up</h3>
            <div className="space-y-1 text-sm">
              {detail.topUps.map((t: any) => (
                <p key={t.id}>
                  {tanggal(t.requestedAt)} · {rupiah(t.totalAmount)} · +{t.tokensToAdd} token · <StatusBadge status={t.status} />
                </p>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function SettingsForms({ settings, onSaved }: { settings: any; onSaved: () => void }) {
  const { toast } = useToast();
  const [fees, setFees] = React.useState<Record<string, string>>(
    Object.fromEntries(Object.entries(settings.transactionFees).map(([k, v]) => [k, String(v)])));
  const [bank, setBank] = React.useState(settings.bankAccount);
  const [whatsapp, setWhatsapp] = React.useState({
    adminGroup: settings.whatsappConfig.adminGroup,
  });
  const [promo, setPromo] = React.useState(settings.loginPromo);
  const [qrisPayload, setQrisPayload] = React.useState(settings.qrisConfig?.payload || '');
  const [qrisMerchantId, setQrisMerchantId] = React.useState(settings.qrisConfig?.merchantId || '');
  const [gopayStatus, setGopayStatus] = React.useState<any>(null);
  const [gopayPhone, setGopayPhone] = React.useState('');
  const [gopayOtp, setGopayOtp] = React.useState('');
  const [gopayBusy, setGopayBusy] = React.useState(false);

  const loadGopayStatus = React.useCallback(async () => {
    try { setGopayStatus(await apiFetch('/api/superadmin/gopay')); } catch { /* abaikan */ }
  }, []);
  React.useEffect(() => { loadGopayStatus(); }, [loadGopayStatus]);

  const gopayAction = async (body: any) => {
    setGopayBusy(true);
    try {
      const result = await apiFetch('/api/superadmin/gopay', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      if (body.action === 'check-now') {
        toast({
          title: 'Cek mutasi selesai',
          description: result.error
            ? result.error
            : `${result.checked} pengajuan pending diperiksa, ${result.approved.length} terverifikasi otomatis${result.throttled ? ' (polling ditahan throttle 15 detik)' : ''}.`,
        });
        onSaved();
      } else {
        toast({ title: result.message || 'Berhasil' });
      }
      await loadGopayStatus();
    } catch (error) {
      toast({ variant: 'destructive', title: 'GoPay Merchant', description: (error as Error).message });
    } finally {
      setGopayBusy(false);
    }
  };
  const qrisInfo = qrisPayload.trim() ? parseQrisInfo(qrisPayload.trim()) : null;
  const [saving, setSaving] = React.useState('');

  const save = async (docId: string, values: any) => {
    setSaving(docId);
    try {
      await apiFetch('/api/superadmin/settings', {
        method: 'PUT',
        body: JSON.stringify({ docId, values }),
      });
      toast({ title: 'Pengaturan disimpan' });
      onSaved();
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal menyimpan', description: (error as Error).message });
    } finally {
      setSaving('');
    }
  };

  const feeFields: [string, string][] = [
    ['tokenValueRp', 'Nilai 1 token (Rp)'],
    ['feePercentage', 'Biaya transaksi (desimal, 0.005 = 0,5%)'],
    ['minFeeRp', 'Biaya minimum (Rp)'],
    ['maxFeeRp', 'Biaya maksimum (Rp)'],
    ['aiUsageFee', 'Biaya AI sekali pakai (token)'],
    ['newStoreBonusTokens', 'Bonus token toko baru'],
    ['aiBusinessPlanFee', 'Biaya AI Business Plan (token)'],
    ['aiSessionFee', 'Biaya sesi AI (token)'],
    ['aiSessionDurationMinutes', 'Durasi sesi AI (menit)'],
    ['catalogTrialFee', 'Katalog trial (token)'],
    ['catalogTrialDurationMonths', 'Durasi trial katalog (bulan)'],
    ['catalogMonthlyFee', 'Katalog 1 bulan (token)'],
    ['catalogSixMonthFee', 'Katalog 6 bulan (token)'],
    ['catalogYearlyFee', 'Katalog 1 tahun (token)'],
    ['taxPercentage', 'Pajak (desimal, 0.11 = 11%)'],
    ['serviceFeePercentage', 'Biaya layanan (desimal)'],
  ];

  return (
    <div className="grid min-w-0 gap-4 [&>*]:min-w-0 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Biaya platform & langganan</CardTitle>
          <CardDescription>Dokumen appSettings/transactionFees — satu untuk F&B + retail</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {feeFields.map(([field, label]) => (
              <div key={field}>
                <Label>{label}</Label>
                <Input type="number" step="any" value={fees[field] ?? ''}
                  onChange={(e) => setFees({ ...fees, [field]: e.target.value })} />
              </div>
            ))}
          </div>
          <Button disabled={saving === 'transactionFees'}
            onClick={() => save('transactionFees', Object.fromEntries(
              Object.entries(fees).map(([k, v]) => [k, Number(v)])))}>
            Simpan biaya
          </Button>
        </CardContent>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Rekening tujuan top-up</CardTitle>
            <CardDescription>Dokumen appSettings/bankAccount — satu untuk F&B + retail</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {([['bankName', 'Nama bank'], ['accountNumber', 'Nomor rekening'], ['accountHolder', 'Nama pemilik']] as const).map(([field, label]) => (
              <div key={field}>
                <Label>{label}</Label>
                <Input value={bank[field] || ''} onChange={(e) => setBank({ ...bank, [field]: e.target.value })} />
              </div>
            ))}
            <Button disabled={saving === 'bankAccount'} onClick={() => save('bankAccount', bank)}>Simpan rekening</Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>QRIS platform untuk top-up token</CardTitle>
            <CardDescription>
              Gambar QRIS statis tidak disimpan; gambar hanya dibaca menjadi
              payload teks, lalu QR dinamis nominal unik dibuat dari payload
              itu — sama seperti QRIS toko. Payload tersimpan di
              appSettings/qrisConfig. Merchant GoPay yang sama dipakai
              MiraTrade dan Chika POS F&amp;B; kode unik retail memakai
              rentang 7000–7999 agar mutasi tidak salah kredit.
              Deteksi mutasi adalah jalur tidak resmi (API privat
              GoPay Merchant); OTP SMS adalah jalur utama karena
              WhatsApp ditolak API GoPay.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div>
              <Label>Payload QRIS statis platform</Label>
              <Textarea
                value={qrisPayload}
                onChange={(e) => setQrisPayload(e.target.value)}
                placeholder="00020101021126..."
                rows={3}
                className="font-mono text-xs"
              />
              {qrisPayload.trim() && (
                qrisInfo ? (
                  <p className="mt-1 text-sm text-green-600">
                    Payload valid · Merchant: {qrisInfo.merchantName || '-'}
                    {qrisInfo.merchantCity ? ` (${qrisInfo.merchantCity})` : ''}
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-destructive">Payload tidak valid.</p>
                )
              )}
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Button disabled={saving === 'qrisConfig' || (Boolean(qrisPayload.trim()) && !qrisInfo)}
                onClick={() => save('qrisConfig', { payload: qrisPayload.trim(), merchantId: qrisMerchantId.trim() })}>
                Simpan QRIS platform
              </Button>
              <Button variant="outline" asChild>
                <label className="cursor-pointer">
                  Unggah gambar QRIS statis
                  <input
                    type="file"
                    accept="image/png, image/jpeg, image/webp"
                    className="hidden"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const decoded = await decodeQrisImage(file);
                      if (decoded && isValidQrisPayload(decoded)) {
                        setQrisPayload(decoded);
                        // Langsung simpan: unggahan tidak boleh hilang
                        // hanya karena halaman di-refresh sebelum tombol
                        // Simpan ditekan.
                        await save('qrisConfig', {
                          payload: decoded,
                          merchantId: qrisMerchantId.trim(),
                        });
                        toast({ title: 'Payload QRIS terbaca & tersimpan', description: `Merchant: ${parseQrisInfo(decoded)?.merchantName || '-'}` });
                      } else {
                        toast({ variant: 'destructive', title: 'Tidak terbaca', description: 'Gambar tidak memuat QRIS yang valid.' });
                      }
                    }}
                  />
                </label>
              </Button>
            </div>
            <div>
              <Label>Merchant ID GoPay (format G..., untuk deteksi mutasi)</Label>
              <Input
                value={qrisMerchantId}
                onChange={(e) => setQrisMerchantId(e.target.value)}
                onBlur={() => {
                  if (qrisPayload.trim() && qrisMerchantId.trim()) {
                    save('qrisConfig', {
                      payload: qrisPayload.trim(),
                      merchantId: qrisMerchantId.trim(),
                    });
                  }
                }}
                placeholder="G..."
              />
            </div>
            <p className="text-xs text-muted-foreground">
              Kosongkan payload lalu simpan untuk mematikan opsi QRIS di dialog top-up.
            </p>

            <div className="space-y-3 border-t pt-4">
              <div>
                <h3 className="font-semibold">Deteksi Mutasi GoPay Merchant</h3>
                <p className="text-sm text-muted-foreground">
                  {gopayStatus?.hasSession
                    ? `Sesi aktif${gopayStatus.sessionUpdatedAt ? ` sejak ${tanggal(gopayStatus.sessionUpdatedAt)}` : ''}. Top-up QRIS terverifikasi otomatis dari mutasi.`
                    : 'Belum login. Login OTP dengan nomor GoPay Merchant agar top-up QRIS terverifikasi otomatis.'}
                  {gopayStatus?.lastPollAt ? ` Cek mutasi terakhir ${new Date(gopayStatus.lastPollAt).toLocaleString('id-ID')}.` : ''}
                  {gopayStatus?.lastPollError ? ` Cek terakhir gagal: ${gopayStatus.lastPollError}` : ''}
                </p>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={gopayPhone}
                  onChange={(e) => setGopayPhone(e.target.value)}
                  placeholder="Nomor HP GoPay Merchant"
                  className="flex-1"
                />
                <Button disabled={gopayBusy || !gopayPhone}
                  onClick={() => gopayAction({ action: 'request-otp', phone: gopayPhone, channel: 'sms' })}>
                  Kirim OTP SMS
                </Button>
                <Button variant="outline" disabled={gopayBusy || !gopayPhone}
                  onClick={() => gopayAction({ action: 'request-otp', phone: gopayPhone, channel: 'whatsapp' })}>
                  Coba OTP WhatsApp
                </Button>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={gopayOtp}
                  onChange={(e) => setGopayOtp(e.target.value)}
                  placeholder="Kode OTP"
                  className="flex-1"
                />
                <Button disabled={gopayBusy || !gopayOtp}
                  onClick={() => gopayAction({ action: 'verify-otp', code: gopayOtp })}>
                  Verifikasi OTP
                </Button>
                <Button variant="secondary" disabled={gopayBusy}
                  onClick={() => gopayAction({ action: 'check-now' })}>
                  Cek Mutasi Sekarang
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Notifikasi WhatsApp</CardTitle>
            <CardDescription>
              Dokumen appSettings/whatsappConfig — satu untuk F&B + retail.
              Device ID WhatsApp (gateway)
              hanya dari environment variable WHATSAPP_DEVICE_ID di server
              ({settings.whatsappConfig.deviceIdConfigured ? 'sudah terpasang' : 'belum terpasang'})
              dan tidak pernah disimpan ke Firestore.
              {settings.whatsappConfig.adminGroupFromEnv && ' Grup admin saat ini diambil dari environment variable dan menang atas nilai di sini.'}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div>
              <Label>Grup admin</Label>
              <Input value={whatsapp.adminGroup} onChange={(e) => setWhatsapp({ ...whatsapp, adminGroup: e.target.value })} />
            </div>
            <Button disabled={saving === 'whatsappConfig'} onClick={() => save('whatsappConfig', whatsapp)}>Simpan WhatsApp</Button>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Promo halaman login</CardTitle>
            <CardDescription>Dokumen appSettings/loginPromo — satu untuk F&B + retail</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div>
              <Label>Judul</Label>
              <Input value={promo.title} onChange={(e) => setPromo({ ...promo, title: e.target.value })} />
            </div>
            <div>
              <Label>Isi promo</Label>
              <Textarea value={promo.text} onChange={(e) => setPromo({ ...promo, text: e.target.value })} />
            </div>
            <Button disabled={saving === 'loginPromo'} onClick={() => save('loginPromo', promo)}>Simpan promo</Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
