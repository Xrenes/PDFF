// Turns text items extracted from a PDF band into plain, editable text.
// item: { s: string, x: number, y: baseline (top-down), size: number, w: number,
//         family: 'sans'|'serif'|'mono', bold: boolean, italic: boolean }

function round2(n) {
  return Math.round(n * 100) / 100;
}

/** Groups items into lines by baseline, top to bottom, each sorted left to right. */
export function itemsToLines(items) {
  const lines = [];
  const sorted = [...items].filter((i) => i.s).sort((a, b) => a.y - b.y || a.x - b.x);
  for (const item of sorted) {
    const tolerance = Math.max(2, item.size * 0.5);
    const index = lines.findIndex((l) => Math.abs(l.y - item.y) < tolerance);
    if (index === -1) {
      lines.push({ y: item.y, items: [item] });
    } else {
      lines[index] = { ...lines[index], items: [...lines[index].items, item] };
    }
  }
  return lines
    .sort((a, b) => a.y - b.y)
    .map((l) => ({ y: l.y, items: [...l.items].sort((a, b) => a.x - b.x) }));
}

/** Joins the items of one line, adding spaces where there is a visible gap. */
export function lineText(items) {
  let text = '';
  let prevEnd = null;
  for (const item of items) {
    if (prevEnd !== null) {
      const gap = item.x - prevEnd;
      if (gap > item.size * 0.2 && !/\s$/.test(text) && !/^\s/.test(item.s)) text += ' ';
    }
    text += item.s;
    prevEnd = item.x + item.w;
  }
  return text.replace(/\s+/g, ' ').trim();
}

export function itemsToText(items) {
  return itemsToLines(items).map((l) => lineText(l.items)).filter(Boolean).join('\n');
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function majority(items, key) {
  const total = items.reduce((n, i) => n + i.s.length, 0);
  const yes = items.filter((i) => i[key]).reduce((n, i) => n + i.s.length, 0);
  return yes * 2 > total;
}

function dominantFamily(items) {
  const counts = new Map();
  for (const item of items) counts.set(item.family, (counts.get(item.family) ?? 0) + item.s.length);
  let best = 'sans';
  let bestCount = -1;
  for (const [family, count] of counts) {
    if (count > bestCount && ['sans', 'serif', 'mono'].includes(family)) {
      best = family;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Converts an original page slice into an editable text block that sits in the
 * same place. Returns null when the slice has no text (a picture or drawing).
 */
export function bandToTextBlock(band, section, makeId) {
  const items = (band.items ?? []).filter((i) => i.s && i.s.trim());
  const lines = itemsToLines(items);
  const text = lines.map((l) => lineText(l.items)).filter(Boolean).join('\n');
  if (!text) return null;
  const size = Math.max(4, Math.round(median(items.map((i) => i.size)) * 2) / 2);
  const x = Math.min(...items.map((i) => i.x));
  const right = section.contentLeft + section.contentWidth;
  const firstTop = lines[0].y - size;
  return {
    id: makeId('t'),
    type: 'text',
    source: 'converted',
    text,
    style: {
      family: dominantFamily(items),
      size,
      bold: majority(items, 'bold'),
      italic: majority(items, 'italic'),
      color: '#000000',
      x: round2(x),
      w: round2(Math.max(right - x, 120)),
      gapBefore: Math.max(0, round2((band.gapBefore ?? 0) + firstTop - band.crop.y)),
    },
  };
}
