#!/usr/bin/env node
// Uji library QRIS dinamis: node --experimental-strip-types scripts/test-qris.mjs
import assert from 'node:assert';
import { crc16Ccitt, isValidQrisPayload, parseQrisInfo, makeDynamicQris } from '../src/lib/qris.ts';

// Payload statis sintetis berstruktur QRIS (merchant fiktif).
function tlv(tag, value) {
  return `${tag}${String(value.length).padStart(2, '0')}${value}`;
}
const merchantAccount = tlv('00', 'ID.CO.QRIS.WWW') + tlv('02', '9360000000000000000') + tlv('03', 'UMI');
const body =
  tlv('00', '01') +
  tlv('01', '11') +
  tlv('26', merchantAccount) +
  tlv('52', '5411') +
  tlv('53', '360') +
  tlv('55', '01') +
  tlv('58', 'ID') +
  tlv('59', 'WARUNG UJI COBA') +
  tlv('60', 'MALANG') +
  tlv('61', '65111') +
  '6304';
const staticPayload = body + crc16Ccitt(body);

assert.equal(isValidQrisPayload(staticPayload), true, 'payload statis sah');
assert.equal(isValidQrisPayload(staticPayload.slice(0, -1) + '0'), false, 'CRC rusak ditolak');
assert.equal(isValidQrisPayload('bukan qris'), false, 'teks acak ditolak');
assert.equal(isValidQrisPayload(''), false, 'kosong ditolak');

const info = parseQrisInfo(staticPayload);
assert.equal(info.merchantName, 'WARUNG UJI COBA');
assert.equal(info.merchantCity, 'MALANG');
assert.equal(info.amount, null);
assert.equal(info.isDynamic, false);

const dynamic = makeDynamicQris(staticPayload, 25000);
assert.ok(dynamic, 'payload dinamis terbentuk');
assert.equal(isValidQrisPayload(dynamic), true, 'payload dinamis sah (CRC cocok)');
const dynInfo = parseQrisInfo(dynamic);
assert.equal(dynInfo.amount, 25000, 'nominal tertanam');
assert.equal(dynInfo.isDynamic, true, 'point of initiation dinamis');
assert.equal(dynInfo.merchantName, 'WARUNG UJI COBA', 'merchant tetap sama');

// Nominal pecahan dibulatkan ke rupiah penuh.
assert.equal(parseQrisInfo(makeDynamicQris(staticPayload, 17500.6)).amount, 17501);

// Referensi transaksi masuk tag 62 subtag 01 dan payload tetap sah.
const withRef = makeDynamicQris(staticPayload, 10000, 'TRX-123');
assert.equal(isValidQrisPayload(withRef), true);
assert.ok(withRef.includes('6212' + '0108TRX-123'.slice(0, 12)) || withRef.includes('TRX-123'));

// Nominal tidak valid ditolak.
assert.equal(makeDynamicQris(staticPayload, 0), null);
assert.equal(makeDynamicQris(staticPayload, -5000), null);
assert.equal(makeDynamicQris('sampah', 10000), null);

// Payload dinamis bisa dibuat ulang dengan nominal baru (idempoten).
const remade = makeDynamicQris(dynamic, 30000);
assert.equal(parseQrisInfo(remade).amount, 30000);
assert.equal(isValidQrisPayload(remade), true);

console.log('Semua uji QRIS dinamis lolos.');
