// Tes regresi provisioning MiraHub otomatis Chika POS retail:
// kuota per paket, idempotent (tanpa rotasi sia-sia), env kosong
// fallback manual, sinkron kuota saat paket berubah/trial habis,
// koneksi manual tidak ditimpa diam-diam, kredensial terenkripsi
// dan tidak pernah ke klien. Semua mock — tidak membuat tenant
// sungguhan dan tidak checkout/bayar.
// Jalankan: npm run test:provisioning
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  buildProvisioningPayload, parseProvisioningResponse,
  provisioningDecision, provisioningTarget,
  PROVISIONING_UNAVAILABLE_MESSAGE,
} from '../src/lib/provisioning-core.ts';
import {
  decryptSecret, encryptSecret, publicHubConnection,
  validateHubConnectionInput, verifyMiraHubSignature,
} from '../src/lib/hub-core.ts';
import {
  ensureHubProvisioning, publicProvisioningConnection,
} from '../src/lib/server/provisioning.ts';

const NOW = Date.parse('2026-12-24T12:00:00.000Z');
const future = new Date(NOW + 14 * 24 * 60 * 60 * 1000).toISOString();
const past = new Date(NOW - 1000).toISOString();
const tenant = (over = {}) => ({
  storeId: 'tokoUji1',
  storeName: 'Toko Uji',
  ownerEmail: 'owner@contoh.id',
  subscriptionPlan: 'growth',
  subscriptionBilling: 'trial',
  subscriptionExpiry: future,
  ...over,
});

// --- Kuota mengikuti paket Chika -------------------------------------
assert.deepEqual(
  provisioningTarget(tenant(), NOW),
  { plan: 'trial', quota: { whatsapp: 1500, ai: 1000 }, expired: false },
  'trial 14 hari kuota Growth');
assert.deepEqual(
  provisioningTarget(tenant({ subscriptionPlan: 'starter', subscriptionBilling: 'monthly' }), NOW).quota,
  { whatsapp: 300, ai: 0 }, 'Starter 300 WA tanpa AI');
assert.deepEqual(
  provisioningTarget(tenant({ subscriptionPlan: 'growth', subscriptionBilling: 'monthly' }), NOW).quota,
  { whatsapp: 1500, ai: 1000 }, 'Growth 1.500/1.000');
assert.deepEqual(
  provisioningTarget(tenant({ subscriptionPlan: 'bisnis', subscriptionBilling: 'yearly' }), NOW).quota,
  { whatsapp: 4500, ai: 3000 }, 'Bisnis 4.500/3.000');
assert.deepEqual(
  provisioningTarget(tenant({ subscriptionExpiry: past }), NOW),
  { plan: 'trial', quota: { whatsapp: 0, ai: 0 }, expired: true },
  'trial habis kuota 0/0');
assert.deepEqual(
  provisioningTarget(tenant({ subscriptionPlan: 'bisnis', subscriptionBilling: 'monthly', subscriptionExpiry: past }), NOW).quota,
  { whatsapp: 0, ai: 0 }, 'paket habis kuota 0/0');

// --- Payload kontrak MiraHub ------------------------------------------
const payload = buildProvisioningPayload(tenant(), provisioningTarget(tenant(), NOW));
assert.equal(payload.product, 'chika-retail');
assert.equal(payload.externalTenantId, 'tokoUji1');
assert.equal(payload.ownerEmail, 'owner@contoh.id');
assert.deepEqual(payload.quota, { whatsapp: 1500, ai: 1000 });
assert.match(String(payload.webhookUrl), /^https:\/\/.+\/api\/webhooks\/mirahub$/);

// --- Parse respons: kredensial hanya utuh dari sukses -----------------
const okBody = {
  ok: true, created: true,
  tenant: { tenantId: 'prov_x', plan: 'trial', quota: { whatsapp: 1500, ai: 1000 }, billing: 'included' },
  app: { appId: 'provapp_x', appType: 'chika_pos_retail' },
  credentials: { apiKey: 'api-key-uji-1234567890', webhookSecret: 'webhook-secret-uji-1234' },
  credentialsRotated: true,
};
assert.equal(parseProvisioningResponse(201, okBody).ok, true);
assert.equal(parseProvisioningResponse(503, {}).code, 'disabled');
assert.equal(parseProvisioningResponse(401, {}).code, 'unauthorized');
assert.equal(
  parseProvisioningResponse(200, { ok: true, credentials: { apiKey: 'pendek' } }).code,
  'invalid_response', 'sukses tanpa kredensial utuh tidak menimpa simpanan');

