'use client';

import * as React from 'react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import type { Transaction, User, Customer, TransactionStatus } from '@/lib/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MoreHorizontal, Volume2, Send, CheckCircle, Loader, Calendar as CalendarIcon, Printer, Sparkles, CreditCard, Undo2 } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';
import { useAuth } from '@/contexts/auth-context';
import { useDashboard } from '@/contexts/dashboard-context';
import { db, auth } from '@/lib/firebase';
import { doc, writeBatch, updateDoc } from 'firebase/firestore';
import { useToast } from '@/hooks/use-toast';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { DateRange } from 'react-day-picker';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { format, isWithinInterval, startOfMonth, endOfMonth } from 'date-fns';
import { Calendar } from '@/components/ui/calendar';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipProvider } from '@/components/ui/tooltip';
import { OrderReadyDialog } from '@/components/dashboard/order-ready-dialog';
import { cartLineKey, priceSourceLabel } from '@/lib/pricing';
import { refundTransaction } from '@/lib/pending-order-client';
import { ReturnDialog } from '@/components/dashboard/return-dialog';
import { PayPiutangDialog } from '@/components/dashboard/pay-piutang-dialog';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { moneyMethodLabel, transactionRemainingAmount, type SaleReturn } from '@/lib/cashier';

type TransactionsProps = {
    onPrintRequest: (transaction: Transaction) => void;
    onDetailRequest: (transaction: Transaction) => void;
};

