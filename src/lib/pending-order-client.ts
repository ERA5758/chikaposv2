'use client';

import { auth } from '@/lib/firebase';
import type { PendingOrder } from '@/lib/types';

// Panggilan API pending order dari dashboard (dengan ID token kasir).
async function pendingApi(path: string, body: unknown) {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error('Sesi berakhir. Silakan login ulang.');
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Permintaan gagal. Coba lagi.');
  }
  return data;
}

export async function pendingOrderAction(
  orderId: string,
  body: {
    action: 'transition' | 'cancel' | 'down-payment' | 'claim';
    toStatus?: string;
    reason?: string;
    amount?: number;
    method?: string;
    cashReceived?: number;
  },
): Promise<{
  order: PendingOrder;
  whatsappSent: boolean;
  whatsappStatus?: string | null;
  whatsappMessage?: string | null;
}> {
  return pendingApi(`/api/pending-orders/${orderId}/action`, body);
}

export async function expirePendingOrdersLazy(storeId: string): Promise<number> {
  const data = await pendingApi('/api/pending-orders/expire', { storeId });
  return data.expired ?? 0;
}

export async function createHoldOrder(body: {
  storeId: string;
  customer: { name: string; phone: string; address?: string };
  customerId?: string;
  cart: { productId: string; variantId?: string; quantity: number; notes?: string }[];
  deliveryMethod: 'Ambil Sendiri' | 'Dikirim Toko';
  notes?: string;
  expiryDays?: number;
}): Promise<{ orderId: string; orderCode: string; expiresAt: string; totalAmount: number }> {
  return pendingApi('/api/pending-orders', body);
}

export async function posCheckout(body: unknown) {
  return pendingApi('/api/pos/checkout', body);
}

/** Mutasi produk lewat API server (varian/harga/stok terverifikasi). */
export async function productMutation(body: Record<string, unknown>) {
  return pendingApi('/api/products', body);
}

/** Refund/batal transaksi lewat API server (stok varian kembali). */
export async function refundTransaction(storeId: string, transactionId: string) {
  return pendingApi('/api/pos/refund', { storeId, transactionId });
}

/** Stok opname lewat API server (draft/terapkan/batal). */
export async function inventoryMutation(body: Record<string, unknown>) {
  return pendingApi('/api/inventory', body);
}

/** Data supplier lewat API server. */
export async function supplierMutation(body: Record<string, unknown>) {
  return pendingApi('/api/suppliers', body);
}

/** Pembelian + pembayaran hutang supplier lewat API server. */
export async function purchaseMutation(body: Record<string, unknown>) {
  return pendingApi('/api/purchases', body);
}

/** Shift kasir lewat API server (buka/tutup/tutup paksa/pengaturan). */
export async function shiftMutation(body: Record<string, unknown>) {
  return pendingApi('/api/pos/shifts', body);
}

/** Retur per item / tukar barang lewat API server. */
export async function returnMutation(body: Record<string, unknown>) {
  return pendingApi('/api/pos/returns', body);
}

/** Pembayaran piutang pelanggan (boleh sebagian) lewat API server. */
export async function payTransaction(body: Record<string, unknown>) {
  return pendingApi('/api/pos/pay-transaction', body);
}
