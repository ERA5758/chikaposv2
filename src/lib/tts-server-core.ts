// Inti TTS server Panggil Suara — hanya server + tes (node:crypto),
// jangan diimpor komponen klien (26 Des 2026).
//
// Keputusan pengguna: SATU suara AI perempuan Bahasa Indonesia
// hangat yang konsisten dari server untuk semua tenant, gaya
// pantun/fakta tempo santai. Provider OpenAI gpt-4o-mini-tts
// (API key OpenAI aplikasi sudah terpasang di env server;
// ElevenLabs kuota habis, bukan ketergantungan). Voice 'coral'
// (perempuan hangat) + instruksi gaya Bahasa Indonesia + speed
// 0,95. Perkiraan biaya provider ±US$0,015/menit audio, jadi
// panggilan 30–45 detik ±US$0,008–0,012 (perkiraan, bukan
// tagihan pasti); cache teks yang sama tidak memanggil provider
// lagi. TTS lokal perangkat hanya fallback bila server gagal.

import { createHash } from 'node:crypto';

export const TTS_SERVER_MODEL = 'gpt-4o-mini-tts';
export const TTS_SERVER_VOICE = 'coral';
export const TTS_SERVER_SPEED = 0.95;
export const TTS_SERVER_INSTRUCTIONS =
  'Bicaralah dalam Bahasa Indonesia sebagai perempuan yang hangat dan ramah, ' +
  'seperti memanggil pelanggan di toko. Tempo santai, jangan terburu-buru. ' +
  'Beri jeda pendek yang jelas di antara baris. Sebut nama pelanggan dan nomor ' +
  'nota dengan jelas. Bacakan bagian pantun atau fakta unik dengan nada ceria ' +
  'yang wajar, tidak berlebihan dan tidak cempreng.';

/** Cache audio privat di memori instance server saja: TTL pendek,
 *  tidak disimpan ke database/storage, tidak ada URL publik. */
export const TTS_CACHE_TTL_MS = 10 * 60_000;
export const TTS_CACHE_MAX_ENTRIES = 50;

/** Rate-limit wajar per pengguna: maks 12 permintaan/menit. */
export const TTS_RATE_LIMIT_PER_MINUTE = 12;
export const TTS_RATE_WINDOW_MS = 60_000;

export function ttsCacheKey(text: string): string {
  return createHash('sha256')
    .update(`${TTS_SERVER_MODEL}:${TTS_SERVER_VOICE}:${TTS_SERVER_SPEED}:${text}`)
    .digest('hex');
}

export interface TtsCacheEntry {
  audioDataUri: string;
  createdAtMs: number;
}

export function isTtsCacheFresh(entry: TtsCacheEntry | undefined, nowMs: number): boolean {
  return Boolean(entry && nowMs - entry.createdAtMs < TTS_CACHE_TTL_MS);
}

/**
 * Keputusan rate-limit jendela geser: daftar timestamp permintaan
 * sebelumnya -> boleh/tidak + daftar yang masih dalam jendela.
 */
export function ttsRateLimitDecision(
  previousTimestamps: readonly number[],
  nowMs: number,
  limit: number = TTS_RATE_LIMIT_PER_MINUTE,
  windowMs: number = TTS_RATE_WINDOW_MS,
): { allowed: boolean; timestamps: number[]; retryAfterSeconds: number } {
  const inWindow = previousTimestamps.filter((t) => nowMs - t < windowMs);
  if (inWindow.length >= limit) {
    const oldest = Math.min(...inWindow);
    return {
      allowed: false,
      timestamps: inWindow,
      retryAfterSeconds: Math.max(1, Math.ceil((windowMs - (nowMs - oldest)) / 1000)),
    };
  }
  return { allowed: true, timestamps: [...inWindow, nowMs], retryAfterSeconds: 0 };
}

/** Perkiraan biaya satu panggilan (US$) dari panjang teks:
 *  ±150 kata/menit pada speed 0,95, tarif ±US$0,015/menit. */
export function estimateTtsCostUsd(text: string): number {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean).length;
  const minutes = words / (150 * TTS_SERVER_SPEED);
  return Math.round(minutes * 0.015 * 10000) / 10000;
}
