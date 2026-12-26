// Logika murni tombol Chat AI Mira yang bisa digeser: posisi, clamp,
// snap tepi, ambang klik-vs-geser, dan baca/tulis posisi tersimpan.
// Dipakai komponen chika-chat-button dan dites di
// scripts/test-mira-chat-button.mjs.

export interface MiraChatButtonPosition {
  x: number;
  y: number;
}

/** Ukuran tombol (px), bulat. */
export const MIRA_CHAT_BUTTON_SIZE = 60;
/** Jarak minimum dari tepi kiri/kanan/atas viewport (px). */
export const MIRA_CHAT_BUTTON_EDGE_MARGIN = 16;
/** Gerakan di bawah ambang ini dihitung klik, di atasnya geser (px). */
export const MIRA_CHAT_BUTTON_DRAG_THRESHOLD = 6;

/**
 * Ruang bawah yang tidak boleh ditutupi tombol: di mobile ada dock menu
 * bawah + bar kasir (posisi lama bottom-40 = 160px), di desktop cukup
 * bottom-16 = 64px. Batas bawah geseran mengikuti posisi lama itu.
 */
export function miraChatButtonBottomReserve(viewportWidth: number): number {
  return viewportWidth < 1024 ? 160 : 64;
}

/** Posisi awal sama seperti posisi tetap lama: kanan bawah. */
export function miraChatButtonDefaultPosition(
  viewportWidth: number,
  viewportHeight: number,
  size: number = MIRA_CHAT_BUTTON_SIZE,
): MiraChatButtonPosition {
  return clampMiraChatButtonPosition(
    {
      x: viewportWidth - size - MIRA_CHAT_BUTTON_EDGE_MARGIN,
      y: viewportHeight - size - miraChatButtonBottomReserve(viewportWidth),
    },
    viewportWidth,
    viewportHeight,
    size,
  );
}

/** Jaga tombol tetap utuh di dalam viewport dan di atas dock bawah. */
export function clampMiraChatButtonPosition(
  position: MiraChatButtonPosition,
  viewportWidth: number,
  viewportHeight: number,
  size: number = MIRA_CHAT_BUTTON_SIZE,
): MiraChatButtonPosition {
  const maxX = Math.max(
    MIRA_CHAT_BUTTON_EDGE_MARGIN,
    viewportWidth - size - MIRA_CHAT_BUTTON_EDGE_MARGIN,
  );
  const maxY = Math.max(
    MIRA_CHAT_BUTTON_EDGE_MARGIN,
    viewportHeight - size - miraChatButtonBottomReserve(viewportWidth),
  );
  return {
    x: Math.min(Math.max(position.x, MIRA_CHAT_BUTTON_EDGE_MARGIN), maxX),
    y: Math.min(Math.max(position.y, MIRA_CHAT_BUTTON_EDGE_MARGIN), maxY),
  };
}

/** Sesudah geser, tombol menempel ke tepi kiri/kanan terdekat. */
export function snapMiraChatButtonPosition(
  position: MiraChatButtonPosition,
  viewportWidth: number,
  viewportHeight: number,
  size: number = MIRA_CHAT_BUTTON_SIZE,
): MiraChatButtonPosition {
  const clamped = clampMiraChatButtonPosition(position, viewportWidth, viewportHeight, size);
  const centerX = clamped.x + size / 2;
  return {
    x:
      centerX < viewportWidth / 2
        ? MIRA_CHAT_BUTTON_EDGE_MARGIN
        : Math.max(
            MIRA_CHAT_BUTTON_EDGE_MARGIN,
            viewportWidth - size - MIRA_CHAT_BUTTON_EDGE_MARGIN,
          ),
    y: clamped.y,
  };
}

/** true bila gerakan pointer sudah melewati ambang klik-vs-geser. */
export function isMiraChatButtonDrag(
  deltaX: number,
  deltaY: number,
  threshold: number = MIRA_CHAT_BUTTON_DRAG_THRESHOLD,
): boolean {
  return Math.hypot(deltaX, deltaY) > threshold;
}

/** Baca posisi tersimpan; data rusak/bukan angka menghasilkan null. */
export function parseMiraChatButtonPosition(
  raw: string | null | undefined,
): MiraChatButtonPosition | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<MiraChatButtonPosition>;
    if (
      typeof parsed?.x === 'number' &&
      typeof parsed?.y === 'number' &&
      Number.isFinite(parsed.x) &&
      Number.isFinite(parsed.y)
    ) {
      return { x: parsed.x, y: parsed.y };
    }
  } catch {
    // Abaikan: posisi rusak kembali ke posisi awal.
  }
  return null;
}

export function serializeMiraChatButtonPosition(position: MiraChatButtonPosition): string {
  return JSON.stringify({ x: Math.round(position.x), y: Math.round(position.y) });
}
