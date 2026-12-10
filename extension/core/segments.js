// Splits block text into display segments: text lines, code blocks and blank gaps.
// AI answers use ``` fences for code; everything else is plain text lines.

const FENCE = /^\s*```/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*)$/;
const BULLET = /^\s*[-*•]\s+(.*)$/;
const NUMBERED = /^\s*(\d{1,3}[.)])\s+(.*)$/;

/** Removes light markdown that the AI sometimes adds (**bold**, `code`). */
export function stripInline(text) {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

function textSegment(line) {
  const heading = HEADING.exec(line);
  if (heading) return { type: 'text', kind: 'heading', text: stripInline(heading[1].trim()) };
  const bullet = BULLET.exec(line);
  if (bullet) return { type: 'text', kind: 'bullet', marker: '•', text: stripInline(bullet[1].trim()) };
  const numbered = NUMBERED.exec(line);
  if (numbered) return { type: 'text', kind: 'number', marker: numbered[1], text: stripInline(numbered[2].trim()) };
  return { type: 'text', kind: 'body', text: stripInline(line.trim()) };
}

function trimGaps(segments) {
  let start = 0;
  let end = segments.length;
  while (start < end && segments[start].type === 'gap') start += 1;
  while (end > start && segments[end - 1].type === 'gap') end -= 1;
  return segments.slice(start, end);
}

/**
 * @param {string} text block text
 * @param {{raw?: boolean}} options raw: every line shown as-is (used while editing)
 */
export function parseSegments(text, { raw = false } = {}) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  if (raw) {
    return lines.map((line) => ({ type: 'text', kind: 'raw', text: line.replace(/\t/g, '    ') }));
  }
  const segments = [];
  let code = null;
  for (const line of lines) {
    if (FENCE.test(line)) {
      if (code) {
        segments.push(code);
        code = null;
      } else {
        code = { type: 'code', lines: [] };
      }
    } else if (code) {
      code.lines.push(line.replace(/\t/g, '    '));
    } else if (!line.trim()) {
      if (segments.length && segments[segments.length - 1].type !== 'gap') segments.push({ type: 'gap' });
    } else {
      segments.push(textSegment(line));
    }
  }
  if (code) segments.push(code);
  return trimGaps(segments);
}

/** Only the code of a text (what is inside its ``` fences), or the whole text when it has none. */
export function codeOf(text) {
  const code = parseSegments(text).filter((s) => s.type === 'code').map((s) => s.lines.join('\n'));
  return code.length ? code.join('\n\n') : String(text ?? '').trim();
}
