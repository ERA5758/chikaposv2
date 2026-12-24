import { NextRequest, NextResponse } from 'next/server';
import { requireStoreAdmin } from '@/lib/server/store-admin-auth';
import {
  ensureHubProvisioning, loadProvisioningTenant,
  publicProvisioningConnection,
} from '@/lib/server/provisioning';

// Provisioning/sinkron MiraHub EKSPLISIT oleh admin toko:
// menghubungkan otomatis toko yang belum terhubung, memindahkan
// koneksi manual ke otomatis (UI wajib memperingatkan: kredensial
// manual lama berhenti berlaku), atau menyinkronkan ulang kuota
// yang tertunda. Wajib body { storeId, confirm: true }.

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const storeId = String(body.storeId || '');
  const auth = await requireStoreAdmin(req, storeId);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  if (body.confirm !== true) {
    return NextResponse.json(
      {
        error: 'Konfirmasi diperlukan: provisioning membuat kredensial '
          + 'MiraHub baru dan kredensial lama berhenti berlaku.',
      },
      { status: 400 },
    );
  }
  const tenant = await loadProvisioningTenant(auth.ctx.db, storeId);
  if (!tenant) {
    return NextResponse.json({ error: 'Toko tidak ditemukan.' }, { status: 404 });
  }
  const result = await ensureHubProvisioning(tenant, {
    explicit: true, db: auth.ctx.db,
  });
  return NextResponse.json({
    ok: result.status === 'provisioned' || result.status === 'already',
    status: result.status,
    message: result.message
      || (result.status === 'provisioned'
        ? 'Koneksi MiraHub otomatis terhubung mengikuti paket Chika POS.'
        : ''),
    connection: publicProvisioningConnection(result.connection, {
      ownerEmail: tenant.ownerEmail,
      provisioningMessage: result.message,
    }),
  });
}
