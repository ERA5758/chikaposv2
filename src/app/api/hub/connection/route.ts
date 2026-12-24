import { NextRequest, NextResponse } from 'next/server';
import { requireStoreAdmin } from '@/lib/server/store-admin-auth';
import { validateHubConnectionInput } from '@/lib/hub-core';
import {
  deleteHubConnection, getHubConnection, saveHubConnection,
} from '@/lib/server/hub-connection';
import {
  ensureHubProvisioning, loadProvisioningTenant,
  publicProvisioningConnection,
} from '@/lib/server/provisioning';

// Koneksi MiraHub toko (admin toko). API key + webhook secret
// disimpan terenkripsi server-side dan TIDAK PERNAH dikembalikan ke
// klien — hanya status + 4 karakter terakhir API key.
//
// GET juga pemicu provisioning otomatis: toko yang belum terhubung
// dihubungkan mengikuti paketnya (tipe chika-retail), dan kuota
// koneksi otomatis disinkronkan bila paket berubah/trial habis
// (kuota 0/0). Koneksi manual existing tidak pernah ditimpa dari
// GET ini; pindah ke otomatis hanya lewat POST
// /api/hub/connection/provision yang eksplisit berperingatan.
// Env provisioning kosong/gagal = pesan jujur + fallback manual,
// bukan error yang menggagalkan halaman Pengaturan.

async function tenantFor(req: NextRequest, storeId: string) {
  const auth = await requireStoreAdmin(req, storeId);
  if (!auth.ok) {
    return {
      error: NextResponse.json({ error: auth.error }, { status: auth.status }),
    };
  }
  const tenant = await loadProvisioningTenant(auth.ctx.db, storeId);
  if (!tenant) {
    return {
      error: NextResponse.json({ error: 'Toko tidak ditemukan.' }, { status: 404 }),
    };
  }
  return { db: auth.ctx.db, tenant };
}

export async function GET(req: NextRequest) {
  const storeId = req.nextUrl.searchParams.get('storeId') || '';
  const resolved = await tenantFor(req, storeId);
  if ('error' in resolved) return resolved.error;
  const { db, tenant } = resolved;
  const result = await ensureHubProvisioning(tenant, { db }).catch(() => null);
  const conn = result
    ? result.connection
    : await getHubConnection(storeId, db).catch(() => null);
  return NextResponse.json({
    ok: true,
    connection: publicProvisioningConnection(conn, {
      ownerEmail: tenant.ownerEmail,
      provisioningMessage: result?.message || '',
    }),
  });
}

/** Fallback manual: admin toko menempel API key + webhook secret
 * dari dashboard MiraHub. Menyimpan manual tidak ditimpa sinkron
 * otomatis; kembali ke otomatis hanya tombol eksplisit. */
export async function PUT(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const storeId = String(body.storeId || '');
  const resolved = await tenantFor(req, storeId);
  if ('error' in resolved) return resolved.error;
  const { db, tenant } = resolved;
  const parsed = validateHubConnectionInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  try {
    const conn = await saveHubConnection(
      storeId, parsed.value.apiKey, parsed.value.webhookSecret, db,
    );
    return NextResponse.json({
      ok: true,
      connection: publicProvisioningConnection(conn, {
        ownerEmail: tenant.ownerEmail,
      }),
    });
  } catch {
    return NextResponse.json(
      { error: 'Koneksi manual gagal disimpan. Coba lagi.' },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  const storeId = req.nextUrl.searchParams.get('storeId') || '';
  const resolved = await tenantFor(req, storeId);
  if ('error' in resolved) return resolved.error;
  const { db, tenant } = resolved;
  await deleteHubConnection(storeId, db).catch(() => false);
  return NextResponse.json({
    ok: true,
    connection: publicProvisioningConnection(null, {
      ownerEmail: tenant.ownerEmail,
    }),
  });
}
