// Pemilihan suara TTS lokal (speechSynthesis perangkat) untuk
// Panggil Suara Follow Up Pesanan Cerdas — fungsi murni agar bisa
// diuji (scripts/test-order-follow-up.mjs), 26 Des 2026.
//
// Preferensi voice: Bahasa Indonesia (id-ID) perempuan natural
// (Google Bahasa Indonesia / Microsoft Gadis / Damayanti) > voice
// id-ID lain > default perangkat. Voice Inggris tidak pernah
// dipilih membaca teks Indonesia selama voice Indonesia tersedia.
// Fallback lokal selalu perempuan natural, sama seperti suara
// server, agar panggilan konsisten.
// Gaya pantun/fakta: rate 0,95 (rentang 0,92–0,97), pitch 1,10
// (rentang 1,05–1,15, tidak cempreng), diucapkan per baris dengan
// jeda pendek antarbaris.

export const TTS_RATE = 0.95;
export const TTS_PITCH = 1.1;
export const TTS_LINE_PAUSE_MS = 280;

export interface VoiceLike {
  name: string;
  lang: string;
  default?: boolean;
  localService?: boolean;
}

const FEMALE_ID_NAMES = ['gadis', 'damayanti', 'google bahasa indonesia', 'sari', 'dewi'];
const MALE_ID_NAMES = ['andika', 'ardi', 'bambang'];

function isIndonesian(voice: VoiceLike): boolean {
  const lang = String(voice.lang || '').toLowerCase().replace('_', '-');
  return lang === 'id' || lang.startsWith('id-') || lang === 'in' || lang.startsWith('in-');
}

function nameScore(voice: VoiceLike, preferred: string[], avoided: string[]): number {
  const name = String(voice.name || '').toLowerCase();
  let score = 0;
  preferred.forEach((needle, index) => {
    if (name.includes(needle)) score += 100 - index * 10;
  });
  if (avoided.some((needle) => name.includes(needle))) score -= 60;
  // Voice natural/neural biasanya lebih enak untuk pantun/fakta.
  if (/natural|neural|premium|enhanced/.test(name)) score += 15;
  if (voice.localService) score += 2;
  return score;
}

/**
 * Pilih voice terbaik dari daftar speechSynthesis.getVoices().
 * Mengembalikan null bila daftar kosong (voiceschanged belum
 * tiba) — pemanggil menunggu event itu, bukan langsung fallback.
 */
export function pickIndonesianVoice<T extends VoiceLike>(
  voices: readonly T[],
  gender: 'male' | 'female' = 'female',
): T | null {
  if (!voices || voices.length === 0) return null;
  const indonesian = voices.filter(isIndonesian);
  if (indonesian.length > 0) {
    const preferred = gender === 'male' ? MALE_ID_NAMES : FEMALE_ID_NAMES;
    const avoided = gender === 'male' ? FEMALE_ID_NAMES : MALE_ID_NAMES;
    return [...indonesian].sort(
      (a, b) => nameScore(b, preferred, avoided) - nameScore(a, preferred, avoided),
    )[0];
  }
  // Tidak ada voice Indonesia sama sekali di perangkat ini:
  // pakai default perangkat (pemanggil melaporkan apa adanya).
  return voices.find((v) => v.default) || voices[0] || null;
}

export function hasIndonesianVoice(voices: readonly VoiceLike[]): boolean {
  return Boolean(voices?.some(isIndonesian));
}

/** Bersihkan Markdown WhatsApp agar tidak dibaca sebagai simbol. */
export function cleanTextForSpeech(text: string): string {
  return String(text || '')
    .replace(/[*_`~]/g, '')
    .replace(/^>\s?/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pecah teks notifikasi menjadi baris ucapan: per baris asli lalu
 * per kalimat bila barisnya panjang, supaya pantun/fakta dibaca
 * dengan jeda wajar, bukan satu napas panjang.
 */
export function splitSpeechLines(text: string): string[] {
  const lines: string[] = [];
  for (const rawLine of String(text || '').split(/\n+/)) {
    const line = cleanTextForSpeech(rawLine);
    if (!line) continue;
    if (line.length <= 140) {
      lines.push(line);
      continue;
    }
    const sentences = line.match(/[^.!?]+[.!?]+["']?|\S[^.!?]*$/g) || [line];
    for (const sentence of sentences) {
      const trimmed = sentence.trim();
      if (trimmed) lines.push(trimmed);
    }
  }
  return lines;
}

/**
 * Susun naskah Panggil Suara: nama pelanggan + nomor nota jelas di
 * awal dan diulang singkat di akhir, isi teks AI (fakta/pantun) di
 * tengah per baris.
 */
export function buildOrderReadySpeechLines(params: {
  customerName: string;
  receiptNumber?: number | string;
  message: string;
}): string[] {
  const name = cleanTextForSpeech(params.customerName) || 'Pelanggan';
  const receipt = String(params.receiptNumber ?? '').replace(/^0+(?=\d)/, '');
  const intro = receipt
    ? `Panggilan untuk Kak ${name}. Nota nomor ${receipt}.`
    : `Panggilan untuk Kak ${name}.`;
  const outro = receipt
    ? `Sekali lagi, Kak ${name}, pesanan nota nomor ${receipt} sudah siap diambil. Terima kasih.`
    : `Sekali lagi, Kak ${name}, pesanan Anda sudah siap diambil. Terima kasih.`;
  return [intro, ...splitSpeechLines(params.message), outro];
}
