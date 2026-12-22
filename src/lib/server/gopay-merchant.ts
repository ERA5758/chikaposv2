import { randomUUID } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import {
  normalizeGopayMerchantMutation,
  type GopayMerchantMutation,
} from '@/lib/gopay-mutation';

// Klien GoPay Merchant untuk polling mutasi top-up QRIS, diadaptasi dari
// implementasi MiraTrade (merchant yang sama). Sesi login OTP disimpan
// di koleksi platformSecrets yang ditolak rules klien; hanya Admin SDK
// yang bisa membacanya. Token tidak pernah dikirim ke klien/chat.

// Bukti live 21-22 Des 2026: POST /goid/login/request ke host portal
// ditolak HTTP 404 (endpoint tidak ada di sana), sedangkan ke
// api.gobiz.co.id endpoint menjawab (400 validasi untuk permintaan
// tidak valid). Jadi auth base = api.gobiz.co.id, sama seperti
// MiraTrade terbaru; Origin/Referer tetap portal.
const AUTH_BASE = 'https://api.gobiz.co.id';
const PORTAL_ORIGIN = 'https://portal.gofoodmerchant.co.id';
const ANALYTICS_BASE = 'https://api.gojekapi.com';
const CLIENT_ID = 'go-biz-web-new';
const APP_VERSION_FALLBACK = 'platform-v3.133.0-d6701fe1';

const SESSION_DOC = 'gopaySession';
const OTP_DOC = 'gopayOtp';
const POLL_DOC = 'gopayPoll';

interface GopaySession {
  accessToken: string;
  refreshToken: string;
  updatedAtMs: number;
}

export async function getGopayMerchantId(db: Firestore): Promise<string> {
  const fromEnv = String(process.env.GOPAY_MERCHANT_ID || '').trim();
  if (fromEnv) return fromEnv;
  const snap = await db.collection('appSettings').doc('qrisConfig').get();
  return String(snap.data()?.merchantId || '').trim();
}

async function loadSession(db: Firestore): Promise<GopaySession | null> {
  const snap = await db.collection('platformSecrets').doc(SESSION_DOC).get();
  const data = snap.data();
  if (data?.accessToken) {
    return {
      accessToken: data.accessToken,
      refreshToken: data.refreshToken || '',
      updatedAtMs: data.updatedAtMs || 0,
    };
  }
  const accessToken = String(process.env.GOPAY_ACCESS_TOKEN || '').trim();
  if (accessToken) {
    return {
      accessToken,
      refreshToken: String(process.env.GOPAY_REFRESH_TOKEN || '').trim(),
      updatedAtMs: 0,
    };
  }
  return null;
}

async function saveSession(db: Firestore, session: GopaySession): Promise<void> {
  await db.collection('platformSecrets').doc(SESSION_DOC).set(session);
}

export async function gopaySessionStatus(db: Firestore) {
  const [session, merchantId] = await Promise.all([loadSession(db), getGopayMerchantId(db)]);
  const pollSnap = await db.collection('platformSecrets').doc(POLL_DOC).get();
  return {
    hasSession: Boolean(session?.accessToken),
    sessionUpdatedAt: session?.updatedAtMs ? new Date(session.updatedAtMs).toISOString() : null,
    merchantIdConfigured: Boolean(merchantId),
    lastPollAt: pollSnap.data()?.lastPollAtMs
      ? new Date(pollSnap.data()!.lastPollAtMs).toISOString()
      : null,
    lastPollError: pollSnap.data()?.lastPollError || '',
  };
}

class GopayClient {
  private deviceId = randomUUID();
  private appVersion = APP_VERSION_FALLBACK;
  private appVersionFetchedAtMs = 0;

  constructor(private db: Firestore, private session: GopaySession | null) {}

  private headers(authCall: boolean): Record<string, string> {
    const base: Record<string, string> = {
      Accept: 'application/json, text/plain, */*',
      'Accept-Language': 'en-US,en;q=0.9',
      'Authentication-Type': 'go-id',
      'Content-Type': 'application/json',
      Origin: PORTAL_ORIGIN,
      Referer: `${PORTAL_ORIGIN}/`,
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36',
    };
    if (!authCall && this.session?.accessToken) {
      base.Authorization = `Bearer ${this.session.accessToken}`;
    }
    if (authCall) {
      Object.assign(base, {
        'Accept-Language': 'id',
        'Gojek-Country-Code': 'ID',
        'Gojek-Timezone': 'Asia/Jakarta',
        'X-AppVersion': this.appVersion,
        'X-PhoneMake': 'Windows 10 64-bit',
        'X-PhoneModel': 'Chrome 148.0.0.0 on Windows 10 64-bit',
        'X-Platform': 'Web',
        'X-User-Locale': 'en-GB',
        'X-User-Type': 'merchant',
        'x-DeviceOS': 'Web',
        'x-appId': 'go-biz-web-dashboard',
        'x-uniqueid': this.deviceId,
      });
    }
    return base;
  }