export function TransactionDetailsDialog({ 
    transaction, 
    open, 
    onOpenChange, 
    users,
    onFollowUpRequest,
    onPrintRequest,
}: { 
    transaction: Transaction; 
    open: boolean; 
    onOpenChange: (open: boolean) => void; 
    users: User[];
    onFollowUpRequest: (transaction: Transaction) => void;
    onPrintRequest: (transaction: Transaction) => void;
}) {
    if (!transaction) return null;

    const { activeStore } = useAuth();
    const { toast } = useToast();
    const { refreshData, dashboardData } = useDashboard();
    
    const [isActionLoading, setIsActionLoading] = React.useState(false);
    const [transactionToRefund, setTransactionToRefund] = React.useState<Transaction | null>(null);
    const [transactionToPay, setTransactionToPay] = React.useState<Transaction | null>(null);
    const [isReturnOpen, setIsReturnOpen] = React.useState(false);
    const [saleReturns, setSaleReturns] = React.useState<SaleReturn[]>([]);

    React.useEffect(() => {
        if (!open || !activeStore) return;
        return onSnapshot(
            query(collection(db, 'stores', activeStore.id, 'returns'), where('transactionId', '==', transaction.id)),
            (snap) => {
                const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as SaleReturn);
                rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
                setSaleReturns(rows);
            },
            (error) => console.error('Gagal memuat retur transaksi:', error),
        );
    }, [open, activeStore, transaction.id]);

    const staff = (users || []).find(u => u.id === transaction.staffId);
    const isRefundable = transaction.status !== 'Dibatalkan';
    const { feeSettings } = dashboardData;

    const handleRefund = async () => {
        if (!transactionToRefund || !activeStore) return;
        setIsActionLoading(true);
        try {
            // Refund di server: stok kembali per varian/produk, poin
            // dan token dikembalikan, transaksi yang sudah batal
            // ditolak agar tidak dobel.
            await refundTransaction(activeStore.id, transactionToRefund.id);
            toast({ title: "Transaksi Dibatalkan", description: "Stok, poin, dan token telah dikembalikan." });
            refreshData();
            setTransactionToRefund(null);
            onOpenChange(false);
        } catch (error) {
            toast({ variant: "destructive", title: "Gagal Membatalkan Transaksi", description: (error as Error).message });
        } finally {
            setIsActionLoading(false);
        }
    }


    return (
        <>
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="font-headline tracking-wider">Detail Transaksi</DialogTitle>
                    <DialogDescription>
                        Nota: {String(transaction.receiptNumber).padStart(6, '0')}
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 py-4 max-h-[60vh] overflow-y-auto pr-4 -mr-4">
                   <div>
                        <p className="text-sm text-muted-foreground">Pelanggan</p>
                        <p className="font-medium">{transaction.customerName}</p>
                   </div>
                    <div>
                        <p className="text-sm text-muted-foreground">Kasir</p>
                        <p className="font-medium">{staff?.name || 'Unknown'}</p>
                   </div>
                   <div>
                        <p className="text-sm text-muted-foreground">Tanggal</p>
                        <p className="font-medium">{new Date(transaction.createdAt).toLocaleString('id-ID', { dateStyle: 'long', timeStyle: 'short' })}</p>
                   </div>
                   <Separator />
                   <div className="space-y-2">
                        <p className="font-medium">Item Dibeli</p>
                        {transaction.items.map(item => (
                            <div key={cartLineKey(item.productId, item.variantId ?? null)} className="flex justify-between items-start text-sm">
                                <div>
                                    <p>{item.productName}</p>
                                    <p className="text-muted-foreground">
                                        {item.quantity} x Rp {item.price.toLocaleString('id-ID')}
                                        {(item.normalPrice ?? item.price) > item.price && (
                                            <span className="ml-2 line-through">Rp {(item.normalPrice ?? 0).toLocaleString('id-ID')}</span>
                                        )}
                                        {priceSourceLabel(item.priceSource) ? ` (${priceSourceLabel(item.priceSource)})` : ''}
                                    </p>
                                    {item.notes && <p className="text-xs italic text-blue-600 pl-2"> &#x21B3; {item.notes}</p>}
                                </div>
                                <p>Rp {(item.quantity * item.price).toLocaleString('id-ID')}</p>
                            </div>
                        ))}
                   </div>
                   <Separator />
                   <div className="space-y-1 text-sm">
                        <div className="flex justify-between">
                            <p className="text-muted-foreground">Subtotal</p>
                            <p>Rp {transaction.subtotal.toLocaleString('id-ID')}</p>
                        </div>
                        <div className="flex justify-between text-destructive">
                            <p>Diskon</p>
                            <p>-Rp {transaction.discountAmount.toLocaleString('id-ID')}</p>
                        </div>
                         {transaction.taxAmount > 0 && (
                            <div className="flex justify-between">
                                <p className="text-muted-foreground">Pajak</p>
                                <p>Rp {transaction.taxAmount.toLocaleString('id-ID')}</p>
                            </div>
                        )}
                        {transaction.serviceFeeAmount > 0 && (
                            <div className="flex justify-between">
                                <p className="text-muted-foreground">Biaya Layanan</p>
                                <p>Rp {transaction.serviceFeeAmount.toLocaleString('id-ID')}</p>
                            </div>
                        )}
                        <div className="flex justify-between font-medium">
                            <p>Total</p>
                            <p>Rp {transaction.totalAmount.toLocaleString('id-ID')}</p>
                        </div>
                        <div className="flex justify-between">
                            <p className="text-muted-foreground">Metode Pembayaran</p>
                            <p>{transaction.paymentMethod}</p>
                        </div>
                         <div className="flex justify-between">
                            <p className="text-muted-foreground">Poin Didapat</p>
                            <p className="text-primary">+{transaction.pointsEarned} pts</p>
                        </div>
                         <div className="flex justify-between text-destructive">
                            <p>Poin Ditukar</p>
                            <p>-{transaction.pointsRedeemed} pts</p>
                        </div>
                        {transaction.cashReceived !== undefined && (
                            <>
                                <div className="flex justify-between">
                                    <p className="text-muted-foreground">Uang Diterima</p>
                                    <p>Rp {transaction.cashReceived.toLocaleString('id-ID')}</p>
                                </div>
                                <div className="flex justify-between">
                                    <p className="text-muted-foreground">Kembalian</p>
                                    <p>Rp {(transaction.changeAmount ?? 0).toLocaleString('id-ID')}</p>
                                </div>
                            </>
                        )}
                        {transaction.paymentMethod === 'Belum Dibayar' && (
                            <div className="flex justify-between font-semibold text-orange-700">
                                <p>Sisa Piutang</p>
                                <p>Rp {transactionRemainingAmount({ totalAmount: transaction.totalAmount, payments: transaction.payments }).toLocaleString('id-ID')}</p>
                            </div>
                        )}
                        {(transaction.payments ?? []).map((payment, i) => (
                            <p key={i} className="text-xs text-muted-foreground">
                                Bayar piutang Rp {payment.amount.toLocaleString('id-ID')} via {moneyMethodLabel(payment.method)} · {new Date(payment.at).toLocaleString('id-ID')} · {payment.byName}
                            </p>
                        ))}
                   </div>
                   {saleReturns.length > 0 && (
                       <>
                           <Separator />
                           <div className="space-y-2">
                               <p className="font-medium">Retur Per Item ({saleReturns.length}x)</p>
                               {saleReturns.map((saleReturn) => (
                                   <div key={saleReturn.id} className="rounded-md border p-2.5 text-sm space-y-1">
                                       <p className="font-medium">
                                           {saleReturn.mode === 'tukar' ? 'Tukar barang' : 'Uang kembali'} · Rp {saleReturn.returnValue.toLocaleString('id-ID')}
                                           {saleReturn.mode === 'tukar' && ` → pengganti Rp ${saleReturn.exchangeValue.toLocaleString('id-ID')}`}
                                       </p>
                                       {saleReturn.items.map((item, i) => (
                                           <p key={i} className="text-xs text-muted-foreground">
                                               {item.quantity}x {item.productName} ({item.condition === 'rusak' ? 'rusak, tidak kembali ke stok' : item.stockRestocked ? 'kembali ke stok' : 'produk sudah tidak ada'})
                                           </p>
                                       ))}
                                       {saleReturn.exchangeItems.map((item, i) => (
                                           <p key={`x-${i}`} className="text-xs text-muted-foreground">
                                               Pengganti: {item.quantity}x {item.productName}
                                           </p>
                                       ))}
                                       <p className="text-xs text-muted-foreground">
                                           {saleReturn.settlement.direction === 'keluar'
                                               ? `Uang kembali Rp ${saleReturn.settlement.amount.toLocaleString('id-ID')} via ${moneyMethodLabel(saleReturn.settlement.method ?? '')}`
                                               : saleReturn.settlement.direction === 'masuk'
                                                 ? `Pelanggan menambah Rp ${saleReturn.settlement.amount.toLocaleString('id-ID')} via ${moneyMethodLabel(saleReturn.settlement.method ?? '')}`
                                                 : 'Tanpa selisih uang'}
                                           {' · '}{new Date(saleReturn.createdAt).toLocaleString('id-ID')} · {saleReturn.createdByName}
                                       </p>
                                       <p className="text-xs italic text-muted-foreground">Alasan: {saleReturn.reason}</p>
                                   </div>
                               ))}
                           </div>
                       </>
                   )}
                </div>
                 <DialogFooter className="pt-4 border-t">
                    <div className="flex w-full items-center justify-between gap-1">
                        <Button variant="outline" size="sm" className="gap-2" onClick={() => onOpenChange(false)}>
                            Tutup
                        </Button>
                        <div className="flex items-center gap-1">
                          {transaction.paymentMethod === 'Belum Dibayar' && (
                              <Button variant="default" size="sm" className="h-8 gap-2" onClick={() => setTransactionToPay(transaction)} disabled={isActionLoading}>
                                  {isActionLoading ? <Loader className="h-4 w-4 animate-spin"/> : <CreditCard className="h-4 w-4"/>}
                                  Proses Pembayaran
                              </Button>
                          )}
                          {transaction.status === 'Diproses' && (
                            <Button variant="outline" size="sm" className="h-8 gap-2" onClick={() => onFollowUpRequest(transaction)} disabled={isActionLoading}>
                                <Sparkles className="mr-2 h-4 w-4" /> Follow Up Cerdas
                            </Button>
                          )}
                           <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                <Button aria-haspopup="true" size="icon" variant="ghost" className="h-8 w-8">
                                    <MoreHorizontal className="h-4 w-4" />
                                    <span className="sr-only">Aksi Lainnya</span>
                                </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                <DropdownMenuLabel>Aksi Lainnya</DropdownMenuLabel>
                                <DropdownMenuItem onClick={() => onPrintRequest(transaction)}><Printer className="mr-2 h-4 w-4"/> Cetak Struk</DropdownMenuItem>
                                <DropdownMenuItem
                                  onClick={() => setIsReturnOpen(true)}
                                  disabled={!isRefundable || transaction.paymentMethod === 'Belum Dibayar' || transaction.fullyReturned}
                                >
                                    <Undo2 className="mr-2 h-4 w-4"/> Retur Per Item / Tukar
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem 
                                  className="text-destructive focus:text-destructive focus:bg-destructive/10"
                                  onClick={() => setTransactionToRefund(transaction)}
                                  disabled={!isRefundable}
                                >
                                    <Undo2 className="mr-2 h-4 w-4"/> Pengembalian Dana (Utuh)
                                </DropdownMenuItem>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                    </div>
                </DialogFooter>
            </DialogContent>
        </Dialog>
        
        {/* Sub-Dialogs and Alerts */}
         <AlertDialog open={!!transactionToRefund} onOpenChange={() => setTransactionToRefund(null)}>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Batalkan &amp; Kembalikan Dana?</AlertDialogTitle>
                <AlertDialogDescription>Transaksi ini akan dibatalkan. Stok, poin, dan biaya token akan dikembalikan. Tindakan ini tidak dapat diurungkan.</AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Batal</AlertDialogCancel>
                <AlertDialogAction onClick={handleRefund} disabled={isActionLoading} className="bg-destructive hover:bg-destructive/90">
                    {isActionLoading ? <Loader className="animate-spin mr-2"/> : <Undo2 className="mr-2 h-4 w-4"/>}
                    Ya, Batalkan Transaksi
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>

        <PayPiutangDialog
            transaction={transactionToPay}
            open={!!transactionToPay}
            onOpenChange={(open) => !open && setTransactionToPay(null)}
            onDone={() => { refreshData(); onOpenChange(false); }}
        />
        <ReturnDialog
            transaction={transaction}
            products={dashboardData.products ?? []}
            open={isReturnOpen}
            onOpenChange={setIsReturnOpen}
            onDone={refreshData}
        />
        </>
    );
}

