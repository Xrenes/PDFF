// Keyword commands typed at the start of a line, e.g. "/code bubble sort in C".
// Typing without a keyword is normal editing; only these words call the AI.

export const COMMANDS = Object.freeze({
  ai: { needsPrompt: true, hint: 'write anything' },
  code: { needsPrompt: true, hint: 'write code only' },
  q: { needsPrompt: true, hint: 'question + answer' },
  explain: { needsPrompt: false, hint: 'explain the text above' },
  fix: { needsPrompt: false, hint: 'fix the code above' },
});

const PATTERN = /^\s*\/([a-z]+)(?:\s+([\s\S]*))?$/i;

/**
 * Parses one line. Returns null when the line is not a command.
 * @returns {{name: string, prompt: string, ready: boolean} | null}
 */
export function parseCommand(line) {
  if (typeof line !== 'string') return null;
  const match = PATTERN.exec(line);
  if (!match) return null;
  const name = match[1].toLowerCase();
  const spec = COMMANDS[name];
  if (!spec) return null;
  const prompt = (match[2] ?? '').trim();
  return { name, prompt, ready: !spec.needsPrompt || prompt.length > 0 };
}

/** A short help text for the line being typed, or null when there is nothing to say. */
export function commandHint(line) {
  if (typeof line !== 'string' || !line.trimStart().startsWith('/')) return null;
  const command = parseCommand(line);
  if (command) {
    const { hint } = COMMANDS[command.name];
    return command.ready
      ? `Press Enter to run /${command.name} (${hint})`
      : `Type what you want after /${command.name}`;
  }
  const typed = line.trim().slice(1).toLowerCase();
  if (/\s/.test(typed)) return null;
  const matches = Object.keys(COMMANDS).filter((name) => name.startsWith(typed));
  if (!matches.length) return null;
  return matches.map((name) => `/${name} = ${COMMANDS[name].hint}`).join('   ');
}
