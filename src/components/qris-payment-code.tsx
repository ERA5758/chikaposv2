'use client';

import * as React from 'react';
import Image from 'next/image';
import { QRCodeSVG } from 'qrcode.react';
import { makeDynamicQris, parseQrisInfo } from '@/lib/qris';

// Menampilkan QRIS dengan nominal pas (dinamis) bila toko sudah
// menyimpan payload QRIS statisnya. Bila belum, jatuh kembali ke
// gambar QRIS statis dan pelanggan mengetik nominal sendiri.
export function QrisPaymentCode({
  qrisPayload,
  qrisImageUrl,
  amount,
  storeName,
  reference,
  size = 256,
  displayMerchantName,
}: {
  qrisPayload?: string | null;
  qrisImageUrl?: string | null;
  amount: number;
  storeName: string;
  reference?: string;
  size?: number;
  /** Nama tampil pengganti merchant payload (QRIS platform: nama produk). */
  displayMerchantName?: string;
}) {
  const roundedAmount = Math.round(amount);
  const dynamicPayload = React.useMemo(
    () => (qrisPayload ? makeDynamicQris(qrisPayload, roundedAmount, reference) : null),
    [qrisPayload, roundedAmount, reference],
  );
  const merchantName = React.useMemo(
    () => displayMerchantName || (qrisPayload ? parseQrisInfo(qrisPayload)?.merchantName : null),
    [qrisPayload, displayMerchantName],
  );

  if (dynamicPayload) {
    return (
      <div className="flex flex-col items-center gap-2">
        <div className="rounded-lg bg-white p-3">
          <QRCodeSVG value={dynamicPayload} size={size} />
        </div>
        <p className="text-center text-sm">
          Scan dengan aplikasi pembayaran apa pun.
          <br />
          Nominal <span className="font-bold">Rp {roundedAmount.toLocaleString('id-ID')}</span> sudah
          terisi otomatis{merchantName ? <> untuk <span className="font-semibold">{merchantName}</span></> : null}.
        </p>
      </div>
    );
  }

  if (qrisImageUrl) {
    return (
      <div className="flex flex-col items-center gap-2">
        <Image
          src={qrisImageUrl}
          alt={`QRIS untuk ${storeName}`}
          width={size}
          height={size}
          className="rounded-lg"
          unoptimized
        />
        <p className="text-center text-sm">
          Masukkan nominal <span className="font-bold">Rp {roundedAmount.toLocaleString('id-ID')}</span> secara manual di aplikasi pembayaran.
        </p>
      </div>
    );
  }

  return (
    <p className="text-center text-sm text-muted-foreground">
      QRIS belum diatur untuk toko ini. Atur di Pengaturan Katalog.
    </p>
  );
}
