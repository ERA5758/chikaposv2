'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';

// Polling status pembayaran halaman bayar publik: begitu lunas atau
// kedaluwarsa, halaman dimuat ulang agar QR berhenti ditampilkan.
export function PayPoller({ token }: { token: string }) {
  const router = useRouter();
  React.useEffect(() => {
    let cancelled = false;
    const check = async () => {
      try {
        const res = await fetch(`/api/bayar-langganan/${token}/status`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!cancelled && data.state && data.state !== 'menunggu') router.refresh();
      } catch {
        /* cek berikutnya 5 detik lagi */
      }
    };
    const timer = setInterval(check, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [token, router]);
  return null;
}
