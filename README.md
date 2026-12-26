# Chika POS (Retail)

POS toko retail multi-tenant (Next.js + Firebase). Alur khasnya
**pending order**: pesanan ditahan/disiapkan (status bertahap,
reservasi stok, DP + sisa bayar, tenggat ambil, hold dari kasir),
baru dilunasi di kasir. Produk saudara untuk kuliner adalah
Chika POS F&B (`chikafnbv2`, alur dapur) — positioning dan fitur
khas keduanya tidak dicampur.

## Satu Firestore, satu panel superadmin

Kedua produk berbagi satu project Firebase/Firestore dan koleksi
yang sama (`stores`, `users`, `topUpRequests`, `appSettings`,
`tokenAdjustments`, `superadminAuditLogs`). Panel `/superadmin`
adalah panel yang sama untuk keduanya — pengaturan platform
(QRIS, rekening bank, biaya transaksi, WhatsApp, promo login)
satu untuk F&B + retail, membuka panel dari aplikasi mana pun
mengelola data yang sama. Jenis toko ditandai `stores.storeType`
(`'retail'` diisi registrasi aplikasi ini, `'fnb'` dari aplikasi
F&B; toko lama tanpa penanda = belum terklasifikasi, bisa
ditetapkan manual dari panel). Dashboard retail tidak memuat
toko `fnb`.

**Peringatan rules:** `firestore.rules`/`storage.rules` kedua repo
menargetkan project yang sama, jadi deploy dari satu repo menimpa
yang lain. File rules di repo ini adalah gabungan (union) F&B +
retail; repo `chikafnbv2` harus menyalin union yang sama sebelum
deploy rules dari sana, agar perlindungan kedua produk tidak
saling menghapus.

URL publik resmi: **https://retail.era5758.biz.id** (sumber tunggal
`src/lib/site-url.ts`; sitemap/robots/canonical/OG, katalog, tautan
bayar langganan, callback webhook, dan pesan WA memakai subdomain
ini). Domain lama `chikapos.vercel.app` tetap aktif sebagai cadangan
tanpa redirect paksa; webhook masuk diterima di kedua domain
(verifikasi HMAC, bukan host). Env `NEXT_PUBLIC_BASE_URL` lama
bernilai domain vercel.app/web.app otomatis dipetakan ke subdomain
baru. CORS bucket R2 di panel Cloudflare wajib memuat origin
`https://retail.era5758.biz.id` dan `https://chikapos.vercel.app`.

Gambar diunggah ke Cloudflare R2 lewat `/api/upload` (kompres WebP
maks 1200px, kunci berprefix `retail/`, bukti top-up privat
`r2://retail/topups/...`). Env yang dibutuhkan: `R2_ACCOUNT_ID`,
`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`,
`R2_PUBLIC_BASE_URL`. Boleh bucket yang sama dengan F&B (prefix
mencegah tercampur); bila env belum lengkap, upload jatuh kembali
ke Firebase Storage.

## QRIS dinamis

- **QRIS toko**: toko menyimpan payload QRIS statisnya di
  Pengaturan Katalog (gambar terbaca otomatis / tempel teks,
  auto-save, nama merchant tampil). Kasir, katalog publik, dan
  pencatatan DP menampilkan QR nominal pas (pelunasan pending =
  sisa bayar). Tanpa payload, jatuh kembali ke gambar QRIS statis.
  Dana masuk langsung ke merchant toko; kasir tetap konfirmasi
  manual. Ini bukan payment gateway.
- **Top-up token QRIS platform**: superadmin mengisi payload QRIS
  platform + Merchant ID GoPay di panel `/superadmin` tab Pengaturan (tersimpan
  server-side di `appSettings/qrisConfig`, tidak terbaca klien
  toko). Dialog top-up menampilkan QR nominal unik; pembayaran
  terdeteksi dari mutasi GoPay Merchant dan token bertambah
  otomatis (approve transaksional, satu mutasi satu top-up).
  Transfer bank + bukti + verifikasi manual tetap tersedia.

### Kode unik nominal top-up (merchant GoPay yang sama)

