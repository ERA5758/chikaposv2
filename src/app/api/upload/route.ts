import { NextRequest, NextResponse } from 'next/server';
import { getFirebaseAdmin } from '@/lib/server/firebase-admin';
import {
  getR2Config,
  presignR2Url,
  r2PublicUrl,
  buildRetailUploadKey,
  isValidStoreId,
  RETAIL_UPLOAD_KINDS,
  type RetailUploadKind,
} from '@/lib/server/r2';

// Upload gambar lewat server ke Cloudflare R2 (pola Chika POS F&B).
// Melewati server supaya browser tidak perlu CORS ke bucket R2. Gambar
// sudah dikompres di perangkat (produk/QRIS maks 800px WebP, bukti
// top-up maks 1200px; lihat src/lib/image-upload-spec.ts).
// Body: file mentah. Header: x-upload-kind, x-upload-store-id,
// Content-Type gambar (PDF hanya untuk bukti top-up).
//
// Keamanan: wajib login, akun aktif, dan anggota toko tujuan
// (users/{uid}.storeId == storeId, atau admin di stores/{storeId}.adminUids,
// atau superadmin — sama seperti isStoreMember di firestore.rules).
// Kunci objek dibuat server di bawah retail/... folder toko itu, jadi
// tenant tidak bisa menulis ke folder toko lain / folder F&B.
// Bila env R2_* belum lengkap: 501, klien jatuh kembali ke Firebase
// Storage (yang dijaga storage.rules dengan keanggotaan yang sama).

const EXT_BY_TYPE: Record<string, string> = {
  'image/webp': 'webp',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};

const MAX_BYTES = 5 * 1024 * 1024;

// Cek magic bytes supaya Content-Type tidak bisa dipalsukan untuk
// menyimpan file sembarang sebagai "gambar" publik.
function sniffContentType(body: Buffer): string | null {
  if (body.length >= 12 && body.toString('ascii', 0, 4) === 'RIFF' && body.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    body.length >= 8 &&
    body[0] === 0x89 && body[1] === 0x50 && body[2] === 0x4e && body[3] === 0x47 &&
    body[4] === 0x0d && body[5] === 0x0a && body[6] === 0x1a && body[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (body.length >= 5 && body.toString('ascii', 0, 5) === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

export async function POST(req: NextRequest) {
  const cfg = getR2Config();
  if (!cfg) {
    return NextResponse.json(
      { error: 'r2-not-configured', message: 'Cloudflare R2 belum dikonfigurasi.' },
      { status: 501 },
    );
  }

  const authorization = req.headers.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const kind = req.headers.get('x-upload-kind') as RetailUploadKind;
  const storeId = req.headers.get('x-upload-store-id') || '';
  const contentType = (req.headers.get('content-type') || '').split(';')[0].trim();
  if (!RETAIL_UPLOAD_KINDS[kind]) {
    return NextResponse.json({ error: 'Jenis upload tidak dikenal' }, { status: 400 });
  }
  if (!isValidStoreId(storeId)) {
    return NextResponse.json({ error: 'Toko tidak valid' }, { status: 400 });
  }
  if (!EXT_BY_TYPE[contentType] || (contentType === 'application/pdf' && kind !== 'top-up-proofs')) {
    return NextResponse.json(
      { error: kind === 'top-up-proofs' ? 'Hanya gambar WebP/JPEG/PNG atau PDF' : 'Hanya gambar WebP/JPEG/PNG' },
      { status: 400 },
    );
  }

  const { auth, db } = getFirebaseAdmin();
  let uid: string;
  try {
    uid = (await auth.verifyIdToken(authorization.split('Bearer ')[1])).uid;
  } catch {
    return NextResponse.json({ error: 'Token tidak valid' }, { status: 401 });
  }
  const [userDoc, storeDoc] = await Promise.all([
    db.collection('users').doc(uid).get(),
    db.collection('stores').doc(storeId).get(),
  ]);
  const user = userDoc.data();
  const store = storeDoc.data();
  const isMember =
    user?.role === 'superadmin' ||
    user?.storeId === storeId ||
    (user?.role === 'admin' &&
      Array.isArray(store?.adminUids) &&
      store.adminUids.includes(uid));
  if (!userDoc.exists || user?.status !== 'active' || !storeDoc.exists || !isMember) {
    return NextResponse.json({ error: 'Bukan anggota toko ini' }, { status: 403 });
  }

  const body = Buffer.from(await req.arrayBuffer());
  if (!body.length || body.length > MAX_BYTES) {
    return NextResponse.json({ error: 'Ukuran file maks 5 MB' }, { status: 400 });
  }
  if (sniffContentType(body) !== contentType) {
    return NextResponse.json({ error: 'Isi file tidak cocok dengan jenisnya' }, { status: 400 });
  }

  const key = buildRetailUploadKey(kind, storeId, EXT_BY_TYPE[contentType]);
  const put = await fetch(presignR2Url(cfg, 'PUT', key, 300), {
    method: 'PUT',
    headers: { 'Content-Type': contentType },
    body,
  });
  if (!put.ok) {
    const detail = (await put.text().catch(() => '')).slice(0, 200);
    console.error('R2 PUT gagal', put.status, detail);
    return NextResponse.json(
      { error: `Upload ke R2 ditolak (${put.status}). Periksa token/bucket R2.` },
      { status: 502 },
    );
  }

  return NextResponse.json({
    key,
    publicUrl: RETAIL_UPLOAD_KINDS[kind].public ? r2PublicUrl(cfg, key) : null,
  });
}