  private async requestJson(
    url: string,
    init: { method?: string; body?: unknown; authCall?: boolean },
    timeoutMs = 12000,
  ): Promise<{ ok: boolean; status: number; data: Record<string, unknown> | null }> {
    try {
      const res = await fetch(url, {
        method: init.method || 'GET',
        signal: AbortSignal.timeout(timeoutMs),
        headers: this.headers(Boolean(init.authCall)),
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
      return { ok: res.ok, status: res.status, data };
    } catch {
      return { ok: false, status: 0, data: null };
    }
  }

  private async refreshAppVersion(): Promise<void> {
    if (Date.now() - this.appVersionFetchedAtMs < 6 * 60 * 60 * 1000) return;
    this.appVersionFetchedAtMs = Date.now();
    try {
      const res = await fetch(`${PORTAL_ORIGIN}/`, { signal: AbortSignal.timeout(8000) });
      const html = await res.text();
      const m = html.match(/platform-v[0-9.]+-[a-z0-9]+/);
      if (m) this.appVersion = m[0];
    } catch { /* fallback tetap dipakai */ }
  }

  private otpError(
    status: number,
    action: string,
    channel: 'whatsapp' | 'sms',
    data?: Record<string, unknown> | null,
  ): string {
    const upstream = String(
      (data as any)?.errors?.[0]?.code || (data as any)?.error_code || (data as any)?.code || (data as any)?.error || '',
    ).slice(0, 60);
    const suffix = upstream ? ` Kode hulu: ${upstream}.` : '';
    const raw = JSON.stringify(data || {}).toLowerCase();
    if (/not (found|registered)|tidak terdaftar|unregistered|no account|user_not_found/.test(raw)) {
      return 'Nomor HP ini tidak terdaftar sebagai GoPay Merchant. Pakai nomor yang terdaftar di aplikasi GoPay Merchant.';
    }
    if (status === 404) return `Endpoint login GoPay Merchant berubah (HTTP 404) saat ${action}.${suffix}`;
    if (status === 429) return 'Terlalu banyak permintaan OTP (HTTP 429). Tunggu beberapa menit.';
    if (channel === 'whatsapp' && (status === 400 || status === 401 || status === 403)) {
      return `GoPay Merchant menolak OTP via WhatsApp (HTTP ${status}). Portal resminya memakai OTP SMS; pakai tombol OTP SMS.${suffix}`;
    }
    if (status === 0) return 'Server tidak bisa menghubungi GoPay Merchant.';
    return `GoPay Merchant menolak ${action} (HTTP ${status}).${suffix}`;
  }

  async requestOtp(phoneNumber: string, channel: 'whatsapp' | 'sms') {
    let phone = String(phoneNumber || '').replace(/[\s.\-()]/g, '').replace(/^\+/, '');
    if (phone.startsWith('62') && phone.length > 11) phone = phone.slice(2);
    phone = phone.replace(/^0/, '');
    if (!/^\d{7,15}$/.test(phone)) {
      return { ok: false, message: 'Nomor HP GoPay Merchant tidak valid.' };
    }
    await this.refreshAppVersion();
    this.deviceId = randomUUID();
    const body: Record<string, unknown> = {
      client_id: CLIENT_ID,
      phone_number: phone,
      country_code: '62',
    };
    if (channel === 'whatsapp') body.login_type = 'otp_whatsapp';
    const res = await this.requestJson(`${AUTH_BASE}/goid/login/request`, {
      method: 'POST',
      authCall: true,
      body,
    });
    const data = (res.data?.data || {}) as Record<string, unknown>;
    const otpToken = String(data.otp_token || '');
    if (!res.ok || !otpToken) {
      return { ok: false, message: this.otpError(res.status, `permintaan OTP via ${channel}`, channel, res.data) };
    }
    await this.db.collection('platformSecrets').doc(OTP_DOC).set({
      otpToken,
      deviceId: this.deviceId,
      appVersion: this.appVersion,
      createdAtMs: Date.now(),
    });
    return {
      ok: true,
      message: channel === 'whatsapp'
        ? 'OTP dikirim via WhatsApp ke nomor GoPay Merchant.'
        : 'OTP dikirim via SMS ke nomor GoPay Merchant.',
    };
  }

  async verifyOtp(code: string) {
    const otp = String(code || '').trim();
    const snap = await this.db.collection('platformSecrets').doc(OTP_DOC).get();
    const pending = snap.data();
    if (!/^\d{4,6}$/.test(otp) || !pending?.otpToken) {
      return { ok: false, message: 'Minta OTP dulu, lalu masukkan kodenya.' };
    }
    if (pending.deviceId) this.deviceId = pending.deviceId;
    if (pending.appVersion) this.appVersion = pending.appVersion;
    const res = await this.requestJson(`${AUTH_BASE}/goid/token`, {
      method: 'POST',
      authCall: true,
      body: {
        client_id: CLIENT_ID,
        grant_type: 'otp',
        data: { otp, otp_token: pending.otpToken },
      },
    });
    const tokenData = (res.data?.data || res.data || {}) as Record<string, unknown>;
    const accessToken = String(tokenData.access_token || '');
    if (!res.ok || !accessToken) {
      return { ok: false, message: this.otpError(res.status, 'verifikasi OTP', 'sms', res.data) };
    }
    this.session = {
      accessToken,
      refreshToken: String(tokenData.refresh_token || ''),
      updatedAtMs: Date.now(),
    };
    await saveSession(this.db, this.session);
    await this.db.collection('platformSecrets').doc(OTP_DOC).delete();
    return { ok: true, message: 'Sesi GoPay Merchant tersimpan. Deteksi mutasi aktif.' };
  }

  private async refreshSession(): Promise<boolean> {
    if (!this.session?.refreshToken) return false;
    const res = await this.requestJson(`${AUTH_BASE}/goid/token`, {
      method: 'POST',
      authCall: true,
      body: {
        client_id: CLIENT_ID,
        grant_type: 'refresh_token',
        data: { refresh_token: this.session.refreshToken },
      },
    });
    const tokenData = (res.data?.data || res.data || {}) as Record<string, unknown>;
    const accessToken = String(tokenData.access_token || '');
    if (!res.ok || !accessToken) return false;
    this.session = {
      accessToken,
      refreshToken: String(tokenData.refresh_token || this.session.refreshToken),
      updatedAtMs: Date.now(),
    };
    await saveSession(this.db, this.session);
    return true;
  }

  async fetchMutations(merchantId: string, sinceMs: number): Promise<GopayMerchantMutation[]> {
    if (!this.session?.accessToken) {
      throw new Error('Sesi GoPay Merchant belum login. Login OTP dari panel /superadmin (tab Pengaturan).');
    }
    const params = new URLSearchParams({
      from: '0',
      size: '50',
      statuses: 'SETTLEMENT,CAPTURE',
      payment_types: 'QRIS,GOPAY',
      start_time: new Date(sinceMs).toISOString().replace(/\.\d{3}Z$/, '.000Z'),
      end_time: new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, '.000Z'),
      merchant_ids: merchantId,
    });
    const url = `${ANALYTICS_BASE}/merchant-analytics/v2/merchants/transactions?${params}`;
    let res = await this.requestJson(url, { method: 'GET' });
    if ((res.status === 401 || res.status === 403) && (await this.refreshSession())) {
      res = await this.requestJson(url, { method: 'GET' });
    }
    if (!res.ok || !res.data) {
      throw new Error(
        `Mutasi GoPay Merchant tidak terbaca (HTTP ${res.status}). Sesi mungkin kedaluwarsa; login OTP lagi dari panel /superadmin (tab Pengaturan).`,
      );
    }
    const rows = Array.isArray(res.data.transactions) ? res.data.transactions : [];
    return rows
      .map((row) => normalizeGopayMerchantMutation(row))
      .filter((m): m is GopayMerchantMutation => Boolean(m));
  }
}

export async function gopayRequestOtp(db: Firestore, phone: string, channel: 'whatsapp' | 'sms') {
  return new GopayClient(db, null).requestOtp(phone, channel);
}

export async function gopayVerifyOtp(db: Firestore, code: string) {
  return new GopayClient(db, null).verifyOtp(code);
}

/**
 * Ambil mutasi dengan throttle global maks 1x per 15 detik (sopan ke
 * API privat GoPay, sama seperti MiraTrade). Mengembalikan null bila
 * throttle menahan polling kali ini.
 */
export async function fetchGopayMutationsThrottled(
  db: Firestore,
  sinceMs: number,
): Promise<GopayMerchantMutation[] | null> {
  const merchantId = await getGopayMerchantId(db);
  if (!merchantId) {
    throw new Error('Merchant ID GoPay belum diatur di panel /superadmin (tab Pengaturan, QRIS platform).');
  }

  const pollRef = db.collection('platformSecrets').doc(POLL_DOC);
  const now = Date.now();
  const claimed = await db.runTransaction(async (tx) => {
    const snap = await tx.get(pollRef);
    const last = snap.data()?.lastPollAtMs || 0;
    if (now - last < 15_000) return false;
    tx.set(pollRef, { lastPollAtMs: now, lastPollError: '' }, { merge: true });
    return true;
  });
  if (!claimed) return null;

  try {
    const session = await loadSession(db);
    const mutations = await new GopayClient(db, session).fetchMutations(merchantId, sinceMs);
    await pollRef.set({ lastMutationCount: mutations.length, lastPollError: '' }, { merge: true });
    return mutations;
  } catch (error) {
    await pollRef.set({ lastPollError: (error as Error).message }, { merge: true });
    throw error;
  }
}
