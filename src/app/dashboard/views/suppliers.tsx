'use client';

import * as React from 'react';
import { collection, limit, onSnapshot, orderBy, query } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/auth-context';
import { useDashboard } from '@/contexts/dashboard-context';
import { useToast } from '@/hooks/use-toast';
import { purchaseMutation, supplierMutation } from '@/lib/pending-order-client';
import { productVariants } from '@/lib/pricing';
import {
  purchaseDebt,
  supplierDebtSummary,
  type Purchase,
  type PurchasePaymentMethod,
  type Supplier,
} from '@/lib/stock';
import type { Product } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { Loader2, PackageCheck, Plus, Trash2, Truck, Wallet } from 'lucide-react';

// Supplier & Pembelian: data supplier, pesanan pembelian -> terima
// barang (stok + harga modal rata-rata tertimbang), pembayaran
// hutang sebagian, dan daftar hutang per supplier. Mutasi lewat
// API server (admin); halaman ini membaca koleksi toko sendiri.

type Unit = { key: string; productId: string; variantId: string; label: string; stock: number; costPrice: number };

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
          costPrice: variant.costPrice ?? 0,
        });
      }
    } else {
      units.push({
        key: `${product.id}::`,
        productId: product.id,
        variantId: '',
        label: product.name,
        stock: product.stock,
        costPrice: product.costPrice ?? 0,
      });
    }
  }
  return units;
}

