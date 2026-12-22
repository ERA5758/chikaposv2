#!/usr/bin/env node
// Uji pemilihan base URL gateway WhatsApp:
//   node --experimental-strip-types scripts/test-whatsapp-gateway.mjs
import assert from 'node:assert';
import {
  WHATSAPP_GATEWAY_DEFAULT,
  resolveWhatsappGatewayBaseUrl,
} from '../src/lib/server/whatsapp-gateway.ts';

// Env kosong / tidak terisi -> default MiraWA internal.
assert.equal(resolveWhatsappGatewayBaseUrl(undefined), WHATSAPP_GATEWAY_DEFAULT);
assert.equal(resolveWhatsappGatewayBaseUrl(''), WHATSAPP_GATEWAY_DEFAULT);
assert.equal(resolveWhatsappGatewayBaseUrl('   '), WHATSAPP_GATEWAY_DEFAULT);
assert.equal(WHATSAPP_GATEWAY_DEFAULT, 'https://mirawa.up.railway.app');

// Env terisi -> override dipakai apa adanya.
assert.equal(
  resolveWhatsappGatewayBaseUrl('https://gateway.contoh.id'),
  'https://gateway.contoh.id',
);

// Trailing slash dinormalisasi (endpoint /api/send tidak dobel slash).
assert.equal(
  resolveWhatsappGatewayBaseUrl('https://mirawa.up.railway.app/'),
  'https://mirawa.up.railway.app',
);
assert.equal(
  resolveWhatsappGatewayBaseUrl('https://mirawa.up.railway.app///'),
  'https://mirawa.up.railway.app',
);

// Path prefix dipertahankan, slash akhir dibuang.
assert.equal(
  resolveWhatsappGatewayBaseUrl('https://contoh.id/gateway/'),
  'https://contoh.id/gateway',
);

// http ditolak: device_id tidak boleh terkirim teks polos.
assert.throws(() => resolveWhatsappGatewayBaseUrl('http://mirawa.up.railway.app'), /https/);

// Bukan URL -> gagal jelas, tidak mengirim.
assert.throws(() => resolveWhatsappGatewayBaseUrl('bukan-url'), /tidak valid/);

console.log('test-whatsapp-gateway: semua lolos');
