// Tes logika tombol Chat AI Mira yang bisa digeser.
// Jalankan: node --experimental-strip-types scripts/test-mira-chat-button.mjs
import assert from 'node:assert/strict';
import {
  MIRA_CHAT_BUTTON_SIZE,
  clampMiraChatButtonPosition,
  isMiraChatButtonDrag,
  miraChatButtonBottomReserve,
  miraChatButtonDefaultPosition,
  parseMiraChatButtonPosition,
  serializeMiraChatButtonPosition,
  snapMiraChatButtonPosition,
} from '../src/lib/mira-chat-button-core.ts';

let checks = 0;
function check(name, fn) {
  fn();
  checks += 1;
  console.log(`ok - ${name}`);
}

// Layar HP umum dan desktop.
const PHONE = { w: 390, h: 844 };
const DESKTOP = { w: 1440, h: 900 };

check('posisi awal kanan bawah di atas dock mobile (bottom-40)', () => {
  const pos = miraChatButtonDefaultPosition(PHONE.w, PHONE.h);
  assert.equal(pos.x, PHONE.w - MIRA_CHAT_BUTTON_SIZE - 16);
  assert.equal(pos.y, PHONE.h - MIRA_CHAT_BUTTON_SIZE - 160);
});

check('posisi awal desktop memakai cadangan bawah 64 (bottom-16)', () => {
  const pos = miraChatButtonDefaultPosition(DESKTOP.w, DESKTOP.h);
  assert.equal(pos.y, DESKTOP.h - MIRA_CHAT_BUTTON_SIZE - 64);
  assert.equal(miraChatButtonBottomReserve(1023), 160);
  assert.equal(miraChatButtonBottomReserve(1024), 64);
});

check('clamp menahan tombol di dalam viewport', () => {
  assert.deepEqual(clampMiraChatButtonPosition({ x: -500, y: -500 }, PHONE.w, PHONE.h), {
    x: 16,
    y: 16,
  });
  const pos = clampMiraChatButtonPosition({ x: 9999, y: 9999 }, PHONE.w, PHONE.h);
  assert.equal(pos.x, PHONE.w - MIRA_CHAT_BUTTON_SIZE - 16);
  // Batas bawah tetap di atas dock menu bawah/kasir mobile.
  assert.equal(pos.y, PHONE.h - MIRA_CHAT_BUTTON_SIZE - 160);
});

check('clamp mengoreksi posisi lama sesudah rotasi ke layar lebih kecil', () => {
  const stored = { x: 1300, y: 760 };
  const pos = clampMiraChatButtonPosition(stored, PHONE.w, PHONE.h);
  assert.ok(pos.x + MIRA_CHAT_BUTTON_SIZE <= PHONE.w - 16);
  assert.ok(pos.y + MIRA_CHAT_BUTTON_SIZE <= PHONE.h - 160);
});

check('snap menempel ke tepi terdekat', () => {
  assert.equal(snapMiraChatButtonPosition({ x: 40, y: 300 }, PHONE.w, PHONE.h).x, 16);
  assert.equal(
    snapMiraChatButtonPosition({ x: 300, y: 300 }, PHONE.w, PHONE.h).x,
    PHONE.w - MIRA_CHAT_BUTTON_SIZE - 16,
  );
  // Tepat di tengah condong ke kanan, y tidak berubah selain clamp.
  const mid = snapMiraChatButtonPosition({ x: PHONE.w / 2 - 30, y: 300 }, PHONE.w, PHONE.h);
  assert.equal(mid.y, 300);
});

check('ambang klik-vs-geser sekitar 6px', () => {
  assert.equal(isMiraChatButtonDrag(0, 0), false);
  assert.equal(isMiraChatButtonDrag(3, 4), false); // tepat 5px: masih klik
  assert.equal(isMiraChatButtonDrag(6, 0), false); // tepat ambang: masih klik
  assert.equal(isMiraChatButtonDrag(7, 0), true);
  assert.equal(isMiraChatButtonDrag(5, 5), true); // diagonal ~7,07px
  assert.equal(isMiraChatButtonDrag(-20, 0), true);
});

check('posisi tersimpan bolak-balik dan data rusak aman', () => {
  const raw = serializeMiraChatButtonPosition({ x: 16.4, y: 300.6 });
  assert.deepEqual(parseMiraChatButtonPosition(raw), { x: 16, y: 301 });
  assert.equal(parseMiraChatButtonPosition(null), null);
  assert.equal(parseMiraChatButtonPosition(''), null);
  assert.equal(parseMiraChatButtonPosition('bukan json'), null);
  assert.equal(parseMiraChatButtonPosition('{"x":"kiri","y":10}'), null);
  assert.equal(parseMiraChatButtonPosition('{"x":10}'), null);
});

console.log(`\n${checks} pemeriksaan lolos.`);
