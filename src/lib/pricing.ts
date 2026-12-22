// Logika murni varian produk + harga grosir/member retail.
//
// Desain data (tanpa migrasi paksa, data lama tetap jalan):
// - Produk tetap satu dokumen di stores/{storeId}/products/{id}.
// - Varian ditanam sebagai array `variants` di dokumen produk yang
//   sama: tiap varian punya id stabil, nama, SKU, barcode, harga,
//   stok fisik, dan reservedStock sendiri. Menanam (bukan subkoleksi)
//   membuat reservasi/penjualan per varian atomik dalam satu dokumen
//   produk yang sama dengan transaksi pending/checkout yang sudah ada,
//   dan produk tanpa `variants` berperilaku persis seperti sebelumnya.
// - `stock`/`reservedStock`/`price` di level produk adalah agregat
//   turunan bila ada varian (total stok, total reservasi, harga
//   terendah untuk tampilan "mulai dari"); sumber kebenaran per unit
//   jual adalah variannya. Server yang menyinkronkan agregat ini.
// - Harga grosir (`wholesaleTiers`: qty minimum -> harga satuan) dan
//   harga member (`memberPrices` per tier loyalitas) menempel pada
//   unit jual: di produk untuk produk tanpa varian, di tiap varian
//   untuk produk bervarian.
//
// Prioritas harga (tidak pernah dobel diskon dari grosir+member):
// 1. Harga snapshot pending order saat pelunasan (dijanjikan ke
//    pelanggan saat pesanan dibuat) — ditangani pemanggil, bukan di sini.
// 2. Termurah di antara harga grosir yang syarat qty-nya terpenuhi
//    dan harga member tier pelanggan terdaftar. Keduanya tidak
//    ditumpuk; yang dipakai satu, diberi label sumbernya.
// 3. Harga normal.
// Harga grosir/member yang lebih mahal dari harga normal diabaikan
// (tidak pernah menaikkan harga). Diskon manual kasir (%/nominal)
// diterapkan sekali sesudahnya atas subtotal sebagai tindakan eksplisit
// kasir, dan penukaran poin loyalitas tidak mengurangi total uang
// (perilaku lama), jadi tidak ada penumpukan tersembunyi.

export type MemberTier = 'Bronze' | 'Silver' | 'Gold';

export type WholesaleTier = {
  minQty: number;
  price: number;
};

export type MemberPrices = {
  Bronze?: number;
  Silver?: number;
  Gold?: number;
};

export type ProductVariant = {
  id: string;
  name: string;
  sku?: string;
  barcode?: string;
  price: number;
  stock: number;
  reservedStock?: number;
  // Harga modal varian ini (rata-rata tertimbang pembelian, server).
  costPrice?: number;
  // Ambang peringatan stok menipis varian ini; kosong/0 = tidak dipantau.
  minStock?: number;
  wholesaleTiers?: WholesaleTier[];
  memberPrices?: MemberPrices;
};

export type PriceSource = 'normal' | 'grosir' | 'member' | 'snapshot';

export type ResolvedPrice = {
  /** Harga satuan yang dipakai. */
  price: number;
  /** Harga normal unit jual (untuk coret bila price < normalPrice). */
  normalPrice: number;
  source: PriceSource;
  /** Tier grosir yang terpakai, bila source === 'grosir'. */
  wholesaleMinQty?: number;
  /** Tier member yang harganya terpakai, bila source === 'member'. */
  memberTier?: MemberTier;
};

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/** Harga member untuk tier pelanggan; tier lebih tinggi mewarisi harga tier di bawahnya bila belum diatur. */
export function memberPriceFor(
  memberPrices: MemberPrices | null | undefined,
  tier: MemberTier | null | undefined,
): { price: number; tier: MemberTier } | null {
  if (!memberPrices || !tier) return null;
  const order: MemberTier[] =
    tier === 'Gold' ? ['Gold', 'Silver', 'Bronze'] : tier === 'Silver' ? ['Silver', 'Bronze'] : ['Bronze'];
  for (const candidate of order) {
    const price = memberPrices[candidate];
    if (isFiniteNumber(price) && price >= 0) return { price, tier: candidate };
  }
  return null;
}

