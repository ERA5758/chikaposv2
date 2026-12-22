import { NextRequest, NextResponse } from 'next/server';
import { requireSuperAdmin, writeAuditLog } from '@/lib/server/superadmin';
import {
  gopayRequestOtp,
  gopaySessionStatus,
  gopayVerifyOtp,
} from '@/lib/server/gopay-merchant';
import { autoVerifyQrisTopUps } from '@/lib/server/topup-auto-verify';

// Sesi GoPay Merchant untuk deteksi mutasi top-up QRIS.
// GET: status sesi. POST: { action: 'request-otp' | 'verify-otp' | 'check-now' }
// Setiap aksi POST tercatat di superadminAuditLogs (tanpa nomor HP
// dan tanpa kode OTP).
export async function GET(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  return NextResponse.json(await gopaySessionStatus(gate.db));
}

export async function POST(req: NextRequest) {
  const gate = await requireSuperAdmin(req);
  if ('error' in gate) return gate.error;
  const { db, uid } = gate;
  const body = await req.json().catch(() => ({}));

  try {
    if (body.action === 'request-otp') {
      const channel = body.channel === 'sms' ? 'sms' : 'whatsapp';
      const result = await gopayRequestOtp(db, String(body.phone || ''), channel);
      await writeAuditLog(db, uid, 'gopay-request-otp', { channel, ok: result.ok });
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }
    if (body.action === 'verify-otp') {
      const result = await gopayVerifyOtp(db, String(body.code || ''));
      await writeAuditLog(db, uid, 'gopay-verify-otp', { ok: result.ok });
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }
    if (body.action === 'check-now') {
      const summary = await autoVerifyQrisTopUps(db);
      await writeAuditLog(db, uid, 'gopay-check-now', {
        checked: summary.checked,
        approved: summary.approved.length,
        throttled: summary.throttled,
      });
      return NextResponse.json(summary);
    }
    return NextResponse.json({ error: 'Aksi tidak dikenal' }, { status: 400 });
  } catch (error) {
    console.error('Superadmin GoPay error:', error);
    return NextResponse.json({ error: 'Permintaan GoPay gagal' }, { status: 500 });
  }
}
