// Endpoint server-to-server POST /api/wa-signup (Chika POS Retail).
//
// Dipanggil AI CS Mira Hub sesudah pelanggan memilih aplikasi lewat
// chat WhatsApp: akun + toko trial 14 hari dibuat di sini, pelanggan
// menerima tautan set-password (generatePasswordResetLink) dan
// menentukan kata sandinya sendiri. Kata sandi acak awal tidak pernah
// dikirim/disimpan terbaca; tautan set-password tidak pernah dicatat
// ke log maupun Firestore.
//
// Jalur toko SAMA seperti registrasi normal (POST /api/register):
// user Firebase Auth role admin, dokumen stores/<uid> trial Growth
// 14 hari storeType 'retail', dokumen users/<uid>, bonus token toko
// baru, lalu provisioning MiraHub otomatis best-effort
// (syncHubProvisioningForStore, idempotent, kuota mengikuti paket;
// kegagalan provisioning tidak menggagalkan signup dan dicoba lagi
// saat admin membuka Pengaturan -> Koneksi).
//
// Anti-abuse / idempotensi (Firestore, server-only; rules catch-all
// menolak klien):
// - wa_signups/<sha256(idempotencyKey)>: klaim + status
//   pending|created|linked|rejected, email, waNumber, uid/storeId.
//   Tanpa kata sandi/tautan.
// - waSignupLocks/<waNumber>: satu nomor WA hanya satu trial retail;
//   email berbeda -> wa_trial_exists.
// - Batas pembuatan per hari (WA_SIGNUP_DAILY_LIMIT, default 100).
//
// Keamanan: header x-wa-signup-secret dibandingkan timing-safe
// terhadap env WA_SIGNUP_SECRET. Env kosong -> 503 not_configured,
// secret salah/kosong -> 401 unauthorized, keduanya sebelum body
// divalidasi dan sebelum Firebase disentuh.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const WA_SIGNUP_APP = 'chika-retail';
export const WA_SIGNUP_TRIAL_DAYS = 14;
export const WA_SIGNUP_DEFAULT_DAILY_LIMIT = 100;

export interface WaSignupInput {
  businessName: string;
  email: string;
  waNumber: string;
  idempotencyKey: string;
}

export type WaSignupValidation =
  | { ok: true; value: WaSignupInput }
  | { ok: false; error: 'invalid_name' | 'invalid_email' | 'invalid_wa' };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Nomor WA Indonesia format digit internasional: 628 + 7..12 digit.
const WA_RE = /^628\d{7,12}$/;

export function normalizeWaNumber(raw: unknown): string {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.startsWith('0')) return `62${digits.slice(1)}`;
  if (digits.startsWith('8')) return `62${digits}`;
  return digits;
}

export function validateWaSignupInput(body: unknown): WaSignupValidation {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const businessName = String(b.businessName ?? '').trim().replace(/\s+/g, ' ');
  if (businessName.length < 2 || businessName.length > 100) {
    return { ok: false, error: 'invalid_name' };
  }
  const email = String(b.email ?? '').trim().toLowerCase();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: 'invalid_email' };
  }
  const waNumber = normalizeWaNumber(b.waNumber);
  if (!WA_RE.test(waNumber)) {
    return { ok: false, error: 'invalid_wa' };
  }
  let idempotencyKey = String(b.idempotencyKey ?? '').trim();
  if (!idempotencyKey) {
    // Pemanggil wajib mengirim kunci; bila kosong, turunkan kunci
    // deterministik dari email+WA agar pengulangan tetap idempotent
    // dan tidak membuat toko dobel.
    idempotencyKey = `derived:${email}:${waNumber}`;
  }
  if (idempotencyKey.length > 200) {
    idempotencyKey = createHash('sha256').update(idempotencyKey).digest('hex');
  }
  return { ok: true, value: { businessName, email, waNumber, idempotencyKey } };
}