/** Tier grosir termurah yang syarat qty-nya terpenuhi. */
export function wholesalePriceFor(
  wholesaleTiers: WholesaleTier[] | null | undefined,
  quantity: number,
): WholesaleTier | null {
  if (!Array.isArray(wholesaleTiers)) return null;
  let best: WholesaleTier | null = null;
  for (const tier of wholesaleTiers) {
    if (!tier || !isFiniteNumber(tier.minQty) || !isFiniteNumber(tier.price)) continue;
    if (tier.minQty < 1 || tier.price < 0 || quantity < tier.minQty) continue;
    if (!best || tier.price < best.price) best = { minQty: tier.minQty, price: tier.price };
  }
  return best;
}

/**
 * Pilih harga satuan: termurah antara grosir (qty terpenuhi) dan
 * member (pelanggan terdaftar), tidak ditumpuk, tidak pernah di atas
 * harga normal. `memberTier` null = tamu/belum terdaftar.
 */
export function resolveUnitPrice(input: {
  normalPrice: number;
  wholesaleTiers?: WholesaleTier[] | null;
  memberPrices?: MemberPrices | null;
  quantity: number;
  memberTier?: MemberTier | null;
}): ResolvedPrice {
  const normalPrice = isFiniteNumber(input.normalPrice) ? input.normalPrice : 0;
  const quantity = isFiniteNumber(input.quantity) ? Math.max(0, Math.floor(input.quantity)) : 0;

  const wholesale = wholesalePriceFor(input.wholesaleTiers, quantity);
  const member = memberPriceFor(input.memberPrices, input.memberTier ?? null);

  const candidates: ResolvedPrice[] = [];
  if (wholesale && wholesale.price < normalPrice) {
    candidates.push({
      price: wholesale.price,
      normalPrice,
      source: 'grosir',
      wholesaleMinQty: wholesale.minQty,
    });
  }
  if (member && member.price < normalPrice) {
    candidates.push({
      price: member.price,
      normalPrice,
      source: 'member',
      memberTier: member.tier,
    });
  }
  if (candidates.length === 0) {
    return { price: normalPrice, normalPrice, source: 'normal' };
  }
  candidates.sort((a, b) => a.price - b.price);
  return candidates[0];
}

export function priceSourceLabel(source: PriceSource | undefined): string | null {
  if (source === 'grosir') return 'Harga grosir';
  if (source === 'member') return 'Harga member';
  if (source === 'snapshot') return 'Harga saat pesan';
  return null;
}

// --- Unit jual (produk tanpa varian, atau satu varian) ---

export type SellableProductLike = {
  name?: unknown;
  price?: unknown;
  stock?: unknown;
  reservedStock?: unknown;
  wholesaleTiers?: unknown;
  memberPrices?: unknown;
  variants?: unknown;
  costPrice?: unknown;
  minStock?: unknown;
  attributes?: { barcode?: unknown; sku?: unknown } | null;
};

export type SellableUnit = {
  variantId: string | null;
  variantName: string | null;
  /** Nama tampil: "Produk" atau "Produk — Varian". */
  displayName: string;
  sku: string;
  barcode: string;
  price: number;
  stock: number;
  reservedStock: number;
  available: number;
  wholesaleTiers: WholesaleTier[];
  memberPrices: MemberPrices;
  costPrice: number;
  minStock: number;
};

export function productVariants(product: SellableProductLike | null | undefined): ProductVariant[] {
  if (!product || !Array.isArray(product.variants)) return [];
  return product.variants.filter(
    (v): v is ProductVariant =>
      !!v && typeof v === 'object' && typeof (v as ProductVariant).id === 'string' && !!(v as ProductVariant).id,
  );
}

export function hasVariants(product: SellableProductLike | null | undefined): boolean {
  return productVariants(product).length > 0;
}

function cleanTiers(raw: unknown): WholesaleTier[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (t): t is WholesaleTier =>
        !!t && isFiniteNumber((t as WholesaleTier).minQty) && isFiniteNumber((t as WholesaleTier).price),
    )
    .map((t) => ({ minQty: t.minQty, price: t.price }));
}

function cleanMemberPrices(raw: unknown): MemberPrices {
  if (!raw || typeof raw !== 'object') return {};
  const source = raw as Record<string, unknown>;
  const result: MemberPrices = {};
  for (const tier of ['Bronze', 'Silver', 'Gold'] as MemberTier[]) {
    if (isFiniteNumber(source[tier]) && (source[tier] as number) >= 0) {
      result[tier] = source[tier] as number;
    }
  }
  return result;
}

