#!/usr/bin/env node
// Uji skema kunci R2 retail + signProofUrl:
//   node --experimental-strip-types scripts/test-r2-upload.mjs
// Nilai env di sini dummy untuk uji tanda tangan lokal, bukan rahasia.
import assert from 'node:assert';
import {
  buildRetailUploadKey,
  parseRetailProofKey,
  retailProofStoreId,
  signProofUrl,
  isValidStoreId,
} from '../src/lib/server/r2.ts';

// Skema kunci: semua berawalan retail/, bukti di retail/topups/.
assert.equal(
  buildRetailUploadKey('products', 'tokoA', 'webp', 1700000000000, 'uuid-1'),
  'retail/stores/tokoA/products/1700000000000-uuid-1.webp',
);
assert.equal(
  buildRetailUploadKey('qris-images', 'tokoA', 'webp', 1700000000000, 'uuid-2'),
  'retail/stores/tokoA/qris-images/1700000000000-uuid-2.webp',
);
assert.equal(
  buildRetailUploadKey('top-up-proofs', 'tokoA', 'pdf', 1700000000000, 'uuid-3'),
  'retail/topups/tokoA/1700000000000-uuid-3.pdf',
);

// storeId tidak boleh menyusupkan path.
assert.equal(isValidStoreId('tokoA-1_2'), true);
assert.equal(isValidStoreId('../tokoB'), false);
assert.equal(isValidStoreId('toko/A'), false);
assert.equal(isValidStoreId(''), false);

// Referensi bukti sah.
const proofRef = 'r2://retail/topups/tokoA/1700000000000-uuid-3.webp';
assert.equal(parseRetailProofKey(proofRef), 'retail/topups/tokoA/1700000000000-uuid-3.webp');
assert.equal(retailProofStoreId(proofRef), 'tokoA');

// Ditolak: kunci F&B (bucket bersama), folder publik, traversal,
// ekstensi sembarang, URL Firebase lama.
assert.equal(parseRetailProofKey('r2://top-up-proofs/tokoA/x.webp'), null);
assert.equal(parseRetailProofKey('r2://retail/stores/tokoA/products/x.webp'), null);
assert.equal(parseRetailProofKey('r2://retail/topups/tokoA/../tokoB/x.webp'), null);
assert.equal(parseRetailProofKey('r2://retail/topups/tokoA/x.exe'), null);
assert.equal(parseRetailProofKey('https://firebasestorage.googleapis.com/v0/b/x/o/y'), null);
assert.equal(retailProofStoreId('r2://retail/topups/tokoB/x.webp'), 'tokoB');

// Tanpa env R2_*: signProofUrl null (klien/superadmin tahu belum siap).
delete process.env.R2_ACCOUNT_ID;
delete process.env.R2_ACCESS_KEY_ID;
delete process.env.R2_SECRET_ACCESS_KEY;
delete process.env.R2_BUCKET;
delete process.env.R2_PUBLIC_BASE_URL;
assert.equal(signProofUrl(proofRef), null);

// Dengan env dummy: URL bertanda tangan GET 10 menit ke kunci yang benar.
process.env.R2_ACCOUNT_ID = 'dummyaccount';
process.env.R2_ACCESS_KEY_ID = 'dummy-access-key';
process.env.R2_SECRET_ACCESS_KEY = 'dummy-secret';
process.env.R2_BUCKET = 'dummy-bucket';
process.env.R2_PUBLIC_BASE_URL = 'https://pub-dummy.r2.dev';
const url = signProofUrl(proofRef);
assert.ok(url, 'signProofUrl menghasilkan URL');
const parsed = new URL(url);
assert.equal(parsed.hostname, 'dummyaccount.r2.cloudflarestorage.com');
assert.equal(parsed.pathname, '/dummy-bucket/retail/topups/tokoA/1700000000000-uuid-3.webp');
assert.equal(parsed.searchParams.get('X-Amz-Expires'), '600');
assert.ok(parsed.searchParams.get('X-Amz-Signature'), 'ada tanda tangan SigV4');
// Kunci tidak sah tetap null walau env lengkap.
assert.equal(signProofUrl('r2://top-up-proofs/tokoA/x.webp'), null);

console.log('test-r2-upload: semua lolos');