/** Perbandingan secret timing-safe (hash dulu agar panjang sama). */
export function timingSafeSecretEqual(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = createHash('sha256').update(provided).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function idempotencyDocId(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex');
}

/** Awal hari Asia/Jakarta (WIB, UTC+7 tanpa DST) dalam epoch ms. */
export function startOfJakartaDayMs(nowMs: number): number {
  const shifted = nowMs + 7 * 60 * 60 * 1000;
  return Math.floor(shifted / 86_400_000) * 86_400_000 - 7 * 60 * 60 * 1000;
}

export interface WaSignupRecord {
  status: 'pending' | 'created' | 'linked' | 'rejected';
  email: string;
  waNumber: string;
  businessName: string;
  uid?: string;
  storeId?: string;
  trialEndsAt?: string;
  createdAtMs: number;
}

export interface WaSignupAccount {
  uid: string;
  email: string;
  whatsapp: string;
  storeId: string;
  hasRetailStore: boolean;
  trialEndsAt?: string;
}

export interface WaSignupDeps {
  getSignupByKey: (docId: string) => Promise<WaSignupRecord | null>;
  /** Signup non-rejected paling awal untuk nomor WA ini. */
  findSignupByWa: (waNumber: string) => Promise<WaSignupRecord | null>;
  getWaLock: (waNumber: string) => Promise<{ email: string } | null>;
  findAccountByEmail: (email: string) => Promise<WaSignupAccount | null>;
  /** Akun admin toko retail yang whatsapp-nya nomor ini. */
  findRetailAccountsByWa: (waNumber: string) => Promise<WaSignupAccount[]>;
  countSignupsSince: (sinceMs: number) => Promise<number>;
  /** Klaim dokumen signup; mengembalikan record existing bila sudah ada. */
  claimSignup: (docId: string, record: WaSignupRecord) => Promise<WaSignupRecord>;
  updateSignup: (docId: string, fields: Partial<WaSignupRecord>) => Promise<void>;
  /** Klaim kunci WA: 'claimed' baru, 'same' email sama, 'other' email beda. */
  claimWaLock: (
    waNumber: string, email: string, docId: string,
  ) => Promise<'claimed' | 'same' | 'other'>;
  /**
   * Buat user+toko trial jalur registrasi normal. Idempotent untuk
   * resume: user/toko yang sudah terbuat dari klaim pending yang sama
   * dipakai ulang, tidak didobelkan. Melempar error berkode
   * 'email_registered' bila email milik akun/toko lain.
   */
  createRetailAccount: (input: {
    businessName: string; email: string; waNumber: string; trialEndsAt: string;
  }) => Promise<{ uid: string; storeId: string; trialEndsAt: string; existed?: boolean }>;
  /** Provisioning MiraHub best-effort; tidak boleh melempar. */
  provisionStore: (storeId: string) => Promise<void>;
  generateSetPasswordLink: (email: string, loginUrl: string) => Promise<string>;
  now: () => number;
}

export interface WaSignupResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

function fail(httpStatus: number, error: string): WaSignupResult {
  return { httpStatus, body: { ok: false, error } };
}

function success(
  status: 'created' | 'already_created' | 'reset_link',
  loginUrl: string,
  setPasswordLink: string,
  trialEndsAt?: string,
): WaSignupResult {
  return {
    httpStatus: 200,
    body: {
      ok: true,
      status,
      app: WA_SIGNUP_APP,
      loginUrl,
      setPasswordLink,
      ...(trialEndsAt ? { trialEndsAt } : {}),
    },
  };
}

export interface HandleWaSignupOptions {
  secretHeader: string | null | undefined;
  envSecret: string | undefined;
  loginUrl: string;
  dailyLimit?: number;
  deps?: WaSignupDeps;
}

export async function handleWaSignup(
  body: unknown,
  options: HandleWaSignupOptions,
): Promise<WaSignupResult> {
  const envSecret = (options.envSecret || '').trim();
  if (!envSecret) return fail(503, 'not_configured');
  if (!timingSafeSecretEqual(String(options.secretHeader || ''), envSecret)) {
    return fail(401, 'unauthorized');
  }

  const validation = validateWaSignupInput(body);
  if (!validation.ok) return fail(400, validation.error);
  const { businessName, email, waNumber, idempotencyKey } = validation.value;
  const docId = idempotencyDocId(idempotencyKey);
  const loginUrl = options.loginUrl;

  try {
    const deps = options.deps || (await defaultDeps());
    const nowMs = deps.now();

    // 1. IdempotencyKey yang sama diulang.
    const existing = await deps.getSignupByKey(docId);
    if (existing && existing.status !== 'rejected') {
      if (existing.email !== email || existing.waNumber !== waNumber) {
        return fail(409, 'idempotency_conflict');
      }
      if (existing.status === 'created') {
        if (existing.storeId) await deps.provisionStore(existing.storeId);
        const link = await deps.generateSetPasswordLink(email, loginUrl);
        return success('already_created', loginUrl, link, existing.trialEndsAt);
      }
      if (existing.status === 'linked') {
        const link = await deps.generateSetPasswordLink(email, loginUrl);
        return success('reset_link', loginUrl, link, existing.trialEndsAt);
      }
      // pending: percobaan sebelumnya berhenti di tengah jalan ->
      // lanjutkan pembuatan di bawah (resume), jangan buat dobel.
      return await createAndRespond(deps, {
        docId, businessName, email, waNumber, loginUrl, nowMs,
        alreadyClaimed: true,
      });
    }

    // 2. WA sudah terikat trial/akun retail dengan email berbeda.
    const [waLock, waSignup, waAccounts] = await Promise.all([
      deps.getWaLock(waNumber),
      deps.findSignupByWa(waNumber),
      deps.findRetailAccountsByWa(waNumber),
    ]);
    if ((waLock && waLock.email !== email)
      || (waSignup && waSignup.email !== email)
      || waAccounts.some((a) => a.email !== email)) {
      return fail(429, 'wa_trial_exists');
    }

    // 3. Email sudah terdaftar.
    const account = await deps.findAccountByEmail(email);
    if (account) {
      const waBound = account.hasRetailStore
        && (normalizeWaNumber(account.whatsapp) === waNumber
          || waAccounts.some((a) => a.uid === account.uid)
          || (waSignup !== null && waSignup.email === email)
          || (waLock !== null && waLock.email === email));
      if (!waBound) {
        // Tanpa tautan: jangan bocorkan akses akun orang lain.
        return fail(409, 'email_registered');
      }
      // Ikat WA ke akun ini agar trial email lain tetap tertolak
      // walau field whatsapp toko nanti berubah.
      await deps.claimWaLock(waNumber, email, docId).catch(() => 'same' as const);
      if (account.storeId) await deps.provisionStore(account.storeId);
      const link = await deps.generateSetPasswordLink(email, loginUrl);
      return success('reset_link', loginUrl, link, account.trialEndsAt);
    }

    // 4. Batas pembuatan per hari.
    const dailyLimit = Math.min(
      1000,
      Math.max(1, options.dailyLimit || WA_SIGNUP_DEFAULT_DAILY_LIMIT),
    );
    const todayCount = await deps.countSignupsSince(startOfJakartaDayMs(nowMs));
    if (todayCount >= dailyLimit) return fail(429, 'rate_limited');

    // 5. Klaim idempotensi, lalu buat akun.
    const claimed = await deps.claimSignup(docId, {
      status: 'pending',
      email,
      waNumber,
      businessName,
      createdAtMs: nowMs,
    });
    if (claimed.email !== email || claimed.waNumber !== waNumber) {
      return fail(409, 'idempotency_conflict');
    }
    if (claimed.status === 'created') {
      if (claimed.storeId) await deps.provisionStore(claimed.storeId);
      const link = await deps.generateSetPasswordLink(email, loginUrl);
      return success('already_created', loginUrl, link, claimed.trialEndsAt);
    }
    if (claimed.status === 'linked') {
      const link = await deps.generateSetPasswordLink(email, loginUrl);
      return success('reset_link', loginUrl, link, claimed.trialEndsAt);
    }
    if (claimed.status === 'rejected') {
      // Klaim lama ditolak (mis. balapan WA); buat klaim pending baru
      // hanya bila pemeriksaan di atas barusan lolos.
      await deps.updateSignup(docId, {
        status: 'pending', email, waNumber, businessName, createdAtMs: nowMs,
      });
    }
    return await createAndRespond(deps, {
      docId, businessName, email, waNumber, loginUrl, nowMs,
      alreadyClaimed: true,
    });
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === 'email_registered') return fail(409, 'email_registered');
    // Jangan catat body/tautan/kata sandi; cukup kode error.
    console.error('wa-signup gagal:', code || 'internal');
    return fail(500, 'internal');
  }
}