type StatusFilter = 'Semua' | 'Diproses' | 'Selesai' | 'Belum Dibayar' | 'Dibatalkan';

export default function Transactions({ onDetailRequest, onPrintRequest }: TransactionsProps) {
  const { dashboardData, isLoading, refreshData } = useDashboard();
  const { transactions } = dashboardData || {};
  const [isActionLoading, setIsActionLoading] = React.useState(false);
  const [transactionToPay, setTransactionToPay] = React.useState<Transaction | null>(null);
  const [transactionToComplete, setTransactionToComplete] = React.useState<Transaction | null>(null);
  const { activeStore } = useAuth();
  const { toast } = useToast();

  const [date, setDate] = React.useState<DateRange | undefined>({
    from: startOfMonth(new Date()),
    to: endOfMonth(new Date()),
  });
  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>('Semua');
  const [currentPage, setCurrentPage] = React.useState(1);
  const itemsPerPage = 100;
  
  const filteredTransactions = React.useMemo(() => {
    let dateFiltered = transactions || [];
    if (date?.from && date?.to) {
        const fromDate = new Date(date.from.setHours(0, 0, 0, 0));
        const toDate = new Date(date.to.setHours(23, 59, 59, 999));
        dateFiltered = dateFiltered.filter(t => isWithinInterval(new Date(t.createdAt), { start: fromDate, end: toDate }));
    }

    if (statusFilter === 'Semua') return dateFiltered;
    
    return dateFiltered.filter(t => {
        if (statusFilter === 'Diproses') return t.status === 'Diproses';
        if (statusFilter === 'Selesai') return t.status === 'Selesai' || t.status === 'Selesai Dibayar';
        if (statusFilter === 'Belum Dibayar') return t.paymentMethod === 'Belum Dibayar' && t.status !== 'Dibatalkan';
        if (statusFilter === 'Dibatalkan') return t.status === 'Dibatalkan';
        return false;
    });

  }, [transactions, date, statusFilter]);

  const paginatedTransactions = React.useMemo(() => {
    const startIndex = (currentPage - 1) * itemsPerPage;
    const endIndex = startIndex + itemsPerPage;
    return filteredTransactions.slice(startIndex, endIndex);
  }, [filteredTransactions, currentPage, itemsPerPage]);

  const totalPages = Math.ceil(filteredTransactions.length / itemsPerPage);
  
  React.useEffect(() => {
      setCurrentPage(1);
  }, [date, statusFilter]);

  const handleCompleteTransaction = async () => {
    if (!transactionToComplete || !activeStore) return;
    setIsActionLoading(true);
    try {
        const batch = writeBatch(db);
        const transactionRef = doc(db, 'stores', activeStore.id, 'transactions', transactionToComplete.id);
        batch.update(transactionRef, { status: 'Selesai' });

        await batch.commit();
        toast({ title: 'Pesanan Selesai!', description: `Status pesanan untuk ${transactionToComplete.customerName} telah diperbarui.`});
        refreshData();
        setTransactionToComplete(null);
    } catch (error) {
        toast({ variant: 'destructive', title: 'Gagal Menyelesaikan Pesanan' });
    } finally {
        setIsActionLoading(false);
    }
  }


  return (
    <>
      <div className="non-printable">
        <Card>
          <CardHeader>
            <div className="flex flex-col gap-4">
                <div>
                    <CardTitle className="font-headline tracking-wider">Riwayat Transaksi</CardTitle>
                    <CardDescription>Lihat semua penjualan yang lalu, status pesanan, dan detailnya.</CardDescription>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-center">
                    <Select value={statusFilter} onValueChange={(value: StatusFilter) => setStatusFilter(value)}>
                        <SelectTrigger className="w-full sm:w-[180px]"><SelectValue placeholder="Filter status..." /></SelectTrigger>
                        <SelectContent>
                            <SelectItem value="Semua">Semua Status</SelectItem>
                            <SelectItem value="Diproses">Diproses</SelectItem>
                            <SelectItem value="Selesai">Selesai</SelectItem>
                            <SelectItem value="Belum Dibayar">Belum Dibayar</SelectItem>
                            <SelectItem value="Dibatalkan">Dibatalkan</SelectItem>
                        </SelectContent>
                    </Select>
                    <Popover>
                        <PopoverTrigger asChild>
                        <Button
                            id="date"
                            variant={"outline"}
                            className={cn("w-full sm:w-[300px] justify-start text-left font-normal", !date && "text-muted-foreground")}
                        >
                            <CalendarIcon className="mr-2 h-4 w-4" />
                            {date?.from ? (date.to ? (`${format(date.from, "LLL dd, y")} - ${format(date.to, "LLL dd, y")}`) : format(date.from, "LLL dd, y")) : (<span>Pilih tanggal</span>)}
                        </Button>
                        </PopoverTrigger>
                        <PopoverContent className="w-auto p-0" align="end">
                        <Calendar initialFocus mode="range" defaultMonth={date?.from} selected={date} onSelect={setDate} numberOfMonths={2}/>
                        </PopoverContent>
                    </Popover>
                </div>
            </div>
          </CardHeader>
          <CardContent>
            <TooltipProvider>
            {/* Daftar kartu khusus HP: tabel lebar tidak muat di layar kecil.
                Ketuk kartu untuk detail; Bayar/Selesaikan tetap bisa dari kartu. */}
            <div className="space-y-2 sm:hidden">
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => <Skeleton key={i} className="h-20 w-full" />)
              ) : paginatedTransactions.length === 0 ? (
                <p className="py-8 text-center text-sm text-muted-foreground">Tidak ada transaksi pada filter ini.</p>
              ) : (
                paginatedTransactions.map((transaction) => (
                  <div key={transaction.id} className="rounded-xl border p-3">
                    <button
                      type="button"
                      onClick={() => onDetailRequest(transaction)}
                      className="w-full text-left"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{transaction.customerName}</p>
                          <p className="text-xs text-muted-foreground">
                            Nota {String(transaction.receiptNumber).padStart(6, '0')} ·{' '}
                            {new Date(transaction.createdAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}
                          </p>
                        </div>
                        <Badge
                          variant={transaction.status === 'Selesai' || transaction.status === 'Selesai Dibayar' ? 'secondary' : 'default'}
                          className={cn(
                            'shrink-0',
                            transaction.status === 'Diproses' && 'bg-amber-500/20 text-amber-800 border-amber-500/50',
                            (transaction.status === 'Selesai' || transaction.status === 'Selesai Dibayar') && 'bg-green-500/20 text-green-800 border-green-500/50',
                            transaction.paymentMethod === 'Belum Dibayar' && transaction.status !== 'Dibatalkan' && 'bg-orange-500/20 text-orange-800 border-orange-500/50',
                            transaction.status === 'Dibatalkan' && 'bg-red-500/20 text-red-800 border-red-500/50',
                          )}
                        >
                          {transaction.paymentMethod === 'Belum Dibayar' && transaction.status !== 'Dibatalkan' ? 'Belum Dibayar' : transaction.status}
                        </Badge>
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-2">
                        <span className="truncate text-xs text-muted-foreground">
                          {transaction.paymentMethod}
                          {(transaction.returnCount ?? 0) > 0 && ` · retur Rp ${(transaction.returnedAmount ?? 0).toLocaleString('id-ID')}`}
                          {transaction.paymentMethod === 'Belum Dibayar' && (transaction.paidAmount ?? 0) > 0 && ` · sisa Rp ${transactionRemainingAmount({ totalAmount: transaction.totalAmount, payments: transaction.payments }).toLocaleString('id-ID')}`}
                        </span>
                        <span className="shrink-0 font-mono font-semibold">
                          Rp {transaction.totalAmount.toLocaleString('id-ID')}
                        </span>
                      </div>
                    </button>
                    {((transaction.paymentMethod === 'Belum Dibayar' && transaction.status !== 'Dibatalkan') || transaction.status === 'Diproses') && (
                      <div className="mt-2 flex justify-end gap-2">
                        {transaction.paymentMethod === 'Belum Dibayar' && (
                          <Button size="sm" onClick={() => setTransactionToPay(transaction)}>Bayar</Button>
                        )}
                        {transaction.status === 'Diproses' && (
                          <Button size="sm" variant="outline" onClick={() => setTransactionToComplete(transaction)}>Selesaikan</Button>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
            <div className="hidden sm:block">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className='hidden md:table-cell'>Nota</TableHead>
                  <TableHead className='hidden md:table-cell'>Tanggal</TableHead>
                  <TableHead>Pelanggan</TableHead>
                  <TableHead className="text-center">Status</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead className="text-right hidden sm:table-cell">Aksi</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {isLoading ? (
                    Array.from({length: 10}).map((_, i) => (
                        <TableRow key={i}>
                            <TableCell className='hidden md:table-cell'><Skeleton className="h-5 w-16"/></TableCell>
                            <TableCell className='hidden md:table-cell'><Skeleton className="h-5 w-24"/></TableCell>
                            <TableCell><Skeleton className="h-5 w-32"/></TableCell>
                            <TableCell className="text-center"><Skeleton className="h-6 w-20 mx-auto"/></TableCell>
                            <TableCell className="text-right"><Skeleton className="h-5 w-20 ml-auto"/></TableCell>
                            <TableCell className="text-right hidden sm:table-cell"><Skeleton className="h-8 w-8 ml-auto"/></TableCell>
                        </TableRow>
                    ))
                ) : (
                    paginatedTransactions.map((transaction) => {
                    return (
                    <TableRow key={transaction.id} onClick={() => onDetailRequest(transaction)} className="cursor-pointer">
                        <TableCell className="font-mono hidden md:table-cell">{String(transaction.receiptNumber).padStart(6, '0')}</TableCell>
                        <TableCell className='hidden md:table-cell'>{new Date(transaction.createdAt).toLocaleDateString('id-ID', { day: 'numeric', month: 'short', year: 'numeric' })}</TableCell>
                        <TableCell>
                          {transaction.customerName}
                          {(transaction.returnCount ?? 0) > 0 && (
                            <span className="block text-xs text-muted-foreground">Retur {transaction.returnCount}x · Rp {(transaction.returnedAmount ?? 0).toLocaleString('id-ID')}</span>
                          )}
                          {transaction.paymentMethod === 'Belum Dibayar' && (transaction.paidAmount ?? 0) > 0 && (
                            <span className="block text-xs text-orange-700">Piutang sisa Rp {transactionRemainingAmount({ totalAmount: transaction.totalAmount, payments: transaction.payments }).toLocaleString('id-ID')}</span>
                          )}
                        </TableCell>
                        <TableCell className="text-center">
                          <Badge 
                            variant={transaction.status === 'Selesai' || transaction.status === 'Selesai Dibayar' ? 'secondary' : 'default'}
                            className={cn(
                                transaction.status === 'Diproses' && 'bg-amber-500/20 text-amber-800 border-amber-500/50',
                                (transaction.status === 'Selesai' || transaction.status === 'Selesai Dibayar') && 'bg-green-500/20 text-green-800 border-green-500/50',
                                transaction.paymentMethod === 'Belum Dibayar' && transaction.status !== 'Dibatalkan' && 'bg-orange-500/20 text-orange-800 border-orange-500/50',
                                transaction.status === 'Dibatalkan' && 'bg-red-500/20 text-red-800 border-red-500/50',
                            )}
                          >
                              {transaction.paymentMethod === 'Belum Dibayar' && transaction.status !== 'Dibatalkan' ? 'Belum Dibayar' : transaction.status}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-right font-mono">Rp {transaction.totalAmount.toLocaleString('id-ID')}</TableCell>
                         <TableCell className="text-right hidden sm:table-cell">
                           <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                            {transaction.paymentMethod === 'Belum Dibayar' && transaction.status !== 'Dibatalkan' && (
                                <Button size="sm" onClick={() => setTransactionToPay(transaction)}>Bayar</Button>
                           )}
                           {transaction.status === 'Diproses' && (
                               <Button size="sm" variant="outline" onClick={() => setTransactionToComplete(transaction)}>Selesaikan</Button>
                           )}
                            <Button aria-haspopup="true" size="icon" variant="ghost" onClick={() => onDetailRequest(transaction)}>
                                <MoreHorizontal className="h-4 w-4" />
                                <span className="sr-only">Lihat Detail</span>
                            </Button>
                           </div>
                        </TableCell>
                    </TableRow>
                    )})
                )}
              </TableBody>
            </Table>
            </div>
            </TooltipProvider>
             <div className="flex items-center justify-between mt-4">
                <span className="text-sm text-muted-foreground">Halaman {currentPage} dari {totalPages}</span>
                <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={() => setCurrentPage(prev => Math.max(prev - 1, 1))} disabled={currentPage === 1}>Sebelumnya</Button>
                    <Button variant="outline" size="sm" onClick={() => setCurrentPage(prev => Math.min(prev + 1, totalPages))} disabled={currentPage === totalPages}>Berikutnya</Button>
                </div>
            </div>
          </CardContent>
        </Card>
      </div>

       <PayPiutangDialog
            transaction={transactionToPay}
            open={!!transactionToPay}
            onOpenChange={(open) => !open && setTransactionToPay(null)}
            onDone={refreshData}
        />
      
      <AlertDialog open={!!transactionToComplete} onOpenChange={() => setTransactionToComplete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Selesaikan Pesanan?</AlertDialogTitle>
            <AlertDialogDescription>
              Anda akan menandai pesanan untuk <span className="font-bold">{transactionToComplete?.customerName}</span> sebagai selesai. Pastikan pesanan sudah diserahkan kepada pelanggan.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Batal</AlertDialogCancel>
            <AlertDialogAction onClick={handleCompleteTransaction}>Ya, Selesaikan</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
