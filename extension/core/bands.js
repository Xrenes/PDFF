// Finds horizontal content bands (text lines, figures, tables) in a rendered page.
// A band is a run of pixel rows that contain ink; blank rows separate bands.
// Working on pixels keeps the original look exactly: each band is later shown
// as a slice of the original page, so fonts, tables and drawings never change.

const INK_DELTA = 48;
// Light shading (grey code boxes, table fills) is not ink, but must stay inside a band.
const FAINT_DELTA = 8;
const SAMPLE_STEP = 4;

function round2(n) {
  return Math.round(n * 100) / 100;
}

function luminance(data, i) {
  return (data[i] * 299 + data[i + 1] * 587 + data[i + 2] * 114) / 1000;
}

/** The commonest brightness among the sampled pixels that `keep` accepts, and how many of them have it. */
function brightnessMode(data, width, height, keep) {
  const buckets = new Array(64).fill(0);
  let total = 0;
  for (let y = 0; y < height; y += SAMPLE_STEP) {
    for (let x = 0; x < width; x += SAMPLE_STEP) {
      if (keep(x, y)) {
        buckets[Math.min(63, Math.floor(luminance(data, (y * width + x) * 4) / 4))] += 1;
        total += 1;
      }
    }
  }
  const top = Math.max(...buckets);
  return { value: buckets.indexOf(top) * 4 + 2, share: total ? top / total : 0 };
}

// The outer strips of a page, where the paper shows even when a grey code box fills most of it.
const MARGIN_FRAC = 0.04;
// The margins must agree this much on one colour to be trusted as the paper.
const MARGIN_AGREEMENT = 0.6;

/** The paper colour: the commonest brightness in the page margins, else on the whole page. */
export function backgroundLuminance(data, width, height) {
  const edge = Math.max(1, Math.round(Math.min(width, height) * MARGIN_FRAC));
  const inMargin = (x, y) => x < edge || x >= width - edge || y < edge || y >= height - edge;
  const margin = brightnessMode(data, width, height, inMargin);
  if (margin.share >= MARGIN_AGREEMENT) return margin.value;
  return brightnessMode(data, width, height, () => true).value;
}

/**
 * Ink statistics per pixel row of an RGBA image. `faint` also counts light shading.
 * @returns {{ink: number, faint: number, minX: number, maxX: number}[]}
 */
export function rowStats(data, width, height) {
  const bg = backgroundLuminance(data, width, height);
  const rows = new Array(height);
  for (let y = 0; y < height; y += 1) {
    let ink = 0;
    let faint = 0;
    let minX = -1;
    let maxX = -1;
    const base = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const delta = Math.abs(luminance(data, base + x * 4) - bg);
      if (delta > FAINT_DELTA) faint += 1;
      if (delta > INK_DELTA) {
        ink += 1;
        if (minX < 0) minX = x;
        maxX = x;
      }
    }
    rows[y] = { ink, faint, minX, maxX };
  }
  return rows;
}

function inkRuns(rows, noise) {
  const runs = [];
  let start = -1;
  rows.forEach((row, y) => {
    const inked = row.ink > noise;
    if (inked && start < 0) start = y;
    if (!inked && start >= 0) {
      runs.push({ start, end: y - 1 });
      start = -1;
    }
  });
  if (start >= 0) runs.push({ start, end: rows.length - 1 });
  return runs;
}

function mergeClose(runs, gapPx) {
  return runs.reduce((out, run) => {
    const prev = out[out.length - 1];
    if (prev && run.start - prev.end - 1 < gapPx) {
      return [...out.slice(0, -1), { start: prev.start, end: Math.max(prev.end, run.end) }];
    }
    return [...out, run];
  }, []);
}

/** Grows runs over neighbouring shaded rows, so a grey box with text in it stays one piece. */
function growOverShading(runs, rows, noise) {
  const shaded = (y) => (rows[y].faint ?? 0) > noise;
  const grown = runs.map(({ start, end }) => {
    let top = start;
    let bottom = end;
    while (top > 0 && shaded(top - 1)) top -= 1;
    while (bottom < rows.length - 1 && shaded(bottom + 1)) bottom += 1;
    return { start: top, end: bottom };
  });
  return mergeClose(grown, 1);
}