async function createAndRespond(
  deps: WaSignupDeps,
  args: {
    docId: string; businessName: string; email: string;
    waNumber: string; loginUrl: string; nowMs: number;
    alreadyClaimed: boolean;
  },
): Promise<WaSignupResult> {
  const { docId, businessName, email, waNumber, loginUrl, nowMs } = args;

  // Kunci WA diklaim sebelum akun dibuat agar dua email berbeda
  // dengan WA sama yang balapan tidak sama-sama dapat trial.
  const lock = await deps.claimWaLock(waNumber, email, docId);
  if (lock === 'other') {
    await deps.updateSignup(docId, { status: 'rejected' }).catch(() => undefined);
    return fail(429, 'wa_trial_exists');
  }

  const trialEndsAt = new Date(
    nowMs + WA_SIGNUP_TRIAL_DAYS * 24 * 60 * 60 * 1000,
  ).toISOString();

  let created: { uid: string; storeId: string; trialEndsAt: string; existed?: boolean };
  try {
    created = await deps.createRetailAccount({
      businessName, email, waNumber, trialEndsAt,
    });
  } catch (error) {
    if ((error as { code?: string })?.code === 'email_registered') {
      // Balapan: email keburu terdaftar jalur lain. Beri tautan reset
      // hanya bila WA ini memang terikat akun email tersebut.
      const account = await deps.findAccountByEmail(email).catch(() => null);
      const waAccounts = await deps.findRetailAccountsByWa(waNumber)
        .catch(() => [] as WaSignupAccount[]);
      const waBound = Boolean(account?.hasRetailStore)
        && (normalizeWaNumber(account?.whatsapp) === waNumber
          || waAccounts.some((a) => a.uid === account?.uid));
      if (account && waBound) {
        await deps.updateSignup(docId, {
          status: 'linked',
          uid: account.uid,
          storeId: account.storeId,
          trialEndsAt: account.trialEndsAt,
        }).catch(() => undefined);
        if (account.storeId) await deps.provisionStore(account.storeId);
        const link = await deps.generateSetPasswordLink(email, loginUrl);
        return success('reset_link', loginUrl, link, account.trialEndsAt);
      }
      await deps.updateSignup(docId, { status: 'rejected' }).catch(() => undefined);
      return fail(409, 'email_registered');
    }
    // Kegagalan lain: status tetap pending agar pengulangan dengan
    // idempotencyKey yang sama me-resume, bukan membuat dobel.
    throw error;
  }

  await deps.updateSignup(docId, {
    status: 'created',
    uid: created.uid,
    storeId: created.storeId,
    trialEndsAt: created.trialEndsAt,
  });
  await deps.provisionStore(created.storeId);
  const link = await deps.generateSetPasswordLink(email, loginUrl);
  return success(created.existed ? 'already_created' : 'created', loginUrl, link, created.trialEndsAt);
}

