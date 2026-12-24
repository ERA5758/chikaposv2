
'use client';

import * as React from 'react';
import {
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Loader, Banknote, History, Send, Copy, Coins, QrCode as QrCodeIcon, Landmark, CheckCircle } from 'lucide-react';
import { useAuth } from '@/contexts/auth-context';
import { db } from '@/lib/firebase';
import { getStorage, ref, uploadBytes, getDownloadURL } from "firebase/storage";
import { uploadImageToR2, isR2NotConfigured } from "@/lib/upload-image";
import { collection, query, orderBy, onSnapshot } from 'firebase/firestore';
import type { TopUpRequest } from '@/lib/types';
import { getBankAccountSettings, type BankAccountSettings } from '@/lib/bank-account-settings';
import { getPlatformQrisSettings, type PlatformQrisSettings } from '@/lib/qris-settings';
import { QrisPaymentCode } from '@/components/qris-payment-code';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../ui/table';
import { Badge } from '../ui/badge';
import { format } from 'date-fns';
import { Skeleton } from '../ui/skeleton';
import { auth } from '@/lib/firebase';
import { useDashboard } from '@/contexts/dashboard-context';

type TopUpDialogProps = {
  setDialogOpen: (open: boolean) => void;
};

export function TopUpDialog({ setDialogOpen }: TopUpDialogProps) {
  const { activeStore, currentUser } = useAuth();
  const { dashboardData } = useDashboard();
  const { feeSettings } = dashboardData;
  const { toast } = useToast();
  const [amount, setAmount] = React.useState(50000);
  const [uniqueCode, setUniqueCode] = React.useState(0);
  const [proofFile, setProofFile] = React.useState<File | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);
  const [history, setHistory] = React.useState<TopUpRequest[]>([]);
  const [bankSettings, setBankSettings] = React.useState<BankAccountSettings | null>(null);
  const [qrisSettings, setQrisSettings] = React.useState<PlatformQrisSettings | null>(null);
  const [paymentMethod, setPaymentMethod] = React.useState<'bank-transfer' | 'qris'>('bank-transfer');
  // qrisPayload terisi bila invoice dibuat payment hub platform;
  // kosong berarti jalur legacy (payload platform lokal).
  const [qrisRequest, setQrisRequest] = React.useState<{ id: string; totalAmount: number; uniqueCode: number; qrisPayload?: string | null; merchantName?: string } | null>(null);
  const [qrisStatus, setQrisStatus] = React.useState<'waiting' | 'completed' | 'rejected'>('waiting');
  const [isCreatingQris, setIsCreatingQris] = React.useState(false);

  React.useEffect(() => {
    // Kode unik retail 7000..7999 dipilih & dikunci server.
    setUniqueCode(7000);
    getBankAccountSettings().then((settings) => setBankSettings(
      settings.accountNumber ? settings : {
        bankName: process.env.NEXT_PUBLIC_BANK_NAME || '',
        accountNumber: process.env.NEXT_PUBLIC_BANK_ACCOUNT_NUMBER || '',
        accountHolder: process.env.NEXT_PUBLIC_BANK_ACCOUNT_HOLDER || '',
      },
    ));
    getPlatformQrisSettings().then((settings) => {
      setQrisSettings(settings);
      // QRIS dinamis jadi pilihan utama bila platform sudah mengaturnya.
      if (settings?.payload || settings?.paymentHub) setPaymentMethod('qris');
    });
  }, []);

  React.useEffect(() => {
    if (!activeStore) return;
    const q = query(
      collection(db, 'stores', activeStore.id, 'topUpRequests'),
      orderBy('requestedAt', 'desc')
    );

    const unsubscribe = onSnapshot(q, (querySnapshot) => {
      const historyData: TopUpRequest[] = [];
      querySnapshot.forEach((doc) => {
        historyData.push({ id: doc.id, ...doc.data() } as TopUpRequest);
      });
      setHistory(historyData);
    });

    return () => unsubscribe();
  }, [activeStore]);

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      setProofFile(e.target.files[0]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeStore || !currentUser || !proofFile || amount <= 0 || !feeSettings) {
      toast({
        variant: 'destructive',
        title: 'Data Tidak Lengkap',
        description: 'Pastikan jumlah top-up dan bukti transfer sudah diisi.',
      });
      return;
    }
    setIsLoading(true);

    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) {
        throw new Error("Authentication failed. Please log in again.");
      }
      
      // Bukti top-up privat ke R2 lewat server (tersimpan sebagai
      // r2://retail/topups/...); Firebase Storage hanya bila env R2_*
      // di server belum lengkap.
      let proofUrl: string;
      try {
        proofUrl = await uploadImageToR2(proofFile, 'top-up-proofs', activeStore.id);
      } catch (e) {
        if (!isR2NotConfigured(e)) throw e;
        const storage = getStorage();
        const safeName = proofFile.name.replace(/[^A-Za-z0-9._-]/g, '_');
        const proofRef = ref(storage, `top-up-proofs/${activeStore.id}/${Date.now()}-${safeName}`);
        const uploadResult = await uploadBytes(proofRef, proofFile);
        proofUrl = await getDownloadURL(uploadResult.ref);
      }


      const response = await fetch('/api/top-up', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${idToken}`,
        },
        body: JSON.stringify({
            storeId: activeStore.id,
            storeName: activeStore.name,
            amount: amount,
            proofUrl: proofUrl,
            paymentMethod: paymentMethod,
        }),
      });

      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(result.error || 'Failed to submit top-up request.');
      }

      toast({
        title: 'Pengajuan Top Up Terkirim!',
        description: `Pengajuan sebesar Rp ${(result.totalAmount ?? amount).toLocaleString('id-ID')} sedang diproses.`,
      });
      
      setDialogOpen(false);

    } catch (error) {
      console.error('Top-up submission error:', error);
      toast({
        variant: 'destructive',
        title: 'Gagal Mengirim Pengajuan',
        description: (error as Error).message,
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreateQris = async () => {
    if (!activeStore || !currentUser || amount <= 0 || !feeSettings) return;
    setIsCreatingQris(true);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sesi berakhir, silakan login lagi.');
      // Server memilih kode unik dan mengunci nominalnya: jalur hub
      // platform menambahkan kode 1..999, jalur legacy 7000..7999.
      // Bentrok nominal dijawab 409 untuk dicoba lagi.
      for (let attempt = 0; attempt < 5; attempt++) {
        const response = await fetch('/api/top-up', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
          body: JSON.stringify({ storeId: activeStore.id, amount, paymentMethod: 'qris' }),
        });
        const result = await response.json().catch(() => ({}));
        if (response.ok && result.requestId) {
          setUniqueCode(result.uniqueCode);
          setQrisRequest({ id: result.requestId, totalAmount: result.totalAmount, uniqueCode: result.uniqueCode, qrisPayload: result.qrisPayload || null, merchantName: result.merchantName || '' });
          setQrisStatus('waiting');
          return;
        }
        if (result.code === 'unique-amount-clash') continue;
        throw new Error(result.error || 'Gagal membuat pengajuan QRIS.');
      }
      throw new Error('Nominal unik bentrok terus, coba lagi sebentar.');
    } catch (error) {
      toast({ variant: 'destructive', title: 'Gagal Membuat QRIS', description: (error as Error).message });
    } finally {
      setIsCreatingQris(false);
    }
  };

  // Setelah QR tampil, cek mutasi GoPay berkala sampai terverifikasi.
  React.useEffect(() => {
    if (!qrisRequest || qrisStatus !== 'waiting' || !activeStore) return;
    let cancelled = false;
    const check = async () => {
      try {
        const idToken = await auth.currentUser?.getIdToken();
        if (!idToken) return;
        const response = await fetch('/api/top-up/check', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
          body: JSON.stringify({ storeId: activeStore.id, requestId: qrisRequest.id }),
        });
        const result = await response.json().catch(() => ({}));
        if (cancelled) return;
        if (result.status === 'disetujui') {
          setQrisStatus('completed');
          toast({ title: 'Pembayaran Terdeteksi!', description: 'Saldo token toko Anda sudah bertambah.' });
        } else if (result.status === 'ditolak') {
          setQrisStatus('rejected');
        }
      } catch { /* cek berikutnya 10 detik lagi */ }
    };
    check();
    const timer = setInterval(check, 10000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [qrisRequest, qrisStatus, activeStore, toast]);

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text).then(() => {
        toast({ title: "Nomor Rekening Disalin!" });
    }, (err) => {
        toast({ variant: 'destructive', title: "Gagal menyalin" });
        console.error('Could not copy text: ', err);
    });
  };

  const getStatusBadge = (status: TopUpRequest['status']) => {
    switch (status) {
      case 'pending': return <Badge variant="secondary" className='bg-yellow-500/20 text-yellow-700 border-yellow-500/50'>Pending</Badge>;
      case 'disetujui': return <Badge variant="secondary" className='bg-green-500/20 text-green-700 border-green-500/50'>Selesai</Badge>;
      case 'ditolak': return <Badge variant="destructive">Ditolak</Badge>;
      default: return <Badge variant="outline">{status}</Badge>;
    }
  }
  
  const topUpOptions = [25000, 50000, 100000, 200000, 500000];
  const tokensFromAmount = amount && feeSettings ? amount / feeSettings.tokenValueRp : 0;

  return (
    <DialogContent className="sm:max-w-4xl">
      <DialogHeader>
        <DialogTitle className="font-headline tracking-wider">Top Up Pradana Token</DialogTitle>
        <DialogDescription>
          Ajukan penambahan saldo token untuk toko Anda. Saldo akan otomatis bertambah setelah pembayaran diverifikasi.
        </DialogDescription>
      </DialogHeader>
      <div className="grid md:grid-cols-2 gap-6 py-4">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
                <Banknote />
                Ajukan Top Up Baru
            </CardTitle>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4">
               {!qrisSettings?.payload && !qrisSettings?.paymentHub && (
                 <div className="rounded-lg border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
                   <p className="font-semibold">QRIS dinamis belum aktif</p>
                   <p className="text-muted-foreground">
                     Payload QRIS MiraTrade belum disimpan. Buka{' '}
                     <a href="/superadmin" className="font-medium text-primary underline">
                       panel superadmin → Pengaturan → QRIS platform
                     </a>
                     , unggah gambar QRIS MiraTrade, isi Merchant ID GoPay, simpan,
                     lalu login OTP GoPay Merchant. Setelah itu top-up otomatis
                     memakai QRIS dan terverifikasi dari mutasi.
                   </p>
                 </div>
               )}
               {(qrisSettings?.payload || qrisSettings?.paymentHub) && (
                 <div className="grid grid-cols-2 gap-2">
                   <Button type="button" variant={paymentMethod === 'qris' ? 'default' : 'outline'}
                     onClick={() => setPaymentMethod('qris')}>
                     <QrCodeIcon className="mr-2 h-4 w-4" /> QRIS
                   </Button>
                   <Button type="button" variant={paymentMethod === 'bank-transfer' ? 'default' : 'outline'}
                     onClick={() => setPaymentMethod('bank-transfer')}>
                     <Landmark className="mr-2 h-4 w-4" /> Transfer Bank
                   </Button>
                 </div>
               )}
               {paymentMethod === 'qris' && (qrisSettings?.payload || qrisSettings?.paymentHub) ? (
                 qrisRequest ? (
                 <div className="rounded-lg border p-4">
                   {qrisStatus === 'completed' ? (
                     <div className="py-8 text-center">
                       <CheckCircle className="mx-auto mb-3 h-14 w-14 text-green-600" />
                       <p className="text-lg font-bold">Pembayaran Terverifikasi Otomatis</p>
                       <p className="text-sm text-muted-foreground">
                         Saldo token bertambah {(amount / (feeSettings?.tokenValueRp || 1)).toLocaleString('id-ID')} token.
                       </p>
                     </div>
                   ) : (
                     <>
                       <QrisPaymentCode
                         qrisPayload={qrisRequest.qrisPayload || qrisSettings?.payload}
                         amount={qrisRequest.totalAmount}
                         storeName={'Chika POS'}
                         displayMerchantName={'Chika POS'}
                         reference={`TOPUP-${qrisRequest.uniqueCode}`}
                         size={220}
                       />
                       <p className="mt-2 flex items-center justify-center gap-2 text-center text-xs text-muted-foreground">
                         <Loader className="h-3 w-3 animate-spin" />
                         Menunggu pembayaran... terdeteksi otomatis dari mutasi GoPay, tanpa unggah bukti.
                       </p>
                     </>
                   )}
                 </div>
                 ) : (
                 <div className="rounded-lg border p-4 text-center">
                   <QrCodeIcon className="mx-auto mb-2 h-10 w-10 text-primary" />
                   <p className="text-sm text-muted-foreground">
                     Nominal unik dikunci dulu, lalu QR ditampilkan. Pembayaran terdeteksi
                     otomatis dari mutasi GoPay dan saldo token langsung bertambah.
                   </p>
                 </div>
                 )
               ) : (
               <div>
                  <p className="text-sm text-muted-foreground mb-2">Silakan transfer ke rekening berikut:</p>
                  {bankSettings ? (
                    <Card className="bg-secondary/50">
                        <CardContent className="p-4 space-y-2">
                           <div className="text-lg font-bold">{bankSettings.bankName}</div>
                           <div className="flex items-center justify-between">
                             <div className="font-mono text-xl text-primary">{bankSettings.accountNumber}</div>
                             <Button type="button" size="icon" variant="ghost" className="h-8 w-8" onClick={() => copyToClipboard(bankSettings.accountNumber)}>
                               <Copy className="h-4 w-4"/>
                             </Button>
                           </div>
                           <div className="text-sm">a/n {bankSettings.accountHolder}</div>
                        </CardContent>
                    </Card>
                  ) : (
                    <div className="space-y-1">
                      <Skeleton className="h-24 w-full" />
                    </div>
                  )}
               </div>
               )}
              <p className="text-xs text-muted-foreground">Top up min Rp25.000. Saldo token bersama untuk kelebihan kuota: WhatsApp Rp20/pesan, balasan AI Rp150/balasan. Token lama terkonversi Rp1.000/token dan tidak hangus.</p>
              <div className="space-y-2">
                <Label htmlFor="amount">Jumlah Top Up (Rp)</Label>
                <Input
                  id="amount"
                  type="number"
                  value={amount}
                  onChange={(e) => setAmount(Number(e.target.value))}
                  min="10000"
                  step="10000"
                  disabled={isLoading || Boolean(qrisRequest)}
                />
                <div className="flex flex-wrap gap-2 pt-2">
                    {topUpOptions.map(option => (
                        <Button
                            key={option}
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setAmount(option)}
                        >
                            Rp {option.toLocaleString('id-ID')}
                        </Button>
                    ))}
                </div>
              </div>
              <Card className="bg-primary/10 border-primary/30">
                <CardContent className="p-4 space-y-2">
                    <div className="flex justify-between items-center">
                        <CardDescription>Anda akan mendapatkan</CardDescription>
                         <div className="flex items-center gap-2 font-bold text-primary">
                            <Coins className="h-4 w-4" />
                            <span>{tokensFromAmount.toLocaleString('id-ID')} Token</span>
                        </div>
                    </div>
                    <div className="flex justify-between items-center">
                        <CardDescription>Total {paymentMethod === 'qris' ? 'Bayar' : 'Transfer'} (termasuk kode unik)</CardDescription>
                         <CardTitle className="text-2xl font-mono text-primary">
                            {qrisRequest ? (
                              <>Rp {qrisRequest.totalAmount.toLocaleString('id-ID')}</>
                            ) : paymentMethod === 'qris' && qrisSettings?.paymentHub ? (
                              <>Rp {amount.toLocaleString('id-ID')}<span className="text-sm font-normal"> + kode unik 1–999 dari server</span></>
                            ) : (
                              <>Rp {(amount + uniqueCode).toLocaleString('id-ID')}<span className="text-sm font-normal"> + kode unik 7xxx dari server</span></>
                            )}
                        </CardTitle>
                    </div>
                </CardContent>
              </Card>
              {paymentMethod === 'bank-transfer' && (
                <div className="space-y-2">
                  <Label htmlFor="proof">Unggah Bukti Transfer</Label>
                  <Input
                    id="proof"
                    type="file"
                    onChange={handleFileChange}
                    accept="image/png, image/jpeg, application/pdf"
                    disabled={isLoading}
                  />
                </div>
              )}
              {paymentMethod === 'qris' ? (
                qrisStatus === 'completed' ? (
                  <Button type="button" className="w-full" onClick={() => setDialogOpen(false)}>
                    Selesai
                  </Button>
                ) : (
                  <Button type="button" className="w-full" disabled={isCreatingQris || Boolean(qrisRequest)}
                    onClick={handleCreateQris}>
                    {isCreatingQris ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : <QrCodeIcon className="mr-2 h-4 w-4"/>}
                    {qrisRequest ? 'Menunggu Pembayaran QRIS...' : 'Buat QRIS & Bayar'}
                  </Button>
                )
              ) : (
                <Button type="submit" className="w-full" disabled={isLoading || !proofFile}>
                  {isLoading ? <Loader className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4"/>}
                  Kirim Pengajuan
                </Button>
              )}
            </form>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
                <History />
                Riwayat Top Up
            </CardTitle>
             <CardDescription>Daftar 5 pengajuan top up terakhir Anda.</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Tanggal</TableHead>
                        <TableHead className="text-right">Token</TableHead>
                        <TableHead>Status</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {history.slice(0, 5).map(item => (
                        <TableRow key={item.id}>
                            <TableCell>{format(new Date(item.requestedAt), 'dd/MM/yy HH:mm')}</TableCell>
                            <TableCell className="font-mono text-right">{(item.tokensToAdd ?? 'N/A').toLocaleString('id-ID')}</TableCell>
                            <TableCell>{getStatusBadge(item.status)}</TableCell>
                        </TableRow>
                    ))}
                </TableBody>
            </Table>
          </CardContent>
        </Card>
        {process.env.NEXT_PUBLIC_MIRAPAY_WA_NUMBER ? (
          <p className="text-center text-sm text-muted-foreground">
            Ada pertanyaan seputar top up?{' '}
            <a
              className="font-medium text-primary underline"
              href={`https://wa.me/${process.env.NEXT_PUBLIC_MIRAPAY_WA_NUMBER}?text=${encodeURIComponent('Halo Admin, saya mau bertanya seputar top up Chika POS.')}`}
              target="_blank"
              rel="noreferrer"
            >
              Chat Admin di WhatsApp
            </a>
          </p>
        ) : null}
      </div>
    </DialogContent>
  );
}
