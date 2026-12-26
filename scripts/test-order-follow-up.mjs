// Uji unit/integrasi Follow Up Pesanan Cerdas Retail: pengirim
// WhatsApp toko lewat MiraHub (bukan nomor pusat), normalisasi
// nomor, idempotensi, isolasi antar-toko, persetujuan default
// mati, tarif gabungan 0,25 (teks 0,1 + suara 0,15) tepat
// sekali, persetujuan lama menyetujui ulang, cache gratis,
// saldo kurang ditolak, refund gagal, voice TTS lokal + server,
// rate-limit. Firestore palsu di memori; tanpa data asli,
// jaringan, atau pengiriman WhatsApp apa pun.
// Jalankan: npm run test:order-follow-up
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  FOLLOW_UP_CONSENT_VERSION,
  FOLLOW_UP_TEXT_TOKEN_COST,
  FOLLOW_UP_TOKEN_COST_TOTAL,
  FOLLOW_UP_TTS_TOKEN_COST,
  decideFollowUpCharge,
  followUpTokenCost,
  isFollowUpConsentCurrent,
  needsFollowUpReconsent,
  fallbackFollowUpMessage,
  followUpIdempotencyKey,
  followUpStatusMessage,
  mapMiraHubSendStatus,
  normalizeWhatsappPhone,
} from '../src/lib/order-follow-up-core.ts';
import {
  TTS_LINE_PAUSE_MS,
  TTS_PITCH,
  TTS_RATE,
  buildOrderReadySpeechLines,
  cleanTextForSpeech,
  hasIndonesianVoice,
  pickIndonesianVoice,
  splitSpeechLines,
} from '../src/lib/tts-voice.ts';
import {
  isStoreMember,
  isStoreOwnerAdmin,
} from '../src/lib/server/follow-up-context.ts';
import {
  completeFollowUpCharge,
  getFollowUpConsent,
  refundFollowUpCharge,
  reserveFollowUpCharge,
  setFollowUpConsent,
} from '../src/lib/server/follow-up-billing.ts';

// --- Nomor pelanggan dinormalisasi 628xx; kosong/ngawur -> '' ---
assert.equal(normalizeWhatsappPhone('0812-3456-7890'), '6281234567890');
assert.equal(normalizeWhatsappPhone('+62 812 3456 7890'), '6281234567890');
assert.equal(normalizeWhatsappPhone('81234567890'), '6281234567890');
assert.equal(normalizeWhatsappPhone(''), '');
assert.equal(normalizeWhatsappPhone(undefined), '');
assert.equal(normalizeWhatsappPhone('12345'), '');
assert.equal(normalizeWhatsappPhone('0215551234'), '');

// --- Idempotensi WA stabil per toko+transaksi, beda antar-toko ---
const key = followUpIdempotencyKey({ storeId: 'toko1', transactionId: 'tx1' });
assert.equal(key, 'chikapos-retail:toko1:tx1:order_follow_up');
assert.equal(key, followUpIdempotencyKey({ storeId: 'toko1', transactionId: 'tx1' }));
assert.notEqual(key, followUpIdempotencyKey({ storeId: 'toko2', transactionId: 'tx1' }));
assert.notEqual(key, followUpIdempotencyKey({ storeId: 'toko1', transactionId: 'tx2' }));

// --- Status MiraHub; belum terhubung/pairing jelas, tanpa pusat ---
assert.equal(mapMiraHubSendStatus('sent'), 'sent');
assert.equal(mapMiraHubSendStatus('not_paired'), 'not_paired');
assert.equal(mapMiraHubSendStatus('quota_exceeded'), 'quota_exceeded');
assert.equal(mapMiraHubSendStatus('invalid_number'), 'invalid_number');
assert.equal(mapMiraHubSendStatus('unauthorized'), 'unauthorized');
assert.equal(mapMiraHubSendStatus('aneh'), 'error');
assert.match(followUpStatusMessage('not_connected'), /WhatsApp belum terhubung ke MiraHub/);
assert.match(followUpStatusMessage('not_paired'), /WhatsApp belum terhubung ke MiraHub/);
assert.match(followUpStatusMessage('sent'), /nomor WhatsApp toko/);

