// Copies third-party browser libraries from node_modules into extension/lib
// so the extension runs fully offline (Manifest V3 forbids remote code).
import { cpSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const nm = join(root, 'node_modules');
const lib = join(root, 'extension', 'lib');

const COPIES = [
  ['pdfjs-dist/build/pdf.min.mjs', 'pdfjs/pdf.min.mjs'],
  ['pdfjs-dist/build/pdf.worker.min.mjs', 'pdfjs/pdf.worker.min.mjs'],
  ['pdfjs-dist/cmaps', 'pdfjs/cmaps'],
  ['pdfjs-dist/standard_fonts', 'pdfjs/standard_fonts'],
  ['pdfjs-dist/iccs', 'pdfjs/iccs'],
  ['pdfjs-dist/wasm/openjpeg.wasm', 'pdfjs/wasm/openjpeg.wasm'],
  ['pdfjs-dist/wasm/openjpeg_nowasm_fallback.js', 'pdfjs/wasm/openjpeg_nowasm_fallback.js'],
  ['pdfjs-dist/wasm/jbig2.wasm', 'pdfjs/wasm/jbig2.wasm'],
  ['pdfjs-dist/wasm/jbig2_nowasm_fallback.js', 'pdfjs/wasm/jbig2_nowasm_fallback.js'],
  ['pdfjs-dist/wasm/qcms_bg.wasm', 'pdfjs/wasm/qcms_bg.wasm'],
  ['pdfjs-dist/LICENSE', 'pdfjs/LICENSE'],
  ['pdf-lib/dist/pdf-lib.esm.min.js', 'pdf-lib.esm.min.js'],
  ['pdf-lib/LICENSE.md', 'pdf-lib.LICENSE.md'],
  ['jszip/dist/jszip.min.js', 'jszip.min.js'],
  ['jszip/LICENSE.markdown', 'jszip.LICENSE.md'],
];

if (!existsSync(nm)) {
  console.error('node_modules not found. Run "npm install" first.');
  process.exit(1);
}

rmSync(lib, { recursive: true, force: true });
for (const [from, to] of COPIES) {
  const src = join(nm, from);
  if (!existsSync(src)) {
    console.error(`Missing ${from}. Is the dependency installed?`);
    process.exit(1);
  }
  const dest = join(lib, to);
  mkdirSync(dirname(dest), { recursive: true });
  cpSync(src, dest, { recursive: true });
}
console.log(`Vendored ${COPIES.length} items into extension/lib`);
