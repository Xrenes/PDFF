// Greedy word wrapping with a width function. The editor and the PDF export use
// the same font metrics, so lines break in exactly the same places in both.

const EPS = 0.001;

function finishLine(line) {
  return line.replace(/\s+$/, '');
}

function breakWord(word, maxWidth, measure) {
  const chunks = [];
  let chunk = '';
  let width = 0;
  for (const ch of word) {
    const w = measure(ch);
    if (chunk && width + w > maxWidth + EPS) {
      chunks.push(chunk);
      chunk = '';
      width = 0;
    }
    chunk += ch;
    width += w;
  }
  chunks.push(chunk);
  return chunks;
}

/**
 * Splits text into lines no wider than maxWidth.
 * @param {string} text
 * @param {number} maxWidth in points
 * @param {(s: string) => number} measure width of a string in points
 * @param {{preserve?: boolean}} options preserve: keep spaces and indentation (code)
 * @returns {string[]} always at least one line
 */
export function wrapText(text, maxWidth, measure, { preserve = false } = {}) {
  const source = preserve ? String(text) : String(text).replace(/\s+/g, ' ').trim();
  if (!source) return [''];
  const lines = [];
  let line = '';
  let width = 0;
  for (const token of source.match(/\s+|\S+/g)) {
    const tokenWidth = measure(token);
    if (width + tokenWidth <= maxWidth + EPS) {
      line += token;
      width += tokenWidth;
    } else if (/^\s/.test(token)) {
      lines.push(finishLine(line));
      line = '';
      width = 0;
    } else {
      if (line.trim()) lines.push(finishLine(line));
      const chunks = tokenWidth > maxWidth ? breakWord(token, maxWidth, measure) : [token];
      lines.push(...chunks.slice(0, -1));
      line = chunks[chunks.length - 1];
      width = measure(line);
    }
  }
  if (line || !lines.length) lines.push(finishLine(line));
  return lines;
}
