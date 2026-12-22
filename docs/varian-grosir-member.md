# Varian produk + harga grosir/member (retail)

## Desain data

Produk tetap satu dokumen di `stores/{storeId}/products/{id}`.
Varian ditanam sebagai array `variants` di dokumen yang sama
(`id` stabil, `name`, `sku`, `barcode`, `price`, `stock`,
`reservedStock`, `wholesaleTiers`, `memberPrices`), bukan subkoleksi,
agar reservasi/penjualan per varian atomik dalam transaksi
pending/checkout yang sudah ada. Produk tanpa `variants` (data lama)
berperilaku persis seperti sebelumnya, tanpa migrasi.

Bila ada varian, `stock`/`reservedStock`/`price` level produk adalah
agregat turunan (total stok, total reservasi, harga varian termurah
untuk tampilan "mulai dari") yang disinkronkan server pada setiap
mutasi. Sumber kebenaran unit jual adalah variannya.

Harga grosir (`wholesaleTiers`: `minQty` ≥ 2 → harga satuan) dan harga
member (`memberPrices` per tier Bronze/Silver/Gold; tier atas mewarisi
tier bawah bila belum diatur) menempel pada unit jual: di produk untuk
produk tanpa varian, di tiap varian untuk produk bervarian.

Baris keranjang/pending/transaksi membawa `variantId`/`variantName`/
`sku`, `price` terpakai, `normalPrice`, dan `priceSource`
(`normal|grosir|member|snapshot`). `productName` sudah termasuk nama
varian agar struk/daftar lama tetap terbaca.

## Prioritas harga (tidak dobel diskon)

1. Harga snapshot pending order saat pelunasan (dijanjikan saat
   pesanan dibuat), per produk+varian.
2. Termurah antara harga grosir yang syarat qty-nya terpenuhi dan
   harga member tier pelanggan terdaftar. Keduanya tidak ditumpuk;
   label sumbernya tampil di kasir, katalog, pending, dan struk
   (harga normal dicoret bila lebih mahal).
3. Harga normal.

Harga grosir/member di atas harga normal diabaikan. Diskon manual
kasir (%/nominal) diterapkan sekali atas subtotal sesudahnya sebagai
tindakan eksplisit kasir; penukaran poin loyalitas tidak mengurangi
total uang (perilaku lama), jadi tidak ada penumpukan tersembunyi.
Pajak/biaya layanan dihitung sesudah diskon manual (perilaku lama).

Harga member hanya untuk pelanggan terdaftar yang terbukti di server:
checkout memakai dokumen pelanggan terpilih, katalog/hold memverifikasi
dokumen pelanggan toko + kecocokan nomor HP. Klaim tier dari klien
tidak pernah dipercaya.

## Mutasi hanya lewat server

Semua mutasi stok/harga retail berjalan di API server terautentikasi +
cek keanggotaan toko + transaksi Firestore, dan harga selalu dihitung
ulang dari database: checkout kasir, pesanan katalog, hold, DP/
pelunasan pending, buat/ubah/hapus/stok produk (`/api/products`), dan
refund (`/api/pos/refund`, idempoten). `reservedStock` tidak pernah
dipercaya dari klien; stok tidak boleh turun di bawah reservasi;
tambah/hapus varian dan hapus produk ditolak selama ada reservasi
pending aktif; SKU/barcode wajib unik se-toko (produk + semua varian)
agar scan tidak ambigu. Scan barcode/SKU varian langsung memasukkan
varian itu ke keranjang kasir; barcode produk bervarian membuka
pemilih varian.

Rules Firestore menolak tulis produk langsung dari klien untuk toko
retail terklasifikasi (`storeType='retail'`); F&B dan toko lama belum
terklasifikasi tetap jalur kliennya, jadi klasifikasikan toko lama
lewat panel superadmin agar perlindungan penuh. File rules identik di
repo F&B dan retail.
