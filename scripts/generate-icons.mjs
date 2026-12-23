// Membuat ikon PNG PWA dari public/icon.svg saat build (prebuild).
// PNG tidak ikut ter-push (snapshot hanya UTF-8), jadi dihasilkan di sini.
// sharp adalah dependensi transitif Next.js; bila tidak tersedia, build
// tetap lanjut dengan ikon SVG saja (manifest tetap valid).
import { mkdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);

function loadSharp() {
  const candidates = ["sharp"];
  try {
    const nextPkg = require.resolve("next/package.json");
    candidates.push(path.join(path.dirname(nextPkg), "..", "sharp"));
    candidates.push(path.join(path.dirname(nextPkg), "node_modules", "sharp"));
  } catch {}
  for (const c of candidates) {
    try { return require(c); } catch {}
  }
  return null;
}

const sharp = loadSharp();
if (!sharp) {
  console.warn("[generate-icons] sharp tidak ditemukan; melewati ikon PNG, ikon SVG tetap dipakai.");
  process.exit(0);
}

const svg = await readFile(path.join(root, "public", "icon.svg"));
const outDir = path.join(root, "public", "icons");
await mkdir(outDir, { recursive: true });

const render = (size) => sharp(svg, { density: 384 }).resize(size, size).png();

await render(192).toFile(path.join(outDir, "icon-192.png"));
await render(512).toFile(path.join(outDir, "icon-512.png"));
// Maskable: ikon diperkecil lalu diberi padding latar agar aman dari crop bentuk apa pun.
const inner = await render(448).toBuffer();
await sharp(inner)
  .extend({ top: 32, bottom: 32, left: 32, right: 32, background: "#0B1220" })
  .png()
  .toFile(path.join(outDir, "icon-maskable-512.png"));
await render(180).toFile(path.join(outDir, "apple-touch-icon.png"));
await render(180).toFile(path.join(root, "public", "apple-touch-icon.png"));
await render(32).toFile(path.join(outDir, "favicon-32.png"));
console.log("[generate-icons] ikon PNG dibuat: 192, 512, maskable-512, apple-touch-180, favicon-32");