// ---------------------------------------------------------------------
// Adapter Firebase Admin (impor dinamis agar modul inti bisa dites
// dengan mock tanpa Firestore, pola yang sama seperti provisioning).
// ---------------------------------------------------------------------

async function defaultDeps(): Promise<WaSignupDeps> {
  const { getFirebaseAdmin } = await import('./firebase-admin');
  const { auth, db } = getFirebaseAdmin();
  const signups = db.collection('wa_signups');
  const locks = db.collection('waSignupLocks');

  const toRecord = (data: Record<string, unknown> | undefined): WaSignupRecord | null => {
    if (!data) return null;
    return {
      status: (data.status as WaSignupRecord['status']) || 'pending',
      email: String(data.email || ''),
      waNumber: String(data.waNumber || ''),
      businessName: String(data.businessName || ''),
      uid: data.uid ? String(data.uid) : undefined,
      storeId: data.storeId ? String(data.storeId) : undefined,
      trialEndsAt: data.trialEndsAt ? String(data.trialEndsAt) : undefined,
      createdAtMs: typeof data.createdAtMs === 'number' ? data.createdAtMs : 0,
    };
  };

  const loadAccount = async (
    uid: string, email: string,
  ): Promise<WaSignupAccount> => {
    const userSnap = await db.collection('users').doc(uid).get();
    const user = userSnap.data() ?? {};
    const storeId = String(user.storeId || uid);
    const storeSnap = await db.collection('stores').doc(storeId).get();
    const store = storeSnap.data() ?? {};
    // Firebase Chika dipakai bersama beberapa aplikasi; toko retail
    // adalah storeType 'retail' (toko lama tanpa storeType = retail).
    const hasRetailStore = storeSnap.exists
      && (!store.storeType || store.storeType === 'retail');
    return {
      uid,
      email: String(user.email || email).trim().toLowerCase(),
      whatsapp: String(user.whatsapp || ''),
      storeId: hasRetailStore ? storeId : '',
      hasRetailStore,
      trialEndsAt: hasRetailStore && store.subscriptionBilling === 'trial'
        && store.subscriptionExpiry
        ? String(store.subscriptionExpiry)
        : undefined,
    };
  };

  return {
    now: () => Date.now(),

    async getSignupByKey(docId) {
      const snap = await signups.doc(docId).get();
      return snap.exists ? toRecord(snap.data()) : null;
    },

    async findSignupByWa(waNumber) {
      const snap = await signups.where('waNumber', '==', waNumber).limit(10).get();
      const records = snap.docs
        .map((d) => toRecord(d.data()))
        .filter((r): r is WaSignupRecord => Boolean(r) && r!.status !== 'rejected')
        .sort((a, b) => a.createdAtMs - b.createdAtMs);
      return records[0] ?? null;
    },

    async getWaLock(waNumber) {
      const snap = await locks.doc(waNumber).get();
      if (!snap.exists) return null;
      return { email: String(snap.data()?.email || '') };
    },

    async findAccountByEmail(email) {
      let userRecord;
      try {
        userRecord = await auth.getUserByEmail(email);
      } catch (error) {
        if ((error as { code?: string })?.code === 'auth/user-not-found') return null;
        throw error;
      }
      return loadAccount(userRecord.uid, email);
    },

    async findRetailAccountsByWa(waNumber) {
      const variants = [waNumber, `0${waNumber.slice(2)}`, `+${waNumber}`];
      const snap = await db.collection('users')
        .where('whatsapp', 'in', variants).limit(10).get();
      const accounts: WaSignupAccount[] = [];
      for (const doc of snap.docs) {
        const data = doc.data() ?? {};
        if (data.role && data.role !== 'admin') continue;
        const account = await loadAccount(
          doc.id, String(data.email || ''),
        );
        if (account.hasRetailStore) accounts.push(account);
      }
      return accounts;
    },

    async countSignupsSince(sinceMs) {
      const snap = await signups
        .where('createdAtMs', '>=', sinceMs).limit(500).get();
      return snap.docs.filter((d) => {
        const status = d.data()?.status;
        return status === 'pending' || status === 'created';
      }).length;
    },

    async claimSignup(docId, record) {
      const ref = signups.doc(docId);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) return toRecord(snap.data()) as WaSignupRecord;
        tx.set(ref, { ...record, app: WA_SIGNUP_APP, updatedAtMs: Date.now() });
        return record;
      });
    },

    async updateSignup(docId, fields) {
      await signups.doc(docId).set(
        { ...fields, app: WA_SIGNUP_APP, updatedAtMs: Date.now() },
        { merge: true },
      );
    },

    async claimWaLock(waNumber, email, docId) {
      const ref = locks.doc(waNumber);
      return db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) {
          return String(snap.data()?.email || '') === email
            ? 'same' as const
            : 'other' as const;
        }
        tx.set(ref, {
          email, waNumber, signupDocId: docId, app: WA_SIGNUP_APP,
          createdAtMs: Date.now(),
        });
        return 'claimed' as const;
      });
    },

    async createRetailAccount({ businessName, email, waNumber, trialEndsAt }) {
      const { getTransactionFeeSettings } = await import('./app-settings');
      const feeSettings = await getTransactionFeeSettings();
      const bonusTokens = feeSettings.newStoreBonusTokens || 0;

      // Kata sandi acak kuat; tidak dikirim, tidak disimpan terbaca,
      // pelanggan menggantinya lewat tautan set-password.
      const randomPassword = `${randomBytes(32).toString('base64url')}!aA1`;
      let uid: string;
      let isNewUser = false;
      try {
        const userRecord = await auth.createUser({
          email, password: randomPassword, displayName: businessName,
        });
        uid = userRecord.uid;
        isNewUser = true;
      } catch (error) {
        if ((error as { code?: string })?.code !== 'auth/email-already-exists') {
          throw error;
        }
        // Resume sesudah berhenti di tengah jalan / balapan registrasi:
        // pakai user yang sudah ada, toko dicek di bawah.
        const existingUser = await auth.getUserByEmail(email);
        uid = existingUser.uid;
        if (!existingUser.customClaims
          || Object.keys(existingUser.customClaims).length === 0) {
          await auth.setCustomUserClaims(uid, { role: 'admin' });
        }
      }
      if (isNewUser) {
        await auth.setCustomUserClaims(uid, { role: 'admin' });
      }

      const storeId = uid;
      const storeRef = db.collection('stores').doc(storeId);
      const userRef = db.collection('users').doc(uid);
      const [storeSnap, userSnap] = await Promise.all([
        storeRef.get(), userRef.get(),
      ]);
      if (storeSnap.exists) {
        const store = storeSnap.data() ?? {};
        const isRetail = !store.storeType || store.storeType === 'retail';
        const isAdmin = Array.isArray(store.adminUids)
          && store.adminUids.includes(uid);
        const boundWhatsapp = normalizeWaNumber(userSnap.data()?.whatsapp);
        if (!isRetail || !isAdmin || boundWhatsapp !== waNumber) {
          // Toko existing hanya boleh di-resume bila WA ini memang
          // terikat akunnya; selain itu jangan beri tautan apa pun.
          throw Object.assign(new Error('email_registered'), {
            code: 'email_registered',
          });
        }
        // Toko sudah terbuat (resume): jangan timpa/dobelkan.
        return {
          uid,
          storeId,
          existed: true,
          trialEndsAt: store.subscriptionBilling === 'trial'
            && store.subscriptionExpiry
            ? String(store.subscriptionExpiry)
            : trialEndsAt,
        };
      }
      if (userSnap.exists && !isNewUser) {
        // Dokumen user ada tetapi toko retail tidak: akun milik
        // aplikasi/alur lain, jangan diambil alih.
        throw Object.assign(new Error('email_registered'), {
          code: 'email_registered',
        });
      }

      const catalogSlug = `${businessName.toLowerCase()
        .replace(/\s+/g, '-')
        .replace(/[^\w-]+/g, '')
        .replace(/--+/g, '-')
        .replace(/^-+/, '')
        .replace(/-+$/, '') || 'toko'}-${randomBytes(4).toString('hex').slice(0, 5)}`;

      const batch = db.batch();
      // Field toko sama seperti POST /api/register (trial Growth
      // 14 hari); lokasi belum diketahui dari chat WA.
      batch.set(storeRef, {
        name: businessName,
        location: '',
        pradanaTokenBalance: bonusTokens,
        subscriptionPlan: 'growth',
        subscriptionBilling: 'trial',
        subscriptionOutlets: 1,
        subscriptionExpiry: trialEndsAt,
        catalogSubscriptionExpiry: trialEndsAt,
        isCatalogPublished: true,
        hasUsedTrial14: true,
        usagePeriod: new Date().toISOString().slice(0, 7),
        whatsappUsedThisPeriod: 0,
        aiUsedThisPeriod: 0,
        adminUids: [uid],
        createdAt: new Date().toISOString(),
        transactionCounter: 0,
        firstTransactionDate: null,
        referralCode: '',
        catalogSlug,
        storeType: 'retail',
        signupSource: 'wa-signup',
      });
      batch.set(userRef, {
        name: businessName,
        email,
        whatsapp: waNumber,
        role: 'admin',
        status: 'active',
        storeId,
      });
      try {
        await batch.commit();
      } catch (error) {
        if (isNewUser) {
          await auth.deleteUser(uid).catch(() => undefined);
        }
        throw error;
      }
      return { uid, storeId, trialEndsAt };
    },

    async provisionStore(storeId) {
      try {
        const { syncHubProvisioningForStore } = await import('./provisioning');
        await syncHubProvisioningForStore(db, storeId);
      } catch {
        // Best-effort seperti registrasi normal; dicoba lagi saat
        // admin membuka Pengaturan -> Koneksi.
      }
    },

    async generateSetPasswordLink(email, loginUrl) {
      return auth.generatePasswordResetLink(email, { url: loginUrl });
    },
  };
}