// --- Keputusan tarif gabungan 0,25: teks 0,1 + suara 0,15 ---
assert.equal(FOLLOW_UP_CONSENT_VERSION, 2);
assert.equal(FOLLOW_UP_TEXT_TOKEN_COST, 0.1);
assert.equal(FOLLOW_UP_TTS_TOKEN_COST, 0.15);
assert.equal(FOLLOW_UP_TOKEN_COST_TOTAL, 0.25);
assert.equal(followUpTokenCost('text'), 0.1);
assert.equal(followUpTokenCost('tts'), 0.15);
assert.equal(isFollowUpConsentCurrent({ enabled: true, consentVersion: 2 }), true);
assert.equal(isFollowUpConsentCurrent({ enabled: true, consentVersion: 1 }), false);
assert.equal(isFollowUpConsentCurrent({ enabled: true }), false);
assert.equal(needsFollowUpReconsent({ enabled: true }), true);
assert.equal(needsFollowUpReconsent({ enabled: false }), false);
assert.deepEqual(
  decideFollowUpCharge({ consentEnabled: false, consentVersion: 2, kind: 'text', balanceTokens: 10, alreadyCharged: false, cacheHit: false }),
  { outcome: 'consent_off', costTokens: 0 },
);
// Persetujuan lama (tanpa versi 2) ditolak tanpa potong.
assert.deepEqual(
  decideFollowUpCharge({ consentEnabled: true, kind: 'tts', balanceTokens: 10, alreadyCharged: false, cacheHit: false }),
  { outcome: 'consent_off', costTokens: 0 },
);
assert.deepEqual(
  decideFollowUpCharge({ consentEnabled: true, consentVersion: 2, kind: 'text', balanceTokens: 0.05, alreadyCharged: false, cacheHit: false }),
  { outcome: 'insufficient_balance', costTokens: 0 },
);
// Saldo 0,12 cukup teks 0,1, tidak cukup suara 0,15.
assert.deepEqual(
  decideFollowUpCharge({ consentEnabled: true, consentVersion: 2, kind: 'text', balanceTokens: 0.12, alreadyCharged: false, cacheHit: false }),
  { outcome: 'charge', costTokens: 0.1 },
);
assert.deepEqual(
  decideFollowUpCharge({ consentEnabled: true, consentVersion: 2, kind: 'tts', balanceTokens: 0.12, alreadyCharged: false, cacheHit: false }),
  { outcome: 'insufficient_balance', costTokens: 0 },
);
assert.deepEqual(
  decideFollowUpCharge({ consentEnabled: true, consentVersion: 2, kind: 'tts', balanceTokens: 0.15, alreadyCharged: false, cacheHit: false }),
  { outcome: 'charge', costTokens: 0.15 },
);
assert.equal(
  decideFollowUpCharge({ consentEnabled: true, consentVersion: 2, kind: 'tts', balanceTokens: 0, alreadyCharged: false, cacheHit: true }).outcome,
  'free_cache',
);
assert.equal(
  decideFollowUpCharge({ consentEnabled: true, consentVersion: 2, kind: 'tts', balanceTokens: 0, alreadyCharged: true, cacheHit: false }).outcome,
  'already_charged',
);
assert.match(
  fallbackFollowUpMessage({ customerName: 'Budi', storeName: 'Toko A', currentTime: '09:00' }),
  /Selamat Pagi, Kak Budi/,
);

// --- Isolasi aktor antar-toko; persetujuan hanya owner/admin ---
const storeA = { adminUids: ['ownerA'] };
assert.equal(isStoreMember({ status: 'active', storeId: 'tokoA', role: 'cashier' }, storeA, 'kasirA', 'tokoA'), true);
assert.equal(isStoreMember({ status: 'active', storeId: 'tokoB', role: 'cashier' }, storeA, 'kasirB', 'tokoA'), false);
assert.equal(isStoreMember({ status: 'inactive', storeId: 'tokoA', role: 'admin' }, storeA, 'x', 'tokoA'), false);
assert.equal(isStoreOwnerAdmin({ status: 'active', storeId: 'tokoA', role: 'cashier' }, storeA, 'kasirA', 'tokoA'), false);
assert.equal(isStoreOwnerAdmin({ status: 'active', storeId: 'tokoA', role: 'admin' }, storeA, 'adminA', 'tokoA'), true);
assert.equal(isStoreOwnerAdmin({ status: 'active', role: 'admin' }, storeA, 'ownerA', 'tokoA'), true);
assert.equal(isStoreOwnerAdmin({ status: 'active', storeId: 'tokoB', role: 'admin' }, storeA, 'adminB', 'tokoA'), false);

