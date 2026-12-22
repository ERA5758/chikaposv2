import { getAuth } from 'firebase/auth';

// Upload gambar ke Cloudflare R2 lewat server (tanpa CORS bucket), pola
// sama dengan Chika POS F&B. Gambar dikompres dulu di perangkat
// (maks 1200px, WebP) supaya hemat kuota gratis R2 dan katalog cepat
// dibuka pelanggan. Bukti top-up PDF diteruskan apa adanya (privat).
// Bila R2 belum dikonfigurasi di server, melempar R2_NOT_CONFIGURED dan
// pemanggil jatuh kembali ke Firebase Storage seperti sebelumnya.
// Galat lain (auth, keanggotaan toko, ukuran, R2 menolak) TIDAK jatuh
// kembali — diteruskan ke pemanggil supaya tidak diam-diam pindah jalur.

export const R2_NOT_CONFIGURED = 'R2_NOT_CONFIGURED';

export type UploadKind = 'products' | 'qris-images' | 'top-up-proofs';

export function isR2NotConfigured(error: unknown): boolean {
  return error instanceof Error && error.message === R2_NOT_CONFIGURED;
}

async function compressImage(file: File): Promise<{ blob: Blob; contentType: string }> {
  if (!file.type.startsWith('image/') || file.type === 'image/gif') {
    return { blob: file, contentType: file.type };
  }
  try {
    const bitmap = await createImageBitmap(file);
    const maxSide = 1200;
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 300 * 1024) {
      return { blob: file, contentType: file.type };
    }
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return { blob: file, contentType: file.type };
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', 0.82),
    );
    if (!blob) return { blob: file, contentType: file.type };
    return { blob, contentType: 'image/webp' };
  } catch {
    return { blob: file, contentType: file.type };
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
  const { blob, contentType } = await compressImage(file);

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
