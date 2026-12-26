// Pencatatan pemakaian + rate-limit pengaman Follow Up Pesanan
// Cerdas Retail (server saja, 26 Des 2026).
//
// Teks AI + Panggil Suara server dipotong 0,1 Pradana Token per
// aksi yang benar-benar dibuat sesudah persetujuan owner/admin
// (lihat follow-up-billing.ts); di sini pemakaian dicatat agregat
// per toko dan rate-limit 12/menit/pengguna/aksi dipasang.
// Kirim WhatsApp: kuota ditegakkan MiraHub mengikuti paket,
// tidak dipotong dobel lokal; pemakaiannya tetap dicatat.
//
// Catatan pemakaian: root followUpUsage/{storeId}_{yyyy-mm},
// server-only (default deny di firestore.rules), hanya hitungan
// agregat — teks/audio pelanggan tidak disimpan di sini.
// Rate-limit jendela geser di memori instance server (pengaman,
// bukan penagihan).

import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { ttsRateLimitDecision } from '../tts-server-core.ts';

export const FOLLOW_UP_RATE_LIMITS = {
  text: 12,
  tts: 12,
  whatsapp: 12,
} as const;

export type FollowUpRateKind = keyof typeof FOLLOW_UP_RATE_LIMITS;

const rateBuckets = new Map<string, number[]>();

export function checkFollowUpRateLimit(
  kind: FollowUpRateKind,
  uid: string,
  nowMs: number = Date.now(),
): { allowed: boolean; retryAfterSeconds: number } {
  const key = `${kind}:${uid}`;
  const decision = ttsRateLimitDecision(
    rateBuckets.get(key) || [],
    nowMs,
    FOLLOW_UP_RATE_LIMITS[kind],
  );
  rateBuckets.set(key, decision.timestamps);
  if (rateBuckets.size > 5000) {
    for (const [bucketKey, timestamps] of rateBuckets) {
      if (timestamps.every((t) => nowMs - t >= 60_000)) rateBuckets.delete(bucketKey);
    }
  }
  return { allowed: decision.allowed, retryAfterSeconds: decision.retryAfterSeconds };
}

export function usageMonthKey(now: Date = new Date()): string {
  // Bulan berjalan Asia/Jakarta (yyyy-mm).
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(now);
  const year = parts.find((p) => p.type === 'year')?.value || '1970';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  return `${year}-${month}`;
}

export type FollowUpUsageKind = 'text' | 'tts' | 'ttsCacheHit' | 'whatsapp';

const USAGE_FIELDS: Record<FollowUpUsageKind, string> = {
  text: 'textCount',
  tts: 'ttsCount',
  ttsCacheHit: 'ttsCacheHitCount',
  whatsapp: 'whatsappCount',
};

/** Catat satu pemakaian agregat; gagal catat tidak menggagalkan aksi. */
export async function recordFollowUpUsage(
  db: Firestore,
  storeId: string,
  kind: FollowUpUsageKind,
  chars: number = 0,
): Promise<void> {
  if (!storeId) return;
  const field = USAGE_FIELDS[kind];
  const month = usageMonthKey();
  try {
    await db
      .collection('followUpUsage')
      .doc(`${storeId}_${month}`)
      .set(
        {
          storeId,
          month,
          [field]: FieldValue.increment(1),
          ...(chars > 0 ? { [`${field}Chars`]: FieldValue.increment(chars) } : {}),
          updatedAtMs: Date.now(),
        },
        { merge: true },
      );
  } catch (error) {
    console.error('Gagal mencatat pemakaian follow up:', error);
  }
}
