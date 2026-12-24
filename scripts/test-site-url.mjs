// Uji sumber tunggal base URL retail: pemetaan domain lama ke
// subdomain resmi, default produksi, dev localhost, dan kanonisasi
// origin request. Jalankan: npm run test:site-url
import assert from 'node:assert/strict';
import {
  DEFAULT_SITE_URL,
  normalizeSiteUrl,
  publicBaseUrl,
  siteUrl,
} from '../src/lib/site-url.ts';

assert.equal(DEFAULT_SITE_URL, 'https://retail.era5758.biz.id');

// Domain lama dipetakan ke subdomain baru (termasuk path).
assert.equal(normalizeSiteUrl('https://chikapos.vercel.app'), DEFAULT_SITE_URL);
assert.equal(normalizeSiteUrl('https://chikapos.vercel.app/'), DEFAULT_SITE_URL);
assert.equal(
  normalizeSiteUrl('https://kasir-pos-chika.web.app/katalog/toko'),
  `${DEFAULT_SITE_URL}/katalog/toko`,
);
assert.equal(normalizeSiteUrl(''), '');
assert.equal(normalizeSiteUrl(undefined), '');
assert.equal(normalizeSiteUrl('https://retail.example/'), 'https://retail.example');

// siteUrl: env menang (lama dipetakan), produksi default subdomain,
// dev localhost.
assert.equal(siteUrl({ NEXT_PUBLIC_BASE_URL: 'https://chikapos.vercel.app' }), DEFAULT_SITE_URL);
assert.equal(siteUrl({ NODE_ENV: 'production' }), DEFAULT_SITE_URL);
assert.equal(siteUrl({}), 'http://localhost:9002');

// publicBaseUrl: origin produksi lama/baru dikanonikkan, localhost
// dipertahankan.
assert.equal(publicBaseUrl('https://chikapos.vercel.app', { NODE_ENV: 'production' }), DEFAULT_SITE_URL);
assert.equal(publicBaseUrl(DEFAULT_SITE_URL, { NODE_ENV: 'production' }), DEFAULT_SITE_URL);
assert.equal(publicBaseUrl('http://localhost:9002', {}), 'http://localhost:9002');
assert.equal(publicBaseUrl('', { NODE_ENV: 'production' }), DEFAULT_SITE_URL);

console.log('Semua uji site-url retail lolos.');
