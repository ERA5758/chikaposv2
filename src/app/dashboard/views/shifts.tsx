'use client';

import * as React from 'react';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db } from '@/lib/firebase';
import { useAuth } from '@/contexts/auth-context';
import { useToast } from '@/hooks/use-toast';
import { shiftMutation } from '@/lib/pending-order-client';
import {
  CASH_MOVEMENT_LABELS,
  MONEY_METHODS,
  moneyMethodLabel,
  normalizeShiftTotals,
  shiftReconciliation,
  type CashMovement,
  type CashierShift,
} from '@/lib/cashier';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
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
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { AlertTriangle, Clock, Loader2, Lock, Unlock, Wallet } from 'lucide-react';

// Shift & tutup kasir: buka shift dengan modal awal, semua uang
// kasir (penjualan/pelunasan/DP/retur/refund/piutang) terikat
// shift terbuka, tutup shift dengan hitung uang fisik dan
// rekonsiliasi per metode bayar. Kebijakan toko: wajib-shift
// default mati agar toko lama tidak terkunci; admin bisa
// menyalakannya di sini dan selalu bisa mematikannya lagi atau
// menutup paksa shift kasir lain.
export default function Shifts() {
  const { currentUser, activeStore } = useAuth();
  const { toast } = useToast();
  const isAdmin = currentUser?.role === 'admin';
  const storeId = activeStore?.id;
  const [shifts, setShifts] = React.useState<CashierShift[]>([]);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [openingCash, setOpeningCash] = React.useState('');
  const [openNote, setOpenNote] = React.useState('');
  const [closingShift, setClosingShift] = React.useState<CashierShift | null>(null);
  const [countedCash, setCountedCash] = React.useState('');
  const [closeNote, setCloseNote] = React.useState('');
  const [detailShift, setDetailShift] = React.useState<CashierShift | null>(null);
  const [movements, setMovements] = React.useState<CashMovement[]>([]);

  React.useEffect(() => {
    if (!storeId) return;
    return onSnapshot(
      query(collection(db, 'stores', storeId, 'cashierShifts'), orderBy('openedAt', 'desc'), limit(50)),
      (snap) => setShifts(snap.docs.map((d) => ({ id: d.id, ...d.data() }) as CashierShift)),
      (error) => console.error('Gagal memuat shift:', error),
    );
  }, [storeId]);

  React.useEffect(() => {
    if (!storeId || !detailShift) {
      setMovements([]);
      return;
    }
    return onSnapshot(
      query(collection(db, 'stores', storeId, 'cashMovements'), where('shiftId', '==', detailShift.id)),
      (snap) => {
        const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }) as CashMovement);
        rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        setMovements(rows);
      },
      (error) => console.error('Gagal memuat buku kas shift:', error),
    );
  }, [storeId, detailShift]);

  const myOpenShift = shifts.find(
    (shift) => shift.status === 'terbuka' && shift.cashierUid === currentUser?.id,
  );
  const requireShift = activeStore?.shiftSettings?.requireShift === true;

  const run = async (key: string, body: Record<string, unknown>, success: string) => {
    if (!storeId) return null;
    setBusy(key);
    try {
      const result = await shiftMutation({ storeId, ...body });
      toast({ title: success });
      return result;
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal', description: (error as Error).message });
      return null;
    } finally {
      setBusy(null);
    }
  };

  const handleOpen = async () => {
    const result = await run(
      'open',
      { action: 'open', openingCash: Number(openingCash.replace(/\D/g, '')) || 0, note: openNote },
      'Shift dibuka',
    );
    if (result) {
      setOpeningCash('');
      setOpenNote('');
    }
  };

  const handleClose = async () => {
    if (!closingShift) return;
    const isMine = closingShift.cashierUid === currentUser?.id;
    const result = await run(
      'close',
      {
        action: isMine ? 'close' : 'force-close',
        shiftId: closingShift.id,
        countedCash: Number(countedCash.replace(/\D/g, '')) || 0,
        closeNote,
      },
      'Shift ditutup',
    );
    if (result) {
      const shift = result.shift as CashierShift;
      toast({
        title: 'Rekonsiliasi shift',
        description: `Seharusnya tunai Rp ${(shift.expectedCash ?? 0).toLocaleString('id-ID')}, selisih Rp ${(shift.cashDifference ?? 0).toLocaleString('id-ID')}.`,
      });
      setClosingShift(null);
      setCountedCash('');
      setCloseNote('');
    }
  };

  const totalsTable = (shift: CashierShift) => {
    const totals = normalizeShiftTotals(shift.totals);
    const reconciliation = shiftReconciliation({
      openingCash: shift.openingCash ?? 0,
      totals,
      countedCash: shift.countedCash ?? 0,
    });
    return (
      <div className="space-y-1 text-sm">
        {MONEY_METHODS.map((method) => (
          <div key={method} className="flex justify-between gap-2">
            <span className="text-muted-foreground">{moneyMethodLabel(method)}</span>
            <span className="text-right">
              masuk Rp {totals[method].in.toLocaleString('id-ID')} · keluar Rp{' '}
              {totals[method].out.toLocaleString('id-ID')} ·{' '}
              <span className="font-semibold">
                neto Rp {reconciliation.netByMethod[method].toLocaleString('id-ID')}
              </span>
            </span>
          </div>
        ))}
        <Separator />
        <div className="flex justify-between">
          <span>Modal awal tunai</span>
          <span>Rp {(shift.openingCash ?? 0).toLocaleString('id-ID')}</span>
        </div>
        <div className="flex justify-between font-semibold">
          <span>Tunai seharusnya di laci</span>
          <span>Rp {reconciliation.expectedCash.toLocaleString('id-ID')}</span>
        </div>
        {shift.status === 'ditutup' && (
          <>
            <div className="flex justify-between">
              <span>Uang fisik dihitung</span>
              <span>Rp {(shift.countedCash ?? 0).toLocaleString('id-ID')}</span>
            </div>
            <div
              className={`flex justify-between font-bold ${
                (shift.cashDifference ?? 0) === 0 ? 'text-emerald-700' : 'text-destructive'
              }`}
            >
              <span>Selisih</span>
              <span>Rp {(shift.cashDifference ?? 0).toLocaleString('id-ID')}</span>
            </div>
            {shift.closeNote && (
              <p className="text-xs text-muted-foreground">Catatan: {shift.closeNote}</p>
            )}
          </>
        )}
      </div>
    );
  };

  const closingExpected = closingShift
    ? shiftReconciliation({
        openingCash: closingShift.openingCash ?? 0,
        totals: normalizeShiftTotals(closingShift.totals),
        countedCash: Number(countedCash.replace(/\D/g, '')) || 0,
      })
    : null;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="font-headline tracking-wider">Shift Kasir</CardTitle>
          <CardDescription>
            Buka shift dengan modal awal; penjualan, pelunasan, DP, retur, refund, dan pembayaran
            piutang otomatis terikat shift Anda. Tutup shift dengan menghitung uang fisik di laci.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {myOpenShift ? (
            <div className="space-y-3 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-semibold">
                  <Unlock className="mr-1 inline h-4 w-4" /> Shift Anda terbuka sejak{' '}
                  {new Date(myOpenShift.openedAt).toLocaleString('id-ID')}
                </p>
                <Badge variant="secondary">{myOpenShift.movementCount ?? 0} kejadian uang</Badge>
              </div>
              {totalsTable(myOpenShift)}
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => {
                    setClosingShift(myOpenShift);
                    setCountedCash('');
                    setCloseNote('');
                  }}
                >
                  <Lock className="mr-2 h-4 w-4" /> Tutup Shift
                </Button>
                <Button variant="outline" onClick={() => setDetailShift(myOpenShift)}>
                  Lihat Buku Kas
                </Button>
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {requireShift ? (
                <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  Toko mewajibkan shift: checkout, DP, retur, dan pembayaran lain ditolak server
                  sebelum Anda membuka shift.
                </p>
              ) : (
                <p className="rounded-md border p-3 text-sm text-muted-foreground">
                  Shift belum dibuka. Transaksi tetap bisa jalan, tetapi uangnya tidak terikat
                  shift sampai Anda membuka shift.
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor="opening-cash">Modal awal kas tunai (Rp)</Label>
                  <Input
                    id="opening-cash"
                    inputMode="numeric"
                    placeholder="mis. 200000"
                    value={openingCash}
                    onChange={(e) => setOpeningCash(e.target.value.replace(/[^\d]/g, ''))}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="open-note">Catatan (opsional)</Label>
                  <Input
                    id="open-note"
                    placeholder="mis. shift pagi"
                    value={openNote}
                    onChange={(e) => setOpenNote(e.target.value)}
                  />
                </div>
              </div>
              <Button disabled={busy === 'open'} onClick={handleOpen}>
                {busy === 'open' ? (
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                ) : (
                  <Wallet className="mr-2 h-4 w-4" />
                )}
                Buka Shift
              </Button>
            </div>
          )}

          {isAdmin && (
            <div className="flex items-start justify-between gap-3 rounded-md border p-3">
              <div>
                <p className="text-sm font-semibold">Wajib buka shift sebelum transaksi uang</p>
                <p className="text-xs text-muted-foreground">
                  Mati (default): toko lama tetap jalan tanpa shift. Menyala: server menolak
                  checkout/DP/retur/refund/piutang tanpa shift terbuka. Admin selalu bisa
                  mematikannya lagi di sini.
                </p>
              </div>
              <Switch
                checked={requireShift}
                disabled={busy === 'settings'}
                onCheckedChange={(checked) =>
                  run(
                    'settings',
                    { action: 'settings', requireShift: checked },
                    checked ? 'Wajib shift dinyalakan' : 'Wajib shift dimatikan',
                  )
                }
              />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="font-headline tracking-wider">Laporan Shift</CardTitle>
          <CardDescription>Shift terbuka dan yang sudah ditutup, terbaru di atas.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {shifts.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              Belum ada shift tercatat.
            </p>
          )}
          {shifts.map((shift) => (
            <div key={shift.id} className="rounded-md border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-medium">{shift.cashierName}</p>
                  <p className="text-xs text-muted-foreground">
                    <Clock className="mr-1 inline h-3 w-3" />
                    {new Date(shift.openedAt).toLocaleString('id-ID')}
                    {shift.closedAt &&
                      ` → ${new Date(shift.closedAt).toLocaleString('id-ID')}`}
                    {shift.note ? ` · ${shift.note}` : ''}
                  </p>
                </div>
                <div className="flex items-center gap-1.5">
                  <Badge variant={shift.status === 'terbuka' ? 'default' : 'secondary'}>
                    {shift.status === 'terbuka' ? 'Terbuka' : 'Ditutup'}
                  </Badge>
                  {shift.status === 'ditutup' && (shift.cashDifference ?? 0) !== 0 && (
                    <Badge variant="destructive">
                      Selisih Rp {(shift.cashDifference ?? 0).toLocaleString('id-ID')}
                    </Badge>
                  )}
                </div>
              </div>
              <div className="mt-2">{totalsTable(shift)}</div>
              <div className="mt-2 flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setDetailShift(shift)}>
                  Detail Buku Kas
                </Button>
                {shift.status === 'terbuka' && isAdmin && shift.cashierUid !== currentUser?.id && (
                  <Button
                    size="sm"
                    variant="destructive"
                    onClick={() => {
                      setClosingShift(shift);
                      setCountedCash('');
                      setCloseNote('');
                    }}
                  >
                    Tutup Paksa (Admin)
                  </Button>
                )}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      <Dialog open={!!closingShift} onOpenChange={(open) => !open && setClosingShift(null)}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="font-headline tracking-wider">
              {closingShift && closingShift.cashierUid !== currentUser?.id
                ? 'Tutup Paksa Shift'
                : 'Tutup Shift'}
            </DialogTitle>
            <DialogDescription>
              {closingShift?.cashierName} · dibuka{' '}
              {closingShift && new Date(closingShift.openedAt).toLocaleString('id-ID')}
            </DialogDescription>
          </DialogHeader>
          {closingShift && (
            <div className="space-y-3">
              {totalsTable(closingShift)}
              <div className="space-y-1">
                <Label htmlFor="counted-cash">Uang fisik tunai di laci hasil hitung (Rp)</Label>
                <Input
                  id="counted-cash"
                  inputMode="numeric"
                  placeholder="hitung uang tunai di laci"
                  value={countedCash}
                  onChange={(e) => setCountedCash(e.target.value.replace(/[^\d]/g, ''))}
                  className="h-11 text-lg font-semibold"
                />
              </div>
              {countedCash !== '' && closingExpected && (
                <p
                  className={`text-center text-xl font-bold ${
                    closingExpected.cashDifference === 0
                      ? 'text-emerald-700'
                      : 'text-destructive'
                  }`}
                >
                  Selisih Rp {closingExpected.cashDifference.toLocaleString('id-ID')}
                </p>
              )}
              <div className="space-y-1">
                <Label htmlFor="close-note">
                  Catatan{closingExpected && closingExpected.cashDifference !== 0 ? ' (wajib bila selisih)' : ''}
                </Label>
                <Textarea
                  id="close-note"
                  placeholder="mis. selisih karena kembalian salah hitung, sudah dicek ulang"
                  value={closeNote}
                  onChange={(e) => setCloseNote(e.target.value)}
                  rows={2}
                />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setClosingShift(null)}>
              Batal
            </Button>
            <Button disabled={busy === 'close' || countedCash === ''} onClick={handleClose}>
              {busy === 'close' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Tutup Shift
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!detailShift} onOpenChange={(open) => !open && setDetailShift(null)}>
        <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle className="font-headline tracking-wider">Buku Kas Shift</DialogTitle>
            <DialogDescription>
              {detailShift?.cashierName} ·{' '}
              {detailShift && new Date(detailShift.openedAt).toLocaleString('id-ID')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            {movements.length === 0 && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Belum ada kejadian uang di shift ini.
              </p>
            )}
            {movements.map((movement) => (
              <div
                key={movement.id}
                className="flex items-start justify-between gap-2 rounded-md border p-2.5 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium">
                    {CASH_MOVEMENT_LABELS[movement.kind] ?? movement.kind} ·{' '}
                    {moneyMethodLabel(movement.method)}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {new Date(movement.createdAt).toLocaleString('id-ID')}
                    {movement.note ? ` · ${movement.note}` : ''}
                  </p>
                </div>
                <span
                  className={`shrink-0 font-mono font-semibold ${
                    movement.amount >= 0 ? 'text-emerald-700' : 'text-destructive'
                  }`}
                >
                  {movement.amount >= 0 ? '+' : '-'}Rp{' '}
                  {Math.abs(movement.amount).toLocaleString('id-ID')}
                </span>
              </div>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
