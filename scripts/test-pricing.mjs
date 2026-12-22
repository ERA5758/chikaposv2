// Uji logika murni varian + harga grosir/member retail.
// Jalankan: npm run test:pricing
import assert from 'node:assert/strict';
import {
  applyStockDeltas,
  cartLineKey,
  findByBarcode,
  memberPriceFor,
  productAvailableStock,
  productDisplayPrice,
  resolveUnitPrice,
  sellableUnit,
  validatePricingConfig,
  validateVariants,
  wholesalePriceFor,
} from '../src/lib/pricing.ts';
import { validateCatalogOrder } from '../src/lib/server/catalog-order.ts';

const tiers = [
  { minQty: 10, price: 90000 },
  { minQty: 50, price: 80000 },
];
const memberPrices = { Bronze: 95000, Silver: 92000, Gold: 85000 };

// Grosir: hanya bila qty memenuhi syarat; tier termurah yang memenuhi.
assert.equal(wholesalePriceFor(tiers, 9), null);
assert.equal(wholesalePriceFor(tiers, 10).price, 90000);
assert.equal(wholesalePriceFor(tiers, 60).price, 80000);

// Member: tier atas mewarisi tier bawah bila belum diatur.
assert.deepEqual(memberPriceFor({ Bronze: 95000 }, 'Gold'), { price: 95000, tier: 'Bronze' });
assert.deepEqual(memberPriceFor(memberPrices, 'Silver'), { price: 92000, tier: 'Silver' });
assert.equal(memberPriceFor(memberPrices, null), null);

// Prioritas: termurah antara grosir dan member, tidak ditumpuk.
let resolved = resolveUnitPrice({ normalPrice: 100000, wholesaleTiers: tiers, memberPrices, quantity: 1, memberTier: null });
assert.deepEqual([resolved.price, resolved.source], [100000, 'normal']);
resolved = resolveUnitPrice({ normalPrice: 100000, wholesaleTiers: tiers, memberPrices, quantity: 1, memberTier: 'Bronze' });
assert.deepEqual([resolved.price, resolved.source], [95000, 'member']);
resolved = resolveUnitPrice({ normalPrice: 100000, wholesaleTiers: tiers, memberPrices, quantity: 10, memberTier: 'Bronze' });
assert.deepEqual([resolved.price, resolved.source], [90000, 'grosir']); // grosir lebih murah dari member Bronze
resolved = resolveUnitPrice({ normalPrice: 100000, wholesaleTiers: tiers, memberPrices, quantity: 10, memberTier: 'Gold' });
assert.deepEqual([resolved.price, resolved.source], [85000, 'member']); // member Gold lebih murah dari grosir
resolved = resolveUnitPrice({ normalPrice: 100000, wholesaleTiers: tiers, memberPrices, quantity: 60, memberTier: 'Gold' });
assert.deepEqual([resolved.price, resolved.source], [80000, 'grosir']);
// Harga grosir/member di atas normal diabaikan (tidak menaikkan harga).
resolved = resolveUnitPrice({
  normalPrice: 100000,
  wholesaleTiers: [{ minQty: 2, price: 120000 }],
  memberPrices: { Bronze: 110000 },
  quantity: 5,
  memberTier: 'Bronze',
});
assert.deepEqual([resolved.price, resolved.source], [100000, 'normal']);

// Produk bervarian: unit jual per varian, agregat turunan.
const shirt = {
  name: 'Kemeja',
  price: 100000,
  stock: 15,
  reservedStock: 3,
  attributes: { brand: 'X', barcode: '8990001' },
  variants: [
    { id: 'm-hitam', name: 'M — Hitam', sku: 'KMJ-M-HTM', barcode: '8991001', price: 100000, stock: 10, reservedStock: 2, wholesaleTiers: tiers, memberPrices },
    { id: 'l-hitam', name: 'L — Hitam', sku: 'KMJ-L-HTM', barcode: '8991002', price: 110000, stock: 5, reservedStock: 1 },
  ],
};
const unit = sellableUnit(shirt, 'm-hitam');
assert.equal(unit.displayName, 'Kemeja — M — Hitam');
assert.equal(unit.available, 8);
assert.equal(sellableUnit(shirt, null), null); // wajib pilih varian
assert.equal(sellableUnit(shirt, 'xxl'), null); // varian karangan ditolak
assert.equal(productAvailableStock(shirt), 12);
assert.equal(productDisplayPrice(shirt), 100000);
assert.equal(cartLineKey('p1', 'm-hitam'), 'p1::m-hitam');
assert.equal(cartLineKey('p1', null), 'p1');