// --- Keputusan: manual/already/retry ----------------------------------
const target = provisioningTarget(tenant(), NOW);
const syncedConn = {
  source: 'provisioning', provisionedPlan: 'trial',
  provisionedQuotaWhatsapp: 1500, provisionedQuotaAi: 1000,
};
assert.equal(provisioningDecision({
  tenant: tenant(), target, connection: { source: 'manual' }, explicit: false, nowMs: NOW,
}), 'manual');
assert.equal(provisioningDecision({
  tenant: tenant(), target, connection: { source: 'manual' }, explicit: true, nowMs: NOW,
}), 'provision', 'tombol eksplisit boleh pindah dari manual');
assert.equal(provisioningDecision({
  tenant: tenant(), target, connection: syncedConn, explicit: false, nowMs: NOW,
}), 'already');
assert.equal(provisioningDecision({
  tenant: tenant({ ownerEmail: '' }), target, connection: null, explicit: false, nowMs: NOW,
}), 'no-owner-email');

// --- Enkripsi AES-256-GCM + bentuk publik tanpa secret -----------------
const material = '-----BEGIN PRIVATE KEY-----\nuji\n-----END PRIVATE KEY-----\n';
const enc = encryptSecret('api-key-uji-1234567890', material);
assert.ok(!enc.includes('api-key-uji'), 'ciphertext tidak memuat plaintext');
assert.equal(decryptSecret(enc, material), 'api-key-uji-1234567890');
assert.equal(decryptSecret(enc, 'material-lain'), null);
const pub = publicHubConnection({
  ...syncedConn, apiKeyLast4: '7890', apiKeyEnc: enc, webhookSecretEnc: enc,
});
assert.ok(!JSON.stringify(pub).includes(enc), 'kredensial terenkripsi pun tidak ke klien');
assert.equal(pub.apiKeyMasked, '••••7890');
assert.equal(validateHubConnectionInput({ apiKey: 'x', webhookSecret: 'y' }).ok, false);
assert.equal(validateHubConnectionInput({
  apiKey: 'api-key-manual-123456', webhookSecret: 'webhook-manual-123456',
}).ok, true);
const sig = 'sha256=' + createHmac('sha256', 'webhook-secret-uji-1234')
  .update('{"event":"payment.paid"}').digest('hex');
assert.equal(verifyMiraHubSignature('webhook-secret-uji-1234', '{"event":"payment.paid"}', sig), true);
assert.equal(verifyMiraHubSignature('webhook-secret-uji-1234', '{"event":"lain"}', sig), false);

// --- ensureHubProvisioning dengan deps mock ----------------------------
function mockDeps({ secret = 'secret-provisioning-uji', connection = null, respond } = {}) {
  const state = { connection, calls: [], saved: [], pending: [] };
  let seq = 0;
  const deps = {
    secret,
    baseUrl: 'https://hub.contoh.id',
    now: () => NOW,
    fetchFn: async (url, init) => {
      seq += 1;
      const body = JSON.parse(init.body);
      state.calls.push({ url, body, secretHeader: init.headers['X-MiraHub-Provisioning-Secret'] });
      if (respond) return respond(body, seq);
      return {
        status: seq === 1 ? 201 : 200,
        json: async () => ({
          ok: true, created: seq === 1,
          tenant: { tenantId: 'prov_x', plan: body.plan, quota: body.quota, billing: 'included' },
          app: { appId: 'provapp_x', appType: 'chika_pos_retail' },
          credentials: {
            apiKey: `api-key-rotasi-${seq}-1234567890`,
            webhookSecret: `webhook-rotasi-${seq}-1234567890`,
          },
          credentialsRotated: true,
        }),
      };
    },
    loadConnection: async () => state.connection,
    saveProvisioned: async (_tenant, credentials, meta) => {
      state.saved.push({ credentials, meta });
      state.connection = {
        storeId: 'tokoUji1', source: 'provisioning',
        apiKeyLast4: credentials.apiKey.slice(-4),
        provisionedPlan: meta.plan,
        provisionedQuotaWhatsapp: meta.quotaWhatsapp,
        provisionedQuotaAi: meta.quotaAi,
        provisioningSyncPending: meta.syncPending,
        lastProvisionedAtMs: NOW, connectedAtMs: NOW,
      };
      return state.connection;
    },
    markSyncPending: async (storeId, pending, error) => {
      state.pending.push({ storeId, pending, error });
      if (state.connection?.source === 'provisioning') {
        state.connection = {
          ...state.connection,
          provisioningSyncPending: pending,
          provisioningSyncError: error,
          lastProvisioningAttemptAtMs: NOW,
        };
      }
    },
  };
  return { deps, state };
}

