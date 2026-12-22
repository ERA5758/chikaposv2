# Riwayat stok, stok opname, supplier & pembelian (retail)

## Koleksi baru (subkoleksi `stores/{storeId}`, tulis hanya server)

- `stockLedger/{id}` — riwayat stok: satu baris per unit jual
  (produk/varian) per kejadian, berisi siapa (`actorUid/Name`),
  kapan (`createdAt`), stok sebelum/sesudah/selisih, reservasi
  sebelum/sesudah/selisih (terpisah dari stok fisik), alasan, dan
  sumber: `penjualan`, `pelunasan-pending`, `refund`, `pembelian`,
  `opname`, `penyesuaian-manual`, `reservasi`,
  `pelepasan-reservasi`, `stok-awal`, `ubah-produk`, `hapus-produk`.
- `stockOpnames/{id}` — sesi opname `draft` → `diterapkan` /
  `dibatalkan`, item per produk/varian dengan stok sistem snapshot,
  hitungan fisik, dan alasan per item/sesi.
- `suppliers/{id}` — nama, kontak, WhatsApp, alamat, catatan.
- `purchases/{id}` — pesanan pembelian `dipesan` → `diterima`
  (atau `dibatalkan` sebelum diterima & sebelum ada pembayaran),
  item produk/varian qty + harga beli, pembayaran sebagian di
  `payments[]` (nominal/metode/waktu/petugas), `paidAmount`,
  `remainingAmount`, `paymentStatus`
  (`belum-bayar|sebagian|lunas`) selalu dihitung server.

Rules: anggota toko hanya membaca keempat koleksi ini; tulis hanya
API server (Admin SDK). File rules identik di repo F&B dan retail.

## Titik mutasi yang tercatat

Ledger ditulis dalam transaksi Firestore yang sama dengan perubahan
stoknya (`src/lib/server/stock-ledger.ts`): checkout kasir
(penjualan dibedakan dari pelunasan pending dan pelepasan sisa
reservasi yang tidak diambil), refund, reservasi pending
(katalog/hold), pelepasan reservasi (batal/kedaluwarsa), buat/ubah/
hapus produk, penyesuaian manual, opname, dan terima barang
pembelian. Mutasi produk dari klien F&B/toko belum terklasifikasi
tidak melewati jalur ini (klasifikasikan toko retail agar penuh).

## Opname & penyesuaian

Menu **Stok & Opname** (Operasional): tab Riwayat Stok (filter
sumber/produk/cari), tab Opname, tab Penyesuaian. Opname: muat
semua unit (hitungan awal = stok sistem) atau hitung dari nol
dengan scan barcode/SKU (+1 per scan, kamera atau ketik/Enter) dan
pencarian produk; simpan draft, lanjutkan draft, lalu terapkan.
Saat menerapkan server membaca ulang stok/reservasi terkini: item
yang hitungannya di bawah `reservedStock` pending aktif menolak
seluruh penerapan dengan pesan itemnya — tidak diam-diam melanggar
reservasi. Penyesuaian manual di luar opname (tab Penyesuaian dan
ubah stok inline di daftar produk) wajib beralasan dan tercatat.
Opname/penyesuaian/pembelian hanya admin; kasir bisa melihat
riwayat stok.

## Harga modal: rata-rata tertimbang

Dipilih **rata-rata tertimbang per unit jual**, bukan harga
terakhir, karena stok lama dan baru tercampur di rak yang sama:
modal baru = (stok fisik sebelum × modal lama + qty masuk × harga
beli) / (stok sebelum + qty masuk), dibulatkan ke rupiah. Stok
lama habis/modal belum diketahui → modal = harga beli masuk.
Varian punya `costPrice` sendiri (diperbarui pembelian varian itu,
bisa diisi manual admin di form varian); `costPrice` level produk
bervarian adalah agregat tertimbang stok variannya untuk
tampilan/laporan lama. Produk tanpa varian memakai `costPrice`
produk seperti sebelumnya.

## Pembelian & hutang

Menu **Supplier & Pembelian** (Manajemen, admin): tab Supplier,
tab Pembelian (buat pesanan, langsung terima atau terima nanti,
bayar awal opsional, riwayat + aksi terima/bayar/batal), tab
Hutang (sisa per supplier + daftar belum lunas + bayar sebagian).
Terima barang menambah stok transaksional + ledger `pembelian` +
modal tertimbang; pembayaran tidak boleh melebihi sisa hutang;
supplier yang sudah punya pembelian tidak bisa dihapus. Barang
yang sudah diterima tidak bisa dibatalkan di sini (retur pembelian
belum ada — koreksi stok lewat penyesuaian beralasan/opname).
