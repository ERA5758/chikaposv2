# Retur per item, shift kasir, uang diterima/kembalian (retail)

## Koleksi baru (subkoleksi `stores/{storeId}`, tulis hanya server)

- `returns/{id}` — dokumen retur per item: transaksi asal, item
  produk/varian + qty + kondisi (`kembali-ke-stok`/`rusak`), mode
  `refund`/`tukar`, barang pengganti, nilai retur/pengganti/neto,
  penyelesaian uang (arah/metode/nominal, uang diterima/kembalian
  bila tunai masuk), penyesuaian poin/token, alasan, siapa/kapan,
  shift pemroses.
- `cashierShifts/{id}` — sesi shift: kasir, modal awal, waktu
  buka/tutup, total masuk/keluar per metode, uang fisik dihitung,
  tunai seharusnya, selisih, catatan.
- `cashMovements/{id}` — buku kas per kejadian uang kasir
  (penjualan, pelunasan pending, DP, retur, tukar tambah, refund
  utuh, pembayaran piutang), bertanda masuk/keluar, terikat
  `shiftId` bila kasir punya shift terbuka.
- `cashierShiftState/{uid}` — pointer shift terbuka per kasir
  (satu kasir maksimal satu shift terbuka, transaksional).

Rules: anggota toko hanya membaca keempat koleksi; tulis hanya API
server. File rules identik di repo F&B dan retail.

## Retur per item + tukar barang

Dari detail transaksi (Riwayat Transaksi → ⋯ → Retur Per Item /
Tukar), termasuk transaksi hasil pelunasan pending. Qty per unit
jual tidak bisa melebihi qty beli dikurangi retur sebelumnya:
dokumen retur sebelumnya dibaca di transaksi Firestore yang sama,
dan `requestId` dari dialog membuat kirim ulang idempoten.

Nilai retur = harga yang dibayar × qty, diskalakan faktor
total/subtotal transaksi asal agar diskon manual, pajak, dan biaya
layanan terbagi proporsional; retur yang menghabiskan semua item
mengambil sisa persis total (tidak ada selisih pembulatan).
Pengembalian uang tunai/transfer/QRIS/kartu (tidak ada saldo toko,
jadi tidak ada metode saldo). Tukar barang: pengganti dihargai
grosir/member termurah saat retur, stok pengganti dicek, selisih
dibayar pelanggan atau dikembalikan toko menurut metode terpilih.

Kondisi rusak tidak kembali ke stok; kondisi baik kembali ke unit
jualnya dan tercatat di `stockLedger` sumber `retur` (pengganti
keluar sumber `tukar-barang`). Produk/varian yang sudah dihapus:
uang tetap kembali, stok dilewati dan ditandai di dokumen retur.

Poin + token proporsional terhadap nilai NETO (retur − pengganti),
dihitung kumulatif agar retur bertahap tidak dobel: poin didapat
ditarik `pointsEarned × neto kumulatif/total` (dibatasi saldo,
kekurangan dicatat `pointsShortfall`, tidak pernah negatif), poin
ditukar dikembalikan proporsi sama, token biaya dikembalikan
`fee × neto kumulatif/total` (tukar tambah neto negatif memotong
token tambahan; saldo token dicek). Refund transaksi utuh tetap
jalan dan hanya mengembalikan sisa yang belum diretur.

Transaksi piutang (Belum Dibayar) tidak bisa diretur per item
sebelum lunas; lunasi dulu atau refund utuh.

## Shift kasir + kebijakan wajib-shift

Menu **Shift Kasir** (Operasional): buka shift (modal awal kas),
tutup shift (hitung uang fisik; selisih wajib beralasan), laporan
shift + detail buku kas per shift, tutup paksa oleh admin.

Rekonsiliasi: tunai seharusnya = modal awal + tunai masuk − tunai
keluar (retur/refund tunai). QRIS/kartu/transfer dilaporkan neto
terpisah, tidak ikut hitungan laci. Total per metode diperbarui
dalam transaksi yang sama dengan tiap kejadian uang, jadi laporan
tidak bisa tertinggal dari buku kas.

**Keputusan kebijakan:** `stores.shiftSettings.requireShift`
default mati. Toko lama tidak terkunci: transaksi tetap jalan
tanpa shift (UI kasir memperingatkan), tetapi bila kasir punya
shift terbuka semua uangnya otomatis terikat shift itu. Admin
menyalakan "wajib buka shift" di menu Shift Kasir bila siap;
sesudah itu server menolak checkout/pelunasan/DP/retur/refund/
pembayaran piutang tanpa shift terbuka. Jalan keluar admin selalu
ada: matikan lagi pengaturan itu, atau tutup paksa shift kasir
lain dengan catatan.

## Uang diterima + kembalian

Checkout tunai (termasuk pelunasan sisa pending), DP tunai, tukar
tambah tunai, dan pembayaran piutang tunai: input uang diterima,
tombol nominal cepat (pas + pembulatan 5/10/20/50/100 ribu),
kembalian tampil besar, kurang memblokir tombol. Server memvalidasi
ulang (kurang/pecahan ditolak; tidak dikirim = dianggap pas untuk
klien lama), mencatat `cashReceived`/`changeAmount` di transaksi/
DP/retur/pembayaran, dan struk menampilkannya.

## Bonus fase ini

- **Stok menipis:** `minStock` per produk (tanpa varian) dan per
  varian (form produk), badge di kasir + daftar produk, daftar di
  dashboard overview/admin. Tersedia = fisik − reservasi;
  `minStock` 0/kosong = tidak dipantau.
- **Piutang pelanggan:** transaksi Belum Dibayar bisa dibayar
  sebagian (`payments[]`, sisa tercatat, lunas mengubah status) di
  server + terikat shift; sebelumnya klien menulis status langsung.
- **Label barcode:** menu Label Barcode, salinan per produk/varian,
  QR berisi barcode/SKU + nama + harga, lembar siap cetak.
