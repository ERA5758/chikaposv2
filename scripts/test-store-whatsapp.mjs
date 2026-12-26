// Uji notifikasi WhatsApp nomor toko Retail (26 Des 2026):
// pengirim = API key koneksi MiraHub toko itu sendiri (isolasi
// antar-toko), belum terhubung tidak memanggil MiraHub/tidak
// potong kuota, idempoten per peristiwa, status belum pairing
// jelas, dan sisa pengiriman gateway nomor pusat hanya grup
// admin platform + selamat datang owner baru. Firestore palsu di
// memori; tanpa data asli, jaringan, atau WhatsApp sungguhan.
// Jalankan: npm run test:store-whatsapp
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  mapStoreWhatsappStatus,
  storeWhatsappIdempotencyKey,
  storeWhatsappStatusMessage,
} from '../src/lib/store-whatsapp-core.ts';
import { sendStoreWhatsapp } from '../src/lib/server/store-whatsapp.ts';
import { yesterdayJakarta } from '../src/lib/server/daily-sales-summary.ts';

// --- Kunci idempoten: stabil, beda antar-toko/peristiwa/jenis ---
const key = storeWhatsappIdempotencyKey({
  storeId: 'toko1',
  kind: 'pending_order_ready',
  eventId: 'order1:Siap Diambil',
});
assert.equal(key, 'chikapos-retail:toko1:order1:Siap Diambil:pending_order_ready');
assert.equal(
  key,
  storeWhatsappIdempotencyKey({
    storeId: 'toko1',
    kind: 'pending_order_ready',
    eventId: 'order1:Siap Diambil',
  }),
);
assert.notEqual(
  key,
  storeWhatsappIdempotencyKey({
    storeId: 'toko2',
    kind: 'pending_order_ready',
    eventId: 'order1:Siap Diambil',
  }),
);
assert.match(storeWhatsappStatusMessage('not_connected'), /belum terhubung ke MiraHub/);
assert.match(storeWhatsappStatusMessage('not_paired'), /belum pairing/);
assert.equal(mapStoreWhatsappStatus('not_paired'), 'not_paired');
assert.equal(mapStoreWhatsappStatus('aneh'), 'error');

// --- Firestore palsu minimal ---
function fakeDb() {
  const docs = new Map();
  const refFor = (path) => ({
    path,
    async get() {
      const data = docs.get(path);
      return { exists: data !== undefined, data: () => data };
    },
    async set(data, opts) {
      docs.set(path, opts?.merge ? { ...(docs.get(path) || {}), ...data } : data);
    },
  });
  return {
    docs,
    collection(name) {
      return { doc: (id) => refFor(`${name}/${id}`) };
    },
    async runTransaction(fn) {
      return fn({
        get: (ref) => ref.get(),
        set: (ref, data, opts) => {
          docs.set(
            ref.path,
            opts?.merge ? { ...(docs.get(ref.path) || {}), ...data } : data,
          );
        },
      });
    },
  };
}

function fakeFetch(calls, body = { ok: true, status: 'sent' }) {
  return async (url, init) => {
    calls.push({ url, init });
    return { json: async () => body };
  };
}

// --- Terkirim dari koneksi toko sendiri; API key toko lain tidak terpakai ---
{
  const db = fakeDb();
  const calls = [];
  const keys = { toko1: 'key-toko1', toko2: 'key-toko2' };
  const deps = {
    resolveApiKey: async (storeId) => keys[storeId] ?? null,
    fetchFn: fakeFetch(calls),
  };
  const input = {
    storeId: 'toko1',
    to: '0812-3456-7890',
    message: 'Pesanan siap',
    kind: 'pending_order_ready',
    eventId: 'order1:Siap Diambil',
  };
  const first = await sendStoreWhatsapp(db, input, deps);
  assert.equal(first.status, 'sent');
  assert.equal(first.sent, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /hub\.era5758\.biz\.id\/api\/integrations\/send-whatsapp$/);
  assert.equal(calls[0].init.headers.Authorization, 'Bearer key-toko1');
  const sentBody = JSON.parse(calls[0].init.body);
  assert.equal(sentBody.to, '6281234567890');
  assert.equal(sentBody.idempotencyKey, key);
  assert.equal(sentBody.kind, 'pending_order_ready');

  // Idempoten: percobaan ulang tidak memanggil MiraHub lagi
  // (kuota toko tidak terpotong dua kali).
  const retry = await sendStoreWhatsapp(db, input, deps);
  assert.equal(retry.status, 'already_sent');
  assert.equal(calls.length, 1);

  // Isolasi: toko2 peristiwa sama = kiriman sendiri, key sendiri.
  const other = await sendStoreWhatsapp(db, { ...input, storeId: 'toko2' }, deps);
  assert.equal(other.status, 'sent');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].init.headers.Authorization, 'Bearer key-toko2');
  assert.notEqual(JSON.parse(calls[1].init.body).idempotencyKey, key);
}

