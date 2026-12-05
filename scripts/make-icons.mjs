// Draws the extension icon (SVG) and saves it as PNG in the sizes Chrome uses.
// Run: npm run icons
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './browser.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'extension', 'icons');
const SIZES = [16, 32, 48, 128];

// Blue tile, a white page with a folded corner and text lines, and an orange AI spark.
const ICON_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
  <defs>
    <linearGradient id="tile" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3d6bff"/>
      <stop offset="1" stop-color="#1c3fb8"/>
    </linearGradient>
  </defs>
  <rect x="4" y="4" width="120" height="120" rx="28" fill="url(#tile)"/>
  <path d="M38 18 H78 L102 42 V104 a6 6 0 0 1 -6 6 H38 a6 6 0 0 1 -6 -6 V24 a6 6 0 0 1 6 -6 Z" fill="#ffffff"/>
  <path d="M78 18 V36 a6 6 0 0 0 6 6 H102 Z" fill="#c8d5ff"/>
  <rect x="44" y="52" width="42" height="7" rx="3.5" fill="#9fb0d0"/>
  <rect x="44" y="66" width="48" height="7" rx="3.5" fill="#9fb0d0"/>
  <rect x="44" y="80" width="28" height="7" rx="3.5" fill="#9fb0d0"/>
  <path d="M96 72 C98 86 104 92 118 94 C104 96 98 102 96 116 C94 102 88 96 74 94 C88 92 94 86 96 72 Z"
        fill="#ff8a1f" stroke="#ffffff" stroke-width="4" stroke-linejoin="round"/>
</svg>`;

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    for (const size of SIZES) {
      await page.setViewportSize({ width: size, height: size });
      const svg = ICON_SVG.replace('<svg ', `<svg width="${size}" height="${size}" `);
      await page.setContent(`<!DOCTYPE html><html><body style="margin:0;background:transparent">
        <div style="width:${size}px;height:${size}px">${svg.replace('<svg ', '<svg style="display:block" ')}</div>
      </body></html>`);
      const png = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
      writeFileSync(path.join(OUT_DIR, `icon${size}.png`), png);
    }
  } finally {
    await browser.close();
  }
  process.stdout.write(`Icons written to ${OUT_DIR}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack ?? error}\n`);
  process.exitCode = 1;
});
