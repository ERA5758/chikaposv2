'use client';

import * as React from 'react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/auth-context';
import { useDashboard } from '@/contexts/dashboard-context';
import { useToast } from '@/hooks/use-toast';
import { inventoryMutation, productMutation } from '@/lib/pending-order-client';
import { findByBarcode, productVariants } from '@/lib/pricing';
import {
  STOCK_SOURCE_LABELS,
  opnameDifference,
  type StockLedgerEntry,
  type StockOpname,
  type StockSource,
} from '@/lib/stock';
import type { Product } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { BarcodeScanner } from '@/components/dashboard/barcode-scanner';
import { AlertTriangle, Camera, ClipboardCheck, History, Loader2, Plus, Save, Search, SlidersHorizontal, Trash2 } from 'lucide-react';

// Stok & Opname: riwayat stok (ledger), sesi stok opname
// draft -> terapkan, dan penyesuaian stok manual beralasan.
// Semua mutasi lewat API server; halaman ini hanya membaca
// koleksi toko sendiri + mengirim aksi.

type Unit = {
  key: string;
  productId: string;
  variantId: string;
  label: string;
  stock: number;
  reservedStock: number;
};

function unitsOf(products: Product[]): Unit[] {
  const units: Unit[] = [];
  for (const product of products) {
    const variants = productVariants(product);
    if (variants.length > 0) {
      for (const variant of variants) {
        units.push({
          key: `${product.id}::${variant.id}`,
          productId: product.id,
          variantId: variant.id,
          label: `${product.name} — ${variant.name}`,
          stock: variant.stock,
          reservedStock: variant.reservedStock ?? 0,
        });
      }
    } else {
      units.push({
        key: `${product.id}::`,
        productId: product.id,
        variantId: '',
        label: product.name,
        stock: product.stock,
        reservedStock: product.reservedStock ?? 0,
      });
    }
  }
  return units;
}

function formatTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
}

type DraftRow = { unit: Unit; counted: number; reason: string };

