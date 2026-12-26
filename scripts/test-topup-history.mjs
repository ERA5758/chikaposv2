// Uji sinkron riwayat top-up ke subkoleksi toko (pengganti Cloud
// Function onTopUpRequestCreate/onTopUpRequestUpdate, tanpa Blaze).
// Firestore palsu di memori; tanpa data asli/jaringan/saldo.
// Jalankan: npm run test:topup-history
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  syncTopUpHistory,
  syncTopUpHistoryInTx,
  topUpHistoryRef,
} from '../src/lib/server/topup-history.ts';

// --- Firestore palsu: peta path -> data, set merge seperti aslinya ---
function fakeDb() {
  const docs = new Map();
  const ref = (path) => ({
    path,
    collection: (name) => ({ doc: (id) => ref(`${path}/${name}/${id}`) }),
    set: async (data, options) => {
      const prev = options?.merge ? docs.get(path) || {} : {};
      docs.set(path, { ...prev, ...data });
    },
  });
  return {
    docs,
    collection: (name) => ({ doc: (id) => ref(`${name}/${id}`) }),
  };
}
const fakeTx = (db) => ({
  set: (ref, data, options) => {
    const prev = options?.merge ? db.docs.get(ref.path) || {} : {};
    db.docs.set(ref.path, { ...prev, ...data });
  },
});

const db = fakeDb();
const request = {
  storeId: 'toko-a',
  storeName: 'Toko A',
  userId: 'owner-a',
  amount: 50000,
  tokensToAdd: 50,
  totalAmount: 57000,
  status: 'pending',
  requestedAt: '2026-12-26T10:00:00.000Z',
};

// Pengajuan dibuat: riwayat masuk subkoleksi toko pemiliknya saja.
assert.equal(topUpHistoryRef(db, 'toko-a', 'req1').path, 'stores/toko-a/topUpRequests/req1');
assert.equal(syncTopUpHistoryInTx(fakeTx(db), db, 'req1', request), true);
assert.deepEqual(db.docs.get('stores/toko-a/topUpRequests/req1'), request);
assert.equal(db.docs.has('stores/toko-b/topUpRequests/req1'), false);

// Disetujui: status + processedAt terbarui, field lain utuh, tetap
// satu dokumen (idempoten, bukan duplikat).
const decided = { ...request, status: 'disetujui', processedAt: '2026-12-26T11:00:00.000Z', processedBy: 'superadmin' };
assert.equal(syncTopUpHistoryInTx(fakeTx(db), db, 'req1', decided), true);
assert.equal(syncTopUpHistoryInTx(fakeTx(db), db, 'req1', decided), true);
assert.deepEqual(db.docs.get('stores/toko-a/topUpRequests/req1'), decided);
assert.equal([...db.docs.keys()].filter((p) => p.endsWith('/req1')).length, 1);

// Perbaikan riwayat hilang (pengajuan lama sudah diproses): versi
// non-transaksi membuat dokumennya dari data root.
assert.equal(await syncTopUpHistory(db, 'req-lama', { ...decided, storeId: 'toko-b' }), true);
assert.equal(db.docs.get('stores/toko-b/topUpRequests/req-lama').status, 'disetujui');
assert.equal(db.docs.has('stores/toko-a/topUpRequests/req-lama'), false);

// Tanpa storeId: tidak menulis ke mana pun (perilaku function lama).
const before = db.docs.size;
assert.equal(syncTopUpHistoryInTx(fakeTx(db), db, 'req-x', { status: 'pending' }), false);
assert.equal(await syncTopUpHistory(db, 'req-x', { storeId: '' }), false);
assert.equal(db.docs.size, before);

// --- Jalur API benar-benar memakai helper ini (bukan function) ---
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const topUpRoute = read('src/app/api/top-up/route.ts');
// Kedua jalur pengajuan (payment hub + legacy) menyinkronkan riwayat.
assert.equal(topUpRoute.match(/syncTopUpHistoryInTx\(tx, db, requestRef\.id/g)?.length, 2);
const approval = read('src/lib/server/topup-approval.ts');
assert.ok(approval.includes('syncTopUpHistoryInTx(tx, db, requestId, { ...request, ...update })'));
assert.ok(approval.includes("request.status !== 'pending'"));
const hubVerify = read('src/lib/server/topup-hub-verify.ts');
assert.ok(hubVerify.includes('syncTopUpHistory(db, requestId, request)'));
// Tidak ada penulis antrean lama di jalur order katalog/pending.
for (const p of [
  'src/app/api/catalog/order/route.ts',
  'src/app/api/pending-orders/route.ts',
  'src/lib/server/pending-orders.ts',
  'src/lib/server/catalog-order.ts',
]) {
  assert.ok(!read(p).includes('Pujaseraqueue'), `${p} tidak boleh menulis antrean lama`);
  assert.ok(!read(p).includes('PujaseraIndividualQueue'), `${p} tidak boleh menulis antrean lama`);
}
// Route cron ringkasan harian: GET + Bearer CRON_SECRET, 401 tanpa secret.
const cronRoute = read('src/app/api/cron/daily-sales-summary/route.ts');
assert.ok(cronRoute.includes('export async function GET'));
assert.ok(cronRoute.includes("req.headers.get('Authorization') !== `Bearer ${secret}`"));
assert.ok(cronRoute.includes('status: 401'));

console.log('Semua uji sinkron riwayat top-up (tanpa Cloud Functions) lolos.');
