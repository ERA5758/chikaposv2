'use client';

import * as React from 'react';
import { collection, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { returnMutation } from '@/lib/pending-order-client';
import { cartLineKey, productVariants, resolveUnitPrice, sellableUnit } from '@/lib/pricing';
import {
  MONEY_METHODS,
  moneyMethodLabel,
  proportionalReturnValue,
  returnSettlement,
  returnedQtyByLine,
  type MoneyMethod,
  type ReturnCondition,
  type SaleReturn,
} from '@/lib/cashier';
import type { Product, Transaction } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import { Textarea } from '@/components/ui/textarea';
import { CashTenderInput, cashTenderSufficient } from '@/components/dashboard/cash-tender-input';
import { Loader2, Plus, Trash2, Undo2 } from 'lucide-react';

// Dialog retur per item dari satu transaksi: pilih item + qty +
// kondisi, uang kembali atau tukar barang. Nilai tampil adalah
// perkiraan dengan rumus yang sama; server menghitung ulang dari
// database dan menolak qty melebihi sisa yang bisa diretur.
export function ReturnDialog({
  transaction,
  products,
  open,
  onOpenChange,
  onDone,
}: {
  transaction: Transaction;
  products: Product[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const { activeStore } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [previousReturns, setPreviousReturns] = React.useState<SaleReturn[]>([]);
  const [mode, setMode] = React.useState<'refund' | 'tukar'>('refund');
  const [method, setMethod] = React.useState<MoneyMethod>(
    transaction.paymentMethod === 'Cash' ||
      transaction.paymentMethod === 'Card' ||
      transaction.paymentMethod === 'QRIS' ||
      transaction.paymentMethod === 'Transfer'
      ? transaction.paymentMethod
      : 'Cash',
  );
  const [reason, setReason] = React.useState('');
  const [cashReceived, setCashReceived] = React.useState('');
  const [requestId, setRequestId] = React.useState('');
  const [lines, setLines] = React.useState<
    Record<string, { quantity: number; condition: ReturnCondition }>
  >({});
  const [exchangeSearch, setExchangeSearch] = React.useState('');
  const [exchange, setExchange] = React.useState<
    { productId: string; variantId: string; label: string; price: number; quantity: number }[]
  >([]);

  React.useEffect(() => {
    if (!open || !activeStore) return;
    setRequestId(
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    setLines({});
    setExchange([]);
    setReason('');
    setCashReceived('');
    setMode('refund');
    getDocs(
      query(
        collection(db, 'stores', activeStore.id, 'returns'),
        where('transactionId', '==', transaction.id),
      ),
    )
      .then((snap) =>
        setPreviousReturns(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as SaleReturn)),
      )
      .catch((error) => console.error('Gagal memuat retur sebelumnya:', error));
  }, [open, activeStore, transaction.id]);

  const alreadyReturned = returnedQtyByLine(previousReturns);
  const boughtLines = React.useMemo(() => {
    const map = new Map<string, Transaction['items'][number]>();
    for (const item of transaction.items ?? []) {
      const key = cartLineKey(item.productId, item.variantId ?? null);
      const row = map.get(key);
      if (row) row.quantity += item.quantity;
      else map.set(key, { ...item });
    }
    return [...map.entries()].map(([key, item]) => ({
      key,
      item,
      remaining: Math.max(0, item.quantity - (alreadyReturned.get(key) ?? 0)),
    }));
    // alreadyReturned diturunkan dari previousReturns
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transaction.items, previousReturns]);

  const selected = boughtLines
    .map(({ key, item, remaining }) => ({
      key,
      item,
      remaining,
      quantity: Math.min(lines[key]?.quantity ?? 0, remaining),
      condition: lines[key]?.condition ?? ('kembali-ke-stok' as ReturnCondition),
    }))
    .filter((line) => line.quantity > 0);

  const grossValue = selected.reduce((sum, line) => sum + line.item.price * line.quantity, 0);
  const previousReturnValue = previousReturns.reduce(
    (sum, ret) => sum + (ret.returnValue ?? 0),
    0,
  );
  const completesAll = boughtLines.every(
    ({ key, remaining }) => (lines[key]?.quantity ?? 0) >= remaining,
  );
  const returnValue =
    selected.length > 0
      ? proportionalReturnValue({
          transactionSubtotal: transaction.subtotal ?? 0,
          transactionTotal: transaction.totalAmount ?? 0,
          grossValue,
          previousReturnValue,
          completesAllItems: completesAll,
        })
      : 0;
  const exchangeValue = exchange.reduce((sum, line) => sum + line.price * line.quantity, 0);
  const settlement = returnSettlement({ mode, returnValue, exchangeValue, method });
  const needsCashTender = settlement.direction === 'masuk' && method === 'Cash';
  const canSubmit =
    selected.length > 0 &&
    reason.trim().length >= 3 &&
    (mode === 'refund' || exchange.length > 0) &&
    (!needsCashTender || cashTenderSufficient(settlement.amount, cashReceived)) &&
    !busy;

  const exchangeUnits = React.useMemo(() => {
    const needle = exchangeSearch.trim().toLowerCase();
    const units: { productId: string; variantId: string; label: string; price: number; available: number }[] = [];
    for (const product of products) {
      const variants = productVariants(product);
      if (variants.length > 0) {
        for (const variant of variants) {
          const unit = sellableUnit(product, variant.id);
          if (!unit) continue;
          const label = unit.displayName;
          if (needle && !label.toLowerCase().includes(needle)) continue;
          units.push({
            productId: product.id,
            variantId: variant.id,
            label,
            price: resolveUnitPrice({
              normalPrice: unit.price,
              wholesaleTiers: unit.wholesaleTiers,
              memberPrices: unit.memberPrices,
              quantity: 1,
            }).price,
            available: unit.available,
          });
        }
      } else {
        const unit = sellableUnit(product, null);
        if (!unit) continue;
        if (needle && !unit.displayName.toLowerCase().includes(needle)) continue;
        units.push({
          productId: product.id,
          variantId: '',
          label: unit.displayName,
          price: unit.price,
          available: unit.available,
        });
      }
    }
    return units.slice(0, 30);
  }, [products, exchangeSearch]);

  const handleSubmit = async () => {
    if (!activeStore) return;
    setBusy(true);
    try {
      const result = await returnMutation({
        storeId: activeStore.id,
        transactionId: transaction.id,
        requestId,
        mode,
        method,
        reason: reason.trim(),
        items: selected.map((line) => ({
          productId: line.item.productId,
          variantId: line.item.variantId,
          quantity: line.quantity,
          condition: line.condition,
        })),
        exchangeItems: exchange.map((line) => ({
          productId: line.productId,
          variantId: line.variantId || undefined,
          quantity: line.quantity,
        })),
        cashReceived: needsCashTender ? Number(cashReceived) || 0 : undefined,
      });
      const saleReturn = result.saleReturn as SaleReturn;
      toast({
        title: result.duplicate ? 'Retur sudah tercatat' : 'Retur tercatat',
        description:
          saleReturn.settlement.direction === 'keluar'
            ? `Uang kembali Rp ${saleReturn.settlement.amount.toLocaleString('id-ID')} via ${moneyMethodLabel(saleReturn.settlement.method ?? '')}.`
            : saleReturn.settlement.direction === 'masuk'
              ? `Pelanggan menambah Rp ${saleReturn.settlement.amount.toLocaleString('id-ID')} via ${moneyMethodLabel(saleReturn.settlement.method ?? '')}.`
              : 'Tukar barang tanpa selisih uang.',
      });
      onOpenChange(false);
      onDone();
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Retur Gagal',
        description: (error as Error).message,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-headline tracking-wider">Retur Per Item</DialogTitle>
          <DialogDescription>
            Nota #{String(transaction.receiptNumber).padStart(6, '0')} · {transaction.customerName}{' '}
            · total Rp {transaction.totalAmount.toLocaleString('id-ID')}
            {previousReturns.length > 0 &&
              ` · sudah ${previousReturns.length}x retur (Rp ${previousReturnValue.toLocaleString('id-ID')})`}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            {boughtLines.map(({ key, item, remaining }) => {
              const line = lines[key] ?? { quantity: 0, condition: 'kembali-ke-stok' as ReturnCondition };
              return (
                <div key={key} className="rounded-md border p-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{item.productName}</p>
                      <p className="text-xs text-muted-foreground">
                        Beli {item.quantity} x Rp {item.price.toLocaleString('id-ID')} · bisa
                        diretur {remaining}
                      </p>
                    </div>
                    {remaining === 0 && <Badge variant="secondary">Sudah diretur semua</Badge>}
                  </div>
                  {remaining > 0 && (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <Label className="text-xs">Qty retur</Label>
                      <Input
                        type="number"
                        min={0}
                        max={remaining}
                        className="h-9 w-20 text-center"
                        value={line.quantity}
                        onChange={(e) =>
                          setLines((prev) => ({
                            ...prev,
                            [key]: {
                              ...line,
                              quantity: Math.max(
                                0,
                                Math.min(remaining, Math.floor(Number(e.target.value) || 0)),
                              ),
                            },
                          }))
                        }
                      />
                      <div className="flex gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant={line.condition === 'kembali-ke-stok' ? 'default' : 'secondary'}
                          onClick={() =>
                            setLines((prev) => ({ ...prev, [key]: { ...line, condition: 'kembali-ke-stok' } }))
                          }
                        >
                          Kembali ke stok
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant={line.condition === 'rusak' ? 'destructive' : 'secondary'}
                          onClick={() =>
                            setLines((prev) => ({ ...prev, [key]: { ...line, condition: 'rusak' } }))
                          }
                        >
                          Rusak
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant={mode === 'refund' ? 'default' : 'secondary'}
              onClick={() => setMode('refund')}
            >
              Uang Kembali
            </Button>
            <Button
              type="button"
              variant={mode === 'tukar' ? 'default' : 'secondary'}
              onClick={() => setMode('tukar')}
            >
              Tukar Barang
            </Button>
          </div>

          {mode === 'tukar' && (
            <div className="space-y-2 rounded-md border p-3">
              <Label>Barang pengganti</Label>
              <Input
                placeholder="Cari produk/varian pengganti..."
                value={exchangeSearch}
                onChange={(e) => setExchangeSearch(e.target.value)}
              />
              <div className="max-h-40 space-y-1 overflow-y-auto">
                {exchangeUnits.map((unit) => (
                  <button
                    key={cartLineKey(unit.productId, unit.variantId || null)}
                    type="button"
                    disabled={unit.available <= 0}
                    className="flex w-full items-center justify-between rounded-md border px-2 py-1.5 text-left text-sm hover:bg-muted disabled:opacity-50"
                    onClick={() =>
                      setExchange((prev) => {
                        const existing = prev.find(
                          (line) =>
                            line.productId === unit.productId && line.variantId === unit.variantId,
                        );
                        if (existing) {
                          return prev.map((line) =>
                            line === existing ? { ...line, quantity: line.quantity + 1 } : line,
                          );
                        }
                        return [...prev, { ...unit, quantity: 1 }];
                      })
                    }
                  >
                    <span className="min-w-0 truncate">
                      <Plus className="mr-1 inline h-3.5 w-3.5" />
                      {unit.label}
                      <span className="text-xs text-muted-foreground"> · stok {unit.available}</span>
                    </span>
                    <span className="shrink-0">Rp {unit.price.toLocaleString('id-ID')}</span>
                  </button>
                ))}
              </div>
              {exchange.map((line) => (
                <div
                  key={cartLineKey(line.productId, line.variantId || null)}
                  className="flex items-center gap-2 text-sm"
                >
                  <span className="min-w-0 flex-1 truncate">{line.label}</span>
                  <Input
                    type="number"
                    min={1}
                    className="h-8 w-16 text-center"
                    value={line.quantity}
                    onChange={(e) =>
                      setExchange((prev) =>
                        prev.map((row) =>
                          row === line
                            ? { ...row, quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) }
                            : row,
                        ),
                      )
                    }
                  />
                  <span className="w-24 text-right">
                    Rp {(line.price * line.quantity).toLocaleString('id-ID')}
                  </span>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    className="h-8 w-8 text-destructive"
                    onClick={() => setExchange((prev) => prev.filter((row) => row !== line))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>
              ))}
            </div>
          )}

          <div className="space-y-1">
            <Label>
              {mode === 'refund'
                ? 'Metode pengembalian uang'
                : 'Metode selisih (bayar/kembali)'}
            </Label>
            <div className="grid grid-cols-4 gap-1.5">
              {MONEY_METHODS.map((option) => (
                <Button
                  key={option}
                  type="button"
                  size="sm"
                  variant={method === option ? 'default' : 'secondary'}
                  onClick={() => setMethod(option)}
                >
                  {moneyMethodLabel(option)}
                </Button>
              ))}
            </div>
          </div>

          <Separator />
          <div className="space-y-1 text-sm">
            <div className="flex justify-between">
              <span>Nilai retur (proporsional diskon/pajak)</span>
              <span className="font-semibold">Rp {returnValue.toLocaleString('id-ID')}</span>
            </div>
            {mode === 'tukar' && (
              <div className="flex justify-between">
                <span>Nilai barang pengganti</span>
                <span>Rp {exchangeValue.toLocaleString('id-ID')}</span>
              </div>
            )}
            <div className="flex justify-between text-base font-bold">
              <span>
                {settlement.direction === 'keluar'
                  ? 'Uang dikembalikan ke pelanggan'
                  : settlement.direction === 'masuk'
                    ? 'Pelanggan menambah bayar'
                    : 'Tidak ada selisih uang'}
              </span>
              <span>Rp {settlement.amount.toLocaleString('id-ID')}</span>
            </div>
            <p className="text-xs text-muted-foreground">
              Poin loyalitas dan token toko disesuaikan proporsional terhadap nilai neto retur;
              poin pelanggan tidak dibuat negatif.
            </p>
          </div>

          {needsCashTender && (
            <CashTenderInput
              amountDue={settlement.amount}
              value={cashReceived}
              onChange={setCashReceived}
              id="return-cash-received"
            />
          )}

          <div className="space-y-1">
            <Label htmlFor="return-reason">Alasan retur (wajib)</Label>
            <Textarea
              id="return-reason"
              placeholder="mis. ukuran tidak pas, barang cacat produksi"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button disabled={!canSubmit} onClick={handleSubmit}>
            {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Undo2 className="mr-2 h-4 w-4" />}
            Catat Retur
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
