// Small shared UI pieces: toasts and the busy overlay.

const TOAST_MS = 4000;
const TOAST_FADE_MS = 400;

/** Shows a short message at the bottom of the window. kind: info | ok | error */
export function toast(message, kind = 'info') {
  const box = document.getElementById('toasts');
  if (!box || !message) return;
  const note = document.createElement('div');
  note.className = `toast ${kind}`;
  note.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  note.textContent = message;
  box.append(note);
  setTimeout(() => note.classList.add('leaving'), TOAST_MS);
  setTimeout(() => note.remove(), TOAST_MS + TOAST_FADE_MS);
}

/** Shows a blocking "working" overlay with a message; null hides it. */
export function setBusy(message) {
  const overlay = document.getElementById('busy');
  const text = document.getElementById('busy-text');
  if (!overlay || !text) return;
  overlay.hidden = !message;
  text.textContent = message ?? '';
}

/** A readable message for anything that was thrown. */
export function errorMessage(error) {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === 'string' && error) return error;
  return 'Something went wrong.';
}
