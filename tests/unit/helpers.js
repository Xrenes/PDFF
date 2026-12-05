// Shared builders for the unit tests.

/** Fake metrics: every character is half the font size wide. */
export const fakeMetrics = Object.freeze({
  width: (text, font, size) => [...text].length * size * 0.5,
  sanitize: (text) => text,
});

export function band(id, y, h, gapBefore = 0, extra = {}) {
  return { id, type: 'band', origPage: 1, crop: { y, h }, gapBefore, text: '', items: [], ...extra };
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