// --- Billing dengan Firestore palsu ---
function makeFakeDb(seed) {
  const docs = new Map(Object.entries(seed).map(([k, v]) => [k, { ...v }]));
  const snap = (path) => ({
    exists: docs.has(path),
    data: () => (docs.has(path) ? { ...docs.get(path) } : undefined),
  });
  const write = (path, data, merge) => {
    docs.set(path, merge && docs.has(path) ? { ...docs.get(path), ...data } : { ...data });
  };
  const makeRef = (path) => ({
    path,
    collection: (name) => makeCollection(`${path}/${name}`),
    get: async () => snap(path),
    set: async (data, opts) => write(path, data, opts?.merge),
  });
  const makeCollection = (path) => ({ doc: (id) => makeRef(`${path}/${id}`) });
  return {
    docs,
    collection: (name) => makeCollection(name),
    runTransaction: async (fn) =>
      fn({
        get: async (ref) => snap(ref.path),
        set: (ref, data, opts) => write(ref.path, data, opts?.merge),
        update: (ref, data) => write(ref.path, data, true),
      }),
  };
}

const db = makeFakeDb({
  'stores/tokoA': { name: 'Toko A', pradanaTokenBalance: 10, adminUids: ['ownerA'] },
  'stores/tokoB': { name: 'Toko B', pradanaTokenBalance: 0.05, adminUids: ['ownerB'] },
});
const balanceOf = (storeId) => db.docs.get(`stores/${storeId}`).pradanaTokenBalance;
const historyOf = (storeId) =>
  [...db.docs.entries()].filter(([path]) => path.startsWith(`stores/${storeId}/tokenAdjustments/`));

// Default MATI: menolak tanpa potong, tanpa riwayat.
assert.equal((await getFollowUpConsent(db, 'tokoA')).enabled, false);
let reserve = await reserveFollowUpCharge(db, {
  storeId: 'tokoA', kind: 'text', actionKey: 'aksi-teks-1', uid: 'kasirA', transactionId: 'tx1',
});
assert.equal(reserve.outcome, 'consent_off');
assert.equal(balanceOf('tokoA'), 10);
assert.equal(historyOf('tokoA').length, 0);

// Sesudah owner/admin menyetujui: potong tepat 0,1 sekali.
await setFollowUpConsent(db, 'tokoA', true, 'ownerA');
assert.equal((await getFollowUpConsent(db, 'tokoA')).enabled, true);
reserve = await reserveFollowUpCharge(db, {
  storeId: 'tokoA', kind: 'text', actionKey: 'aksi-teks-1', uid: 'kasirA', transactionId: 'tx1',
});
assert.equal(reserve.outcome, 'reserved');
assert.equal(balanceOf('tokoA'), 9.9);
assert.equal(historyOf('tokoA').length, 1);
assert.equal(historyOf('tokoA')[0][1].amount, -0.1);
assert.equal(historyOf('tokoA')[0][1].balanceAfter, 9.9);
await completeFollowUpCharge(db, reserve.chargeId, 'Halo Kak Budi');

// Retry/klik dobel actionKey sama: tidak potong lagi, teks sama.
const retry = await reserveFollowUpCharge(db, {
  storeId: 'tokoA', kind: 'text', actionKey: 'aksi-teks-1', uid: 'kasirA', transactionId: 'tx1',
});
assert.equal(retry.outcome, 'already_charged');
assert.equal(retry.resultText, 'Halo Kak Budi');
assert.equal(balanceOf('tokoA'), 9.9);
assert.equal(historyOf('tokoA').length, 1);

// Panggil Suara dibuat: potong 0,15 (gabungan teks+suara 0,25);
// gagal -> refund persis 0,15 + riwayat.
const ttsReserve = await reserveFollowUpCharge(db, {
  storeId: 'tokoA', kind: 'tts', actionKey: 'aksi-suara-1', uid: 'kasirA', transactionId: 'tx1',
});
assert.equal(ttsReserve.outcome, 'reserved');
assert.equal(balanceOf('tokoA'), 9.75);
assert.equal(historyOf('tokoA')[1][1].amount, -0.15);
await refundFollowUpCharge(db, { storeId: 'tokoA', chargeId: ttsReserve.chargeId, uid: 'kasirA' });
assert.equal(balanceOf('tokoA'), 9.9);
assert.equal(historyOf('tokoA').length, 3);
// Refund kedua idempoten.
await refundFollowUpCharge(db, { storeId: 'tokoA', chargeId: ttsReserve.chargeId, uid: 'kasirA' });
assert.equal(balanceOf('tokoA'), 9.9);