// Produk lama tanpa varian tetap jalan; variantId asing ditolak.
const legacy = { name: 'Celana', price: 150000, stock: 4, reservedStock: 1, attributes: { barcode: '8990002' } };
assert.equal(sellableUnit(legacy, null).available, 3);
assert.equal(sellableUnit(legacy, 'm-hitam'), null);

// Barcode varian menang, lalu SKU varian, lalu barcode produk.
assert.equal(findByBarcode([shirt, legacy], '8991002').variant.id, 'l-hitam');
assert.equal(findByBarcode([shirt, legacy], 'KMJ-M-HTM').variant.id, 'm-hitam');
assert.equal(findByBarcode([shirt, legacy], '8990001').variant, null);
assert.equal(findByBarcode([shirt, legacy], 'tidak-ada'), null);

// Reservasi per varian: reservasi naik hanya di varian itu, agregat sinkron.
let patch = applyStockDeltas(shirt, [{ variantId: 'l-hitam', reservedDelta: 3 }]);
assert.equal(patch.variants.find(v => v.id === 'l-hitam').reservedStock, 4);
assert.equal(patch.variants.find(v => v.id === 'm-hitam').reservedStock, 2);
assert.equal(patch.reservedStock, 6);
assert.equal(patch.stock, 15);
// Pelunasan: stok fisik + reservasi varian turun bersamaan.
patch = applyStockDeltas(shirt, [{ variantId: 'm-hitam', stockDelta: -2, reservedDelta: -2 }]);
assert.equal(patch.variants.find(v => v.id === 'm-hitam').stock, 8);
assert.equal(patch.variants.find(v => v.id === 'm-hitam').reservedStock, 0);
assert.equal(patch.stock, 13);
assert.equal(patch.reservedStock, 1);
// Lepas reservasi tidak pernah negatif; produk lama tanpa varian.
patch = applyStockDeltas(legacy, [{ variantId: null, reservedDelta: -5 }]);
assert.deepEqual(patch, { stock: 4, reservedStock: 0 });

// Validator katalog: varian + grosir/member dari database, stok per varian.
const products = new Map([['p1', shirt], ['p2', legacy]]);
const order = validateCatalogOrder(
  [{ productId: 'p1', variantId: 'm-hitam', quantity: 8, price: 1 }],
  products,
  null,
  { memberTier: 'Gold' },
);
assert.equal(order.items[0].productName, 'Kemeja — M — Hitam');
assert.equal(order.items[0].price, 85000); // member Gold < grosir qty 8 (belum memenuhi 10)
assert.equal(order.items[0].priceSource, 'member');
assert.equal(order.items[0].normalPrice, 100000);
// Stok varian kurang ditolak walau stok produk total cukup.
assert.throws(() => validateCatalogOrder([{ productId: 'p1', variantId: 'l-hitam', quantity: 5 }], products, null));
// Tanpa variantId untuk produk bervarian ditolak; varian karangan ditolak.
assert.throws(() => validateCatalogOrder([{ productId: 'p1', quantity: 1 }], products, null));
assert.throws(() => validateCatalogOrder([{ productId: 'p1', variantId: 'xxl', quantity: 1 }], products, null));
// Tamu tidak dapat harga member; grosir tetap berlaku untuk tamu.
const guestBulk = validateCatalogOrder(
  [{ productId: 'p2', quantity: 2 }],
  new Map([['p2', { ...legacy, stock: 20, reservedStock: 0, wholesaleTiers: [{ minQty: 2, price: 130000 }], memberPrices: { Bronze: 140000 } }]]),
  null,
  { memberTier: null },
);
assert.deepEqual([guestBulk.items[0].price, guestBulk.items[0].priceSource], [130000, 'grosir']);

// Validasi konfigurasi form/API.
assert.equal(validatePricingConfig([{ minQty: 1, price: 10 }], {}, 'produk').ok, false);
assert.equal(validatePricingConfig([{ minQty: 10, price: 10 }, { minQty: 10, price: 9 }], {}, 'produk').ok, false);
assert.equal(validatePricingConfig([], { Gold: -1 }, 'produk').ok, false);
assert.equal(validatePricingConfig(tiers, memberPrices, 'produk').ok, true);
assert.equal(validateVariants([{ id: 'a', name: 'A', price: 1000, stock: 1, barcode: 'x' }, { id: 'b', name: 'B', price: 1000, stock: 1, sku: 'x' }]).ok, false);
assert.equal(validateVariants([{ id: 'a', name: 'A', price: 1000.5, stock: 1 }]).ok, false);
const validVariants = validateVariants([{ id: 'a', name: 'A', price: 1000, stock: 1, reservedStock: 99 }]);
assert.equal(validVariants.ok, true);
assert.equal(validVariants.variants[0].reservedStock, 0); // reservasi klien tidak dipercaya

console.log('test-pricing: semua lolos');