const rp = (value: number) => `Rp ${value.toLocaleString('id-ID')}`;
const formatTime = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString('id-ID', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

type ItemRow = { unitKey: string; quantity: string; unitCost: string };

export default function Suppliers() {
  const { activeStore } = useAuth();
  const { dashboardData, refreshData } = useDashboard();
  const { toast } = useToast();
  const storeId = activeStore?.id;
  const products = React.useMemo(() => dashboardData?.products ?? [], [dashboardData]);
  const units = React.useMemo(() => unitsOf(products), [products]);
  const unitByKey = React.useMemo(() => new Map(units.map((u) => [u.key, u])), [units]);

  const [suppliers, setSuppliers] = React.useState<Supplier[]>([]);
  const [purchases, setPurchases] = React.useState<Purchase[]>([]);
  const [busy, setBusy] = React.useState<string | null>(null);

  const [supplierForm, setSupplierForm] = React.useState({ id: '', name: '', contactName: '', whatsapp: '', address: '', notes: '' });
  const [purchaseSupplierId, setPurchaseSupplierId] = React.useState('');
  const [itemRows, setItemRows] = React.useState<ItemRow[]>([{ unitKey: '', quantity: '1', unitCost: '' }]);
  const [receiveNow, setReceiveNow] = React.useState(true);
  const [initialAmount, setInitialAmount] = React.useState('');
  const [initialMethod, setInitialMethod] = React.useState<PurchasePaymentMethod>('Transfer');
  const [purchaseNote, setPurchaseNote] = React.useState('');
  const [invoiceNumber, setInvoiceNumber] = React.useState('');
  const [dueDate, setDueDate] = React.useState('');

  const [payTarget, setPayTarget] = React.useState<Purchase | null>(null);
  const [payAmount, setPayAmount] = React.useState('');
  const [payMethod, setPayMethod] = React.useState<PurchasePaymentMethod>('Transfer');
  const [payNote, setPayNote] = React.useState('');

  React.useEffect(() => {
    if (!storeId) return;
    const unsubSuppliers = onSnapshot(
      query(collection(db, 'stores', storeId, 'suppliers'), orderBy('name')),
      (snap) => setSuppliers(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Supplier)),
      (error) => console.error('Gagal memuat supplier:', error),
    );
    const unsubPurchases = onSnapshot(
      query(collection(db, 'stores', storeId, 'purchases'), orderBy('createdAt', 'desc'), limit(200)),
      (snap) => setPurchases(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as Purchase)),
      (error) => console.error('Gagal memuat pembelian:', error),
    );
    return () => {
      unsubSuppliers();
      unsubPurchases();
    };
  }, [storeId]);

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

  const saveSupplier = () =>
    runBusy('supplier', async () => {
      await supplierMutation({
        action: supplierForm.id ? 'update' : 'create',
        storeId,
        supplierId: supplierForm.id || undefined,
        name: supplierForm.name,
        contactName: supplierForm.contactName,
        whatsapp: supplierForm.whatsapp,
        address: supplierForm.address,
        notes: supplierForm.notes,
      });
      toast({ title: supplierForm.id ? 'Supplier diperbarui' : 'Supplier ditambahkan' });
      setSupplierForm({ id: '', name: '', contactName: '', whatsapp: '', address: '', notes: '' });
    });

  const purchaseTotal = itemRows.reduce((sum, row) => {
    const qty = Math.floor(Number(row.quantity) || 0);
    const cost = Math.floor(Number(row.unitCost) || 0);
    return sum + qty * cost;
  }, 0);

  const createPurchase = () =>
    runBusy('purchase', async () => {
      if (!purchaseSupplierId) throw new Error('Pilih supplier dulu.');
      const items = itemRows
        .filter((row) => row.unitKey)
        .map((row) => {
          const unit = unitByKey.get(row.unitKey)!;
          return {
            productId: unit.productId,
            variantId: unit.variantId || undefined,
            quantity: Math.floor(Number(row.quantity) || 0),
            unitCost: Math.floor(Number(row.unitCost) || 0),
          };
        });
      if (items.length === 0) throw new Error('Tambahkan minimal satu item.');
      const amount = Math.floor(Number(initialAmount) || 0);
      const data = await purchaseMutation({
        action: 'create',
        storeId,
        supplierId: purchaseSupplierId,
        items,
        receiveNow,
        note: purchaseNote,
        invoiceNumber,
        dueDate: dueDate || undefined,
        initialPayment: amount > 0 ? { amount, method: initialMethod } : undefined,
      });
      toast({
        title: receiveNow ? 'Pembelian diterima, stok masuk' : 'Pesanan pembelian dibuat',
        description: `Total ${rp(data.totalAmount)} · sisa hutang ${rp(data.remainingAmount)} (${data.paymentStatus}).`,
      });
      setItemRows([{ unitKey: '', quantity: '1', unitCost: '' }]);
      setInitialAmount('');
      setPurchaseNote('');
      setInvoiceNumber('');
      setDueDate('');
      refreshData();
    });

  const debtSummary = supplierDebtSummary(purchases);
  const unpaid = purchases.filter(
    (p) => p.status !== 'dibatalkan' && purchaseDebt(p).remainingAmount > 0,
  );

  const paymentBadge = (purchase: Purchase) => {
    const debt = purchaseDebt(purchase);
    if (purchase.status === 'dibatalkan') return <Badge variant="outline">dibatalkan</Badge>;
    if (debt.paymentStatus === 'lunas') return <Badge>lunas</Badge>;
    if (debt.paymentStatus === 'sebagian') return <Badge variant="secondary">sebagian</Badge>;
    return <Badge variant="destructive">belum bayar</Badge>;
  };

  return (
    <div className="grid gap-4">
      <Tabs defaultValue="pembelian">
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="supplier"><Truck className="mr-1 h-4 w-4" /> Supplier</TabsTrigger>
          <TabsTrigger value="pembelian"><PackageCheck className="mr-1 h-4 w-4" /> Pembelian</TabsTrigger>
          <TabsTrigger value="hutang"><Wallet className="mr-1 h-4 w-4" /> Hutang</TabsTrigger>
        </TabsList>

        <TabsContent value="supplier">
          <Card>
            <CardHeader>
              <CardTitle className="font-headline tracking-wider">Data Supplier</CardTitle>
              <CardDescription>Nama, kontak/WA, alamat, dan catatan supplier toko.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">Nama supplier *</Label>
                  <Input value={supplierForm.name} onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })} placeholder="Mis. CV Sumber Jaya" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Nama kontak</Label>
                  <Input value={supplierForm.contactName} onChange={(e) => setSupplierForm({ ...supplierForm, contactName: e.target.value })} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">WhatsApp</Label>
                  <Input value={supplierForm.whatsapp} onChange={(e) => setSupplierForm({ ...supplierForm, whatsapp: e.target.value })} placeholder="08..." inputMode="tel" />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Alamat</Label>
                  <Input value={supplierForm.address} onChange={(e) => setSupplierForm({ ...supplierForm, address: e.target.value })} />
                </div>
              </div>
              <div className="space-y-1">
                <Label className="text-xs">Catatan</Label>
                <Textarea value={supplierForm.notes} onChange={(e) => setSupplierForm({ ...supplierForm, notes: e.target.value })} placeholder="Mis. tempo 14 hari, kirim tiap Senin" />
              </div>
              <div className="flex gap-2">
                <Button type="button" disabled={busy !== null || supplierForm.name.trim().length < 2} onClick={saveSupplier}>
                  {busy === 'supplier' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                  {supplierForm.id ? 'Simpan perubahan' : 'Tambah supplier'}
                </Button>
                {supplierForm.id && (
                  <Button type="button" variant="outline" onClick={() => setSupplierForm({ id: '', name: '', contactName: '', whatsapp: '', address: '', notes: '' })}>
                    Batal ubah
                  </Button>
                )}
              </div>
              <div className="space-y-2 pt-2">
                {suppliers.length === 0 && <p className="text-sm text-muted-foreground">Belum ada supplier.</p>}
                {suppliers.map((supplier) => (
                  <div key={supplier.id} className="rounded-md border p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{supplier.name}</span>
                      <span className="ml-auto flex gap-1">
                        <Button type="button" variant="outline" size="sm" onClick={() => setSupplierForm({
                          id: supplier.id,
                          name: supplier.name,
                          contactName: supplier.contactName ?? '',
                          whatsapp: supplier.whatsapp ?? '',
                          address: supplier.address ?? '',
                          notes: supplier.notes ?? '',
                        })}>Ubah</Button>
                        <Button
                          type="button" variant="ghost" size="sm" aria-label="Hapus supplier"
                          onClick={() => runBusy(`del-${supplier.id}`, async () => {
                            await supplierMutation({ action: 'delete', storeId, supplierId: supplier.id });
                            toast({ title: 'Supplier dihapus' });
                          })}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {[supplier.contactName, supplier.whatsapp, supplier.address].filter(Boolean).join(' · ') || '—'}
                    </p>
                    {supplier.notes && <p className="text-xs text-muted-foreground">{supplier.notes}</p>}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="pembelian">
          <Card>
            <CardHeader>
              <CardTitle className="font-headline tracking-wider">Pembelian / Terima Barang</CardTitle>
              <CardDescription>
                Item per produk/varian dengan harga beli. Terima barang menambah stok dan
                memperbarui harga modal rata-rata tertimbang per unit jual. Pembayaran
                awal opsional; sisanya jadi hutang supplier.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="space-y-1">
                <Label className="text-xs">Supplier *</Label>
                <Select value={purchaseSupplierId} onValueChange={setPurchaseSupplierId}>
                  <SelectTrigger><SelectValue placeholder="Pilih supplier" /></SelectTrigger>
                  <SelectContent>
                    {suppliers.map((supplier) => (
                      <SelectItem key={supplier.id} value={supplier.id}>{supplier.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {suppliers.length === 0 && (
                  <p className="text-xs text-muted-foreground">Belum ada supplier — tambah dulu di tab Supplier.</p>
                )}
              </div>
              <div className="space-y-2">
                {itemRows.map((row, index) => (
                  <div key={index} className="grid gap-2 rounded-md border p-2 sm:grid-cols-[2fr_1fr_1fr_auto]">
                    <Select
                      value={row.unitKey}
                      onValueChange={(key) => {
                        const unit = unitByKey.get(key);
                        setItemRows((prev) => prev.map((r, i) => i === index
                          ? { ...r, unitKey: key, unitCost: r.unitCost || (unit?.costPrice ? String(unit.costPrice) : '') }
                          : r));
                      }}
                    >
                      <SelectTrigger><SelectValue placeholder="Produk/varian" /></SelectTrigger>
                      <SelectContent>
                        {units.map((unit) => (
                          <SelectItem key={unit.key} value={unit.key}>
                            {unit.label} (stok {unit.stock})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input type="number" inputMode="numeric" min={1} placeholder="Qty" value={row.quantity}
                      onChange={(e) => setItemRows((prev) => prev.map((r, i) => i === index ? { ...r, quantity: e.target.value } : r))} />
                    <Input type="number" inputMode="numeric" min={0} placeholder="Harga beli/pcs" value={row.unitCost}
                      onChange={(e) => setItemRows((prev) => prev.map((r, i) => i === index ? { ...r, unitCost: e.target.value } : r))} />
                    <Button type="button" variant="ghost" size="icon" aria-label="Hapus item"
                      onClick={() => setItemRows((prev) => prev.filter((_, i) => i !== index))}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button type="button" variant="outline" size="sm" onClick={() => setItemRows((prev) => [...prev, { unitKey: '', quantity: '1', unitCost: '' }])}>
                  <Plus className="mr-1 h-4 w-4" /> Tambah item
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="text-xs">No. invoice/nota supplier</Label>
                  <Input value={invoiceNumber} onChange={(e) => setInvoiceNumber(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Jatuh tempo hutang</Label>
                  <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">Catatan</Label>
                  <Input value={purchaseNote} onChange={(e) => setPurchaseNote(e.target.value)} />
                </div>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="text-xs">Bayar awal sekarang (0 = hutang penuh)</Label>
                  <div className="flex gap-2">
                    <Input type="number" inputMode="numeric" min={0} value={initialAmount} onChange={(e) => setInitialAmount(e.target.value)} placeholder="0" />
                    <Select value={initialMethod} onValueChange={(v) => setInitialMethod(v as PurchasePaymentMethod)}>
                      <SelectTrigger className="w-32"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {(['Cash', 'Transfer', 'QRIS', 'Card'] as PurchasePaymentMethod[]).map((m) => (
                          <SelectItem key={m} value={m}>{m}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>
                <label className="flex items-center gap-2 pt-5 text-sm">
                  <Switch checked={receiveNow} onCheckedChange={setReceiveNow} />
                  Barang langsung diterima (stok masuk sekarang)
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-sm font-medium">Total pembelian: {rp(purchaseTotal)}</span>
                <Button type="button" disabled={busy !== null || !purchaseSupplierId || purchaseTotal <= 0} onClick={createPurchase}>
                  {busy === 'purchase' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
                  {receiveNow ? 'Simpan & terima barang' : 'Buat pesanan pembelian'}
                </Button>
              </div>

              <div className="space-y-2 pt-2">
                <p className="text-sm font-medium">Riwayat pembelian</p>
                {purchases.length === 0 && <p className="text-sm text-muted-foreground">Belum ada pembelian.</p>}
                {purchases.map((purchase) => {
                  const debt = purchaseDebt(purchase);
                  return (
                    <div key={purchase.id} className="rounded-md border p-3 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{purchase.supplierName}</span>
                        <Badge variant="outline">{purchase.status}</Badge>
                        {paymentBadge(purchase)}
                        <span className="ml-auto text-xs text-muted-foreground">{formatTime(purchase.createdAt)}</span>
                      </div>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {(purchase.items ?? []).map((item) => `${item.productName}${item.variantName ? ` — ${item.variantName}` : ''} ×${item.quantity} @${rp(item.unitCost)}`).join(' · ')}
                      </p>
                      <p className="mt-1">
                        Total {rp(debt.totalAmount)} · terbayar {rp(debt.paidAmount)} · sisa hutang <strong>{rp(debt.remainingAmount)}</strong>
                        {purchase.dueDate ? ` · jatuh tempo ${purchase.dueDate}` : ''}
                        {purchase.invoiceNumber ? ` · invoice ${purchase.invoiceNumber}` : ''}
                      </p>
                      {(purchase.payments ?? []).length > 0 && (
                        <p className="text-xs text-muted-foreground">
                          Pembayaran: {purchase.payments.map((p) => `${rp(p.amount)} ${p.method} ${formatTime(p.at)} oleh ${p.byName}`).join(' · ')}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap gap-2">
                        {purchase.status === 'dipesan' && (
                          <Button type="button" size="sm" disabled={busy !== null}
                            onClick={() => runBusy(`recv-${purchase.id}`, async () => {
                              await purchaseMutation({ action: 'receive', storeId, purchaseId: purchase.id });
                              toast({ title: 'Barang diterima, stok masuk' });
                              refreshData();
                            })}>
                            Terima barang
                          </Button>
                        )}
                        {purchase.status !== 'dibatalkan' && debt.remainingAmount > 0 && (
                          <Button type="button" variant="outline" size="sm"
                            onClick={() => { setPayTarget(purchase); setPayAmount(String(debt.remainingAmount)); setPayNote(''); }}>
                            Bayar hutang
                          </Button>
                        )}
                        {purchase.status === 'dipesan' && (purchase.payments ?? []).length === 0 && (
                          <Button type="button" variant="ghost" size="sm" disabled={busy !== null}
                            onClick={() => runBusy(`cancel-${purchase.id}`, async () => {
                              await purchaseMutation({ action: 'cancel', storeId, purchaseId: purchase.id });
                              toast({ title: 'Pesanan pembelian dibatalkan' });
                            })}>
                            Batalkan pesanan
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hutang">
          <Card>
            <CardHeader>
              <CardTitle className="font-headline tracking-wider">Hutang Supplier</CardTitle>
              <CardDescription>
                Sisa hutang per supplier dari seluruh pembelian (yang dibatalkan tidak dihitung).
                Total sisa: {rp(debtSummary.reduce((sum, row) => sum + row.remainingAmount, 0))}.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {debtSummary.length === 0 && <p className="text-sm text-muted-foreground">Belum ada pembelian.</p>}
              {debtSummary.map((row) => (
                <div key={row.supplierId} className="rounded-md border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{row.supplierName}</span>
                    {row.remainingAmount > 0
                      ? <Badge variant="destructive">sisa {rp(row.remainingAmount)}</Badge>
                      : <Badge>lunas</Badge>}
                  </div>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Total pembelian {rp(row.totalPurchases)} · terbayar {rp(row.paidAmount)} · {row.unpaidCount} pembelian belum lunas
                  </p>
                </div>
              ))}
              <div className="space-y-2 pt-2">
                <p className="text-sm font-medium">Pembelian belum lunas</p>
                {unpaid.length === 0 && <p className="text-sm text-muted-foreground">Semua pembelian lunas. 🎉</p>}
                {unpaid.map((purchase) => {
                  const debt = purchaseDebt(purchase);
                  return (
                    <div key={purchase.id} className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
                      <span className="font-medium">{purchase.supplierName}</span>
                      <span className="text-muted-foreground">
                        {formatTime(purchase.createdAt)} · sisa {rp(debt.remainingAmount)} dari {rp(debt.totalAmount)}
                        {purchase.dueDate ? ` · jatuh tempo ${purchase.dueDate}` : ''}
                      </span>
                      <Button type="button" variant="outline" size="sm" className="ml-auto"
                        onClick={() => { setPayTarget(purchase); setPayAmount(String(debt.remainingAmount)); setPayNote(''); }}>
                        Bayar
                      </Button>
                    </div>
                  );
                })}
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      <Dialog open={!!payTarget} onOpenChange={(open) => !open && setPayTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Bayar hutang {payTarget?.supplierName}</DialogTitle>
            <DialogDescription>
              Sisa hutang {payTarget ? rp(purchaseDebt(payTarget).remainingAmount) : ''}.
              Pembayaran sebagian tercatat dengan metode, waktu, dan petugas.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label className="text-xs">Nominal pembayaran</Label>
              <Input type="number" inputMode="numeric" min={1} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Metode</Label>
              <Select value={payMethod} onValueChange={(v) => setPayMethod(v as PurchasePaymentMethod)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {(['Cash', 'Transfer', 'QRIS', 'Card'] as PurchasePaymentMethod[]).map((m) => (
                    <SelectItem key={m} value={m}>{m}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <Label className="text-xs">Catatan (opsional)</Label>
              <Input value={payNote} onChange={(e) => setPayNote(e.target.value)} placeholder="Mis. transfer BCA a.n. ..." />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              disabled={busy !== null || !payTarget}
              onClick={() => runBusy('pay', async () => {
                const data = await purchaseMutation({
                  action: 'pay',
                  storeId,
                  purchaseId: payTarget!.id,
                  amount: Math.floor(Number(payAmount) || 0),
                  method: payMethod,
                  note: payNote || undefined,
                });
                toast({
                  title: data.paymentStatus === 'lunas' ? 'Hutang lunas' : 'Pembayaran tercatat',
                  description: `Sisa hutang ${rp(data.remainingAmount)}.`,
                });
                setPayTarget(null);
              })}
            >
              {busy === 'pay' && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              Catat pembayaran
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