/** Merges tiny runs (i-dots, accents, underlines) into their nearest neighbour. */
function absorbSmall(runs, smallPx, maxGapPx) {
  const out = runs.map((r) => ({ ...r }));
  let i = 0;
  while (i < out.length) {
    const run = out[i];
    const gapPrev = i > 0 ? run.start - out[i - 1].end - 1 : Infinity;
    const gapNext = i < out.length - 1 ? out[i + 1].start - run.end - 1 : Infinity;
    const small = run.end - run.start + 1 < smallPx;
    if (!small || Math.min(gapPrev, gapNext) >= maxGapPx) {
      i += 1;
    } else {
      const target = gapPrev <= gapNext ? i - 1 : i + 1;
      const first = Math.min(i, target);
      const merged = { start: Math.min(out[target].start, run.start), end: Math.max(out[target].end, run.end) };
      out.splice(first, 2, merged);
      i = first;
    }
  }
  return out;
}

function toPoints(runs, rows, scale, padPt) {
  const pageBottom = rows.length / scale;
  return runs.map((run, i) => {
    const gapAbove = i > 0 ? (run.start - runs[i - 1].end - 1) / scale : Infinity;
    const gapBelow = i < runs.length - 1 ? (runs[i + 1].start - run.end - 1) / scale : Infinity;
    let minX = Infinity;
    let maxX = -Infinity;
    for (let y = run.start; y <= run.end; y += 1) {
      if (rows[y].ink > 0) {
        minX = Math.min(minX, rows[y].minX);
        maxX = Math.max(maxX, rows[y].maxX);
      }
    }
    return {
      top: round2(Math.max(0, run.start / scale - Math.min(padPt, gapAbove / 2))),
      bottom: round2(Math.min(pageBottom, (run.end + 1) / scale + Math.min(padPt, gapBelow / 2))),
      minX: round2(minX / scale),
      maxX: round2((maxX + 1) / scale),
    };
  });
}

/**
 * Turns per-row ink statistics into bands measured in PDF points.
 * @param {{ink:number,minX:number,maxX:number}[]} rows from rowStats
 * @param {number} scale pixels per point of the rendered image
 * @param {number} widthPx image width, used to ignore specks of noise
 */
export function findBands(rows, scale, widthPx, opts = {}) {
  const { noiseFrac = 0.0015, mergeGapPt = 1, smallPt = 2.5, smallGapPt = 4, padPt = 1.5 } = opts;
  const noise = Math.max(1, Math.floor(widthPx * noiseFrac));
  const merged = mergeClose(growOverShading(inkRuns(rows, noise), rows, noise), mergeGapPt * scale);
  const runs = absorbSmall(merged, smallPt * scale, smallGapPt * scale);
  return toPoints(runs, rows, scale, padPt);
}

/** Marks a running header / footer (page numbers) so it stays put when content moves. */
export function markPinned(bands, pageHeight) {
  if (bands.length < 3) return bands;
  const gaps = bands.slice(1).map((b, i) => b.top - bands[i].bottom);
  // Judge "normal" spacing without the candidate header/footer gaps themselves. A page of
  // header, one big block (say, a code listing filling the page) and footer has no other gaps.
  const inner = gaps.slice(1, -1);
  const median = inner.length ? [...inner].sort((a, b) => a - b)[Math.floor(inner.length / 2)] : 0;
  const bigGap = Math.max(14, 2 * median);
  const small = (b) => b.bottom - b.top < pageHeight * 0.06;
  const first = bands[0];
  const last = bands[bands.length - 1];
  const header = first.bottom < pageHeight * 0.12 && small(first) && gaps[0] >= bigGap;
  const footer = last.top > pageHeight * 0.88 && small(last) && gaps[gaps.length - 1] >= bigGap;
  return bands.map((band, i) => {
    if (header && i === 0) return { ...band, pinned: 'header' };
    if (footer && i === bands.length - 1) return { ...band, pinned: 'footer' };
    return band;
  });
}