// Idempotent: panggilan kedua keadaan sama tidak memanggil API lagi
// (tidak merotasi kredensial), tenant eksternal yang sama.
{
  const { deps, state } = mockDeps();
  const first = await ensureHubProvisioning(tenant(), { deps });
  assert.equal(first.status, 'provisioned');
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].body.product, 'chika-retail');
  assert.equal(state.calls[0].secretHeader, 'secret-provisioning-uji');
  const second = await ensureHubProvisioning(tenant(), { deps });
  assert.equal(second.status, 'already');
  assert.equal(state.calls.length, 1, 'idempotent: tanpa panggilan/rotasi kedua');
  assert.ok(!JSON.stringify(publicProvisioningConnection(second.connection, {
    ownerEmail: 'owner@contoh.id',
  })).includes('api-key-rotasi'), 'kredensial tidak ke klien');
}

// Sinkron kuota: paket berubah + trial habis memanggil lagi dengan
// kuota baru dan menimpa kredensial hasil rotasi.
{
  const { deps, state } = mockDeps();
  await ensureHubProvisioning(tenant(), { deps });
  const upgraded = await ensureHubProvisioning(
    tenant({ subscriptionPlan: 'bisnis', subscriptionBilling: 'monthly' }), { deps });
  assert.equal(upgraded.status, 'provisioned');
  assert.deepEqual(state.calls[1].body.quota, { whatsapp: 4500, ai: 3000 });
  assert.equal(state.saved[1].credentials.apiKey, 'api-key-rotasi-2-1234567890');
  const expired = await ensureHubProvisioning(
    tenant({ subscriptionPlan: 'bisnis', subscriptionBilling: 'monthly', subscriptionExpiry: past }),
    { deps });
  assert.equal(expired.status, 'provisioned');
  assert.deepEqual(state.calls[2].body.quota, { whatsapp: 0, ai: 0 }, 'habis -> 0/0');
}

// Env kosong: fallback jujur, tanpa panggilan, manual tidak disentuh.
{
  const { deps, state } = mockDeps({ secret: '' });
  const r = await ensureHubProvisioning(tenant(), { deps });
  assert.equal(r.status, 'unavailable');
  assert.equal(r.message, PROVISIONING_UNAVAILABLE_MESSAGE);
  assert.equal(state.calls.length, 0);
  const manual = mockDeps({
    secret: '', connection: { source: 'manual', apiKeyLast4: '9999' },
  });
  const r2 = await ensureHubProvisioning(tenant(), { deps: manual.deps });
  assert.equal(r2.status, 'manual');
  assert.equal(manual.state.connection.apiKeyLast4, '9999');
}

// Koneksi manual existing tidak ditimpa diam-diam; eksplisit boleh.
{
  const { deps, state } = mockDeps({
    connection: { source: 'manual', apiKeyLast4: '9999' },
  });
  const r = await ensureHubProvisioning(tenant(), { deps });
  assert.equal(r.status, 'manual');
  assert.equal(state.calls.length, 0, 'manual tidak ditimpa tanpa tombol eksplisit');
  const r2 = await ensureHubProvisioning(tenant(), { deps, explicit: true });
  assert.equal(r2.status, 'provisioned');
  assert.equal(state.connection.source, 'provisioning');
}

// Kegagalan API: koneksi lama tetap, sinkron tertunda jujur.
{
  const { deps, state } = mockDeps({
    connection: { ...syncedConn, apiKeyLast4: '7890' },
    respond: async () => ({ status: 503, json: async () => ({}) }),
  });
  const r = await ensureHubProvisioning(
    tenant({ subscriptionPlan: 'starter', subscriptionBilling: 'monthly' }), { deps });
  assert.equal(r.status, 'unavailable');
  assert.equal(r.syncPending, true);
  assert.equal(state.connection.apiKeyLast4, '7890', 'kredensial lama tidak diubah');
  assert.equal(state.saved.length, 0);
}

console.log('test-provisioning: OK');
