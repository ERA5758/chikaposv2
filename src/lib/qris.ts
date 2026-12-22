// QRIS dinamis dari QRIS statis merchant (standar EMVCo Merchant Presented Mode).
//
// Payload QRIS statis toko diubah menjadi dinamis dengan:
//   - tag 01 (Point of Initiation Method): "11" (statis) -> "12" (dinamis)
//   - tag 54 (Transaction Amount): nominal transaksi dalam rupiah
//   - tag 62 subtag 01 (Bill Number): referensi transaksi, opsional
//   - tag 63 (CRC16-CCITT): dihitung ulang
//
// Ini bukan payment gateway: dana tetap masuk langsung ke merchant
// toko, dan kasir tetap mengonfirmasi pembayaran diterima. Keuntungannya
// pelanggan tidak perlu mengetik nominal sendiri, jadi tidak ada lagi
// salah nominal / kurang bayar.

export interface QrisInfo {
  merchantName: string | null;
  merchantCity: string | null;
  /** Nominal yang sudah tertanam di payload, bila ada. */
  amount: number | null;
  isDynamic: boolean;
}

interface TlvField {
  tag: string;
  value: string;
}

function parseTlv(payload: string): TlvField[] | null {
  const fields: TlvField[] = [];
  let i = 0;
  while (i < payload.length) {
    if (i + 4 > payload.length) return null;
    const tag = payload.slice(i, i + 2);
    const length = Number(payload.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(tag) || !Number.isInteger(length) || length < 0) return null;
    const value = payload.slice(i + 4, i + 4 + length);
    if (value.length !== length) return null;
    fields.push({ tag, value });
    i += 4 + length;
  }
  return i === payload.length ? fields : null;
}

function serializeTlv(fields: TlvField[]): string {
  return fields
    .map((f) => `${f.tag}${String(f.value.length).padStart(2, '0')}${f.value}`)
    .join('');
}

/** CRC16-CCITT (poly 0x1021, init 0xFFFF) sesuai spesifikasi EMVCo. */
export function crc16Ccitt(input: string): string {
  let crc = 0xffff;
  for (let i = 0; i < input.length; i++) {
    crc ^= input.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/**
 * Memeriksa payload adalah QRIS yang sah: struktur TLV utuh, diawali
 * Payload Format Indicator "01", mata uang IDR (tag 53 = 360) bila ada,
 * dan CRC cocok.
 */
export function isValidQrisPayload(payload: string): boolean {
  const clean = payload.trim();
  const fields = parseTlv(clean);
  if (!fields || fields.length < 5) return false;

  const byTag = new Map(fields.map((f) => [f.tag, f.value]));
  if (byTag.get('00') !== '01') return false;
  if (byTag.has('53') && byTag.get('53') !== '360') return false;

  const crcField = fields[fields.length - 1];
  if (crcField.tag !== '63' || crcField.value.length !== 4) return false;
  const withoutCrcValue = clean.slice(0, -4);
  return crc16Ccitt(withoutCrcValue) === crcField.value.toUpperCase();
}

export function parseQrisInfo(payload: string): QrisInfo | null {
  if (!isValidQrisPayload(payload)) return null;
  const fields = parseTlv(payload.trim())!;
  const byTag = new Map(fields.map((f) => [f.tag, f.value]));
  const amount = byTag.has('54') ? Number(byTag.get('54')) : null;
  return {
    merchantName: byTag.get('59') ?? null,
    merchantCity: byTag.get('60') ?? null,
    amount: amount !== null && Number.isFinite(amount) ? amount : null,
    isDynamic: byTag.get('01') === '12',
  };
}

/**
 * Membuat payload QRIS dinamis dengan nominal tertentu dari payload
 * statis (atau dinamis) merchant. Mengembalikan null bila payload
 * tidak sah atau nominal tidak valid.
 */
export function makeDynamicQris(
  staticPayload: string,
  amountRupiah: number,
  billNumber?: string,
): string | null {
  const clean = staticPayload.trim();
  if (!isValidQrisPayload(clean)) return null;

  const amount = Math.round(amountRupiah);
  if (!Number.isFinite(amount) || amount <= 0) return null;

  const fields = parseTlv(clean)!.filter((f) => f.tag !== '63');

  const setField = (tag: string, value: string) => {
    const existing = fields.find((f) => f.tag === tag);
    if (existing) existing.value = value;
    else fields.push({ tag, value });
  };

  setField('01', '12');
  setField('54', String(amount));

  if (billNumber) {
    // Tag 62 (Additional Data) subtag 01 = Bill Number.
    const reference = billNumber.replace(/[^A-Za-z0-9-]/g, '').slice(0, 25);
    if (reference) {
      const existing = fields.find((f) => f.tag === '62');
      const subFields = existing ? parseTlv(existing.value) ?? [] : [];
      const sub = subFields.find((f) => f.tag === '01');
      if (sub) sub.value = reference;
      else subFields.push({ tag: '01', value: reference });
      setField('62', serializeTlv(subFields));
    }
  }

  // Urutan tag menaik sesuai konvensi EMVCo, CRC selalu terakhir.
  fields.sort((a, b) => a.tag.localeCompare(b.tag));
  const body = serializeTlv(fields) + '6304';
  return body + crc16Ccitt(body);
}