Satu merchant GoPay dipakai tiga produk, jadi rentang kode unik
nominalnya dipisah agar mutasi tidak salah mengkredit produk lain:

| Produk | Kode unik |
|---|---|
| MiraTrade | 1–999 |
| Chika POS F&B | 100–999 |
| Chika POS Retail | **7000–7999**, nominal top-up wajib kelipatan Rp10.000 (total selalu berakhir 7000–7999) |

Server memilih kode dan mengunci nominal selama pengajuan pending
(`topUpAmountLocks`).

### Deteksi mutasi GoPay — jalur tidak resmi

GoPay Merchant tidak menyediakan API pembayaran publik; mutasi
dibaca memakai sesi merchant admin sendiri (login OTP SMS dari
`/superadmin-qris`, sesi hanya di server `platformSecrets`).
Jalur ini bisa berubah/dibatasi sewaktu-waktu. QR tampil bukan
bukti pembayaran lunas otomatis — itu baru terbukti setelah uji
bayar kecil sungguhan terdeteksi. Cron verifikasi:
`GET /api/cron/verify-topups` dengan header
`Authorization: Bearer <CRON_SECRET>`.

### Payment hub pusat platform (di belakang env flag)

Keputusan 22 Des 2026: pembayaran platform semua aplikasi dipusatkan
ke satu payment hub (satu sesi GoPay, satu poller, nominal unik
global, webhook `payment.paid`). Retail terhubung pertama. Bila env
`PAYMENT_HUB_URL` + `PAYMENT_HUB_API_KEY` +
`PAYMENT_HUB_WEBHOOK_SECRET` terisi, invoice top-up QRIS dibuat hub
(kode unik hub 1–999 **ditambahkan** ke nominal top-up, maksimal
+Rp999 ditanggung pembeli; rentang ini tumpang tindih legacy
MiraTrade 1–999 / F&B 100–999 selama migrasi, jadi migrasi
keduanya ke hub perlu dipercepat), pelunasan datang lewat
webhook `POST /api/payment-hub/webhook` (HMAC, idempotent) +
polling status hub dari dialog/cron, dan pengajuan hub dikecualikan
dari poller legacy di atas. Bila env kosong, top-up memakai jalur
legacy persis seperti sebelumnya. QRIS kasir/katalog tenant tidak
lewat hub.

### Checkout QRIS langganan sekali klik

Kartu Paket Langganan: pilihan utama **Bayar QRIS** (Starter
Rp49.000/Growth Rp129.000/Bisnis Rp299.000 per outlet/bulan, tahunan
bayar 10 bulan) membuat order `subscriptionOrders` + invoice hub
total persis termasuk kode unik, QRIS berbingkai kop **Chika POS**
(footer `System SaaS by MiraHub`), halaman bayar publik bertanda
tangan `/bayar-langganan/[token]`, berlaku **1x24 jam**. Webhook
`payment.paid` HMAC (atau polling status dialog/halaman bayar/cron)
mengaktifkan paket secara idempotent; kode unik bukan
pendapatan/saldo. Riwayat order + kuitansi PDF ada di kartu paket.
Pilihan kedua tetap bayar memakai saldo token lama. Tanpa env
`PAYMENT_HUB_URL` + `PAYMENT_HUB_API_KEY` +
`PAYMENT_HUB_WEBHOOK_SECRET` checkout jujur nonaktif dengan daftar
env yang kurang; isi nilainya langsung di Vercel lalu redeploy.

### Provisioning MiraHub otomatis

