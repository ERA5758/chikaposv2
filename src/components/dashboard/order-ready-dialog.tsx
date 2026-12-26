'use client';

import * as React from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Loader, Send, Volume2, AlertCircle, RefreshCw, Sparkles, ExternalLink } from 'lucide-react';
import type { Customer, Store, Transaction } from '@/lib/types';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { useToast } from '@/hooks/use-toast';
import { auth } from '@/lib/firebase';
import {
  MIRAHUB_URL,
  normalizeWhatsappPhone,
} from '@/lib/order-follow-up-core';
import {
  TTS_LINE_PAUSE_MS,
  TTS_PITCH,
  TTS_RATE,
  buildOrderReadySpeechLines,
  hasIndonesianVoice,
  pickIndonesianVoice,
} from '@/lib/tts-voice';

type OrderReadyDialogProps = {
  transaction: Transaction;
  customer?: Customer;
  store: Store;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess?: () => void;
};

type WhatsappStatus = {
  connected: boolean;
  alreadySent: boolean;
  hasCustomerPhone: boolean;
  consentEnabled: boolean;
  message: string;
};

// Follow Up Pesanan Cerdas Retail (26 Des 2026):
// - Follow Up AI: teks fakta/pantun dari server, cache per
//   transaksi (buka lagi tidak membuat ulang/tidak memotong).
// - Panggil Suara: suara AI konsisten dari server
//   (gpt-4o-mini-tts voice coral); TTS lokal perangkat voice
//   Bahasa Indonesia perempuan hanya fallback bila server gagal,
//   dengan pemberitahuan. Putar ulang tanpa buat ulang.
// - Kirim WhatsApp: server-side lewat MiraHub dari nomor
//   WhatsApp toko yang terhubung; belum terhubung = status jelas
//   + tautan MiraHub, tidak dikirim dari nomor pusat. wa.me
//   hanya manual dari perangkat ini (berlabel).
// - Tarif: teks AI + Panggil Suara 0,1 Pradana Token per aksi
//   yang benar-benar dibuat, hanya sesudah owner/admin
//   menyetujui di Pengaturan toko (default mati). WA terhitung
//   kuota WA MiraHub (kelebihan Rp20/pesan).

