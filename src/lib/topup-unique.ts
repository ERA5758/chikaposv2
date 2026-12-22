// Kode unik nominal top-up token Chika POS RETAIL.
//
// Merchant GoPay yang sama dipakai tiga produk, jadi rentang kode
// uniknya dipisah agar mutasi tidak salah mengkredit produk lain:
//   MiraTrade    : kode 1..999    (server/gopayQris.ts pickUniqueAmount)
//   Chika POS F&B: kode 100..999  (dialog top-up chikafnbv2)
//   Chika POS Retail (file ini)   : kode 7000..7999, dan nominal
//     top-up wajib kelipatan Rp10.000 sehingga total selalu berakhir
//     di rentang 7000..7999 pada empat digit terakhir.
// Server yang memilih kode (bukan klien) dan mengunci nominal total
// selama pengajuan pending, supaya pencocokan mutasi tidak ambigu.

export const RETAIL_UNIQUE_CODE_MIN = 7000;
export const RETAIL_UNIQUE_CODE_MAX = 7999;

export function isRetailTopUpAmount(amount: number): boolean {
  return Number.isInteger(amount) && amount >= 10000 && amount % 10000 === 0;
}

/**
 * Pilih kode unik retail yang totalnya belum dipakai pengajuan
 * pending lain. Mengembalikan null bila rentang habis.
 */
export function pickRetailUniqueCode(
  amount: number,
  usedTotals: ReadonlySet<number>,
  random: () => number = Math.random,
): { uniqueCode: number; totalAmount: number } | null {
  if (!isRetailTopUpAmount(amount)) return null;
  const span = RETAIL_UNIQUE_CODE_MAX - RETAIL_UNIQUE_CODE_MIN + 1;
  const start = RETAIL_UNIQUE_CODE_MIN + Math.floor(random() * span);
  for (let step = 0; step < span; step += 1) {
    const code = RETAIL_UNIQUE_CODE_MIN + ((start - RETAIL_UNIQUE_CODE_MIN + step) % span);
    if (!usedTotals.has(amount + code)) {
      return { uniqueCode: code, totalAmount: amount + code };
    }
  }
  return null;
}