// --- Belum terhubung: MiraHub tidak dipanggil, gagal jelas tercatat ---
{
  const db = fakeDb();
  const calls = [];
  const result = await sendStoreWhatsapp(
    db,
    {
      storeId: 'toko-baru',
      to: '081234567890',
      message: 'Halo',
      kind: 'topup_submitted',
      eventId: 'req1',
    },
    { resolveApiKey: async () => null, fetchFn: fakeFetch(calls) },
  );
  assert.equal(result.status, 'not_connected');
  assert.equal(result.sent, false);
  assert.equal(calls.length, 0, 'MiraHub tidak boleh dipanggil saat belum terhubung');
  const records = [...db.docs.values()];
  assert.equal(records.length, 1);
  assert.equal(records[0].state, 'failed');
  assert.equal(records[0].lastStatus, 'not_connected');
  assert.equal(records[0].storeId, 'toko-baru');
}

// --- Belum pairing: status jelas dari MiraHub, tidak ada cadangan pusat ---
{
  const db = fakeDb();
  const calls = [];
  const result = await sendStoreWhatsapp(
    db,
    {
      storeId: 'toko1',
      to: '081234567890',
      message: 'Halo',
      kind: 'daily_sales_summary',
      eventId: '2026-12-25:admin1',
    },
    {
      resolveApiKey: async () => 'key-toko1',
      fetchFn: fakeFetch(calls, { ok: false, status: 'not_paired' }),
    },
  );
  assert.equal(result.status, 'not_paired');
  assert.equal(result.sent, false);
  assert.equal(calls.length, 1);
  assert.match(result.message, /belum pairing/);
}

// --- Nomor tidak valid/kosong: tidak dipanggil ---
for (const [to, status] of [['12345', 'invalid_number'], ['', 'no_phone']]) {
  const db = fakeDb();
  const calls = [];
  const result = await sendStoreWhatsapp(
    db,
    { storeId: 'toko1', to, message: 'Halo', kind: 'topup_decided', eventId: 'r1:disetujui' },
    { resolveApiKey: async () => 'key-toko1', fetchFn: fakeFetch(calls) },
  );
  assert.equal(result.status, status);
  assert.equal(calls.length, 0);
}

// --- Tanggal ringkasan harian = kemarin Asia/Jakarta ---
{
  const y = yesterdayJakarta(new Date('2026-12-26T00:30:00+07:00'));
  assert.equal(y.date, '2026-12-25');
  assert.equal(y.startIso, '2026-12-24T17:00:00.000Z');
  assert.equal(y.endIso, '2026-12-25T16:59:59.999Z');
}

// --- Sumber: sisa gateway pusat hanya pengecualian eksplisit ---
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');
for (const path of [
  'src/lib/server/pending-orders.ts',
  'src/app/api/order-ready-notification/route.ts',
]) {
  assert.ok(!read(path).includes('internalSendWhatsapp'), `${path} masih gateway pusat`);
}
// Cloud Functions sudah diganti jalur API sendiri (tanpa Blaze):
// folder functions + konfigurasi functions firebase.json tidak ada.
assert.equal(existsSync(new URL('../functions/src/index.ts', import.meta.url)), false);
assert.ok(!read('firebase.json').includes('"functions"'));
assert.ok(read('src/lib/server/pending-orders.ts').includes('sendStoreWhatsapp'));
assert.ok(read('src/app/api/top-up/route.ts').includes('sendStoreWhatsapp'));
assert.ok(read('src/lib/server/topup-approval.ts').includes('sendStoreWhatsapp'));
assert.ok(read('src/lib/server/daily-sales-summary.ts').includes('sendStoreWhatsapp'));
// Kuota lokal lama order-ready tidak dobel dengan kuota MiraHub.
assert.ok(!read('src/app/api/order-ready-notification/route.ts').includes('consumeUsage'));
// Pengecualian pusat berlabel: grup admin + selamat datang owner baru.
assert.match(read('src/app/api/register/route.ts'), /Pengecualian nomor pusat/);
assert.match(read('src/lib/actions.ts'), /Pengecualian nomor pusat/);

console.log('test-store-whatsapp: semua lolos');
