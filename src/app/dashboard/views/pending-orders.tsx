'use client';

import * as React from 'react';
import type { PendingOrder, PendingOrderStatus } from '@/lib/types';
import {
  Search,
  MessageSquare,
  ClipboardCheck,
  Car,
  HandCoins,
  QrCode,
  ShoppingBag,
  Ban,
  Clock,
  PackageCheck,
  Package,
  Wallet,
} from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { Skeleton } from '@/components/ui/skeleton';
import { useAuth } from '@/contexts/auth-context';
import { formatDistanceToNow } from 'date-fns';
import { id as idLocale } from 'date-fns/locale';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { formatWhatsappNumber, cn } from '@/lib/utils';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  isActivePendingStatus,
  paidAmountOf,
  readyStatusFor,
  remainingAmountOf,
} from '@/lib/pending-order';
import { expirePendingOrdersLazy, pendingOrderAction } from '@/lib/pending-order-client';
import { cartLineKey, priceSourceLabel } from '@/lib/pricing';
import { QrisPaymentCode } from '@/components/qris-payment-code';
import { CashTenderInput, cashTenderSufficient } from '@/components/dashboard/cash-tender-input';

const statusBadgeClass: Record<string, string> = {
  Baru: 'bg-amber-500/15 text-amber-700 border-amber-500/40',
  Disiapkan: 'bg-sky-500/15 text-sky-700 border-sky-500/40',
  'Siap Diambil': 'bg-emerald-500/15 text-emerald-700 border-emerald-500/40',
  'Siap Dikirim': 'bg-emerald-500/15 text-emerald-700 border-emerald-500/40',
  Selesai: 'bg-muted text-muted-foreground border-border',
  Batal: 'bg-destructive/10 text-destructive border-destructive/40',
  Kedaluwarsa: 'bg-destructive/10 text-destructive border-destructive/40',
};

const filterOptions: { value: string; label: string }[] = [
  { value: 'aktif', label: 'Aktif' },
  { value: 'Baru', label: 'Baru' },
  { value: 'Disiapkan', label: 'Disiapkan' },
  { value: 'siap', label: 'Siap' },
  { value: 'Selesai', label: 'Selesai' },
  { value: 'Batal', label: 'Batal' },
  { value: 'Kedaluwarsa', label: 'Kedaluwarsa' },
  { value: 'semua', label: 'Semua' },
];

function deadlineLabel(order: PendingOrder): { text: string; overdue: boolean } | null {
  if (!isActivePendingStatus(order.status) || !order.expiresAt) return null;
  const expiry = new Date(order.expiresAt);
  const overdue = expiry.getTime() <= Date.now();
  return {
    text: overdue
      ? `Lewat tenggat ${formatDistanceToNow(expiry, { locale: idLocale })}`
      : `Tenggat ${formatDistanceToNow(expiry, { addSuffix: true, locale: idLocale })}`,
    overdue,
  };
}

function OrderBadges({ order }: { order: PendingOrder }) {
  const paid = paidAmountOf(order);
  const remaining = remainingAmountOf(order);
  const deadline = deadlineLabel(order);
  return (
    <div className="flex flex-wrap gap-1.5">
      <Badge variant="outline" className={statusBadgeClass[order.status]}>
        {order.status}
      </Badge>
      {order.orderCode && <Badge variant="secondary">{order.orderCode}</Badge>}
      {paid > 0 && (
        <Badge variant="outline" className="border-emerald-500/40 text-emerald-700">
          DP Rp {paid.toLocaleString('id-ID')}
        </Badge>
      )}
      {isActivePendingStatus(order.status) && remaining > 0 && (
        <Badge variant="outline">Sisa Rp {remaining.toLocaleString('id-ID')}</Badge>
      )}
      {isActivePendingStatus(order.status) && remaining === 0 && order.totalAmount > 0 && (
        <Badge variant="outline" className="border-emerald-500/40 text-emerald-700">
          Lunas
        </Badge>
      )}
      {deadline && (
        <Badge
          variant="outline"
          className={deadline.overdue ? 'border-destructive/50 text-destructive' : ''}
        >
          <Clock className="mr-1 h-3 w-3" />
          {deadline.text}
        </Badge>
      )}
      {order.source === 'kasir' && <Badge variant="secondary">Hold kasir</Badge>}
    </div>
  );
}