export default function Inventory() {
  const { currentUser, activeStore } = useAuth();
  const { dashboardData, refreshData } = useDashboard();
  const { toast } = useToast();
  const isAdmin = currentUser?.role === 'admin';
  const storeId = activeStore?.id;
  const products = React.useMemo(() => dashboardData?.products ?? [], [dashboardData]);
  const units = React.useMemo(() => unitsOf(products), [products]);
  const unitByKey = React.useMemo(() => new Map(units.map((u) => [u.key, u])), [units]);

  const [ledger, setLedger] = React.useState<StockLedgerEntry[]>([]);
  const [opnames, setOpnames] = React.useState<StockOpname[]>([]);
  const [sourceFilter, setSourceFilter] = React.useState<string>('semua');
  const [productFilter, setProductFilter] = React.useState<string>('semua');
  const [ledgerSearch, setLedgerSearch] = React.useState('');

  const [draftId, setDraftId] = React.useState<string | null>(null);
  const [draftNote, setDraftNote] = React.useState('');
  const [rows, setRows] = React.useState<DraftRow[]>([]);
  const [scanCode, setScanCode] = React.useState('');
  const [unitSearch, setUnitSearch] = React.useState('');
  const [scannerOpen, setScannerOpen] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);

  const [adjustKey, setAdjustKey] = React.useState('');
  const [adjustStock, setAdjustStock] = React.useState('');
  const [adjustReason, setAdjustReason] = React.useState('');

  React.useEffect(() => {
    if (!storeId) return;
    const unsubLedger = onSnapshot(
      query(collection(db, 'stores', storeId, 'stockLedger'), orderBy('createdAt', 'desc'), limit(300)),
      (snap) => setLedger(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StockLedgerEntry)),
      (error) => console.error('Gagal memuat riwayat stok:', error),
    );
    const unsubOpnames = onSnapshot(
      query(collection(db, 'stores', storeId, 'stockOpnames'), orderBy('createdAt', 'desc'), limit(50)),
      (snap) => setOpnames(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as StockOpname)),
      (error) => console.error('Gagal memuat opname:', error),
    );
    return () => {
      unsubLedger();
      unsubOpnames();
    };
  }, [storeId]);

  const filteredLedger = ledger.filter((entry) => {
    if (sourceFilter !== 'semua' && entry.source !== sourceFilter) return false;
    if (productFilter !== 'semua' && entry.productId !== productFilter) return false;
    if (ledgerSearch) {
      const needle = ledgerSearch.toLowerCase();
      const haystack = `${entry.productName} ${entry.variantName ?? ''} ${entry.reason} ${entry.actorName}`.toLowerCase();
      if (!haystack.includes(needle)) return false;
    }
    return true;
  });

  const addRow = React.useCallback(
    (unit: Unit, counted: number) => {
      setRows((prev) => {
        if (prev.some((row) => row.unit.key === unit.key)) return prev;
        return [...prev, { unit, counted, reason: '' }];
      });
    },
    [],
  );

  const handleScan = React.useCallback(
    (code: string) => {
      const match = findByBarcode(products, code);
      if (!match) {
        toast({ variant: 'destructive', title: 'Barcode tidak ditemukan', description: code });
        return;
      }
      if (!match.variant && productVariants(match.product).length > 0) {
        toast({
          variant: 'destructive',
          title: 'Barcode produk bervarian',
          description: 'Scan barcode/SKU variannya, atau pilih varian dari daftar.',
        });
        return;
      }
      const key = `${match.product.id}::${match.variant?.id ?? ''}`;
      const unit = unitByKey.get(key);
      if (!unit) return;
      setRows((prev) => {
        const existing = prev.find((row) => row.unit.key === key);
        if (existing) {
          return prev.map((row) =>
            row.unit.key === key ? { ...row, counted: row.counted + 1 } : row,
          );
        }
        return [...prev, { unit, counted: 1, reason: '' }];
      });
      toast({ title: 'Terhitung +1', description: unit.label });
    },
    [products, unitByKey, toast],
  );

  const loadAllUnits = () => {
    setRows(units.map((unit) => ({ unit, counted: unit.stock, reason: '' })));
    toast({
      title: 'Semua unit dimuat',
      description: 'Hitungan awal = stok sistem. Ubah yang fisiknya berbeda.',
    });
  };

  const resumeDraft = (opname: StockOpname) => {
    const nextRows: DraftRow[] = [];
    for (const item of opname.items ?? []) {
      const unit = unitByKey.get(`${item.productId}::${item.variantId ?? ''}`);
      if (unit) nextRows.push({ unit, counted: item.countedStock, reason: item.reason ?? '' });
    }
    setDraftId(opname.id);
    setDraftNote(opname.note ?? '');
    setRows(nextRows);
    toast({ title: 'Draft opname dimuat', description: `${nextRows.length} item.` });
  };

  const saveDraft = async (): Promise<string> => {
    if (!storeId) throw new Error('Toko belum dipilih.');
    if (rows.length === 0) throw new Error('Belum ada item opname.');
    const data = await inventoryMutation({
      action: 'opname-save-draft',
      storeId,
      opnameId: draftId ?? undefined,
      note: draftNote,
      items: rows.map((row) => ({
        productId: row.unit.productId,
        variantId: row.unit.variantId || undefined,
        countedStock: row.counted,
        reason: row.reason || undefined,
      })),
    });
    setDraftId(data.opnameId);
    return data.opnameId as string;
  };

  const runBusy = async (key: string, work: () => Promise<void>) => {
    setBusy(key);
    try {
      await work();
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Gagal',
        description: (error as Error).message || 'Terjadi kesalahan. Coba lagi.',
      });
    } finally {
      setBusy(null);
    }
  };

  const applyOpname = () =>
    runBusy('apply', async () => {
      const id = await saveDraft();
      const data = await inventoryMutation({ action: 'opname-apply', storeId, opnameId: id });
      toast({
        title: 'Opname diterapkan',
        description: `${data.changedUnits} dari ${data.totalUnits} unit stoknya berubah. Selisih tercatat di riwayat stok.`,
      });
      setDraftId(null);
      setDraftNote('');
      setRows([]);
      refreshData();
    });

  const adjustUnit = unitByKey.get(adjustKey);
  const submitAdjust = () =>
    runBusy('adjust', async () => {
      if (!adjustUnit) throw new Error('Pilih produk/varian dulu.');
      const stock = Number(adjustStock);
      if (!Number.isInteger(stock) || stock < 0) throw new Error('Stok baru harus bilangan bulat ≥ 0.');
      if (adjustReason.trim().length < 3) throw new Error('Alasan penyesuaian wajib diisi.');
      await productMutation({
        action: 'stock',
        storeId,
        productId: adjustUnit.productId,
        variantId: adjustUnit.variantId || undefined,
        stock,
        reason: adjustReason.trim(),
      });
      toast({ title: 'Stok disesuaikan', description: `${adjustUnit.label} menjadi ${stock}.` });
      setAdjustStock('');
      setAdjustReason('');
      refreshData();
    });

  const problemRows = rows.filter((row) => row.counted < row.unit.reservedStock);
  const searchResults = unitSearch
    ? units.filter((u) => u.label.toLowerCase().includes(unitSearch.toLowerCase())).slice(0, 8)
    : [];

  return (
    <div className="grid gap-4">
      <Tabs defaultValue="riwayat">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="riwayat"><History className="mr-1 h-4 w-4" /> Riwayat Stok</TabsTrigger>
          <TabsTrigger value="opname"><ClipboardCheck className="mr-1 h-4 w-4" /> Opname</TabsTrigger>
          <TabsTrigger value="penyesuaian"><SlidersHorizontal className="mr-1 h-4 w-4" /> Penyesuaian</TabsTrigger>
        </TabsList>

        <TabsContent value="riwayat">
          <Card>
            <CardHeader>
              <CardTitle className="font-headline tracking-wider">Riwayat Stok</CardTitle>
              <CardDescription>
                Setiap perubahan stok fisik & reservasi per produk/varian: siapa, kapan,
                sebelum → sesudah, selisih, alasan, dan sumbernya. 300 catatan terbaru.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-3">
                <div className="relative">
                  <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                  <Input className="pl-8" placeholder="Cari produk/alasan/petugas..." value={ledgerSearch} onChange={(e) => setLedgerSearch(e.target.value)} />
                </div>
                <Select value={sourceFilter} onValueChange={setSourceFilter}>
                  <SelectTrigger><SelectValue placeholder="Semua sumber" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="semua">Semua sumber</SelectItem>
                    {(Object.keys(STOCK_SOURCE_LABELS) as StockSource[]).map((source) => (
                      <SelectItem key={source} value={source}>{STOCK_SOURCE_LABELS[source]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={productFilter} onValueChange={setProductFilter}>
                  <SelectTrigger><SelectValue placeholder="Semua produk" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="semua">Semua produk</SelectItem>
                    {products.map((product) => (
                      <SelectItem key={product.id} value={product.id}>{product.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {filteredLedger.length === 0 && (
                <p className="py-6 text-center text-sm text-muted-foreground">
                  Belum ada catatan riwayat stok yang cocok.
                </p>
              )}
              <div className="space-y-2">
                {filteredLedger.map((entry) => (
                  <div key={entry.id} className="rounded-md border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">
                        {entry.productName}{entry.variantName ? ` — ${entry.variantName}` : ''}
                      </span>
                      <Badge variant="outline">{STOCK_SOURCE_LABELS[entry.source] ?? entry.source}</Badge>
                      <span className="ml-auto text-xs text-muted-foreground">{formatTime(entry.createdAt)}</span>
                    </div>
                    <p className="mt-1 font-mono text-xs sm:text-sm">
                      Stok {entry.stockBefore} → {entry.stockAfter}
                      {' '}({entry.stockDelta > 0 ? `+${entry.stockDelta}` : entry.stockDelta})
                      {entry.reservedDelta !== 0 && (
                        <> · Reservasi {entry.reservedBefore} → {entry.reservedAfter} ({entry.reservedDelta > 0 ? `+${entry.reservedDelta}` : entry.reservedDelta})</>
                      )}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {entry.reason} · oleh {entry.actorName}
                    </p>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="opname">
          <Card>
            <CardHeader>
              <CardTitle className="font-headline tracking-wider">Stok Opname</CardTitle>
              <CardDescription>
                Hitung fisik per produk/varian, simpan sebagai draft, lalu terapkan.
                Scan barcode menambah hitungan +1 (mulai dari 0). Hitungan di bawah
                reservasi pending aktif ditandai dan ditolak saat menerapkan.
                {!isAdmin && ' Hanya admin yang bisa menerapkan opname.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" size="sm" onClick={loadAllUnits} disabled={!isAdmin}>
                  Muat semua produk (hitungan = stok sistem)
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={() => { setDraftId(null); setDraftNote(''); setRows([]); }}>
                  Sesi baru
                </Button>
              </div>
              <form
                className="flex gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (scanCode.trim()) handleScan(scanCode.trim());
                  setScanCode('');
                }}
              >
                <Input
                  placeholder="Scan / ketik barcode atau SKU, Enter = +1"
                  value={scanCode}
                  onChange={(e) => setScanCode(e.target.value)}
                  disabled={!isAdmin}
                />
                <Button type="button" variant="outline" onClick={() => setScannerOpen(true)} disabled={!isAdmin}>
                  <Camera className="mr-1 h-4 w-4" /> Kamera
                </Button>
              </form>
              <div className="relative">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  className="pl-8"
                  placeholder="Cari produk/varian untuk ditambahkan..."
                  value={unitSearch}
                  onChange={(e) => setUnitSearch(e.target.value)}
                  disabled={!isAdmin}
                />
                {searchResults.length > 0 && (
                  <div className="mt-1 space-y-1 rounded-md border p-1">
                    {searchResults.map((unit) => (
                      <button
                        key={unit.key}
                        type="button"
                        className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-muted"
                        onClick={() => { addRow(unit, 0); setUnitSearch(''); }}
                      >
                        <span>{unit.label}</span>
                        <span className="text-xs text-muted-foreground">sistem {unit.stock}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {rows.length === 0 && (
                <p className="py-4 text-center text-sm text-muted-foreground">
                  Belum ada item. Muat semua produk, scan barcode, atau cari produk di atas.
                </p>
              )}
              <div className="space-y-2">
                {rows.map((row) => {
                  const diff = opnameDifference(row.unit.stock, row.counted);
                  const problem = row.counted < row.unit.reservedStock;
                  return (
                    <div key={row.unit.key} className={`rounded-md border p-3 ${problem ? 'border-destructive' : ''}`}>
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-medium">{row.unit.label}</span>
                        <span className="text-xs text-muted-foreground">
                          sistem {row.unit.stock}
                          {row.unit.reservedStock > 0 ? ` · direservasi ${row.unit.reservedStock}` : ''}
                        </span>
                        <Badge variant={diff === 0 ? 'secondary' : diff < 0 ? 'destructive' : 'default'}>
                          selisih {diff > 0 ? `+${diff}` : diff}
                        </Badge>
                        <Button
                          type="button" variant="ghost" size="icon" className="ml-auto"
                          aria-label="Hapus item"
                          onClick={() => setRows((prev) => prev.filter((r) => r.unit.key !== row.unit.key))}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </div>
                      {problem && (
                        <p className="mt-1 flex items-center gap-1 text-xs text-destructive">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Hitungan di bawah {row.unit.reservedStock} unit reservasi pending aktif — penerapan akan ditolak.
                        </p>
                      )}
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <div className="flex items-center gap-2">
                          <Label className="text-xs">Hitung fisik</Label>
                          <Button type="button" variant="outline" size="sm" onClick={() => setRows((prev) => prev.map((r) => r.unit.key === row.unit.key ? { ...r, counted: Math.max(0, r.counted - 1) } : r))}>−</Button>
                          <Input
                            type="number" inputMode="numeric" min={0} className="w-24 text-center"
                            value={row.counted}
                            onChange={(e) => setRows((prev) => prev.map((r) => r.unit.key === row.unit.key ? { ...r, counted: Math.max(0, Math.floor(Number(e.target.value) || 0)) } : r))}
                            onFocus={(e) => e.target.select()}
                          />
                          <Button type="button" variant="outline" size="sm" onClick={() => setRows((prev) => prev.map((r) => r.unit.key === row.unit.key ? { ...r, counted: r.counted + 1 } : r))}>
                            <Plus className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                        <Input
                          placeholder="Alasan selisih item ini (opsional)"
                          value={row.reason}
                          onChange={(e) => setRows((prev) => prev.map((r) => r.unit.key === row.unit.key ? { ...r, reason: e.target.value } : r))}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="space-y-1">
                <Label className="text-xs">Catatan/alasan sesi opname</Label>
                <Textarea value={draftNote} onChange={(e) => setDraftNote(e.target.value)} placeholder="Mis. opname bulanan akhir Desember" disabled={!isAdmin} />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button" variant="outline" disabled={!isAdmin || rows.length === 0 || busy !== null}
                  onClick={() => runBusy('draft', async () => { await saveDraft(); toast({ title: 'Draft opname tersimpan' }); })}
                >
                  {busy === 'draft' ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />}
                  Simpan draft
                </Button>
                <Button
                  type="button" disabled={!isAdmin || rows.length === 0 || busy !== null || problemRows.length > 0}
                  onClick={applyOpname}
                >
                  {busy === 'apply' ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <ClipboardCheck className="mr-1 h-4 w-4" />}
                  Terapkan opname
                </Button>
                {draftId && (
                  <Button
                    type="button" variant="destructive" disabled={!isAdmin || busy !== null}
                    onClick={() => runBusy('cancel', async () => {
                      await inventoryMutation({ action: 'opname-cancel', storeId, opnameId: draftId });
                      setDraftId(null); setDraftNote(''); setRows([]);
                      toast({ title: 'Draft opname dibatalkan' });
                    })}
                  >
                    Batalkan draft
                  </Button>
                )}
              </div>
              {problemRows.length > 0 && (
                <p className="text-xs text-destructive">
                  {problemRows.length} item hitungannya di bawah reservasi pending — perbaiki hitungan atau selesaikan pesanannya dulu.
                </p>
              )}

              <div className="space-y-2 pt-2">
                <p className="text-sm font-medium">Sesi opname terakhir</p>
                {opnames.length === 0 && <p className="text-sm text-muted-foreground">Belum ada sesi opname.</p>}
                {opnames.map((opname) => (
                  <div key={opname.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                    <Badge variant={opname.status === 'diterapkan' ? 'default' : opname.status === 'draft' ? 'secondary' : 'outline'}>
                      {opname.status}
                    </Badge>
                    <span>{formatTime(opname.createdAt)} · {opname.items?.length ?? 0} item · {opname.createdByName}</span>
                    {opname.note && <span className="text-muted-foreground">“{opname.note}”</span>}
                    {opname.status === 'draft' && isAdmin && (
                      <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => resumeDraft(opname)}>
                        Lanjutkan
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="penyesuaian">
          <Card>
            <CardHeader>
              <CardTitle className="font-headline tracking-wider">Penyesuaian Stok Manual</CardTitle>
              <CardDescription>
                Di luar opname: tetapkan stok fisik baru per produk/varian dengan alasan wajib.
                Tercatat di riwayat stok. Tidak bisa di bawah reservasi pending aktif.
                {!isAdmin && ' Hanya admin.'}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <Label className="text-xs">Produk/varian</Label>
                <Select value={adjustKey} onValueChange={(key) => { setAdjustKey(key); setAdjustStock(String(unitByKey.get(key)?.stock ?? '')); }}>
                  <SelectTrigger><SelectValue placeholder="Pilih produk/varian" /></SelectTrigger>
                  <SelectContent>
                    {units.map((unit) => (
                      <SelectItem key={unit.key} value={unit.key}>
                        {unit.label} (stok {unit.stock}{unit.reservedStock > 0 ? `, direservasi ${unit.reservedStock}` : ''})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">Stok fisik baru</Label>
                  <Input type="number" inputMode="numeric" min={0} value={adjustStock} onChange={(e) => setAdjustStock(e.target.value)} disabled={!isAdmin} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Alasan (wajib)</Label>
                  <Input placeholder="Mis. barang rusak 2 pcs" value={adjustReason} onChange={(e) => setAdjustReason(e.target.value)} disabled={!isAdmin} />
                </div>
              </div>
              <Button type="button" disabled={!isAdmin || !adjustUnit || busy !== null} onClick={submitAdjust}>
                {busy === 'adjust' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                Simpan penyesuaian
              </Button>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={scannerOpen} onOpenChange={setScannerOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Scan barcode opname</DialogTitle>
            <DialogDescription>Setiap scan menambah hitungan fisik +1.</DialogDescription>
          </DialogHeader>
          {scannerOpen && (
            <BarcodeScanner
              onScan={(code) => {
                setScannerOpen(false);
                handleScan(code);
              }}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