// Isolasi: toko B belum setuju + saldo kurang; toko A tak tersentuh.
const reserveB = await reserveFollowUpCharge(db, {
  storeId: 'tokoB', kind: 'text', actionKey: 'aksi-teks-1', uid: 'kasirB', transactionId: 'tx1',
});
assert.equal(reserveB.outcome, 'consent_off');
await setFollowUpConsent(db, 'tokoB', true, 'ownerB');
const reserveB2 = await reserveFollowUpCharge(db, {
  storeId: 'tokoB', kind: 'text', actionKey: 'aksi-teks-2', uid: 'kasirB', transactionId: 'tx1',
});
assert.equal(reserveB2.outcome, 'insufficient_balance');
assert.equal(balanceOf('tokoB'), 0.05);
assert.equal(historyOf('tokoB').length, 0);
assert.equal(balanceOf('tokoA'), 9.9);

// Dimatikan lagi: aksi baru ditolak tanpa potong.
await setFollowUpConsent(db, 'tokoA', false, 'ownerA');
const reserveOff = await reserveFollowUpCharge(db, {
  storeId: 'tokoA', kind: 'tts', actionKey: 'aksi-suara-2', uid: 'kasirA', transactionId: 'tx1',
});
assert.equal(reserveOff.outcome, 'consent_off');
assert.equal(balanceOf('tokoA'), 9.9);

// Persetujuan lama tarif 0,1+0,1: tertahan sampai setuju ulang.
const dbLama = makeFakeDb({
  'stores/tokoLama': { name: 'Toko Lama', pradanaTokenBalance: 10, adminUids: ['ownerLama'] },
  'followUpConsents/tokoLama': { enabled: true, approvedByUid: 'ownerLama' },
});
const consentLama = await getFollowUpConsent(dbLama, 'tokoLama');
assert.equal(consentLama.enabled, false);
assert.equal(consentLama.needsReconsent, true);
const reserveLama = await reserveFollowUpCharge(dbLama, {
  storeId: 'tokoLama', kind: 'tts', actionKey: 'aksi-lama-1', uid: 'kasirLama', transactionId: 'tx1',
});
assert.equal(reserveLama.outcome, 'consent_off');
assert.equal(dbLama.docs.get('stores/tokoLama').pradanaTokenBalance, 10);
// Saldo 0,12: teks lolos 0,1, suara ditolak (sisa 0,02 < 0,15).
await setFollowUpConsent(dbLama, 'tokoLama', true, 'ownerLama');
assert.equal((await getFollowUpConsent(dbLama, 'tokoLama')).enabled, true);
assert.equal((await getFollowUpConsent(dbLama, 'tokoLama')).needsReconsent, false);
dbLama.docs.get('stores/tokoLama').pradanaTokenBalance = 0.12;
const teksKecil = await reserveFollowUpCharge(dbLama, {
  storeId: 'tokoLama', kind: 'text', actionKey: 'aksi-kecil-teks', uid: 'kasirLama', transactionId: 'tx2',
});
assert.equal(teksKecil.outcome, 'reserved');
const suaraKecil = await reserveFollowUpCharge(dbLama, {
  storeId: 'tokoLama', kind: 'tts', actionKey: 'aksi-kecil-suara', uid: 'kasirLama', transactionId: 'tx2',
});
assert.equal(suaraKecil.outcome, 'insufficient_balance');
assert.equal(Math.round(dbLama.docs.get('stores/tokoLama').pradanaTokenBalance * 100) / 100, 0.02);

// --- Cek statis modal HP + permukaan tenant tanpa Rp20 ---
const dialogUi = readFileSync(new URL('../src/components/ui/dialog.tsx', import.meta.url), 'utf8');
assert.match(dialogUi, /w-\[calc\(100vw-1\.5rem\)\]/);
assert.match(dialogUi, /\[&>\*\]:min-w-0/);
assert.match(dialogUi, /max-h-\[90dvh\] overflow-x-hidden overflow-y-auto/);
const permukaan = [
  '../src/components/dashboard/order-ready-dialog.tsx',
  '../src/components/dashboard/follow-up-consent-card.tsx',
  '../src/app/api/store/follow-up-consent/route.ts',
  '../src/lib/order-follow-up-core.ts',
].map((p) => readFileSync(new URL(p, import.meta.url), 'utf8')).join('\n');
assert.doesNotMatch(permukaan, /kelebihan Rp20|Rp20\/pesan/);
assert.match(permukaan, /gabungan 0,25/);
assert.match(permukaan, /0,15/);
const modal = readFileSync(new URL('../src/components/dashboard/order-ready-dialog.tsx', import.meta.url), 'utf8');
assert.match(modal, /w-\[calc\(100vw-1rem\)\]/);
assert.match(modal, /whitespace-normal/);

