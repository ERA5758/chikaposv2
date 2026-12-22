'use client';

import * as React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { quickCashAmounts } from '@/lib/cashier';
import { cn } from '@/lib/utils';

// Input uang diterima tunai: tombol nominal cepat (pas + pembulatan
// pecahan), kembalian tampil besar, kurang tampil merah. Nilai
// dikelola pemanggil sebagai string agar kasir bisa mengetik bebas;
// server tetap memvalidasi ulang.
export function CashTenderInput({
  amountDue,
  value,
  onChange,
  id = 'cash-received',
}: {
  amountDue: number;
  value: string;
  onChange: (value: string) => void;
  id?: string;
}) {
  const received = Number(value.replace(/\D/g, '')) || 0;
  const change = received - amountDue;
  const quick = quickCashAmounts(amountDue);
  return (
    <div className="space-y-2 rounded-md border p-3">
      <Label htmlFor={id}>
        Uang diterima (tunai) — harus dibayar Rp {amountDue.toLocaleString('id-ID')}
      </Label>
      <Input
        id={id}
        inputMode="numeric"
        placeholder="mis. 100000"
        value={value}
        onChange={(e) => onChange(e.target.value.replace(/[^\d]/g, ''))}
        className="h-11 text-lg font-semibold"
      />
      <div className="flex flex-wrap gap-1.5">
        {quick.map((amount) => (
          <Button
            key={amount}
            type="button"
            size="sm"
            variant={received === amount && value !== '' ? 'default' : 'secondary'}
            onClick={() => onChange(String(amount))}
          >
            {amount === amountDue ? 'Uang pas' : `Rp ${amount.toLocaleString('id-ID')}`}
          </Button>
        ))}
      </div>
      {value !== '' &&
        (change >= 0 ? (
          <p className="text-center text-2xl font-bold text-emerald-700">
            Kembalian Rp {change.toLocaleString('id-ID')}
          </p>
        ) : (
          <p className={cn('text-center text-lg font-bold text-destructive')}>
            Kurang Rp {(-change).toLocaleString('id-ID')}
          </p>
        ))}
    </div>
  );
}

/** True bila uang diterima cukup (atau tagihan nol). */
export function cashTenderSufficient(amountDue: number, value: string): boolean {
  if (amountDue <= 0) return true;
  if (value === '') return false;
  return (Number(value.replace(/\D/g, '')) || 0) >= amountDue;
}