function stockOf(value: unknown): number {
  return isFiniteNumber(value) ? Math.max(0, Math.floor(value)) : 0;
}

/**
 * Unit jual untuk productId(+variantId). Produk bervarian wajib
 * menyebut variantId yang ada; produk tanpa varian menolak variantId
 * asing agar klien tidak bisa mengarang unit jual.
 */
export function sellableUnit(
  product: SellableProductLike,
  variantId?: string | null,
): SellableUnit | null {
  const productName = typeof product.name === 'string' && product.name.trim() ? product.name : 'Produk';
  const variants = productVariants(product);
  if (variants.length > 0) {
    if (!variantId) return null;
    const variant = variants.find((v) => v.id === variantId);
    if (!variant) return null;
    const stock = stockOf(variant.stock);
    const reservedStock = stockOf(variant.reservedStock);
    return {
      variantId: variant.id,
      variantName: typeof variant.name === 'string' ? variant.name : '',
      displayName: `${productName} — ${variant.name}`,
      sku: typeof variant.sku === 'string' ? variant.sku : '',
      barcode: typeof variant.barcode === 'string' ? variant.barcode : '',
      price: isFiniteNumber(variant.price) ? variant.price : NaN,
      stock,
      reservedStock,
      available: Math.max(0, stock - reservedStock),
      wholesaleTiers: cleanTiers(variant.wholesaleTiers),
      memberPrices: cleanMemberPrices(variant.memberPrices),
      costPrice: isFiniteNumber(variant.costPrice) ? variant.costPrice : 0,
      minStock: stockOf(variant.minStock),
    };
  }
  if (variantId) return null;
  const stock = stockOf(product.stock);
  const reservedStock = stockOf(product.reservedStock);
  return {
    variantId: null,
    variantName: null,
    displayName: productName,
    sku: typeof product.attributes?.sku === 'string' ? product.attributes.sku : '',
    barcode: typeof product.attributes?.barcode === 'string' ? product.attributes.barcode : '',
    price: isFiniteNumber(product.price) ? product.price : NaN,
    stock,
    reservedStock,
    available: Math.max(0, stock - reservedStock),
    wholesaleTiers: cleanTiers(product.wholesaleTiers),
    memberPrices: cleanMemberPrices(product.memberPrices),
    costPrice: isFiniteNumber(product.costPrice) ? product.costPrice : 0,
    minStock: stockOf(product.minStock),
  };
}

/** Total stok tersedia produk (semua varian, atau produk itu sendiri). */
export function productAvailableStock(product: SellableProductLike): number {
  const variants = productVariants(product);
  if (variants.length > 0) {
    return variants.reduce(
      (sum, v) => sum + Math.max(0, stockOf(v.stock) - stockOf(v.reservedStock)),
      0,
    );
  }
  return Math.max(0, stockOf(product.stock) - stockOf(product.reservedStock));
}

/** Harga tampil terendah produk (varian termurah, atau harga produk). */
export function productDisplayPrice(product: SellableProductLike): number {
  const variants = productVariants(product);
  if (variants.length > 0) {
    const prices = variants.map((v) => v.price).filter(isFiniteNumber);
    return prices.length ? Math.min(...prices) : 0;
  }
  return isFiniteNumber(product.price) ? product.price : 0;
}

/** Kunci baris keranjang: produk + varian. */
export function cartLineKey(productId: string, variantId?: string | null): string {
  return variantId ? `${productId}::${variantId}` : productId;
}

export type BarcodeMatch<T> = {
  product: T;
  variant: ProductVariant | null;
};

/**
 * Cari barcode/SKU persis: barcode varian menang atas barcode produk,
 * lalu SKU varian, lalu barcode produk. Kasir memakai ini agar scan
 * barcode varian langsung memasukkan varian itu ke keranjang.
 */
export function findByBarcode<T extends SellableProductLike>(
  products: T[],
  code: string,
): BarcodeMatch<T> | null {
  const needle = code.trim();
  if (!needle) return null;
  for (const product of products) {
    const variant = productVariants(product).find(
      (v) => typeof v.barcode === 'string' && v.barcode.trim() === needle,
    );
    if (variant) return { product, variant };
  }
  for (const product of products) {
    const variant = productVariants(product).find(
      (v) => typeof v.sku === 'string' && v.sku.trim() === needle,
    );
    if (variant) return { product, variant };
  }
  for (const product of products) {
    if (typeof product.attributes?.barcode === 'string' && product.attributes.barcode.trim() === needle) {
      return { product, variant: null };
    }
  }
  return null;
}

