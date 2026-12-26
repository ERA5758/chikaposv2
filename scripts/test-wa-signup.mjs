// Tes POST /api/wa-signup (inti handleWaSignup) dengan mock penuh:
// auth secret, validasi, buat akun+trial, idempotensi, email dobel
// tanpa tautan, reset terikat WA, anti-abuse WA trial + batas harian,
// resume sesudah gagal di tengah jalan. Tidak menyentuh Firebase,
// tidak membuat akun sungguhan.
// Jalankan: npm run test:wa-signup
import assert from 'node:assert/strict';
import {
  handleWaSignup, validateWaSignupInput, timingSafeSecretEqual,
  idempotencyDocId,
} from '../src/lib/server/wa-signup.ts';

const SECRET = 'secret-uji-wa-signup';
const LOGIN = 'https://retail.era5758.biz.id/login';
const NOW = Date.parse('2026-12-26T04:00:00.000Z');

function makeDeps(over = {}) {
  const state = {
    signups: new Map(), // docId -> record
    locks: new Map(), // waNumber -> {email}
    accounts: new Map(), // email -> account
    created: [], // panggilan createRetailAccount
    provisioned: [],
    links: 0,
    failCreateOnce: false,
  };
  const deps = {
    now: () => NOW,
    async getSignupByKey(docId) { return state.signups.get(docId) ?? null; },
    async findSignupByWa(wa) {
      const rows = [...state.signups.values()]
        .filter((r) => r.waNumber === wa && r.status !== 'rejected')
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      return rows[0] ?? null;
    },
    async getWaLock(wa) { return state.locks.get(wa) ?? null; },
    async findAccountByEmail(email) { return state.accounts.get(email) ?? null; },
    async findRetailAccountsByWa(wa) {
      return [...state.accounts.values()].filter(
        (a) => a.hasRetailStore && a.whatsapp === wa,
      );
    },
    async countSignupsSince(since) {
      return [...state.signups.values()].filter(
        (r) => r.createdAtMs >= since
          && (r.status === 'pending' || r.status === 'created'),
      ).length;
    },
    async claimSignup(docId, record) {
      if (!state.signups.has(docId)) state.signups.set(docId, { ...record });
      return state.signups.get(docId);
    },
    async updateSignup(docId, fields) {
      state.signups.set(docId, { ...state.signups.get(docId), ...fields });
    },
    async claimWaLock(wa, email) {
      const lock = state.locks.get(wa);
      if (lock) return lock.email === email ? 'same' : 'other';
      state.locks.set(wa, { email });
      return 'claimed';
    },
    async createRetailAccount({ businessName, email, waNumber, trialEndsAt }) {
      state.created.push({ businessName, email, waNumber });
      if (state.failCreateOnce) {
        state.failCreateOnce = false;
        throw Object.assign(new Error('boom'), { code: 'unavailable' });
      }
      const existing = state.accounts.get(email);
      if (existing) {
        if (existing.hasRetailStore && existing.whatsapp === waNumber) {
          return {
            uid: existing.uid, storeId: existing.storeId,
            trialEndsAt: existing.trialEndsAt, existed: true,
          };
        }
        throw Object.assign(new Error('email_registered'), { code: 'email_registered' });
      }
      const uid = `uid-${state.accounts.size + 1}`;
      state.accounts.set(email, {
        uid, email, whatsapp: waNumber, storeId: uid,
        hasRetailStore: true, trialEndsAt,
      });
      return { uid, storeId: uid, trialEndsAt };
    },
    async provisionStore(storeId) { state.provisioned.push(storeId); },
    async generateSetPasswordLink(email) {
      state.links += 1;
      return `https://contoh.id/reset?email=${email}&n=${state.links}`;
    },
    ...over,
  };
  return { deps, state };
}

const call = (deps, body, over = {}) => handleWaSignup(body, {
  secretHeader: SECRET, envSecret: SECRET, loginUrl: LOGIN, deps, ...over,
});
const body = (over = {}) => ({
  businessName: 'Toko Berkah',
  email: 'berkah@contoh.id',
  waNumber: '6281234567890',
  idempotencyKey: 'kunci-1',
  ...over,
});

// --- Auth secret -------------------------------------------------------
{
  const { deps } = makeDeps();
  assert.deepEqual(
    await call(deps, body(), { envSecret: '' }),
    { httpStatus: 503, body: { ok: false, error: 'not_configured' } },
    'env kosong -> 503 not_configured');
  assert.equal((await call(deps, body(), { secretHeader: '' })).httpStatus, 401);
  assert.equal((await call(deps, body(), { secretHeader: 'salah' })).body.error, 'unauthorized');
  assert.equal(timingSafeSecretEqual(SECRET, SECRET), true);
  assert.equal(timingSafeSecretEqual('x', SECRET), false);
}

