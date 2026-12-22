// Validasi pesanan katalog publik di server.
//
// Klien katalog hanya boleh mengirim productId + quantity (+ catatan).
// Nama produk, harga, stok, pajak, biaya layanan, dan total selalu
// dihitung ulang dari data toko/produk di database — angka kiriman
// klien tidak pernah dipercaya.

export type CatalogProductData = {
  name?: unknown;
  price?: unknown;
  stock?: unknown;
  reservedStock?: unknown;
};

export type ValidatedOrderItem = {
  productId: string;
  productName: string;
  price: number;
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
 * item yang tidak ada, kuantitas tidak sah, atau stok kurang.
 */
export function validateCatalogOrder(
  cart: unknown,
  productsById: Map<string, CatalogProductData>,
  financialSettings?: { taxPercentage?: unknown; serviceFeePercentage?: unknown } | null,
): ValidatedOrder {
  if (!Array.isArray(cart) || cart.length === 0) {
    throw new CatalogOrderError('Keranjang kosong.');
  }
  if (cart.length > MAX_ITEMS) {
    throw new CatalogOrderError('Terlalu banyak item dalam satu pesanan.');
  }

  // Gabungkan baris dengan productId sama agar cek stok tidak bisa
  // diakali dengan memecah kuantitas ke banyak baris.
  const merged = new Map<string, { quantity: number; notes: string }>();
  for (const rawItem of cart) {
    const item = rawItem as { productId?: unknown; quantity?: unknown; notes?: unknown };
    const productId = typeof item?.productId === 'string' ? item.productId.trim() : '';
    if (!productId) {
      throw new CatalogOrderError('Ada item tanpa productId yang sah.');
    }
    const quantity = item.quantity;
    if (!isFiniteNumber(quantity) || !Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY_PER_ITEM) {
      throw new CatalogOrderError('Kuantitas item tidak sah.');
    }
    const notes = typeof item.notes === 'string' ? item.notes.slice(0, 500) : '';
    const existing = merged.get(productId);
    if (existing) {
      existing.quantity += quantity;
      if (!existing.notes && notes) existing.notes = notes;
    } else {
      merged.set(productId, { quantity, notes });
    }
  }

  const items: ValidatedOrderItem[] = [];
  let subtotal = 0;
  for (const [productId, { quantity, notes }] of merged) {
    const product = productsById.get(productId);
    if (!product) {
      throw new CatalogOrderError('Ada produk yang tidak ditemukan di toko ini.');
    }
    const name = typeof product.name === 'string' && product.name.trim() ? product.name : 'Produk';
    const price = product.price;
    if (!isFiniteNumber(price) || price < 0) {
      throw new CatalogOrderError(`Harga produk "${name}" tidak sah. Hubungi toko.`);
    }
    // Stok tersedia = stok fisik - yang direservasi pending aktif.
    const stock = product.stock;
    const reserved =
      isFiniteNumber(product.reservedStock) && product.reservedStock > 0
        ? Math.floor(product.reservedStock)
        : 0;
    const available = isFiniteNumber(stock) ? Math.max(0, Math.floor(stock) - reserved) : 0;
    if (!isFiniteNumber(stock) || available < quantity) {
      throw new CatalogOrderError(
        `Stok "${name}" tidak mencukupi (tersisa ${available}).`,
      );
    }
    items.push({ productId, productName: name, price, quantity, notes });
    subtotal += price * quantity;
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