// --- Mutasi stok per unit jual (dipakai server dalam transaksi) ---

export type StockDelta = {
  variantId?: string | null;
  /** Perubahan stok fisik (negatif saat terjual). */
  stockDelta?: number;
  /** Perubahan reservasi (positif saat ditahan, negatif saat dilepas/dilunasi). */
  reservedDelta?: number;
};

/**
 * Hitung field stok baru dokumen produk sesudah delta per unit jual.
 * Mengembalikan patch {stock, reservedStock, variants?} dengan agregat
 * level produk disinkronkan dari varian. Murni: pemanggil menulis patch
 * ini di dalam transaksi Firestore yang membaca dokumen yang sama,
 * jadi tidak ada lost-update antar kasir.
 */
export function applyStockDeltas(
  product: SellableProductLike,
  deltas: StockDelta[],
): { stock: number; reservedStock: number; variants?: ProductVariant[] } {
  const variants = productVariants(product);
  if (variants.length === 0) {
    let stock = stockOf(product.stock);
    let reservedStock = stockOf(product.reservedStock);
    for (const delta of deltas) {
      stock += delta.stockDelta ?? 0;
      reservedStock += delta.reservedDelta ?? 0;
    }
    return { stock: Math.max(0, stock), reservedStock: Math.max(0, reservedStock) };
  }
  const nextVariants = variants.map((variant) => {
    let stock = stockOf(variant.stock);
    let reservedStock = stockOf(variant.reservedStock);
    for (const delta of deltas) {
      if (delta.variantId !== variant.id) continue;
      stock += delta.stockDelta ?? 0;
      reservedStock += delta.reservedDelta ?? 0;
    }
    return {
      ...variant,
      stock: Math.max(0, stock),
      reservedStock: Math.max(0, reservedStock),
    };
  });
  return {
    stock: nextVariants.reduce((sum, v) => sum + v.stock, 0),
    reservedStock: nextVariants.reduce((sum, v) => sum + (v.reservedStock ?? 0), 0),
    variants: nextVariants,
  };
}

// --- Validasi konfigurasi dari form produk (dipakai API server) ---

export const MAX_VARIANTS_PER_PRODUCT = 50;
export const MAX_WHOLESALE_TIERS = 10;

export type PricingConfigResult =
  | { ok: true; wholesaleTiers: WholesaleTier[]; memberPrices: MemberPrices }
  | { ok: false; error: string };

function isValidRupiah(value: unknown): value is number {
  return isFiniteNumber(value) && value >= 0 && Number.isInteger(value);
}

/** Validasi + normalisasi tier grosir & harga member satu unit jual. */
export function validatePricingConfig(
  rawTiers: unknown,
  rawMemberPrices: unknown,
  label: string,
): PricingConfigResult {
  const wholesaleTiers: WholesaleTier[] = [];
  if (rawTiers !== undefined && rawTiers !== null) {
    if (!Array.isArray(rawTiers)) return { ok: false, error: `Harga grosir ${label} tidak sah.` };
    if (rawTiers.length > MAX_WHOLESALE_TIERS) {
      return { ok: false, error: `Harga grosir ${label} maksimal ${MAX_WHOLESALE_TIERS} tingkat.` };
    }
    const seenMinQty = new Set<number>();
    for (const raw of rawTiers) {
      const tier = raw as { minQty?: unknown; price?: unknown };
      if (
        !tier ||
        !isFiniteNumber(tier.minQty) ||
        !Number.isInteger(tier.minQty) ||
        tier.minQty < 2 ||
        !isValidRupiah(tier.price)
      ) {
        return {
          ok: false,
          error: `Harga grosir ${label}: qty minimum harus bilangan bulat ≥ 2 dan harga ≥ 0.`,
        };
      }
      if (seenMinQty.has(tier.minQty)) {
        return { ok: false, error: `Harga grosir ${label}: qty minimum ${tier.minQty} dobel.` };
      }
      seenMinQty.add(tier.minQty);
      wholesaleTiers.push({ minQty: tier.minQty, price: tier.price });
    }
    wholesaleTiers.sort((a, b) => a.minQty - b.minQty);
  }

  const memberPrices: MemberPrices = {};
  if (rawMemberPrices !== undefined && rawMemberPrices !== null) {
    if (typeof rawMemberPrices !== 'object' || Array.isArray(rawMemberPrices)) {
      return { ok: false, error: `Harga member ${label} tidak sah.` };
    }
    const source = rawMemberPrices as Record<string, unknown>;
    for (const tier of ['Bronze', 'Silver', 'Gold'] as MemberTier[]) {
      const value = source[tier];
      if (value === undefined || value === null || value === '') continue;
      if (!isValidRupiah(value)) {
        return { ok: false, error: `Harga member ${tier} ${label} harus bilangan bulat ≥ 0.` };
      }
      memberPrices[tier] = value;
    }
  }
  return { ok: true, wholesaleTiers, memberPrices };
}

