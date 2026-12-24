import { getAuth } from 'firebase/auth';
import {
  IMAGE_UPLOAD_SPECS,
  extensionForContentType,
  mustConvertToWebp,
  scaledDimensions,
  type UploadKind,
} from './image-upload-spec';

// Upload gambar ke Cloudflare R2 lewat server (tanpa CORS bucket), pola
// sama dengan Chika POS F&B. Gambar dikompres dulu di perangkat supaya
// hemat kuota gratis R2 dan katalog cepat dibuka pelanggan:
//   - foto produk & QRIS toko: maks 800px, WebP (QRIS kualitas 0,95
//     agar tetap bisa dipindai; PNG produk dikonversi ke WebP)
//   - bukti top-up: maks 1200px; PDF diteruskan apa adanya (privat)
// Batas ini penting karena next.config memakai images.unoptimized
// (tanpa Vercel Image Optimization) — file unggahan inilah yang
// langsung diunduh pelanggan dari R2.
// Bila R2 belum dikonfigurasi di server, melempar R2_NOT_CONFIGURED dan
// pemanggil jatuh kembali ke Firebase Storage; jalur cadangan itu
// WAJIB memakai prepareImageForUpload yang sama supaya tidak ada
// unggahan file asli tanpa batas.
// Galat lain (auth, keanggotaan toko, ukuran, R2 menolak) TIDAK jatuh
// kembali — diteruskan ke pemanggil supaya tidak diam-diam pindah jalur.

export const R2_NOT_CONFIGURED = 'R2_NOT_CONFIGURED';

export type { UploadKind };

export function isR2NotConfigured(error: unknown): boolean {
  return error instanceof Error && error.message === R2_NOT_CONFIGURED;
}

export type PreparedImage = {
  blob: Blob;
  contentType: string;
  extension: string;
};

/**
 * Kecilkan/konversi gambar sesuai spesifikasi jenis unggahannya.
 * File non-gambar (PDF bukti) dan GIF diteruskan apa adanya.
 * Bila canvas gagal, file asli diteruskan (server tetap membatasi
 * 5 MB) — lebih baik unggahan berhasil daripada gagal total.
 */
export async function prepareImageForUpload(
  file: File,
  kind: UploadKind,
): Promise<PreparedImage> {
  const original: PreparedImage = {
    blob: file,
    contentType: file.type,
    extension: extensionForContentType(file.type),
  };
  if (!file.type.startsWith('image/') || file.type === 'image/gif') {
    return original;
  }
  const spec = IMAGE_UPLOAD_SPECS[kind];
  const convert = mustConvertToWebp(kind, file.type);
  try {
    const bitmap = await createImageBitmap(file);
    const { width, height, scale } = scaledDimensions(
      bitmap.width,
      bitmap.height,
      spec.maxSide,
    );
    // Sudah di bawah batas, kecil, dan tidak wajib konversi: pakai asli.
    if (scale === 1 && !convert && file.size < 300 * 1024) {
      bitmap.close();
      return original;
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return original;
    }
    // QRIS di atas latar putih: PNG transparan yang jadi WebP tidak
    // boleh berubah jadi modul hitam di atas hitam.
    if (kind === 'qris-images') {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', spec.quality),
    );
    if (!blob) return original;
    // Tanpa pengecilan dan tanpa kewajiban konversi, jangan simpan
    // hasil encode ulang yang justru lebih besar dari aslinya.
    if (scale === 1 && !convert && blob.size >= file.size) {
      return original;
    }
    return { blob, contentType: 'image/webp', extension: 'webp' };
  } catch {
    return original;
  }
}

/**
 * Unggah ke folder toko `storeId` (server memeriksa keanggotaan toko,
 * jadi tidak bisa menulis ke folder toko lain). Mengembalikan URL publik
 * untuk kind publik, atau `r2://<key>` untuk bukti top-up privat.
 */
export async function uploadImageToR2(
  file: File,
  kind: UploadKind,
  storeId: string,
): Promise<string> {
  const user = getAuth().currentUser;
  if (!user) throw new Error('Belum login');
  const idToken = await user.getIdToken();
  const { blob, contentType } = await prepareImageForUpload(file, kind);

  const res = await fetch('/api/upload', {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      'x-upload-kind': kind,
      'x-upload-store-id': storeId,
      Authorization: `Bearer ${idToken}`,
    },
    body: blob,
  });
  if (res.status === 501) throw new Error(R2_NOT_CONFIGURED);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Upload gambar gagal');

  return data.publicUrl || `r2://${data.key}`;
}
