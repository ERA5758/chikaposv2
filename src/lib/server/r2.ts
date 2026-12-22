import crypto from 'crypto';

// Cloudflare R2 (kompatibel S3) untuk file gambar Chika POS Retail.
// Pola sama dengan Chika POS F&B (presigned URL SigV4 manual, tanpa SDK),
// tetapi SEMUA kunci retail berawalan `retail/` supaya tidak tercampur
// dengan objek F&B bila bucket-nya sama:
//   retail/stores/{storeId}/products/{ts}-{uuid}.webp      (publik)
//   retail/stores/{storeId}/qris-images/{ts}-{uuid}.webp   (publik)
//   retail/topups/{storeId}/{ts}-{uuid}.webp|pdf           (privat)
// Bukti top-up privat disimpan di Firestore sebagai `r2://<key>` (bukan
// URL publik) dan hanya dibaca lewat URL bertanda tangan (signProofUrl).
// Env yang dibutuhkan (hosting/Vercel):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
//   R2_PUBLIC_BASE_URL  (URL publik bucket, r2.dev atau domain sendiri)
// Bila env belum lengkap aplikasi otomatis tetap memakai Firebase Storage.

export type R2Config = {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  publicBaseUrl: string;
};

export function getR2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  const bucket = process.env.R2_BUCKET;
  const publicBaseUrl = (process.env.R2_PUBLIC_BASE_URL || '').replace(/\/$/, '');
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket || !publicBaseUrl) {
    return null;
  }
  return { accountId, accessKeyId, secretAccessKey, bucket, publicBaseUrl };
}

export type RetailUploadKind = 'products' | 'qris-images' | 'top-up-proofs';

export const RETAIL_UPLOAD_KINDS: Record<RetailUploadKind, { public: boolean }> = {
  products: { public: true },
  'qris-images': { public: true },
  'top-up-proofs': { public: false },
};

// ID toko dipakai sebagai segmen kunci; batasi karakternya supaya tidak
// bisa menyusupkan path traversal / folder toko lain lewat storeId.
const STORE_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidStoreId(storeId: string): boolean {
  return STORE_ID_PATTERN.test(storeId);
}

/** Kunci objek R2 retail untuk satu unggahan. Selalu di bawah `retail/`. */
export function buildRetailUploadKey(
  kind: RetailUploadKind,
  storeId: string,
  ext: string,
  now: number = Date.now(),
  uuid: string = crypto.randomUUID(),
): string {
  const fileName = `${now}-${uuid}.${ext}`;
  if (kind === 'top-up-proofs') {
    return `retail/topups/${storeId}/${fileName}`;
  }
  return `retail/stores/${storeId}/${kind}/${fileName}`;
}

const PROOF_KEY_PATTERN =
  /^retail\/topups\/([A-Za-z0-9_-]{1,128})\/([A-Za-z0-9][A-Za-z0-9._-]*\.(?:webp|jpg|jpeg|png|pdf))$/;

/**
 * Ambil kunci R2 dari referensi bukti tersimpan (`r2://<key>` atau kunci
 * mentah). Mengembalikan null bila bukan bukti top-up retail yang sah —
 * termasuk kunci F&B / folder lain bila bucket dipakai bersama.
 */
export function parseRetailProofKey(proofRef: string): string | null {
  const key = proofRef.startsWith('r2://') ? proofRef.slice('r2://'.length) : proofRef;
  if (key.includes('..') || key.includes('\\')) return null;
  return PROOF_KEY_PATTERN.test(key) ? key : null;
}

/** storeId pemilik bukti dari referensi `r2://...`, atau null bila tidak sah. */
export function retailProofStoreId(proofRef: string): string | null {
  const key = parseRetailProofKey(proofRef);
  return key ? key.split('/')[2] : null;
}

function hmac(key: Buffer | string, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function sha256Hex(data: string): string {
  return crypto.createHash('sha256').update(data, 'utf8').digest('hex');
}

// RFC3986 encoding per segmen path (S3 tidak meng-encode '/').
function encodePath(key: string): string {
  return key
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

export function presignR2Url(
  cfg: R2Config,
  method: 'PUT' | 'GET',
  key: string,
  expiresSeconds = 600,
  now = new Date(),
): string {
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const region = 'auto';
  const service = 's3';
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;

  const query = new URLSearchParams({
    'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
    'X-Amz-Credential': `${cfg.accessKeyId}/${credentialScope}`,
    'X-Amz-Date': amzDate,
    'X-Amz-Expires': String(expiresSeconds),
    'X-Amz-SignedHeaders': 'host',
  });
  const canonicalUri = `/${cfg.bucket}/${encodePath(key)}`;
  const canonicalRequest = [
    method,
    canonicalUri,
    query.toString(),
    `host:${host}\n`,
    'host',
    'UNSIGNED-PAYLOAD',
  ].join('\n');

  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n');

  const kDate = hmac(`AWS4${cfg.secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, 'aws4_request');
  const signature = crypto
    .createHmac('sha256', kSigning)
    .update(stringToSign, 'utf8')
    .digest('hex');

  return `https://${host}${canonicalUri}?${query.toString()}&X-Amz-Signature=${signature}`;
}

export function r2PublicUrl(cfg: R2Config, key: string): string {
  return `${cfg.publicBaseUrl}/${encodePath(key)}`;
}

/**
 * URL baca sementara untuk bukti top-up privat retail.
 * Untuk endpoint superadmin (mis. GET /api/superadmin/proof-url):
 *   const url = signProofUrl(proofUrl); // proofUrl = `r2://retail/topups/...`
 *   if (!url) -> 400/501 (kunci tidak sah atau R2 belum dikonfigurasi)
 * Default berlaku 10 menit. Mengembalikan null bila referensi bukan bukti
 * retail yang sah atau env R2_* belum lengkap. Pemanggil WAJIB memeriksa
 * otorisasi (superadmin / anggota toko pemilik) sebelum memanggil ini —
 * fungsi ini hanya menandatangani, tidak memeriksa siapa yang meminta.
 */
export function signProofUrl(proofRef: string, expiresSeconds = 600): string | null {
  const key = parseRetailProofKey(proofRef);
  if (!key) return null;
  const cfg = getR2Config();
  if (!cfg) return null;
  const expires = Math.min(3600, Math.max(60, Math.round(expiresSeconds) || 600));
  return presignR2Url(cfg, 'GET', key, expires);
}
