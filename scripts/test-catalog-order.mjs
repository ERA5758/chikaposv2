// Uji logika validasi pesanan katalog tanpa Firebase sungguhan.
// Jalankan: npm run test:catalog-order
import assert from 'node:assert/strict';
import { validateCatalogOrder, sanitizeCatalogCustomer, CatalogOrderError } from '../src/lib/server/catalog-order.ts';

const products = new Map([
  ['p1', { name: 'Kemeja', price: 100000, stock: 5 }],
  ['p2', { name: 'Celana', price: 150000, stock: 2 }],
]);
const settings = { taxPercentage: 10, serviceFeePercentage: 5 };

// Harga/nama dari database, bukan dari klien; total dihitung server.
const ok = validateCatalogOrder(
  [{ productId: 'p1', quantity: 2, price: 1, productName: 'Palsu' }],
  products,
  settings,
);
assert.equal(ok.items[0].price, 100000);
assert.equal(ok.items[0].productName, 'Kemeja');
assert.equal(ok.subtotal, 200000);
assert.equal(ok.taxAmount, 20000);
assert.equal(ok.serviceFeeAmount, 10000);
assert.equal(ok.totalAmount, 230000);

// Stok kurang ditolak, termasuk akal-akalan memecah baris.
assert.throws(
  () => validateCatalogOrder([{ productId: 'p2', quantity: 3 }], products, settings),
  CatalogOrderError,
);
assert.throws(
  () => validateCatalogOrder(
    [{ productId: 'p2', quantity: 2 }, { productId: 'p2', quantity: 1 }],
    products,
    settings,
  ),
  CatalogOrderError,
);

// Produk tidak ada / kuantitas tidak sah / keranjang kosong ditolak.
assert.throws(() => validateCatalogOrder([{ productId: 'xx', quantity: 1 }], products, settings), CatalogOrderError);
assert.throws(() => validateCatalogOrder([{ productId: 'p1', quantity: 0 }], products, settings), CatalogOrderError);
assert.throws(() => validateCatalogOrder([{ productId: 'p1', quantity: 1.5 }], products, settings), CatalogOrderError);
assert.throws(() => validateCatalogOrder([], products, settings), CatalogOrderError);

// Tanpa financialSettings: pajak/biaya layanan 0.
const noTax = validateCatalogOrder([{ productId: 'p1', quantity: 1 }], products, null);
assert.equal(noTax.totalAmount, 100000);

// Pelanggan: field asing dibuang, nama/HP wajib.
const customer = sanitizeCatalogCustomer({ name: ' Ani ', phone: '0812', role: 'superadmin', loyaltyPoints: 'x' });
assert.equal(customer.name, 'Ani');
assert.equal(customer.loyaltyPoints, 0);
assert.equal('role' in customer, false);
assert.throws(() => sanitizeCatalogCustomer({ name: '', phone: '' }), CatalogOrderError);

console.log('test-catalog-order: semua lolos');
