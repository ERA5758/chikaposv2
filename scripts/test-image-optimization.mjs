#!/usr/bin/env node
// Uji pembatasan unggahan gambar + images.unoptimized global:
//   node --experimental-strip-types scripts/test-image-optimization.mjs
// Menjaga kuota Vercel Image Optimization: gambar disajikan langsung
// dari R2, jadi ukurannya harus dibatasi sejak diunggah.
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  IMAGE_UPLOAD_SPECS,
  extensionForContentType,
  mustConvertToWebp,
  scaledDimensions,
} from '../src/lib/image-upload-spec.ts';

// Spesifikasi per jenis unggahan.
assert.deepEqual(IMAGE_UPLOAD_SPECS.products, { maxSide: 800, quality: 0.82 });
assert.deepEqual(IMAGE_UPLOAD_SPECS['qris-images'], { maxSide: 800, quality: 0.95 });
assert.deepEqual(IMAGE_UPLOAD_SPECS['top-up-proofs'], { maxSide: 1200, quality: 0.82 });

// Pengecilan sisi terpanjang, rasio dipertahankan, tidak membesarkan.
assert.deepEqual(scaledDimensions(4000, 3000, 800), { width: 800, height: 600, scale: 0.2 });
assert.deepEqual(scaledDimensions(600, 2400, 800), { width: 200, height: 800, scale: 1 / 3 });
assert.deepEqual(scaledDimensions(500, 400, 800), { width: 500, height: 400, scale: 1 });
assert.equal(scaledDimensions(3000, 1000, 1200).width, 1200);

// PNG produk & QRIS non-WebP wajib jadi WebP; bukti tidak dipaksa.
assert.equal(mustConvertToWebp('products', 'image/png'), true);
assert.equal(mustConvertToWebp('products', 'image/jpeg'), false);
assert.equal(mustConvertToWebp('products', 'image/webp'), false);
assert.equal(mustConvertToWebp('qris-images', 'image/png'), true);
assert.equal(mustConvertToWebp('qris-images', 'image/jpeg'), true);
assert.equal(mustConvertToWebp('qris-images', 'image/webp'), false);
assert.equal(mustConvertToWebp('top-up-proofs', 'image/png'), false);

assert.equal(extensionForContentType('image/webp'), 'webp');
assert.equal(extensionForContentType('image/jpeg'), 'jpg');
assert.equal(extensionForContentType('application/pdf'), 'pdf');

// Optimizer Vercel mati global di next.config.
const nextConfig = readFileSync(new URL('../next.config.ts', import.meta.url), 'utf8');
assert.match(nextConfig, /images:\s*\{[^}]*unoptimized:\s*true/s);

// Jalur unggah memakai spesifikasi (bukan batas 1200px lama untuk semua).
const uploadImage = readFileSync(new URL('../src/lib/upload-image.ts', import.meta.url), 'utf8');
assert.match(uploadImage, /IMAGE_UPLOAD_SPECS\[kind\]/);
assert.doesNotMatch(uploadImage, /maxSide = 1200/);

// Pratinjau QRIS di pengaturan katalog tidak lewat optimizer.
const catalogSettings = readFileSync(
  new URL('../src/app/dashboard/views/catalog-settings.tsx', import.meta.url),
  'utf8',
);
assert.match(catalogSettings, /alt="Pratinjau QRIS"[^>]*unoptimized/);
// Fallback Firebase Storage memakai hasil kompres, bukan file asli.
assert.match(catalogSettings, /prepareImageForUpload\(qrisImageFile, 'qris-images'\)/);
for (const form of ['add-product-form.tsx', 'edit-product-form.tsx']) {
  const src = readFileSync(
    new URL(`../src/components/dashboard/${form}`, import.meta.url),
    'utf8',
  );
  assert.match(src, /prepareImageForUpload\(imageFile, 'products'\)/, form);
  assert.doesNotMatch(src, /uploadBytes\(imageRef, imageFile\)/, form);
}

console.log('test-image-optimization: semua lolos');
