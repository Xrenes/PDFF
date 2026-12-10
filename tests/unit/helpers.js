// Shared builders for the unit tests.

/** Fake metrics: every character is half the font size wide. */
export const fakeMetrics = Object.freeze({
  width: (text, font, size) => [...text].length * size * 0.5,
  sanitize: (text) => text,
});

export function band(id, y, h, gapBefore = 0, extra = {}) {
  return { id, type: 'band', origPage: 1, crop: { y, h }, gapBefore, text: '', items: [], ...extra };
}

// A listing as a LaTeX handout prints it: small serif line numbers right-aligned at
// x = 71.9, then monospace code from x = 79.87, one word per text piece.
const CHAR_W = 5.2775;
const CODE_X = 79.87;
const PITCH = 11.95;

/** A slice of the page holding a program listing. */
export function listingBand(id, lines, { first = 1, numbered = true, top = 100, gapBefore = 0, extra = {} } = {}) {
  const items = [];
  lines.forEach((line, k) => {
    const y = top + 10 + k * PITCH;
    const number = String(first + k);
    if (numbered) {
      const w = 3.65 * number.length;
      items.push({ s: number, x: 71.9 - w, y, size: 5.98, w, family: 'serif', bold: false, italic: false });
    }
    for (const word of line.matchAll(/\S+/g)) {
      items.push({
        s: word[0], x: CODE_X + word.index * CHAR_W, y, size: 8.77, w: word[0].length * CHAR_W, family: 'mono', bold: false, italic: false,
      });
    }
  });
  return band(id, top, lines.length * PITCH + 4, gapBefore, { items, text: lines.join('\n'), ...extra });
}

export function textBlock(id, text, style = {}, extra = {}) {
  return {
    id,
    type: 'text',
    text,
    source: 'user',
    style: { family: 'sans', size: 10, bold: false, italic: false, color: '#000000', x: 50, w: 500, gapBefore: 6, ...style },
    ...extra,
  };
}

export function section(blocks, overrides = {}) {
  return {
    id: 's1', origPage: 1, width: 600, height: 800, rotation: 0,
    flowTop: 50, flowBottom: 750, contentLeft: 50, contentWidth: 500, blocks, ...overrides,
  };
}

export function docOf(...sections) {
  return { format: 'pdff', version: 1, meta: { title: 'Test' }, sections };
}

/** Freezes an object graph so any accidental mutation throws in strict mode. */
export function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}