export type VariantsResult =
  | { ok: true; variants: ProductVariant[] }
  | { ok: false; error: string };

/**
 * Validasi daftar varian kiriman form. reservedStock tidak pernah
 * dipercaya dari klien: pemanggil menimpanya dari data tersimpan
 * (per id varian) sebelum menulis.
 */
export function validateVariants(raw: unknown): VariantsResult {
  if (raw === undefined || raw === null) return { ok: true, variants: [] };
  if (!Array.isArray(raw)) return { ok: false, error: 'Daftar varian tidak sah.' };
  if (raw.length > MAX_VARIANTS_PER_PRODUCT) {
    return { ok: false, error: `Varian maksimal ${MAX_VARIANTS_PER_PRODUCT} per produk.` };
  }
  const variants: ProductVariant[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const seenCodes = new Set<string>();
  for (const item of raw) {
    const v = (item ?? {}) as Record<string, unknown>;
    const id = typeof v.id === 'string' ? v.id.trim().slice(0, 64) : '';
    const name = typeof v.name === 'string' ? v.name.trim().slice(0, 100) : '';
    if (!id || !name) return { ok: false, error: 'Setiap varian wajib punya id dan nama.' };
    if (seenIds.has(id)) return { ok: false, error: `Id varian "${id}" dobel.` };
    if (seenNames.has(name.toLowerCase())) {
      return { ok: false, error: `Nama varian "${name}" dobel.` };
    }
    seenIds.add(id);
    seenNames.add(name.toLowerCase());
    if (!isValidRupiah(v.price)) {
      return { ok: false, error: `Harga varian "${name}" harus bilangan bulat ≥ 0.` };
    }
    if (!isFiniteNumber(v.stock) || !Number.isInteger(v.stock) || v.stock < 0) {
      return { ok: false, error: `Stok varian "${name}" harus bilangan bulat ≥ 0.` };
    }
    const sku = typeof v.sku === 'string' ? v.sku.trim().slice(0, 64) : '';
    const barcode = typeof v.barcode === 'string' ? v.barcode.trim().slice(0, 64) : '';
    for (const code of [sku, barcode]) {
      if (!code) continue;
      if (seenCodes.has(code)) {
        return { ok: false, error: `SKU/barcode "${code}" dipakai lebih dari satu varian.` };
      }
      seenCodes.add(code);
    }
    if (v.costPrice !== undefined && v.costPrice !== null && v.costPrice !== '' && !isValidRupiah(v.costPrice)) {
      return { ok: false, error: `Harga modal varian "${name}" harus bilangan bulat ≥ 0.` };
    }
    if (v.minStock !== undefined && v.minStock !== null && v.minStock !== '' && !isValidRupiah(v.minStock)) {
      return { ok: false, error: `Stok minimum varian "${name}" harus bilangan bulat ≥ 0.` };
    }
    const pricing = validatePricingConfig(v.wholesaleTiers, v.memberPrices, `varian "${name}"`);
    if (!pricing.ok) return pricing;
    variants.push({
      id,
      name,
      sku,
      barcode,
      price: v.price,
      stock: v.stock,
      reservedStock: 0,
      ...(isValidRupiah(v.costPrice) ? { costPrice: v.costPrice } : {}),
      ...(isValidRupiah(v.minStock) ? { minStock: v.minStock } : {}),
      wholesaleTiers: pricing.wholesaleTiers,
      memberPrices: pricing.memberPrices,
    });
  }
  return { ok: true, variants };
}