Toko retail ter-provisioning otomatis ke MiraHub (MiraQRIS +
WhatsApp AI CS, tipe aplikasi `chika-retail`) saat toko dibuat dan
saat admin pertama membuka Pengaturan → Koneksi MiraHub; kuota
mengikuti paket Chika (Starter 300 WA tanpa AI, Growth
1.500/1.000, Bisnis 4.500/3.000, trial 14 hari kuota Growth) dan
disinkronkan saat paket berubah / trial habis (kuota 0/0).
MiraHub sudah termasuk harga paket Chika — tenant tidak melihat
harga paket MiraHub. Kredensial hasil provisioning disimpan
terenkripsi AES-256-GCM server-side (`hubConnections`, server-only)
dan tidak pernah dikembalikan ke klien. Koneksi manual existing
tidak ditimpa diam-diam; pindah ke otomatis hanya tombol eksplisit
berperingatan. Env server: `CHIKA_PROVISIONING_SECRET` (sama dengan
`MIRAHUB_PROVISIONING_SECRET` di MiraHub) + `MIRAHUB_BASE_URL`
opsional — kosong/gagal = pesan jujur + fallback manual, registrasi
toko tidak gagal. Pairing WhatsApp/QRIS di dashboard MiraHub dengan
email terverifikasi yang sama dengan email admin toko.

### Follow Up Pesanan Cerdas

Modal Follow Up Pesanan Cerdas (26 Des 2026): **Kirim WhatsApp**
server-side lewat API MiraHub memakai kredensial koneksi toko itu
sendiri, jadi pengirimnya nomor WhatsApp toko yang terhubung di
MiraHub — bukan nomor pusat. Belum terhubung/pairing: status jelas
"WhatsApp belum terhubung ke MiraHub" + tautan dashboard MiraHub,
dan wa.me manual berlabel "dari nomor di perangkat ini". Nomor
pelanggan dinormalisasi 0→62, kirim idempoten per transaksi, kuota
WA ditegakkan MiraHub mengikuti paket (kelebihan Rp20/pesan),
tidak dipotong dobel lokal.

**Panggil Suara**: satu suara AI perempuan Bahasa Indonesia
konsisten dari server (OpenAI `gpt-4o-mini-tts`, voice `coral`,
speed 0,95, nama + nomor nota jelas, jeda antarbaris), cache privat
TTL 10 menit, putar ulang tanpa buat ulang. Server gagal: fallback
TTS lokal perangkat (voice id-ID perempuan natural, rate 0,95,
pitch 1,10, jeda 280ms) dengan pemberitahuan suara cadangan.
API key hanya env server `OPENAI_API_KEY` yang sudah ada.

**Tarif + persetujuan**: teks AI dan Panggil Suara memotong
**0,1 Pradana Token per aksi yang benar-benar dibuat** (1 token =
Rp1.000), hanya sesudah owner/admin menyetujui di **Pengaturan
toko → kartu Follow Up Cerdas**. Default mati untuk toko lama;
selama mati kedua aksi tidak jalan dan tidak ada potongan.
Cache/putar ulang/fallback lokal tidak dipotong, saldo kurang
ditolak dengan arahan top-up (tidak negatif), potongan idempoten
per percobaan dan tercatat terlihat tenant di kartu yang sama
(`tokenAdjustments`). Pemakaian teks/suara/WA dicatat agregat per
toko (`followUpUsage`), rate-limit 12/menit/pengguna/aksi.
Uji: `npm run test:order-follow-up`.

## Pengembangan

```bash
npm install
npm run dev
npm run test:qris
npm run test:topup-qris
npm run test:catalog-order
npm run test:pending-order
npm run test:subscription-checkout
npm run test:provisioning
npm run test:order-follow-up
npm run build
```

Variabel lingkungan: lihat `.env.example`. Rules Firestore/Storage
harus di-deploy terpisah: `firebase deploy --only firestore:rules,storage`.

## Harga resmi

Paket per outlet/bulan (sumber: `src/lib/subscription-plans.ts`):
Starter Rp49.000 (kasir + katalog + QRIS, 300 WhatsApp, tanpa AI),
Growth Rp129.000 (AI CS 1.000 balasan, 1.500 WhatsApp),
Bisnis Rp299.000 (s.d. 3 outlet, AI CS 3.000 balasan, 4.500 WhatsApp).
Trial 14 hari fitur Growth untuk toko baru. Tahunan bayar 10 bulan.
Kelebihan kuota memakai saldo token bersama (top-up min Rp25.000):
WhatsApp Rp20/pesan, balasan AI Rp150/balasan. Token lama tenant
terkonversi Rp1.000/token dan tidak hangus — bisa langsung membayar
paket (Starter = 49 token lama) maupun kelebihan kuota.
