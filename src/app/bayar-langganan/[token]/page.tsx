// Halaman bayar langganan Chika POS publik bertanda tangan: QRIS
// berbingkai kop "Chika POS" siap scan/unduh, total persis termasuk
// kode unik, berlaku 1x24 jam sejak checkout dibuat.

import { qrisExpiresLabel, subscriptionOrderCode } from '@/lib/subscription-checkout';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  loadSubscriptionPayPage,
  orderDetailLabel,
} from '@/lib/server/subscription-checkout';
import { PayPoller } from './pay-poller';

export const dynamic = 'force-dynamic';

const idr = (n: number) => `Rp${Math.round(n).toLocaleString('id-ID')}`;

export default async function BayarLanggananPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const shell = (children: React.ReactNode) => (
    <main style={{ maxWidth: 480, margin: '0 auto', padding: 16 }}>
      <div
        style={{
          textAlign: 'center',
          border: '1px solid rgba(128,128,128,0.35)',
          borderRadius: 20,
          padding: 24,
        }}
      >
        {children}
      </div>
      <p style={{ textAlign: 'center', opacity: 0.7, fontSize: 13 }}>
        Chika POS — System SaaS by MiraHub
      </p>
    </main>
  );

  let data = null;
  try {
    const { db } = getFirebaseAdmin();
    data = await loadSubscriptionPayPage(db, token);
  } catch {
    return shell(<p>Halaman bayar belum siap. Hubungi dukungan Chika POS.</p>);
  }
  if (!data) {
    return shell(
      <>
        <h1>Tautan bayar tidak valid</h1>
        <p>Buat checkout baru dari dashboard Chika POS → Pengaturan Katalog → Paket Langganan.</p>
      </>,
    );
  }

  const { order, state } = data;
  const detailLabel = orderDetailLabel(order);
  return shell(
    <>
      {state === 'menunggu' && <PayPoller token={token} />}
      <p style={{ margin: 0, opacity: 0.7, fontSize: 13 }}>
        Chika POS{order.storeName ? ` · ${order.storeName}` : ''}
      </p>
      <h1 style={{ margin: '6px 0', fontSize: 24 }}>{detailLabel}</h1>
      <p style={{ margin: '4px 0', opacity: 0.8 }}>
        Order {subscriptionOrderCode(order.id)} · harga paket {idr(order.amount)}
      </p>
      {state === 'lunas' && (
        <>
          <p style={{ fontSize: 44, margin: '12px 0 0' }}>✅</p>
          <h2>Sudah lunas</h2>
          <p>
            Terima kasih, pembayaranmu sudah tercatat dan paket aktif otomatis
            {order.newExpiry
              ? ` sampai ${new Date(order.newExpiry).toLocaleDateString('id-ID', {
                  day: 'numeric',
                  month: 'long',
                  year: 'numeric',
                  timeZone: 'Asia/Jakarta',
                })}`
              : ''}
            . Kuitansi PDF ada di dashboard → Paket Langganan → Riwayat order.
          </p>
        </>
      )}
      {state === 'kedaluwarsa' && (
        <>
          <p style={{ fontSize: 44, margin: '12px 0 0' }}>⏰</p>
          <h2>QRIS sudah kedaluwarsa</h2>
          <p>
            QRIS + tautan bayar ini berlaku 1x24 jam sejak dibuat dan sudah berakhir{' '}
            {qrisExpiresLabel(order.expiresAtMs)}. Jangan transfer ke QR lama — buat
            checkout baru di dashboard.
          </p>
        </>
      )}
      {state === 'gagal' && (
        <>
          <h2>Checkout gagal</h2>
          <p>Order ini gagal dibuat. Buat checkout baru di dashboard atau hubungi dukungan Chika POS.</p>
        </>
      )}
      {state === 'menunggu' && (
        <>
          <p style={{ margin: '10px 0 2px' }}>
            Total bayar persis
            <br />
            <strong style={{ fontSize: 32 }}>{idr(order.amountPayable)}</strong>
          </p>
          <p style={{ margin: 0, opacity: 0.8, fontSize: 13 }}>
            termasuk kode unik {order.uniqueCode} agar pembayaranmu tercatat otomatis ·
            merchant Chika POS
          </p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={`/api/bayar-langganan/${token}/qr`}
            alt={`QRIS ${detailLabel} total ${idr(order.amountPayable)}`}
            width={360}
            height={536}
            style={{
              width: 'min(360px, 88vw)',
              height: 'auto',
              margin: '14px auto',
              display: 'block',
              borderRadius: 18,
            }}
          />
          <p style={{ opacity: 0.85, fontSize: 13 }}>
            QRIS + tautan bayar ini berlaku <strong>1x24 jam</strong> sejak dibuat, s.d.{' '}
            {qrisExpiresLabel(order.expiresAtMs)}.
          </p>
          <p>
            <a href={`/api/bayar-langganan/${token}/qr?unduh=1`}>⬇️ Unduh / simpan QR berbingkai</a>
          </p>
          <div style={{ textAlign: 'left', fontSize: 13, opacity: 0.9 }}>
            <p>
              <strong>Cara bayar:</strong>
            </p>
            <ol style={{ paddingLeft: 18, margin: 0 }}>
              <li>Dari HP lain: scan gambar QR di atas dengan aplikasi pembayaran apa pun.</li>
              <li>
                Dari HP yang sama: unduh/simpan gambar QR, buka aplikasi pembayaran, pilih
                bayar QRIS lalu unggah dari galeri.
              </li>
              <li>
                Pastikan totalnya tepat {idr(order.amountPayable)} sebelum konfirmasi. Paket
                aktif otomatis sesudah lunas.
              </li>
            </ol>
          </div>
        </>
      )}
    </>,
  );
}