// --- Validasi ----------------------------------------------------------
assert.equal(validateWaSignupInput(body({ businessName: ' ' })).error, 'invalid_name');
assert.equal(validateWaSignupInput(body({ email: 'bukan-email' })).error, 'invalid_email');
assert.equal(validateWaSignupInput(body({ waNumber: '08123' })).error, 'invalid_wa');
assert.equal(validateWaSignupInput(body({ waNumber: '628123' })).error, 'invalid_wa');
assert.equal(
  validateWaSignupInput(body({ waNumber: '+62 812-3456-7890' })).value.waNumber,
  '6281234567890', 'nomor dinormalisasi ke digit 628xx');
{
  const { deps, state } = makeDeps();
  const res = await call(deps, body({ email: 'jelek' }));
  assert.deepEqual(res, { httpStatus: 400, body: { ok: false, error: 'invalid_email' } });
  assert.equal(state.created.length, 0, 'validasi gagal tidak membuat akun');
}

// --- Sukses buat akun + idempotensi ------------------------------------
{
  const { deps, state } = makeDeps();
  const res = await call(deps, body());
  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.status, 'created');
  assert.equal(res.body.app, 'chika-retail');
  assert.equal(res.body.loginUrl, LOGIN);
  assert.match(res.body.setPasswordLink, /^https:\/\/contoh\.id\/reset/);
  assert.equal(
    res.body.trialEndsAt,
    new Date(NOW + 14 * 24 * 60 * 60 * 1000).toISOString(),
    'trial 14 hari');
  assert.equal(state.created.length, 1);
  assert.deepEqual(state.provisioned, ['uid-1'], 'provisioning dipicu');
  const record = state.signups.get(idempotencyDocId('kunci-1'));
  assert.equal(record.status, 'created');
  assert.ok(!('setPasswordLink' in record) && !('password' in record),
    'tautan/kata sandi tidak disimpan');

  const again = await call(deps, body());
  assert.equal(again.body.status, 'already_created');
  assert.notEqual(again.body.setPasswordLink, res.body.setPasswordLink,
    'pengulangan memberi tautan BARU');
  assert.equal(state.created.length, 1, 'tidak ada toko/user dobel');
  assert.equal(state.accounts.size, 1);

  const conflict = await call(deps, body({ email: 'lain@contoh.id' }));
  assert.equal(conflict.httpStatus, 409);
  assert.ok(!('setPasswordLink' in conflict.body));
}

// --- Email terdaftar, WA tidak terikat -> 409 tanpa tautan -------------
{
  const { deps, state } = makeDeps();
  state.accounts.set('berkah@contoh.id', {
    uid: 'uid-lama', email: 'berkah@contoh.id', whatsapp: '6289999999999',
    storeId: 'uid-lama', hasRetailStore: true,
  });
  const res = await call(deps, body());
  assert.deepEqual(res, { httpStatus: 409, body: { ok: false, error: 'email_registered' } });
  assert.equal(state.links, 0, 'tidak ada tautan dibuat');
  assert.equal(state.created.length, 0);
}

// --- WA terikat akun email itu -> reset_link ---------------------------
{
  const { deps, state } = makeDeps();
  state.accounts.set('berkah@contoh.id', {
    uid: 'uid-lama', email: 'berkah@contoh.id', whatsapp: '6281234567890',
    storeId: 'uid-lama', hasRetailStore: true,
    trialEndsAt: '2027-01-01T00:00:00.000Z',
  });
  const res = await call(deps, body());
  assert.equal(res.httpStatus, 200);
  assert.equal(res.body.status, 'reset_link');
  assert.match(res.body.setPasswordLink, /reset/);
  assert.equal(state.created.length, 0, 'reset tidak membuat toko baru');
  assert.equal(state.locks.get('6281234567890').email, 'berkah@contoh.id',
    'WA diikat ke akun');
}

// --- Anti-abuse: WA trial email beda + batas harian --------------------
{
  const { deps, state } = makeDeps();
  await call(deps, body());
  const other = await call(deps, body({
    email: 'kedua@contoh.id', idempotencyKey: 'kunci-2',
  }));
  assert.deepEqual(other, { httpStatus: 429, body: { ok: false, error: 'wa_trial_exists' } });
  assert.equal(state.accounts.size, 1, 'WA sama email beda tidak dapat trial kedua');

  const limited = await call(deps, body({
    email: 'ketiga@contoh.id', waNumber: '6287777777777', idempotencyKey: 'kunci-3',
  }), { dailyLimit: 1 });
  assert.deepEqual(limited, { httpStatus: 429, body: { ok: false, error: 'rate_limited' } });
}

// --- Gagal di tengah jalan -> resume kunci sama, tanpa dobel -----------
{
  const { deps, state } = makeDeps();
  state.failCreateOnce = true;
  const first = await call(deps, body());
  assert.equal(first.httpStatus, 500);
  assert.equal(state.signups.get(idempotencyDocId('kunci-1')).status, 'pending');
  const retry = await call(deps, body());
  assert.equal(retry.httpStatus, 200);
  assert.equal(retry.body.status, 'created');
  assert.equal(state.accounts.size, 1, 'resume tidak mendobelkan akun');
  const third = await call(deps, body());
  assert.equal(third.body.status, 'already_created');
  assert.equal(state.accounts.size, 1);
}

console.log('test-wa-signup: semua lulus');
