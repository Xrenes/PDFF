// Font metrics shared by the editor and the PDF export.
// Text uses the PDF standard fonts (Helvetica, Times, Courier). Their screen
// twins (Arial, Times New Roman, Courier New) have the same widths, so a line
// that fits in the editor fits in the exported PDF too.

export const STANDARD_FONTS = Object.freeze({
  sans: 'Helvetica',
  'sans-bold': 'Helvetica-Bold',
  'sans-italic': 'Helvetica-Oblique',
  'sans-bolditalic': 'Helvetica-BoldOblique',
  serif: 'Times-Roman',
  'serif-bold': 'Times-Bold',
  'serif-italic': 'Times-Italic',
  'serif-bolditalic': 'Times-BoldItalic',
  mono: 'Courier',
  'mono-bold': 'Courier-Bold',
  'mono-italic': 'Courier-Oblique',
  'mono-bolditalic': 'Courier-BoldOblique',
});

// Ascent/descent of the screen fonts, used to put PDF baselines where the browser draws them.
const VERTICAL = {
  sans: { ascent: 0.905, descent: 0.212 },
  serif: { ascent: 0.891, descent: 0.216 },
  mono: { ascent: 0.833, descent: 0.3 },
};

const REPLACEMENTS = new Map(Object.entries({
  '\t': '    ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', ' ': ' ', '​': '',
  '≤': '<=', '≥': '>=', '≠': '!=', '≈': '~=', '≡': '==',
  '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '⇐': '<=', '⇔': '<=>',
  '−': '-', '‐': '-', '‑': '-', '⁃': '-',
  '✓': 'v', '✔': 'v', '✗': 'x', '✘': 'x',
  '∞': 'inf', 'π': 'pi', '′': "'", '″': '"', '∙': '*', '⋅': '*',
  '∈': ' in ', '∑': 'sum', '√': 'sqrt', 'λ': 'lambda', 'μ': 'u',
}));

/** Distance from the top of a line box to the text baseline. */
export function baselineOffset(family, size, lineBox) {
  const v = VERTICAL[family] ?? VERTICAL.sans;
  return (lineBox - (v.ascent + v.descent) * size) / 2 + v.ascent * size;
}

/** Replaces characters the standard PDF fonts cannot show (e.g. "≤" becomes "<="). */
export function sanitizeText(text, charset) {
  let out = '';
  for (const ch of String(text ?? '')) {
    if (charset.has(ch.codePointAt(0))) {
      out += ch;
    } else if (REPLACEMENTS.has(ch)) {
      out += REPLACEMENTS.get(ch);
    } else {
      const base = ch.normalize('NFKD').replace(/[̀-ͯ]/g, '');
      out += base && [...base].every((c) => charset.has(c.codePointAt(0))) ? base : '?';
    }
  }
  return out;
}

/** Embeds all twelve standard fonts into a pdf-lib document. */
export async function embedStandardFonts(pdfDoc) {
  const entries = await Promise.all(
    Object.entries(STANDARD_FONTS).map(async ([key, name]) => [key, await pdfDoc.embedFont(name)]),
  );
  return new Map(entries);
}

/**
 * Creates the metrics object used by the layout engine.
 * @returns {Promise<{width(text:string, font:string, size:number):number, sanitize(text:string):string}>}
 */
export async function createMetrics(PDFLib) {
  const scratch = await PDFLib.PDFDocument.create();
  const fonts = await embedStandardFonts(scratch);
  const charset = new Set(fonts.get('sans').getCharacterSet());
  const tables = new Map();
  const charWidth = (key, ch) => {
    const table = tables.get(key) ?? new Map();
    tables.set(key, table);
    if (!table.has(ch)) {
      let w;
      try {
        w = fonts.get(key).widthOfTextAtSize(ch, 1000) / 1000;
      } catch {
        w = 0.5; // not encodable; text is sanitized first, so this is only a safety net
      }
      table.set(ch, w);
    }
    return table.get(ch);
  };
  return {
    width(text, font, size) {
      const key = fonts.has(font) ? font : 'sans';
      let total = 0;
      for (const ch of text) total += charWidth(key, ch);
      return total * size;
    },
    sanitize: (text) => sanitizeText(text, charset),
  };
}
