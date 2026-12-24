// Uji klien payment hub platform: env flag, callback URL, dan
// verifikasi tanda tangan webhook. Jalankan: npm run test:payment-hub
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  hubCallbackUrl,
  paymentHubConfig,
  verifyPaymentHubWebhook,
} from '../src/lib/server/payment-hub.ts';

// Env kosong = hub nonaktif, jalur legacy berjalan seperti biasa.
assert.equal(paymentHubConfig({}), null);
assert.equal(paymentHubConfig({ PAYMENT_HUB_URL: 'https://hub.example' }), null);
assert.equal(paymentHubConfig({ PAYMENT_HUB_API_KEY: 'mp_live_x' }), null);

// Env lengkap = hub aktif, URL dinormalisasi tanpa garis miring akhir.
const config = paymentHubConfig({
  PAYMENT_HUB_URL: 'https://hub.example/',
  PAYMENT_HUB_API_KEY: 'mp_live_x',
  PAYMENT_HUB_WEBHOOK_SECRET: 'secret-webhook',
});
assert.equal(config.url, 'https://hub.example');
assert.equal(config.webhookSecret, 'secret-webhook');

// Callback webhook dari NEXT_PUBLIC_BASE_URL.
assert.equal(
  hubCallbackUrl({ NEXT_PUBLIC_BASE_URL: 'https://retail.example/' }),
  'https://retail.example/api/payment-hub/webhook',
);
assert.equal(hubCallbackUrl({}), undefined);
// Env lama vercel.app/web.app dipetakan ke subdomain resmi;
// produksi tanpa env callback ke subdomain resmi.
assert.equal(
  hubCallbackUrl({ NEXT_PUBLIC_BASE_URL: 'https://chikapos.vercel.app' }),
  'https://retail.era5758.biz.id/api/payment-hub/webhook',
);
assert.equal(
  hubCallbackUrl({ NEXT_PUBLIC_BASE_URL: 'https://kasir-pos-chika.web.app/' }),
  'https://retail.era5758.biz.id/api/payment-hub/webhook',
);
assert.equal(
  hubCallbackUrl({ NODE_ENV: 'production' }),
  'https://retail.era5758.biz.id/api/payment-hub/webhook',
);

// Tanda tangan webhook HMAC atas body mentah.
const body = JSON.stringify({ event: 'payment.paid', invoice_id: 'inv_1', amount_payable: 53123 });
const signature = `sha256=${createHmac('sha256', 'secret-webhook').update(body).digest('hex')}`;
assert.equal(verifyPaymentHubWebhook(body, signature, 'secret-webhook'), true);
assert.equal(verifyPaymentHubWebhook(body + ' ', signature, 'secret-webhook'), false);
assert.equal(verifyPaymentHubWebhook(body, signature, 'secret-lain'), false);
assert.equal(verifyPaymentHubWebhook(body, '', 'secret-webhook'), false);
assert.equal(verifyPaymentHubWebhook(body, signature, ''), false);

console.log('Semua uji klien payment hub platform lolos.');
