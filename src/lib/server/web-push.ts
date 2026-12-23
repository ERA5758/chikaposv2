import crypto from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import { PUSH_APP_ID, VAPID_PUBLIC_KEY, VAPID_SUBJECT } from '@/lib/vapid-public';

// Pengiriman Web Push tanpa dependensi tambahan: VAPID JWT ES256
// (RFC 8292) + enkripsi payload aes128gcm (RFC 8291) memakai Node
// crypto. Private key dibaca dari env VAPID_PRIVATE_KEY (nilai "d"
// JWK base64url, atau PEM PKCS8); env kosong = push dilewati diam-diam
// agar order/top-up tidak pernah gagal gara-gara notifikasi.
//
// Subscription disimpan Admin SDK di koleksi root `pushSubscriptions`
// dengan field app ('retail'/'fnb') karena Firebase project bersama:
// server hanya mengirim ke subscription aplikasinya sendiri.

export interface PushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

interface StoredSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  app?: string;
}

export interface PushResult {
  sent: number;
  failed: number;
  total: number;
  skipped: boolean;
}

const b64url = (buf: Buffer) => buf.toString('base64url');
const fromB64url = (s: string) => Buffer.from(s, 'base64url');

export function isPushConfigured(): boolean {
  return Boolean(process.env.VAPID_PRIVATE_KEY?.trim());
}

function vapidPrivateKeyObject() {
  const raw = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!raw) return null;
  if (raw.includes('BEGIN')) {
    return crypto.createPrivateKey(raw.replace(/\\n/g, '\n'));
  }
  // Nilai "d" JWK; x/y diturunkan dari kunci publik pasangan ini.
  const pub = fromB64url(VAPID_PUBLIC_KEY);
  return crypto.createPrivateKey({
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: raw,
      x: b64url(pub.subarray(1, 33)),
      y: b64url(pub.subarray(33, 65)),
    },
    format: 'jwk',
  } as any);
}

export function buildVapidJwt(endpoint: string): string {
  const key = vapidPrivateKeyObject();
  if (!key) throw new Error('VAPID_PRIVATE_KEY belum diatur di server.');
  const header = b64url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = b64url(
    Buffer.from(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: VAPID_SUBJECT,
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const signature = crypto.sign('sha256', Buffer.from(signingInput), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  return `${signingInput}.${b64url(signature)}`;
}

/** Enkripsi payload RFC 8291 (aes128gcm), tanpa library web-push. */
export function encryptPushPayload(
  keys: { p256dh: string; auth: string },
  payload: string,
): Buffer {
  const uaPublic = fromB64url(keys.p256dh);
  const authSecret = fromB64url(keys.auth);
  const ecdh = crypto.createECDH('prime256v1');
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);

  const hmac = (key: Buffer, data: Buffer) =>
    crypto.createHmac('sha256', key).update(data).digest();

  const prkKey = hmac(authSecret, shared);
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0', 'utf8'),
    uaPublic,
    asPublic,
  ]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([1])]));

  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), Buffer.from([1])]),
  ).subarray(0, 16);
  const nonce = hmac(
    prk,
    Buffer.concat([Buffer.from('Content-Encoding: nonce\0', 'utf8'), Buffer.from([1])]),
  ).subarray(0, 12);

  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(payload, 'utf8'), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, ciphertext]);
}

async function sendOne(sub: StoredSubscription, payload: PushPayload): Promise<number> {
  const body = encryptPushPayload(sub.keys, JSON.stringify(payload));
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: `vapid t=${buildVapidJwt(sub.endpoint)}, k=${VAPID_PUBLIC_KEY}`,
      TTL: '86400',
      Urgency: 'high',
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
    },
    body: new Uint8Array(body),
    signal: AbortSignal.timeout(8000),
  });
  return res.status;
}

async function pushTo(
  db: Firestore,
  field: 'storeId' | 'uid',
  value: string,
  payload: PushPayload,
): Promise<PushResult> {
  if (!isPushConfigured() || !value) {
    return { sent: 0, failed: 0, total: 0, skipped: true };
  }
  try {
    const snap = await db.collection('pushSubscriptions').where(field, '==', value).get();
    const docs = snap.docs.filter((d) => {
      const data = d.data();
      return (
        data?.app === PUSH_APP_ID &&
        typeof data?.endpoint === 'string' &&
        typeof data?.keys?.p256dh === 'string' &&
        typeof data?.keys?.auth === 'string'
      );
    });
    let sent = 0;
    let failed = 0;
    await Promise.all(
      docs.map(async (d) => {
        try {
          const status = await sendOne(d.data() as StoredSubscription, payload);
          if (status === 404 || status === 410) {
            // Subscription mati (aplikasi dihapus/izin dicabut): bersihkan.
            await d.ref.delete().catch(() => {});
            failed += 1;
          } else if (status >= 200 && status < 300) {
            sent += 1;
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }),
    );
    return { sent, failed, total: docs.length, skipped: false };
  } catch (error) {
    console.error('Web Push gagal dikirim:', error);
    return { sent: 0, failed: 0, total: 0, skipped: false };
  }
}

/** Push ke semua perangkat staf toko (admin/kasir yang mengaktifkan). */
export function pushToStore(db: Firestore, storeId: string, payload: PushPayload) {
  return pushTo(db, 'storeId', storeId, payload);
}

/** Push ke semua perangkat satu pengguna. */
export function pushToUser(db: Firestore, uid: string, payload: PushPayload) {
  return pushTo(db, 'uid', uid, payload);
}

export function subscriptionDocId(endpoint: string): string {
  return crypto.createHash('sha256').update(endpoint).digest('hex');
}

export class PushAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Pola auth repo ini: Bearer ID token Firebase + dokumen users/{uid}. */
export async function requirePushUser(req: Request) {
  const { auth, db } = getFirebaseAdmin();
  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    throw new PushAuthError('Unauthorized: Missing or invalid token', 401);
  }
  let decoded;
  try {
    decoded = await auth.verifyIdToken(authorization.split('Bearer ')[1]);
  } catch {
    throw new PushAuthError('Unauthorized: token tidak valid', 401);
  }
  const userDoc = await db.collection('users').doc(decoded.uid).get();
  const user = userDoc.data() as any;
  return {
    db,
    uid: decoded.uid,
    role: String(user?.role || (decoded as any).role || ''),
    storeId: (user?.storeId || null) as string | null,
  };
}
