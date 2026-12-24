// Spesifikasi ukuran/kualitas unggahan gambar retail (murni, tanpa
// dependensi browser/Firebase supaya bisa diuji di Node).
//
// Foto produk & QRIS toko dibatasi maks 800px sisi terpanjang: cukup
// tajam untuk katalog/POS, dan karena next.config memakai
// images.unoptimized (tanpa Vercel Image Optimization), file inilah
// yang langsung diunduh pelanggan dari R2 — jadi harus kecil sejak
// diunggah. QRIS memakai kualitas WebP 0,95 supaya modul QR tetap
// tajam dan bisa dipindai. Bukti top-up boleh 1200px agar teks
// struk tetap terbaca superadmin.

export type UploadKind = 'products' | 'qris-images' | 'top-up-proofs';

export const IMAGE_UPLOAD_SPECS: Record<
  UploadKind,
  { maxSide: number; quality: number }
> = {
  products: { maxSide: 800, quality: 0.82 },
  'qris-images': { maxSide: 800, quality: 0.95 },
  'top-up-proofs': { maxSide: 1200, quality: 0.82 },
};

/** Dimensi sesudah dibatasi sisi terpanjangnya (tidak pernah membesarkan). */
export function scaledDimensions(
  width: number,
  height: number,
  maxSide: number,
): { width: number; height: number; scale: number } {
  const longest = Math.max(width, height);
  const scale = longest > 0 ? Math.min(1, maxSide / longest) : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
    scale,
  };
}

/**
 * Apakah file harus dikonversi ke WebP walau dimensinya sudah di bawah
 * batas: PNG foto produk/QRIS selalu jadi WebP (PNG foto jauh lebih
 * besar), dan QRIS non-WebP selalu di-encode ulang kualitas 0,95.
 * Bukti top-up tidak dipaksa (PDF/PNG struk diteruskan apa adanya
 * bila sudah kecil).
 */
export function mustConvertToWebp(kind: UploadKind, contentType: string): boolean {
  if (contentType === 'image/webp') return false;
  if (kind === 'qris-images') return true;
  if (kind === 'products' && contentType === 'image/png') return true;
  return false;
}

export function extensionForContentType(contentType: string): string {
  switch (contentType) {
    case 'image/webp':
      return 'webp';
    case 'image/jpeg':
      return 'jpg';
    case 'image/png':
      return 'png';
    case 'application/pdf':
      return 'pdf';
    default:
      return 'bin';
  }
}
