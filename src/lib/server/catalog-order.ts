// Validasi pesanan katalog publik di server.
//
// Klien katalog hanya boleh mengirim productId + variantId + quantity
// (+ catatan). Nama produk/varian, harga (normal/grosir/member),
// stok, pajak, biaya layanan, dan total selalu dihitung ulang dari
// data toko/produk di database — angka kiriman klien tidak pernah
// dipercaya. Harga member hanya bila pemanggil membuktikan pelanggan
// terdaftar (memberTier hasil cek dokumen pelanggan di server, bukan
// klaim klien).

import {
  cartLineKey,
  resolveUnitPrice,
  sellableUnit,
  type MemberTier,
  type PriceSource,
  type SellableProductLike,
} from '../pricing.ts';

export type CatalogProductData = SellableProductLike;

export type ValidatedOrderItem = {
  productId: string;
  productName: string;
  variantId?: string;
  variantName?: string;
  sku?: string;
  price: number;
  normalPrice: number;
  priceSource: PriceSource;
  quantity: number;
  notes: string;
};

export type ValidatedOrder = {
  items: ValidatedOrderItem[];
  subtotal: number;
  taxAmount: number;
  serviceFeeAmount: number;
  totalAmount: number;
};

export class CatalogOrderError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const MAX_ITEMS = 100;
const MAX_QUANTITY_PER_ITEM = 1000;

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Memvalidasi cart terhadap produk asli toko dan menghitung total
 * dari financialSettings toko. Melempar CatalogOrderError bila ada
 * item yang tidak ada, varian tidak sah, kuantitas tidak sah, atau
 * stok unit jual (varian/produk) kurang.
 */
export function validateCatalogOrder(
  cart: unknown,
  productsById: Map<string, CatalogProductData>,
  financialSettings?: { taxPercentage?: unknown; serviceFeePercentage?: unknown } | null,
  options?: { memberTier?: MemberTier | null },
): ValidatedOrder {
  if (!Array.isArray(cart) || cart.length === 0) {
    throw new CatalogOrderError('Keranjang kosong.');
  }
  if (cart.length > MAX_ITEMS) {
    throw new CatalogOrderError('Terlalu banyak item dalam satu pesanan.');
  }

  // Gabungkan baris unit jual yang sama (produk+varian) agar cek stok
  // dan syarat qty grosir tidak bisa diakali dengan memecah baris.
  const merged = new Map<
    string,
    { productId: string; variantId: string | null; quantity: number; notes: string }
  >();
  for (const rawItem of cart) {
    const item = rawItem as {
      productId?: unknown;
      variantId?: unknown;
      quantity?: unknown;
      notes?: unknown;
    };
    const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
    if (!productId) {
      throw new CatalogOrderError('Ada item tanpa productId yang sah.');
    }
    const variantId =
      typeof item.variantId === 'string' && item.variantId.trim() ? item.variantId.trim() : null;
    const quantity = item.quantity;
    if (!isFiniteNumber(quantity) || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_ITEM) {
      throw new CatalogOrderError('Kuantitas item tidak sah.');
    }
    const notes = typeof item.notes === 'string' ? item.notes.slice(0, 500) : '';
    const key = cartLineKey(productId, variantId);
    const existing = merged.get(key);
    if (existing) {
      existing.quantity += quantity;
      if (!existing.notes && notes) existing.notes = notes;
    } else {
      merged.set(key, { productId, variantId, quantity, notes });
    }
  }

  const items: ValidatedOrderItem[] = [];
  let subtotal = 0;
  for (const { productId, variantId, quantity, notes } of merged.values()) {
    const product = productsById.get(productId);
    if (!product) {
      throw new CatalogOrderError('Ada produk yang tidak ditemukan di toko ini.');
    }
    const unit = sellableUnit(product, variantId);
    if (!unit) {
      const name = typeof product.name === 'string' && product.name.trim() ? product.name : 'Produk';
      throw new CatalogOrderError(
        variantId
          ? `Varian produk "${name}" tidak ditemukan. Muat ulang katalog.`
          : `Produk "${name}" punya varian; pilih variannya dulu.`,
      );
    }
    if (!isFiniteNumber(unit.price) || unit.price < 0) {
      throw new CatalogOrderError(`Harga produk "${unit.displayName}" tidak sah. Hubungi toko.`);
    }
    // Stok tersedia unit jual = stok fisik - reservasi pending aktif.
    if (unit.available < quantity) {
      throw new CatalogOrderError(
        `Stok "${unit.displayName}" tidak mencukupi (tersisa ${unit.available}).`,
      );
    }
    const resolved = resolveUnitPrice({
      normalPrice: unit.price,
      wholesaleTiers: unit.wholesaleTiers,
      memberPrices: unit.memberPrices,
      quantity,
      memberTier: options?.memberTier ?? null,
    });
    items.push({
      productId,
      productName: unit.displayName,
      ...(unit.variantId ? { variantId: unit.variantId, variantName: unit.variantName ?? '' } : {}),
      ...(unit.sku ? { sku: unit.sku } : {}),
      price: resolved.price,
      normalPrice: resolved.normalPrice,
      priceSource: resolved.source,
      quantity,
      notes,
    });
    subtotal += resolved.price * quantity;
  }

  const taxRate = isFiniteNumber(financialSettings?.taxPercentage) ? financialSettings.taxPercentage : 0;
  const serviceRate = isFiniteNumber(financialSettings?.serviceFeePercentage)
    ? financialSettings.serviceFeePercentage
    : 0;
  const taxAmount = Math.round(subtotal * (taxRate / 100));
  const serviceFeeAmount = Math.round(subtotal * (serviceRate / 100));

  return {
    items,
    subtotal,
    taxAmount,
    serviceFeeAmount,
    totalAmount: subtotal + taxAmount + serviceFeeAmount,
  };
}

/** Ambil hanya field pelanggan yang dikenal, dengan batas panjang. */
export function sanitizeCatalogCustomer(raw: unknown): {
  id: string;
  name: string;
  phone: string;
  address: string;
  avatarUrl: string;
  joinDate: string;
  birthDate: string;
  loyaltyPoints: number;
  memberTier: 'Bronze' | 'Silver' | 'Gold';
} {
  const customer = (raw ?? {}) as Record<string, unknown>;
  const str = (value: unknown, max: number) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const name = str(customer.name, 100);
  const phone = str(customer.phone, 30);
  if (!name || !phone) {
    throw new CatalogOrderError('Nama dan nomor WhatsApp pelanggan wajib diisi.');
  }
  const tier = customer.memberTier;
  return {
    id: str(customer.id, 100),
    name,
    phone,
    address: str(customer.address, 500),
    avatarUrl: str(customer.avatarUrl, 1000),
    joinDate: str(customer.joinDate, 40),
    birthDate: str(customer.birthDate, 20),
    loyaltyPoints: isFiniteNumber(customer.loyaltyPoints) ? customer.loyaltyPoints : 0,
    memberTier: tier === 'Silver' || tier === 'Gold' ? tier : 'Bronze',
  };
}
