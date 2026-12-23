'use client';

import * as React from 'react';
import { Bell, BellRing } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/contexts/auth-context';
import { auth } from '@/lib/firebase';
import { useToast } from '@/hooks/use-toast';
import { VAPID_PUBLIC_KEY } from '@/lib/vapid-public';

// Tombol "Aktifkan Notifikasi" Web Push untuk admin/kasir. Sekali
// aktif, klik berikutnya mengirim notifikasi uji ke perangkat sendiri.
// iPhone: Web Push hanya jalan bila aplikasi sudah ditambah ke Layar
// Utama (Share -> Add to Home Screen) lalu dibuka dari ikon itu.

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

type PushState = 'loading' | 'unsupported' | 'idle' | 'denied' | 'subscribed';

export function PushNotificationButton() {
  const { currentUser, activeStore } = useAuth();
  const { toast } = useToast();
  const [state, setState] = React.useState<PushState>('loading');
  const [busy, setBusy] = React.useState(false);
  const [isIosBrowser, setIsIosBrowser] = React.useState(false);

  React.useEffect(() => {
    const ua = window.navigator.userAgent;
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as any).standalone === true;
    setIsIosBrowser(/iPhone|iPad|iPod/.test(ua) && !standalone);
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      setState('unsupported');
      return;
    }
    if (Notification.permission === 'denied') {
      setState('denied');
      return;
    }
    navigator.serviceWorker.ready
      .then((registration) => registration.pushManager.getSubscription())
      .then((subscription) => setState(subscription ? 'subscribed' : 'idle'))
      .catch(() => setState('idle'));
  }, []);

  if (!currentUser || !['admin', 'cashier', 'superadmin'].includes(currentUser.role)) {
    return null;
  }
  if (state === 'loading') return null;

  const authHeaders = async () => {
    const idToken = await auth.currentUser?.getIdToken(true);
    return {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    };
  };

  const enable = async () => {
    setBusy(true);
    try {
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') {
        setState(permission === 'denied' ? 'denied' : 'idle');
        toast({
          title: 'Izin notifikasi belum diberikan',
          description: 'Izinkan notifikasi di pengaturan browser agar pesanan masuk langsung terasa.',
        });
        return;
      }
      const registration =
        (await navigator.serviceWorker.getRegistration()) ||
        (await navigator.serviceWorker.register('/worker.js'));
      await navigator.serviceWorker.ready;
      const subscription =
        (await registration.pushManager.getSubscription()) ||
        (await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY) as BufferSource,
        }));
      const res = await fetch('/api/push/subscribe', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({
          subscription: subscription.toJSON(),
          storeId: activeStore?.id || undefined,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Server menolak pendaftaran notifikasi.');
      }
      setState('subscribed');
      toast({
        title: 'Notifikasi aktif',
        description: 'Pesanan katalog masuk dan top-up lunas akan muncul di perangkat ini.',
      });
    } catch (error) {
      toast({
        title: 'Gagal mengaktifkan notifikasi',
        description: (error as Error).message,
      });
    } finally {
      setBusy(false);
    }
  };

  const sendTest = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/push/test', {
        method: 'POST',
        headers: await authHeaders(),
        body: JSON.stringify({}),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) throw new Error(data?.error || 'Notifikasi uji gagal dikirim.');
      toast({ title: 'Notifikasi uji terkirim', description: 'Cek banner notifikasi perangkat ini.' });
    } catch (error) {
      toast({ title: 'Notifikasi uji gagal', description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        type="button"
        size="sm"
        variant={state === 'subscribed' ? 'secondary' : 'outline'}
        disabled={busy || state === 'unsupported' || state === 'denied'}
        onClick={state === 'subscribed' ? sendTest : enable}
        title={
          state === 'subscribed'
            ? 'Notifikasi aktif di perangkat ini. Klik untuk kirim notifikasi uji.'
            : 'Aktifkan notifikasi pesanan katalog dan top-up lunas di perangkat ini. Di iPhone, tambahkan aplikasi ke Layar Utama dulu (Share, lalu Add to Home Screen).'
        }
      >
        {state === 'subscribed' ? <BellRing className="h-4 w-4" /> : <Bell className="h-4 w-4" />}
        <span className="hidden sm:inline">
          {state === 'subscribed'
            ? 'Notifikasi Aktif'
            : state === 'denied'
              ? 'Notifikasi Diblokir'
              : state === 'unsupported'
                ? 'Notifikasi Tidak Didukung'
                : 'Aktifkan Notifikasi'}
        </span>
        <span className="sm:hidden">{state === 'subscribed' ? 'Aktif' : 'Notifikasi'}</span>
      </Button>
      {isIosBrowser && state !== 'subscribed' && (
        <p className="max-w-[220px] text-right text-[11px] leading-tight text-muted-foreground">
          iPhone: tambahkan ke Layar Utama dulu (Share → Add to Home Screen), lalu buka dari ikonnya.
        </p>
      )}
    </div>
  );
}
