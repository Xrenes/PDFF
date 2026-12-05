// Settings page: Groq key, model, and how AI text looks.
import { loadSettings, saveSettings, validateSettings } from '../app/settings.js';
import { fetchModels } from '../core/ai.js';

const $ = (id) => document.getElementById(id);

function readForm() {
  const size = $('font-size').value.trim();
  return validateSettings({
    apiKey: $('api-key').value,
    model: $('model').value,
    aiColor: $('ai-color').value,
    fontFamily: $('font-family').value,
    fontSize: size === '' ? 0 : Number(size),
  });
}

function fillForm(settings) {
  $('api-key').value = settings.apiKey;
  $('model').value = settings.model;
  $('ai-color').value = settings.aiColor;
  $('font-family').value = settings.fontFamily;
  $('font-size').value = settings.fontSize ? String(settings.fontSize) : '';
}

function setStatus(text, kind = 'info') {
  $('status').textContent = text;
  $('status').dataset.kind = kind;
}

async function onSave(event) {
  event.preventDefault();
  const typedSize = $('font-size').value.trim();
  try {
    const saved = await saveSettings(readForm());
    fillForm(saved);
    const sizeIgnored = typedSize !== '' && saved.fontSize === 0;
    setStatus(sizeIgnored ? 'Saved. The size must be 6 to 32, so it is set to auto.' : 'Saved.', sizeIgnored ? 'error' : 'ok');
  } catch (error) {
    setStatus(`Could not save: ${error.message}`, 'error');
  }
}

async function onTestKey() {
  const { apiKey } = readForm();
  if (!apiKey) {
    setStatus('Paste your key first.', 'error');
    return;
  }
  setStatus('Checking the key…');
  try {
    const models = await fetchModels(apiKey);
    $('model-list').replaceChildren(...models.map((id) => Object.assign(document.createElement('option'), { value: id })));
    setStatus(`The key works. ${models.length} models available. Remember to Save.`, 'ok');
  } catch (error) {
    setStatus(error.message, 'error');
  }
}

function onToggleKey() {
  const field = $('api-key');
  const show = field.type === 'password';
  field.type = show ? 'text' : 'password';
  $('toggle-key').textContent = show ? 'Hide' : 'Show';
}

async function start() {
  $('settings-form').addEventListener('submit', onSave);
  $('test-key').addEventListener('click', onTestKey);
  $('toggle-key').addEventListener('click', onToggleKey);
  fillForm(await loadSettings());
}

start().catch((error) => setStatus(`Could not load the settings: ${error.message}`, 'error'));