function OrderDetailsDialog({
  order,
  open,
  onOpenChange,
}: {
  order: PendingOrder;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const { activeStore } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [showDp, setShowDp] = React.useState(false);
  const [dpAmount, setDpAmount] = React.useState('');
  const [dpMethod, setDpMethod] = React.useState<'Cash' | 'Card' | 'QRIS' | 'Transfer'>('Cash');
  const [dpCashReceived, setDpCashReceived] = React.useState('');
  const [showCancel, setShowCancel] = React.useState(false);
  const [cancelReason, setCancelReason] = React.useState('');

  if (!order || !activeStore) return null;

  const paid = paidAmountOf(order);
  const remaining = remainingAmountOf(order);
  const active = isActivePendingStatus(order.status);
  const readyStatus = readyStatusFor(order.deliveryMethod);

  const itemsText = order.items.map((item) => `- ${item.quantity}x ${item.productName}`).join('\n');
  const confirmationMessage =
    order.status === 'Siap Diambil' || order.status === 'Siap Dikirim'
      ? `Halo ${order.customer.name}, pesanan Anda ${order.orderCode ? `(${order.orderCode}) ` : ''}di *${activeStore.name}* sudah ${order.status === 'Siap Dikirim' ? 'siap dikirim' : 'siap diambil'}.\n\n*Rincian Pesanan:*\n${itemsText}\n\n*Total: Rp ${order.totalAmount.toLocaleString('id-ID')}*${remaining > 0 ? `\nSisa pembayaran: Rp ${remaining.toLocaleString('id-ID')}` : '\nSudah lunas.'}\n\nTerima kasih!`
      : `Halo ${order.customer.name}, pesanan Anda ${order.orderCode ? `(${order.orderCode}) ` : ''}di *${activeStore.name}* sudah kami terima dan sedang diproses.\n\n*Rincian Pesanan:*\n${itemsText}\n\n*Total: Rp ${order.totalAmount.toLocaleString('id-ID')}*\n\nMohon ditunggu ya. Terima kasih!`;
  const whatsappUrl = `https://wa.me/${formatWhatsappNumber(order.customer.phone)}?text=${encodeURIComponent(confirmationMessage)}`;

  const runAction = async (
    body: Parameters<typeof pendingOrderAction>[1],
    successTitle: string,
  ) => {
    setBusy(true);
    try {
      const result = await pendingOrderAction(order.id, body);
      toast({
        title: successTitle,
        description:
          body.action === 'transition' && (result.order.status === 'Siap Diambil' || result.order.status === 'Siap Dikirim')
            ? result.whatsappSent
              ? 'Notifikasi WhatsApp terkirim ke pelanggan dari nomor WhatsApp toko.'
              : result.whatsappMessage ||
                'WhatsApp otomatis tidak terkirim; gunakan tombol Konfirmasi via WA (manual dari perangkat ini).'
            : undefined,
      });
      return result;
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal', description: (error as Error).message });
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleProcessToPos = async () => {
    // Klaim dulu agar kasir lain tidak memproses pesanan yang sama.
    const result = await runAction({ action: 'claim' }, 'Pesanan diklaim');
    if (!result) return;
    onOpenChange(false);
    const params = new URLSearchParams();
    params.set('view', 'pos');
    params.set('pendingOrderId', order.id);
    router.push(`/dashboard?${params.toString()}`);
  };

  const handleSaveDp = async () => {
    const amount = Number(dpAmount.replace(/\D/g, ''));
    const result = await runAction(
      {
        action: 'down-payment',
        amount,
        method: dpMethod,
        cashReceived:
          dpMethod === 'Cash' ? Number(dpCashReceived.replace(/\D/g, '')) || 0 : undefined,
      },
      'DP tercatat',
    );
    if (result) {
      setShowDp(false);
      setDpAmount('');
    }
  };

  const handleCancel = async () => {
    const result = await runAction(
      { action: 'cancel', reason: cancelReason },
      'Pesanan dibatalkan, reservasi stok dilepas',
    );
    if (result) {
      setShowCancel(false);
      setCancelReason('');
      onOpenChange(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Pesanan {order.orderCode ?? `#${order.id.substring(0, 6)}`}
          </DialogTitle>
          <DialogDescription>
            {order.customer.name} • {order.customer.phone} •{' '}
            {order.source === 'kasir' ? 'Hold dari kasir' : 'Katalog publik'} •{' '}
            {formatDistanceToNow(new Date(order.createdAt), { addSuffix: true, locale: idLocale })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-2">
          <OrderBadges order={order} />
          <div className="grid grid-cols-2 gap-4">
            <div className="rounded-md border bg-secondary p-3">
              <h4 className="mb-1 flex items-center gap-2 text-sm font-semibold">
                {order.deliveryMethod === 'Dikirim Toko' ? <Car /> : <ShoppingBag />}
                Pengambilan
              </h4>
              <p className="text-sm font-medium">{order.deliveryMethod}</p>
            </div>
            <div className="rounded-md border bg-secondary p-3">
              <h4 className="mb-1 flex items-center gap-2 text-sm font-semibold">
                {order.paymentMethod === 'QRIS' ? <QrCode /> : <HandCoins />}
                Pembayaran
              </h4>
              <p className="text-sm font-medium">{order.paymentMethod}</p>
            </div>
          </div>
          {order.deliveryMethod === 'Dikirim Toko' && order.customer.address && (
            <div className="rounded-md border border-primary/20 bg-secondary p-3">
              <h4 className="flex items-center gap-2 font-semibold text-primary">
                <Car /> Alamat Pengiriman
              </h4>
              <p className="whitespace-pre-wrap text-sm">{order.customer.address}</p>
            </div>
          )}
          {order.notes && (
            <div className="rounded-md bg-secondary p-3">
              <h4 className="flex items-center gap-2 font-semibold">
                <MessageSquare /> Catatan
              </h4>
              <p className="text-sm italic">&quot;{order.notes}&quot;</p>
            </div>
          )}
          {order.status === 'Batal' && order.cancelReason && (
            <div className="rounded-md bg-destructive/10 p-3 text-sm">
              <span className="font-semibold">Alasan batal:</span> {order.cancelReason}
            </div>
          )}
          <div className="space-y-2">
            {order.items.map((item) => (
              <div key={cartLineKey(item.productId, item.variantId ?? null)} className="flex items-start justify-between text-sm">
                <div>
                  <p>
                    {item.quantity}x {item.productName}
                    {priceSourceLabel(item.priceSource) && (
                      <Badge variant="secondary" className="ml-2">{priceSourceLabel(item.priceSource)}</Badge>
                    )}
                  </p>
                  {item.notes && <p className="pl-2 text-xs italic text-muted-foreground">↳ {item.notes}</p>}
                </div>
                <p className="font-mono">Rp {(item.quantity * item.price).toLocaleString('id-ID')}</p>
              </div>
            ))}
          </div>
          <Separator />
          <div className="space-y-1">
            <div className="flex justify-between text-sm">
              <span>Subtotal</span>
              <span>Rp {order.subtotal.toLocaleString('id-ID')}</span>
            </div>
            {order.taxAmount > 0 && (
              <div className="flex justify-between text-sm text-muted-foreground">
                <span>Pajak</span>
                <span>Rp {order.taxAmount.toLocaleString('id-ID')}</span>
              </div>
            )}
            {order.serviceFeeAmount > 0 && (
              <div className="flex justify-between text-sm text-muted-foreground">
                <span>Biaya Layanan</span>
                <span>Rp {order.serviceFeeAmount.toLocaleString('id-ID')}</span>
              </div>
            )}
            <div className="flex justify-between text-base font-bold">
              <span>Total</span>
              <span>Rp {order.totalAmount.toLocaleString('id-ID')}</span>
            </div>
            {paid > 0 && (
              <>
                <div className="flex justify-between text-sm text-emerald-700">
                  <span>Sudah dibayar (DP)</span>
                  <span>Rp {paid.toLocaleString('id-ID')}</span>
                </div>
                <div className="flex justify-between text-sm font-semibold">
                  <span>Sisa bayar</span>
                  <span>Rp {remaining.toLocaleString('id-ID')}</span>
                </div>
              </>
            )}
            {(order.downPayments ?? []).map((dp, i) => (
              <p key={i} className="text-xs text-muted-foreground">
                DP Rp {dp.amount.toLocaleString('id-ID')} via {dp.method} •{' '}
                {new Date(dp.at).toLocaleString('id-ID')} • {dp.byName}
                {dp.cashReceived !== undefined &&
                  ` • diterima Rp ${dp.cashReceived.toLocaleString('id-ID')}, kembalian Rp ${(dp.changeAmount ?? 0).toLocaleString('id-ID')}`}
              </p>
            ))}
          </div>

          {showDp && (
            <div className="space-y-3 rounded-md border p-3">
              <Label htmlFor="dp-amount">Nominal DP (sisa Rp {remaining.toLocaleString('id-ID')})</Label>
              <Input
                id="dp-amount"
                inputMode="numeric"
                placeholder="mis. 50000"
                value={dpAmount}
                onChange={(e) => setDpAmount(e.target.value)}
              />
              <div className="grid grid-cols-4 gap-2">
                {(['Cash', 'QRIS', 'Transfer', 'Card'] as const).map((method) => (
                  <Button
                    key={method}
                    type="button"
                    variant={dpMethod === method ? 'default' : 'secondary'}
                    onClick={() => setDpMethod(method)}
                  >
                    {method === 'Cash' ? 'Tunai' : method}
                  </Button>
                ))}
              </div>
              {dpMethod === 'QRIS' && Number(dpAmount) > 0 && (
                <QrisPaymentCode
                  qrisPayload={activeStore.qrisPayload}
                  qrisImageUrl={activeStore.qrisImageUrl}
                  amount={Math.min(Number(dpAmount) || 0, remaining)}
                  storeName={activeStore.name}
                  reference={order.orderCode}
                  size={200}
                />
              )}
              {dpMethod === 'Cash' && Number(dpAmount.replace(/\D/g, '')) > 0 && (
                <CashTenderInput
                  amountDue={Math.min(Number(dpAmount.replace(/\D/g, '')) || 0, remaining)}
                  value={dpCashReceived}
                  onChange={setDpCashReceived}
                  id="dp-cash-received"
                />
              )}
              <Button
                className="w-full"
                disabled={
                  busy ||
                  (dpMethod === 'Cash' &&
                    !cashTenderSufficient(
                      Math.min(Number(dpAmount.replace(/\D/g, '')) || 0, remaining),
                      dpCashReceived,
                    ))
                }
                onClick={handleSaveDp}
              >
                Simpan DP
              </Button>
            </div>
          )}

          {showCancel && (
            <div className="space-y-3 rounded-md border border-destructive/40 p-3">
              <Label htmlFor="cancel-reason">Alasan pembatalan (wajib)</Label>
              <Textarea
                id="cancel-reason"
                placeholder="mis. pelanggan membatalkan via WA"
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                Reservasi stok dilepas. Dokumen pesanan tetap tersimpan sebagai jejak audit.
                {paid > 0 && ' DP yang sudah diterima perlu dikembalikan manual ke pelanggan.'}
              </p>
              <Button
                variant="destructive"
                className="w-full"
                disabled={busy || !cancelReason.trim()}
                onClick={handleCancel}
              >
                Ya, Batalkan Pesanan
              </Button>
            </div>
          )}

          {(order.statusHistory ?? []).length > 0 && (
            <div className="space-y-1">
              <h4 className="text-sm font-semibold">Riwayat status</h4>
              {(order.statusHistory ?? []).map((entry, i) => (
                <p key={i} className="text-xs text-muted-foreground">
                  {entry.status} • {new Date(entry.at).toLocaleString('id-ID')}
                  {entry.byName ? ` • ${entry.byName}` : ''}
                  {entry.note ? ` • ${entry.note}` : ''}
                </p>
              ))}
            </div>
          )}
        </div>

        <DialogFooter className="flex-col gap-2 sm:flex-col sm:space-x-0">
          {active && (
            <>
              <div className="grid grid-cols-2 gap-2">
                {order.status === 'Baru' && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      runAction({ action: 'transition', toStatus: 'Disiapkan' }, 'Status: Disiapkan')
                    }
                  >
                    <Package className="mr-2 h-4 w-4" /> Disiapkan
                  </Button>
                )}
                {(order.status === 'Baru' || order.status === 'Disiapkan') && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      runAction({ action: 'transition', toStatus: readyStatus }, `Status: ${readyStatus}`)
                    }
                  >
                    <PackageCheck className="mr-2 h-4 w-4" /> {readyStatus}
                  </Button>
                )}
                <Button variant="secondary" disabled={busy} onClick={() => setShowDp((v) => !v)}>
                  <Wallet className="mr-2 h-4 w-4" /> Catat DP
                </Button>
              </div>
              <Button className="w-full" disabled={busy} onClick={handleProcessToPos}>
                <ClipboardCheck className="mr-2 h-4 w-4" />
                Proses ke Kasir (Pelunasan)
              </Button>
            </>
          )}
          <div className="flex gap-2">
            <Button variant="secondary" className="w-full" asChild>
              <Link href={whatsappUrl} target="_blank">
                <MessageSquare className="mr-2 h-4 w-4" />
                Konfirmasi via WA
              </Link>
            </Button>
            {active && (
              <Button
                variant="destructive"
                className="w-full"
                disabled={busy}
                onClick={() => setShowCancel((v) => !v)}
              >
                <Ban className="mr-2 h-4 w-4" />
                Batalkan
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function PendingOrders() {
  const { activeStore } = useAuth();
  const [orders, setOrders] = React.useState<PendingOrder[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [selectedOrderId, setSelectedOrderId] = React.useState<string | null>(null);
  const [filter, setFilter] = React.useState('aktif');
  const [search, setSearch] = React.useState('');
  const { toast } = useToast();

  const currentStoreId = activeStore?.id || '';

  // Pengecekan malas kedaluwarsa saat daftar dibuka.
  React.useEffect(() => {
    if (!currentStoreId) return;
    expirePendingOrdersLazy(currentStoreId)
      .then((expired) => {
        if (expired > 0) {
          toast({
            title: `${expired} pesanan kedaluwarsa`,
            description: 'Tenggat ambil lewat; reservasi stoknya sudah dilepas.',
          });
        }
      })
      .catch(() => undefined);
  }, [currentStoreId, toast]);

  React.useEffect(() => {
    if (!currentStoreId) {
      setIsLoading(false);
      return;
    }
    const q = query(collection(db, 'pendingOrders'), where('storeId', '==', currentStoreId));
    const unsubscribe = onSnapshot(
      q,
      (snapshot) => {
        setOrders(snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }) as PendingOrder));
        setIsLoading(false);
      },
      (error) => {
        console.error('Error listening to pending orders:', error);
        toast({
          variant: 'destructive',
          title: 'Gagal Memuat Pesanan',
          description: 'Tidak dapat memuat pesanan secara real-time.',
        });
        setIsLoading(false);
      },
    );
    return () => unsubscribe();
  }, [currentStoreId, toast]);

  const visibleOrders = React.useMemo(() => {
    const term = search.trim().toLowerCase();
    const filtered = orders.filter((order) => {
      if (filter === 'aktif' && !isActivePendingStatus(order.status)) return false;
      if (filter === 'siap' && order.status !== 'Siap Diambil' && order.status !== 'Siap Dikirim')
        return false;
      if (
        filter !== 'aktif' &&
        filter !== 'siap' &&
        filter !== 'semua' &&
        order.status !== (filter as PendingOrderStatus)
      )
        return false;
      if (!term) return true;
      return (
        order.customer.name.toLowerCase().includes(term) ||
        order.customer.phone.replace(/\D/g, '').includes(term.replace(/\D/g, '') || term) ||
        (order.orderCode ?? '').toLowerCase().includes(term) ||
        order.id.toLowerCase().includes(term)
      );
    });
    // Aktif: tenggat terdekat dulu. Lainnya: terbaru dulu.
    return filtered.sort((a, b) => {
      const aActive = isActivePendingStatus(a.status);
      const bActive = isActivePendingStatus(b.status);
      if (aActive && bActive) {
        const aExpiry = a.expiresAt ? new Date(a.expiresAt).getTime() : Infinity;
        const bExpiry = b.expiresAt ? new Date(b.expiresAt).getTime() : Infinity;
        if (aExpiry !== bExpiry) return aExpiry - bExpiry;
      }
      if (aActive !== bActive) return aActive ? -1 : 1;
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
  }, [orders, filter, search]);

  const selectedOrder = orders.find((o) => o.id === selectedOrderId) ?? null;

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="font-headline tracking-wider">Pesanan Tertunda</CardTitle>
          <CardDescription>
            Pending order retail dari katalog publik dan hold kasir. Stok pesanan aktif
            direservasi sampai dilunasi, dibatalkan, atau melewati tenggat ambil.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              type="search"
              placeholder="Cari nama, nomor WA, atau kode pesanan..."
              className="w-full rounded-lg bg-secondary pl-8"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            {filterOptions.map((option) => (
              <Button
                key={option.value}
                size="sm"
                variant={filter === option.value ? 'default' : 'secondary'}
                onClick={() => setFilter(option.value)}
              >
                {option.label}
              </Button>
            ))}
          </div>
          <div className="space-y-3">
            {isLoading ? (
              Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} className="h-24 w-full" />)
            ) : visibleOrders.length > 0 ? (
              visibleOrders.map((order) => (
                <button
                  key={order.id}
                  type="button"
                  onClick={() => setSelectedOrderId(order.id)}
                  className={cn(
                    'w-full rounded-lg border p-3 text-left transition-colors hover:bg-secondary/60',
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <Avatar className="h-9 w-9 shrink-0">
                        <AvatarImage src={order.customer.avatarUrl} alt={order.customer.name} />
                        <AvatarFallback>{order.customer.name.charAt(0)}</AvatarFallback>
                      </Avatar>
                      <div className="min-w-0">
                        <p className="truncate font-medium">{order.customer.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {order.customer.phone} •{' '}
                          {formatDistanceToNow(new Date(order.createdAt), {
                            addSuffix: true,
                            locale: idLocale,
                          })}{' '}
                          • {order.deliveryMethod}
                        </p>
                      </div>
                    </div>
                    <p className="shrink-0 font-mono text-sm font-semibold">
                      Rp {order.totalAmount.toLocaleString('id-ID')}
                    </p>
                  </div>
                  <div className="mt-2">
                    <OrderBadges order={order} />
                  </div>
                </button>
              ))
            ) : (
              <p className="py-10 text-center text-sm text-muted-foreground">
                Tidak ada pesanan pada filter ini.
              </p>
            )}
          </div>
        </CardContent>
      </Card>
      {selectedOrder && (
        <OrderDetailsDialog
          order={selectedOrder}
          open={!!selectedOrder}
          onOpenChange={() => setSelectedOrderId(null)}
        />
      )}
    </>
  );
}