function newActionKey(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  return `aksi-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

export function OrderReadyDialog({
  transaction,
  customer,
  store,
  open,
  onOpenChange,
  onSuccess,
}: OrderReadyDialogProps) {
  const [isGeneratingText, setIsGeneratingText] = React.useState(false);
  const [generatedText, setGeneratedText] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [isSpeaking, setIsSpeaking] = React.useState(false);
  const [audioDataUri, setAudioDataUri] = React.useState('');
  const [waStatus, setWaStatus] = React.useState<WhatsappStatus | null>(null);
  const [waStatusError, setWaStatusError] = React.useState<string | null>(null);
  const [isSendingWhatsapp, setIsSendingWhatsapp] = React.useState(false);
  const [sendResult, setSendResult] = React.useState<string | null>(null);

  const audioRef = React.useRef<HTMLAudioElement>(null);
  const speakingRef = React.useRef(false);
  // Kunci idempotensi per percobaan: dipertahankan bila jaringan
  // gagal agar retry tidak memotong/mengirim dua kali.
  const textActionKeyRef = React.useRef('');
  const ttsActionKeyRef = React.useRef('');
  const { toast } = useToast();

  const customerName = customer?.name || transaction.customerName;
  const manualPhone = normalizeWhatsappPhone(customer?.phone);
  const consentOff = waStatus !== null && !waStatus.consentEnabled;

  const generateAndCacheText = React.useCallback(async () => {
    if (consentOff) {
      toast({
        variant: 'destructive',
        title: 'Follow Up Cerdas Belum Disetujui',
        description:
          'Owner/admin dapat menyetujuinya di Pengaturan toko (kartu Follow Up Cerdas). Teks AI memotong 0,1 Pradana Token per aksi.',
      });
      return;
    }
    setIsGeneratingText(true);
    setError(null);
    setAudioDataUri('');
    if (!textActionKeyRef.current) textActionKeyRef.current = newActionKey();
    try {
      const idToken = await auth.currentUser?.getIdToken(true);
      if (!idToken) throw new Error('Sesi login tidak tersedia.');
      const response = await fetch('/api/ai/order-ready-follow-up', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          storeId: store.id,
          transactionId: transaction.id,
          actionKey: textActionKeyRef.current,
          force: true,
        }),
      });
      const body = await response.json().catch(() => ({}));
      // Respons pasti dari server: percobaan selesai, kunci baru
      // untuk pembuatan berikutnya.
      textActionKeyRef.current = '';
      if (!response.ok) {
        throw new Error(body.error || 'Gagal membuat teks Follow Up AI.');
      }
      setGeneratedText(body.followUpMessage);
      toast({
        title: body.fallback ? 'Teks Cadangan Dibuat' : 'Teks Berhasil Dibuat!',
        description: body.charged
          ? 'Terpotong 0,1 Pradana Token. Teks tersimpan untuk pesanan ini.'
          : 'Tidak ada potongan token untuk teks ini.',
      });
      void loadWhatsappStatus();
    } catch (e) {
      console.error('Error generating creative text:', e);
      setError((e as Error).message);
    } finally {
      setIsGeneratingText(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [consentOff, store.id, transaction.id, toast]);

  const loadWhatsappStatus = React.useCallback(async () => {
    setWaStatusError(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sesi login tidak tersedia.');
      const params = new URLSearchParams({
        storeId: store.id,
        transactionId: transaction.id,
      });
      const response = await fetch(`/api/order-follow-up/whatsapp?${params}`, {
        headers: { Authorization: `Bearer ${idToken}` },
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Gagal membaca status WhatsApp.');
      setWaStatus(body as WhatsappStatus);
    } catch (e) {
      setWaStatus(null);
      setWaStatusError((e as Error).message);
    }
  }, [store.id, transaction.id]);

  React.useEffect(() => {
    if (open) {
      setGeneratedText(transaction.generatedFollowUpText || '');
      setError(null);
      setAudioDataUri('');
      setSendResult(null);
      setIsGeneratingText(false);
      setIsSpeaking(false);
      void loadWhatsappStatus();
    } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      speakingRef.current = false;
    }
  }, [open, transaction, loadWhatsappStatus]);

  // --- Panggil Suara: fallback TTS lokal perangkat ---
  const speakLocally = React.useCallback(async (lines: string[]): Promise<boolean> => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false;
    const synth = window.speechSynthesis;
    let voices = synth.getVoices();
    if (voices.length === 0) {
      voices = await new Promise<SpeechSynthesisVoice[]>((resolve) => {
        const timer = window.setTimeout(() => resolve(synth.getVoices()), 1500);
        const onChanged = () => {
          window.clearTimeout(timer);
          synth.removeEventListener('voiceschanged', onChanged);
          resolve(synth.getVoices());
        };
        synth.addEventListener('voiceschanged', onChanged);
      });
    }
    const voice = pickIndonesianVoice(voices, 'female');
    if (!hasIndonesianVoice(voices)) {
      toast({
        title: 'Voice Bahasa Indonesia Tidak Ada',
        description:
          'Perangkat ini tidak punya voice Bahasa Indonesia; memakai voice bawaan perangkat.',
      });
    }
    synth.cancel();
    speakingRef.current = true;
    try {
      for (const line of lines) {
        if (!speakingRef.current) break;
        await new Promise<void>((resolve, reject) => {
          const utterance = new SpeechSynthesisUtterance(line);
          if (voice) utterance.voice = voice;
          utterance.lang = voice?.lang || 'id-ID';
          utterance.rate = TTS_RATE;
          utterance.pitch = TTS_PITCH;
          utterance.onend = () => resolve();
          utterance.onerror = (event) => {
            if (event.error === 'canceled' || event.error === 'interrupted') resolve();
            else reject(new Error(event.error || 'speechSynthesis gagal'));
          };
          synth.speak(utterance);
        });
        await new Promise((resolve) => window.setTimeout(resolve, TTS_LINE_PAUSE_MS));
      }
      return true;
    } finally {
      speakingRef.current = false;
    }
  }, [toast]);

  const handleTextToSpeech = async () => {
    if (!generatedText) {
      toast({
        variant: 'destructive',
        title: 'Teks Kosong',
        description: 'Buat teks notifikasi terlebih dahulu dengan tombol "Follow Up AI".',
      });
      return;
    }
    if (audioDataUri && audioRef.current) {
      audioRef.current.currentTime = 0;
      await audioRef.current.play().catch(() => undefined);
      return;
    }
    if (consentOff) {
      toast({
        variant: 'destructive',
        title: 'Follow Up Cerdas Belum Disetujui',
        description:
          'Owner/admin dapat menyetujuinya di Pengaturan toko (kartu Follow Up Cerdas). Panggil Suara memotong 0,1 Pradana Token per aksi.',
      });
      return;
    }
    setIsSpeaking(true);
    if (!ttsActionKeyRef.current) ttsActionKeyRef.current = newActionKey();
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sesi login tidak tersedia.');
      const response = await fetch('/api/ai/text-to-speech', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
        body: JSON.stringify({
          storeId: store.id,
          transactionId: transaction.id,
          message: generatedText,
          actionKey: ttsActionKeyRef.current,
        }),
      });
      const body = await response.json().catch(() => ({}));
      ttsActionKeyRef.current = '';
      if (!response.ok) {
        const failure = new Error(body.error || 'Suara server tidak tersedia.') as Error & {
          code?: string;
        };
        failure.code = body.code;
        throw failure;
      }
      setAudioDataUri(body.audioDataUri);
      if (body.charged) {
        toast({ title: 'Panggil Suara', description: 'Terpotong 0,1 Pradana Token.' });
      }
    } catch (serverError) {
      const code = (serverError as Error & { code?: string }).code;
      if (code === 'consent_off' || code === 'insufficient_balance') {
        // Bukan kegagalan server: jangan bypass lewat suara lokal.
        toast({
          variant: 'destructive',
          title: code === 'consent_off' ? 'Belum Disetujui di Pengaturan' : 'Saldo Token Tidak Cukup',
          description: (serverError as Error).message,
        });
        void loadWhatsappStatus();
        return;
      }
      console.error('TTS server gagal, fallback TTS lokal:', serverError);
      toast({
        title: 'Memakai Suara Cadangan Perangkat',
        description:
          'Suara server sedang tidak tersedia, panggilan memakai suara perangkat ini. Tidak ada potongan token.',
      });
      const lines = buildOrderReadySpeechLines({
        customerName,
        receiptNumber: transaction.receiptNumber,
        message: generatedText,
      });
      const spokenLocally = await speakLocally(lines).catch(() => false);
      if (!spokenLocally) {
        toast({
          variant: 'destructive',
          title: 'Gagal Membuat Suara',
          description: 'Suara server dan suara perangkat sama-sama tidak tersedia.',
        });
      }
    } finally {
      setIsSpeaking(false);
    }
  };

  React.useEffect(() => {
    if (audioDataUri && audioRef.current) {
      audioRef.current.play().catch((e) => console.error('Audio playback failed:', e));
    }
  }, [audioDataUri]);

  // --- Kirim WhatsApp lewat MiraHub (nomor toko) ---
  const handleSendWhatsApp = async () => {
    if (!generatedText) {
      toast({
        variant: 'destructive',
        title: 'Teks Kosong',
        description: 'Buat teks notifikasi terlebih dahulu dengan tombol "Follow Up AI".',
      });
      return;
    }
    setIsSendingWhatsapp(true);
    setSendResult(null);
    try {
      const idToken = await auth.currentUser?.getIdToken();
      if (!idToken) throw new Error('Sesi login tidak tersedia.');
      const response = await fetch('/api/order-follow-up/whatsapp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          storeId: store.id,
          transactionId: transaction.id,
          message: generatedText,
        }),
      });
      const body = await response.json().catch(() => ({}));
      const message = body.message || body.error || 'Pengiriman WhatsApp gagal.';
      setSendResult(message);
      if (body.ok) {
        toast({ title: 'WhatsApp Terkirim', description: message });
        onSuccess?.();
      } else {
        toast({ variant: 'destructive', title: 'WhatsApp Belum Terkirim', description: message });
      }
      void loadWhatsappStatus();
    } catch (e) {
      const message = (e as Error).message;
      setSendResult(message);
      toast({ variant: 'destructive', title: 'WhatsApp Belum Terkirim', description: message });
    } finally {
      setIsSendingWhatsapp(false);
    }
  };

  const handleManualWhatsApp = () => {
    if (!generatedText) {
      toast({
        variant: 'destructive',
        title: 'Teks Kosong',
        description: 'Buat teks notifikasi terlebih dahulu dengan tombol "Follow Up AI".',
      });
      return;
    }
    if (!manualPhone) {
      toast({
        variant: 'destructive',
        title: 'Nomor WhatsApp Tidak Ditemukan',
        description: 'Pelanggan ini tidak punya nomor WhatsApp yang valid.',
      });
      return;
    }
    const whatsappUrl = `https://wa.me/${manualPhone}?text=${encodeURIComponent(generatedText)}`;
    window.open(whatsappUrl, '_blank');
    toast({
      title: 'Membuka WhatsApp Manual...',
      description: 'Pesan dikirim dari nomor di perangkat ini.',
    });
  };

  const waBlockedReason = waStatus?.alreadySent
    ? 'Sudah terkirim'
    : waStatus && !waStatus.hasCustomerPhone
      ? 'Nomor pelanggan tidak ada'
      : waStatus && !waStatus.connected
        ? 'Belum terhubung ke MiraHub'
        : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Follow Up Pesanan Cerdas</DialogTitle>
          <DialogDescription>
            Panggil pelanggan atau kirim notifikasi WhatsApp dengan bantuan AI.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4 py-4">
          {error && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Gagal Membuat Teks</AlertTitle>
              <AlertDescription>
                {error}
                <Button variant="ghost" size="sm" className="mt-2" onClick={() => generateAndCacheText()}>
                  <RefreshCw className="mr-2 h-4 w-4" /> Coba Lagi
                </Button>
              </AlertDescription>
            </Alert>
          )}

          {consentOff && (
            <Alert variant="destructive">
              <AlertCircle className="h-4 w-4" />
              <AlertTitle>Follow Up Cerdas Belum Disetujui</AlertTitle>
              <AlertDescription>
                Teks AI dan Panggil Suara memotong 0,1 Pradana Token per aksi yang dibuat.
                Owner/admin dapat menyetujuinya di Pengaturan toko, kartu Follow Up Cerdas.
                Selama belum disetujui, kedua aksi itu tidak jalan dan tidak ada potongan.
                WhatsApp manual (wa.me) tetap bisa dipakai.
              </AlertDescription>
            </Alert>
          )}

          {generatedText ? (
            <Alert variant="default">
              <AlertTitle className="font-semibold">Teks Notifikasi</AlertTitle>
              <AlertDescription className="prose prose-sm dark:prose-invert max-w-none whitespace-pre-wrap mt-2">
                {generatedText}
              </AlertDescription>
            </Alert>
          ) : (
            <Alert variant="default">
              <AlertTitle>Teks Notifikasi Belum Dibuat</AlertTitle>
              <AlertDescription>
                Klik tombol &quot;Follow Up AI&quot; untuk membuat teks notifikasi yang unik untuk
                pelanggan ini.
              </AlertDescription>
            </Alert>
          )}

          <Alert
            variant={
              waStatus && !waStatus.connected && !waStatus.alreadySent ? 'destructive' : 'default'
            }
          >
            <AlertTitle className="font-semibold">WhatsApp Follow Up</AlertTitle>
            <AlertDescription className="mt-1 space-y-2">
              <p>
                {sendResult || waStatus?.message || waStatusError || 'Memeriksa koneksi WhatsApp toko…'}
              </p>
              {waStatus && !waStatus.connected && !waStatus.alreadySent && (
                <Button variant="outline" size="sm" asChild>
                  <a href={MIRAHUB_URL} target="_blank" rel="noreferrer">
                    Buka MiraHub <ExternalLink className="ml-2 h-3 w-3" />
                  </a>
                </Button>
              )}
            </AlertDescription>
          </Alert>

          <div className="flex flex-col sm:flex-row gap-2 mt-4">
            <Button
              onClick={() => generateAndCacheText()}
              disabled={isGeneratingText || consentOff}
              className="w-full"
            >
              {isGeneratingText ? (
                <Loader className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Sparkles className="mr-2 h-4 w-4" />
              )}
              Follow Up AI{consentOff ? ' (belum disetujui)' : ''}
            </Button>
            <Button
              onClick={handleTextToSpeech}
              disabled={isSpeaking || !generatedText || (consentOff && !audioDataUri)}
              className="w-full"
            >
              {isSpeaking ? (
                <Loader className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Volume2 className="mr-2 h-4 w-4" />
              )}
              {isSpeaking ? 'Membuat Suara…' : audioDataUri ? 'Putar Ulang Suara' : 'Panggil Suara'}
            </Button>
            <Button
              onClick={handleSendWhatsApp}
              disabled={isSendingWhatsapp || !generatedText || Boolean(waBlockedReason)}
              className="w-full"
            >
              {isSendingWhatsapp ? (
                <Loader className="mr-2 h-4 w-4 animate-spin" />
              ) : (
                <Send className="mr-2 h-4 w-4" />
              )}
              Kirim WhatsApp{waBlockedReason ? ` (${waBlockedReason})` : ''}
            </Button>
          </div>

          <Button
            variant="outline"
            onClick={handleManualWhatsApp}
            disabled={!manualPhone || !generatedText}
            className="w-full"
          >
            <Send className="mr-2 h-4 w-4" />
            Buka WhatsApp Manual (wa.me) — dari nomor di perangkat ini
          </Button>
          {!manualPhone && (
            <p className="text-xs text-muted-foreground">
              Nomor WhatsApp pelanggan tidak ada/tidak valid, jadi tombol WhatsApp manual mati.
              Lengkapi nomor pelanggan terlebih dahulu.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Teks AI dan Panggil Suara: 0,1 Pradana Token per aksi yang benar-benar dibuat
            (cache/putar ulang tidak dipotong). Kirim WhatsApp terhitung kuota WA MiraHub
            mengikuti paket, kelebihan Rp20/pesan.
          </p>

          {audioDataUri && (
            <audio ref={audioRef} src={audioDataUri} className="w-full mt-4" controls autoPlay />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