console.log('test-order-follow-up (WA + tarif gabungan 0,25 + setuju ulang + modal HP): semua lolos');

// --- TTS lokal fallback: perempuan Indonesia, rate/pitch/jeda ---
assert.equal(TTS_RATE, 0.95);
assert.equal(TTS_PITCH, 1.1);
assert.equal(TTS_LINE_PAUSE_MS, 280);
const voices = [
  { name: 'Microsoft Zira - English (United States)', lang: 'en-US', default: true },
  { name: 'Microsoft Andika - Indonesian (Indonesia)', lang: 'id-ID' },
  { name: 'Google Bahasa Indonesia', lang: 'id-ID' },
  { name: 'Microsoft Gadis - Indonesian (Indonesia)', lang: 'id-ID' },
];
assert.equal(pickIndonesianVoice(voices, 'female')?.name, voices[3].name);
assert.equal(
  pickIndonesianVoice(voices.filter((v) => !v.name.includes('Gadis')), 'female')?.name,
  'Google Bahasa Indonesia',
);
assert.equal(
  pickIndonesianVoice([voices[0], { name: 'Damayanti', lang: 'id-ID' }], 'female')?.name,
  'Damayanti',
);
assert.equal(hasIndonesianVoice([voices[0]]), false);
assert.equal(pickIndonesianVoice([], 'female'), null);
assert.equal(cleanTextForSpeech('*Selamat Siang, Kak Budi!*'), 'Selamat Siang, Kak Budi!');
assert.deepEqual(
  splitSpeechLines('*Selamat Siang, Kak Budi!*\n\n> _Tahukah Anda? Kopi enak._\nSilakan diambil.'),
  ['Selamat Siang, Kak Budi!', 'Tahukah Anda? Kopi enak.', 'Silakan diambil.'],
);
const lines = buildOrderReadySpeechLines({
  customerName: 'Budi',
  receiptNumber: 7,
  message: '*Selamat Siang, Kak Budi!*\nPesanan Anda sudah siap.\n\n> _Pantun untuk Anda._',
});
assert.equal(lines[0], 'Panggilan untuk Kak Budi. Nota nomor 7.');
assert.match(lines[lines.length - 1], /Kak Budi, pesanan nota nomor 7 sudah siap diambil/);

// --- TTS server konsisten: model/voice/cache/rate-limit 12 ---
const {
  TTS_SERVER_MODEL,
  TTS_SERVER_VOICE,
  TTS_SERVER_SPEED,
  TTS_CACHE_TTL_MS,
  isTtsCacheFresh,
  ttsCacheKey,
  ttsRateLimitDecision,
} = await import('../src/lib/tts-server-core.ts');
assert.equal(TTS_SERVER_MODEL, 'gpt-4o-mini-tts');
assert.equal(TTS_SERVER_VOICE, 'coral');
assert.equal(TTS_SERVER_SPEED, 0.95);
assert.equal(TTS_CACHE_TTL_MS, 10 * 60_000);
assert.equal(ttsCacheKey('Halo Kak Budi'), ttsCacheKey('Halo Kak Budi'));
assert.notEqual(ttsCacheKey('Halo Kak Budi'), ttsCacheKey('Halo Kak Ani'));
assert.equal(isTtsCacheFresh({ audioDataUri: 'x', createdAtMs: 1000 }, 1000 + TTS_CACHE_TTL_MS - 1), true);
assert.equal(isTtsCacheFresh({ audioDataUri: 'x', createdAtMs: 1000 }, 1000 + TTS_CACHE_TTL_MS + 1), false);
let stamps = [];
for (let i = 0; i < 12; i++) {
  const d = ttsRateLimitDecision(stamps, 100_000 + i);
  assert.equal(d.allowed, true);
  stamps = d.timestamps;
}
assert.equal(ttsRateLimitDecision(stamps, 100_100).allowed, false);
assert.equal(ttsRateLimitDecision(stamps, 100_000 + 61_000).allowed, true);

console.log('test-order-follow-up (TTS server + fallback lokal): semua lolos');
