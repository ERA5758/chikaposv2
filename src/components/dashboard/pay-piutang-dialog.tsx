'use client';

import * as React from 'react';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { payTransaction } from '@/lib/pending-order-client';
import {
  MONEY_METHODS,
  moneyMethodLabel,
  transactionRemainingAmount,
  type MoneyMethod,
} from '@/lib/cashier';
import type { Transaction } from '@/lib/types';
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
import { CashTenderInput, cashTenderSufficient } from '@/components/dashboard/cash-tender-input';
import { Loader2 } from 'lucide-react';

// Pembayaran piutang pelanggan: nominal boleh sebagian dari sisa,
// metode + uang diterima/kembalian tunai, tercatat di server dan
// terikat shift kasir.
export function PayPiutangDialog({
  transaction,
  open,
  onOpenChange,
  onDone,
}: {
  transaction: Transaction | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onDone: () => void;
}) {
  const { activeStore } = useAuth();
  const { toast } = useToast();
  const [busy, setBusy] = React.useState(false);
  const [method, setMethod] = React.useState<MoneyMethod>('Cash');
  const [amount, setAmount] = React.useState('');
  const [cashReceived, setCashReceived] = React.useState('');

  const remaining = transaction
    ? transactionRemainingAmount({
        totalAmount: transaction.totalAmount,
        payments: transaction.payments,
      })
    : 0;

  React.useEffect(() => {
    if (open && transaction) {
      setMethod('Cash');
      setAmount(String(remaining));
      setCashReceived('');
    }
    // remaining diturunkan dari transaction saat dialog dibuka
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, transaction?.id]);

  if (!transaction) return null;
  const amountValue = Number(amount.replace(/\D/g, '')) || 0;
  const canSubmit =
    amountValue > 0 &&
    amountValue <= remaining &&
    (method !== 'Cash' || cashTenderSufficient(amountValue, cashReceived)) &&
    !busy;

  const handlePay = async () => {
    if (!activeStore) return;
    setBusy(true);
    try {
      const result = await payTransaction({
        storeId: activeStore.id,
        transactionId: transaction.id,
        paymentMethod: method,
        amount: amountValue,
        cashReceived: method === 'Cash' ? Number(cashReceived.replace(/\D/g, '')) || 0 : undefined,
      });
      toast({
        title: result.settled ? 'Piutang Lunas' : 'Pembayaran Sebagian Tercatat',
        description: result.settled
          ? `Nota #${String(transaction.receiptNumber).padStart(6, '0')} lunas.`
          : `Sisa piutang Rp ${(result.remainingAmount as number).toLocaleString('id-ID')}.`,
      });
      onOpenChange(false);
      onDone();
    } catch (error) {
      toast({
        variant: 'destructive',
        title: 'Pembayaran Gagal',
        description: (error as Error).message,
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Bayar Piutang</DialogTitle>
          <DialogDescription>
            Nota #{String(transaction.receiptNumber).padStart(6, '0')} · {transaction.customerName}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="text-center">
            <p className="text-muted-foreground">Sisa piutang</p>
            <p className="text-3xl font-bold">Rp {remaining.toLocaleString('id-ID')}</p>
            {(transaction.paidAmount ?? 0) > 0 && (
              <p className="text-xs text-muted-foreground">
                Sudah dibayar Rp {(transaction.paidAmount ?? 0).toLocaleString('id-ID')} dari Rp{' '}
                {transaction.totalAmount.toLocaleString('id-ID')}
              </p>
            )}
          </div>
          {(transaction.payments ?? []).map((payment, i) => (
            <p key={i} className="text-xs text-muted-foreground">
              Bayar Rp {payment.amount.toLocaleString('id-ID')} via{' '}
              {moneyMethodLabel(payment.method)} ·{' '}
              {new Date(payment.at).toLocaleString('id-ID')} · {payment.byName}
              {payment.cashReceived !== undefined &&
                ` · diterima Rp ${payment.cashReceived.toLocaleString('id-ID')}, kembalian Rp ${(payment.changeAmount ?? 0).toLocaleString('id-ID')}`}
            </p>
          ))}
          <div className="space-y-1">
            <Label htmlFor="piutang-amount">Nominal dibayar sekarang (boleh sebagian)</Label>
            <Input
              id="piutang-amount"
              inputMode="numeric"
              value={amount}
              onChange={(e) => setAmount(e.target.value.replace(/[^\d]/g, ''))}
              className="h-11 text-lg font-semibold"
            />
          </div>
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
          {method === 'Cash' && amountValue > 0 && (
            <CashTenderInput
              amountDue={amountValue}
              value={cashReceived}
              onChange={setCashReceived}
              id="piutang-cash-received"
            />
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Batal
          </Button>
          <Button disabled={!canSubmit} onClick={handlePay}>
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Catat Pembayaran
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
