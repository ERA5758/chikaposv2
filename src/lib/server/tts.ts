// Sintesis TTS server Panggil Suara + cache privat (server saja,
// 26 Des 2026). Satu suara perempuan konsisten gpt-4o-mini-tts
// voice coral untuk semua tenant; API key hanya env server.
// Cache hash teks di memori instance (TTL 10 menit, maks 50,
// privat, tanpa URL publik, tidak disimpan ke database) —
// putar ulang di klien tidak memanggil server sama sekali.

import OpenAI from 'openai';
import {
  TTS_CACHE_MAX_ENTRIES,
  TTS_SERVER_INSTRUCTIONS,
  TTS_SERVER_MODEL,
  TTS_SERVER_SPEED,
  TTS_SERVER_VOICE,
  isTtsCacheFresh,
  ttsCacheKey,
  type TtsCacheEntry,
} from '../tts-server-core.ts';

const cache = new Map<string, TtsCacheEntry>();

export function getCachedTtsAudio(text: string): string | null {
  const key = ttsCacheKey(text);
  const entry = cache.get(key);
  if (!isTtsCacheFresh(entry, Date.now())) {
    if (entry) cache.delete(key);
    return null;
  }
  return entry!.audioDataUri;
}

export async function synthesizeTtsAudio(
  text: string,
): Promise<{ audioDataUri: string; cacheHit: boolean }> {
  const cached = getCachedTtsAudio(text);
  if (cached) return { audioDataUri: cached, cacheHit: true };
  if (!process.env.OPENAI_API_KEY) {
    throw new Error('OPENAI_API_KEY environment variable not set.');
  }
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  const mp3 = await openai.audio.speech.create({
    model: TTS_SERVER_MODEL,
    voice: TTS_SERVER_VOICE,
    input: text,
    instructions: TTS_SERVER_INSTRUCTIONS,
    speed: TTS_SERVER_SPEED,
    response_format: 'mp3',
  });
  const buffer = Buffer.from(await mp3.arrayBuffer());
  const audioDataUri = `data:audio/mpeg;base64,${buffer.toString('base64')}`;
  if (cache.size >= TTS_CACHE_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(ttsCacheKey(text), { audioDataUri, createdAtMs: Date.now() });
  return { audioDataUri, cacheHit: false };
}
