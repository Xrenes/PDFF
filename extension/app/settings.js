// User settings, kept in chrome.storage.local: on this computer only, never synced.
// The Groq key is only ever sent to api.groq.com when a keyword runs.
import { DEFAULT_MODEL } from '../core/ai.js';

export const SETTINGS_KEY = 'pdffSettings';
export const FONT_CHOICES = Object.freeze(['auto', 'sans', 'serif', 'mono']);
export const MIN_FONT_SIZE = 6;
export const MAX_FONT_SIZE = 32;

export const DEFAULT_SETTINGS = Object.freeze({
  apiKey: '',
  model: DEFAULT_MODEL,
  aiColor: '#000000',
  fontFamily: 'auto', // auto = match the text around the cursor
  fontSize: 0, // 0 = match the text around the cursor
  openOnStart: true, // open the bundled start document (see start.js) when PDFF starts with nothing else
});

const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function cleanSize(value) {
  const size = Number(value);
  if (!Number.isFinite(size) || size < MIN_FONT_SIZE || size > MAX_FONT_SIZE) return 0;
  return Math.round(size * 2) / 2;
}

/** A complete, safe settings object: unknown keys dropped, bad values replaced by defaults. */
export function validateSettings(raw) {
  const input = raw && typeof raw === 'object' ? raw : {};
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  return {
    apiKey: typeof input.apiKey === 'string' ? input.apiKey.trim() : '',
    model: model || DEFAULT_MODEL,
    aiColor: HEX_COLOR.test(input.aiColor ?? '') ? input.aiColor.toLowerCase() : DEFAULT_SETTINGS.aiColor,
    fontFamily: FONT_CHOICES.includes(input.fontFamily) ? input.fontFamily : DEFAULT_SETTINGS.fontFamily,
    fontSize: cleanSize(input.fontSize),
    openOnStart: input.openOnStart !== false,
  };
}

function storageArea() {
  return globalThis.chrome?.storage?.local ?? null;
}

export async function loadSettings() {
  const area = storageArea();
  if (!area) return validateSettings(null);
  const stored = await area.get(SETTINGS_KEY);
  return validateSettings(stored?.[SETTINGS_KEY]);
}

export async function saveSettings(settings) {
  const clean = validateSettings(settings);
  const area = storageArea();
  if (!area) throw new Error('Settings can only be saved inside the PDFF extension.');
  await area.set({ [SETTINGS_KEY]: clean });
  return clean;
}

/** Calls back with fresh settings whenever they change (for example in the settings page). */
export function watchSettings(callback) {
  const onChanged = globalThis.chrome?.storage?.onChanged;
  if (!onChanged) return () => {};
  const listener = (changes, areaName) => {
    if (areaName === 'local' && changes[SETTINGS_KEY]) callback(validateSettings(changes[SETTINGS_KEY].newValue));
  };
  onChanged.addListener(listener);
  return () => onChanged.removeListener(listener);
}
