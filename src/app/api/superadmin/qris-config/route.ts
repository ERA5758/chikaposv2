import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin, writeAuditLog } from '@/lib/server/superadmin';
import { isValidQrisPayload, parseQrisInfo } from '@/lib/qris';

// Pengaturan QRIS platform (appSettings/qrisConfig), khusus
// superadmin: payload QRIS statis merchant platform + Merchant ID
// GoPay untuk deteksi mutasi. Nilai diisi pengguna sendiri lewat
// halaman /superadmin-qris, tidak pernah hardcode di kode.
export async function GET(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const snap = await gate.db.collection('appSettings').doc('qrisConfig').get();
  const data = snap.data() || {};
  return NextResponse.json({
    payload: data.payload || '',
    merchantId: data.merchantId || '',
    merchantName: data.merchantName || (data.payload ? parseQrisInfo(data.payload)?.merchantName || '' : ''),
  });
}

export async function PUT(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const body = await req.json().catch(() => ({}));
  const payload = String(body.payload || '').trim();
  const merchantId = String(body.merchantId || '').trim();
  if (payload && !isValidQrisPayload(payload)) {
    return NextResponse.json({ error: 'Payload QRIS tidak sah (struktur/CRC tidak cocok).' }, { status: 400 });
  }
  const merchantName = payload ? parseQrisInfo(payload)?.merchantName || '' : '';
  await gate.db.collection('appSettings').doc('qrisConfig').set(
    { payload, merchantId, merchantName, updatedAt: new Date().toISOString(), updatedBy: gate.uid },
    { merge: true },
  );
  await writeAuditLog(gate.db, gate.uid, 'qris-config-update', {
    merchantName,
    merchantIdConfigured: Boolean(merchantId),
  });
  return NextResponse.json({ success: true, merchantName });
}
