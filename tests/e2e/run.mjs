// End-to-end test: loads the real extension in Chromium, converts a PDF, runs every
// keyword against a mocked Groq API, then saves, reopens and exports.
// Run: npm run test:e2e   (screenshots and files go to tests/e2e/output/)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { launchWithExtension } from '../../scripts/browser.mjs';
import { writeAssignmentPdf } from '../fixtures/make-fixtures.mjs';
import { mockGroq } from './groq-mock.mjs';
import { compareWithPdf } from './compare.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const EXTENSION = path.join(ROOT, 'extension');
const OUT = path.join(ROOT, 'tests', 'e2e', 'output');
const API_KEY = 'gsk_test_key_123';
const AI_TIMEOUT = 15000;

const groqLog = [];
const pageErrors = [];
const state = {};
let context;
let extensionId;
let app;

// ----- helpers -----

const out = (name) => path.join(OUT, name);
const doc = () => app.evaluate(() => window.pdffApp.getDoc());

function watchErrors(page) {
  page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    const text = message.text();
    const expected = /Failed to load resource|ERR_ABORTED|status of 401/.test(text);
    if (message.type() === 'error' && !expected) pageErrors.push(`console: ${text}`);
  });
}

/** Where the band holding `text` is drawn: page index, y and height in points. */
function bandBox(page, text) {
  return page.evaluate((needle) => {
    const { getDoc, getPages } = window.pdffApp;
    const current = getDoc();
    for (const p of getPages()) {
      for (const item of p.items) {
        const block = current.sections[p.sectionIndex].blocks.find((b) => b.id === item.blockId);
        if (item.kind === 'band' && block?.text?.includes(needle)) {
          return { pageIndex: p.index, pageInSection: p.pageInSection, y: item.y, h: item.h, id: block.id };
        }
      }
    }
    return null;
  }, text);
}

/** Scrolls a spot of a page into view and clicks it (x, y in points). */
async function clickOnPage(page, pageIndex, x, y, options = {}) {
  await page.evaluate(({ index, top }) => {
    const el = document.querySelector(`.page[data-page-index="${index}"]`);
    const viewport = document.getElementById('viewport');
    const scale = window.pdffApp.scale();
    const offset = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top + top * scale;
    viewport.scrollTop += offset - viewport.clientHeight / 2;
  }, { index: pageIndex, top: y });
  const box = await page.locator(`.page[data-page-index="${pageIndex}"]`).boundingBox();
  const scale = await page.evaluate(() => window.pdffApp.scale());
  await page.mouse.click(box.x + x * scale, box.y + y * scale, options);
}

async function typeCommand(page, text) {
  await page.waitForSelector('.editor-input:not([hidden])');
  await page.keyboard.type(text);
}

async function waitForAi(page) {
  await page.waitForFunction(
    () => window.pdffApp.aiRunning() === 0 && !document.querySelector('.note.pending'),
    null,
    { timeout: AI_TIMEOUT },
  );
}

async function aiBlock(page, command) {
  const current = await page.evaluate(() => window.pdffApp.getDoc());
  return current.sections.flatMap((s) => s.blocks).filter((b) => b.ai?.command === command).at(-1);
}

async function waitForImages(page) {
  await page.waitForFunction(
    () => document.querySelectorAll('.band').length > 0 && !document.querySelector('.band.loading'),
    null,
    { timeout: AI_TIMEOUT },
  );
}

async function settle(page) {
  await page.mouse.move(2, 2);
  await page.waitForFunction(() => document.querySelector('.block-tools')?.hidden !== false);
}

/**
 * Screenshot of one page, cut exactly to the page (whole pixels inside it).
 * Returns the PNG and where the cut starts inside the page, in CSS pixels.
 */
async function shot(page, pageIndex, name) {
  await settle(page);
  await page.evaluate((index) => {
    const el = document.querySelector(`.page[data-page-index="${index}"]`);
    const viewport = document.getElementById('viewport');
    viewport.scrollTop += el.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 30;
  }, pageIndex);
  const box = await page.locator(`.page[data-page-index="${pageIndex}"]`).boundingBox();
  const left = Math.ceil(box.x);
  const top = Math.ceil(box.y);
  const clip = { x: left, y: top, width: Math.floor(box.x + box.width) - left, height: Math.floor(box.y + box.height) - top };
  const png = await page.screenshot({ path: out(name), clip });
  const scale = await page.evaluate(() => window.pdffApp.scale());
  return { png, scale, dx: left - box.x, dy: top - box.y };
}

function absolute(box) {
  return box.pageIndex * 100000 + box.y;
}

async function pdfTextPages(bytes) {
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const content = await (await pdf.getPage(n)).getTextContent();
    pages.push(content.items.map((i) => i.str).join(' '));
  }
  await task.destroy();
  return pages;
}

async function captureNextSave(page) {
  await page.evaluate(() => {
    window.savedBytes = null;
    window.showSaveFilePicker = async (options) => ({
      name: options.suggestedName,
      createWritable: async () => ({
        write: async (data) => {
          window.savedBytes = Array.from(new Uint8Array(data));
        },
        close: async () => {},
      }),
    });
  });
}

async function savedBytes(page) {
  await page.waitForFunction(() => window.savedBytes !== null, null, { timeout: AI_TIMEOUT });
  return Uint8Array.from(await page.evaluate(() => window.savedBytes));
}

function layoutSummary(page) {
  return page.evaluate(() => window.pdffApp.getPages().map((p) => p.items.map((i) => [
    i.kind, Math.round(i.x * 10), Math.round(i.y * 10), i.text ?? '',
  ])));
}

// ----- setup -----

before(async () => {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  state.pdfPath = await writeAssignmentPdf();
  // Tall enough that a whole A4 page fits on screen for the screenshots.
  ({ context, extensionId } = await launchWithExtension(EXTENSION, { viewport: { width: 1400, height: 1500 } }));
  await mockGroq(context, groqLog);
});

after(async () => {
  await context?.close();
});

// ----- the journey -----

test('settings: the Groq key is tested, models are listed and the key is saved', async () => {
  const page = await context.newPage();
  watchErrors(page);
  await page.goto(`chrome-extension://${extensionId}/options/options.html`);
  await page.fill('#api-key', API_KEY);
  await page.click('#test-key');
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('The key works'));
  assert.equal(await page.locator('#model-list option').count(), 2);
  await page.click('button[type=submit]');
  await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('Saved'));
  const stored = await page.evaluate(() => chrome.storage.local.get('pdffSettings'));
  assert.equal(stored.pdffSettings.apiKey, API_KEY);
  assert.equal(stored.pdffSettings.fontFamily, 'auto');
  await page.screenshot({ path: out('00-settings.png') });
  await page.close();
});

test('convert: a PDF becomes pages that look like the original', async () => {
  app = await context.newPage();
  watchErrors(app);
  app.on('dialog', (dialog) => dialog.accept());
  await app.goto(`chrome-extension://${extensionId}/app/index.html`);
  await app.waitForFunction(() => window.pdffApp?.ready);
  assert.equal(await app.locator('#key-banner').isHidden(), true, 'key banner hidden once a key is saved');
  await app.screenshot({ path: out('01-welcome.png') });

  await app.setInputFiles('#file-input', state.pdfPath);
  await app.waitForFunction(() => window.pdffApp.getPages().length === 2);
  await waitForImages(app);
  const converted = await doc();
  assert.equal(converted.sections.length, 2);
  const blocks = converted.sections[0].blocks;
  assert.equal(blocks[0].pinned, 'header');
  assert.equal(blocks.at(-1).pinned, 'footer');
  const codeBand = blocks.find((b) => b.text.includes('#include <stdio.h>'));
  assert.ok(codeBand?.text.includes('printf'), 'the grey code box is one slice');
  state.q5 = await bandBox(app, 'Question 5');

  const fidelity = await compareWithPdf(app, await shot(app, 0, '02-converted-page1.png'), readFileSync(state.pdfPath), 1);
  state.fidelity = fidelity;
  assert.ok(fidelity.rowAgreement >= 0.97, `rows match the original PDF (${fidelity.rowAgreement})`);
  assert.ok(fidelity.meanDiff <= 6, `pixels match the original PDF (${fidelity.meanDiff})`);
});

test('/code writes a program under question 1 and pushes the rest down', async () => {
  const q2Before = await bandBox(app, 'Question 2');
  const anchor = await bandBox(app, 'parent waits');
  await clickOnPage(app, anchor.pageIndex, 150, anchor.y + anchor.h + 8);
  await typeCommand(app, '/code fork a child process');
  assert.match(await app.textContent('.editor-hint'), /Press Enter to run \/code/);
  await app.keyboard.press('Enter');
  await waitForAi(app);

  const answer = await aiBlock(app, 'code');
  assert.match(answer.text, /fork\(\)/);
  assert.equal(answer.ai.status, 'done');
  assert.equal(await app.locator('.item.running, .item.caret').count(), 0, 'no writing cursor once the answer is done');
  const q2After = await bandBox(app, 'Question 2');
  assert.ok(absolute(q2After) > absolute(q2Before) + 100, 'question 2 moved down');
  const request = groqLog.at(-1);
  assert.equal(request.auth, `Bearer ${API_KEY}`);
  assert.match(request.body.messages[1].content, /Question 1/);
  assert.match(request.body.messages[1].content, /Request: fork a child process$/);
  await shot(app, 0, '03-code-answer.png');
});

test('/explain explains the question right above it', async () => {
  const q2 = await bandBox(app, 'difference between a process');
  await clickOnPage(app, q2.pageIndex, 150, q2.y + q2.h + 8);
  await typeCommand(app, '/explain');
  await app.keyboard.press('Enter');
  await waitForAi(app);
  const prompt = groqLog.at(-1).body.messages[1].content;
  assert.match(prompt, /Text to explain:\n"""\n[\s\S]*difference between a process and a thread/);
  assert.match((await aiBlock(app, 'explain')).text, /A process is a running program/);
});

test('/fix fixes the printed code, and page 1 continues on a new page', async () => {
  const code = await bandBox(app, '#include <stdio.h>');
  await clickOnPage(app, code.pageIndex, 150, code.y + code.h + 8);
  await typeCommand(app, '/fix');
  await app.keyboard.press('Enter');
  await waitForAi(app);
  assert.match(groqLog.at(-1).body.messages[1].content, /Code to fix:[\s\S]*i < 5/);
  assert.match((await aiBlock(app, 'fix')).text, /i <= 5/);

  const pages = await app.evaluate(() => window.pdffApp.getPages().map((p) => [p.sectionIndex, p.pageInSection]));
  assert.ok(pages.some(([s, n]) => s === 0 && n === 1), `page 1 continues (${JSON.stringify(pages)})`);
  const q5 = await bandBox(app, 'Question 5');
  assert.equal(q5.pageInSection, 0);
  assert.equal(q5.y, state.q5.y, 'the next original page did not move');
  assert.equal(await app.locator('.page.continued').first().getAttribute('data-label'), 'Page 1 · continued');
  await shot(app, 1, '04-continued.png');
  await app.evaluate(() => {
    document.getElementById('viewport').scrollTop = 0;
  });
  await app.screenshot({ path: out('09-editor-window.png') }); // the README picture
});

test('typing without a keyword is plain text, with undo and redo', async () => {
  const id = await bandBox(app, 'Student ID');
  await clickOnPage(app, id.pageIndex, 300, id.y + id.h + 40);
  await typeCommand(app, 'Written by the PDFF test');
  await app.keyboard.press('Escape');
  const typed = (await doc()).sections[1].blocks.find((b) => b.text === 'Written by the PDFF test');
  assert.ok(typed, 'typed text kept');
  assert.equal(typed.source, 'user');
  assert.equal('draft' in typed, false);
  await app.keyboard.press('Control+z');
  assert.ok(!(await doc()).sections[1].blocks.some((b) => b.text === 'Written by the PDFF test'), 'undo removes it');
  await app.keyboard.press('Control+y');
  assert.ok((await doc()).sections[1].blocks.some((b) => b.text === 'Written by the PDFF test'), 'redo brings it back');
});

test('AI errors show on the page, and the block can be deleted', async () => {
  const id = await bandBox(app, 'Student ID');
  await clickOnPage(app, id.pageIndex, 300, id.y + id.h + 90);
  await typeCommand(app, '/ai auth error');
  await app.keyboard.press('Enter');
  await app.waitForSelector('.note.error', { timeout: AI_TIMEOUT });
  assert.match(await app.textContent('.note.error'), /Groq rejected the API key/);
  await app.hover('.note.error');
  await app.click('.block-tools button[data-action="delete"]');
  await app.waitForFunction(() => !document.querySelector('.note.error'));
});

test('Stop ends a slow answer and removes the empty block', async () => {
  const id = await bandBox(app, 'Student ID');
  await clickOnPage(app, id.pageIndex, 300, id.y + id.h + 90);
  await typeCommand(app, '/ai slow');
  await app.keyboard.press('Enter');
  await app.waitForSelector('.note.pending');
  await app.hover('.note.pending');
  await app.click('.block-tools button[data-action="stop"]');
  await waitForAi(app);
  assert.equal(await aiBlock(app, 'ai'), undefined, 'the stopped empty answer is gone');
});

test('double-clicking a line of the PDF makes it editable', async () => {
  const q6 = await bandBox(app, 'Calculate the average waiting time');
  await clickOnPage(app, q6.pageIndex, 150, q6.y + q6.h / 2, { clickCount: 2 });
  await app.waitForSelector('.editor-input:not([hidden])');
  assert.match(await app.inputValue('.editor-input'), /Calculate the average waiting time/);
  await app.keyboard.type(' Show your work.');
  await app.keyboard.press('Escape');
  const converted = (await doc()).sections[1].blocks.find((b) => b.source === 'converted');
  assert.match(converted.text, /Show your work\.$/);
  assert.equal(converted.style.family, 'serif');
  await shot(app, q6.pageIndex, '05-page2-edited.png');
});

test('save: the .pdff holds the document and the original, and reopens the same', async () => {
  await captureNextSave(app);
  await app.click('#btn-save');
  const bytes = await savedBytes(app);
  state.pdffPath = out('assignment.pdff');
  writeFileSync(state.pdffPath, bytes);
  const zip = await JSZip.loadAsync(bytes);
  assert.equal(Object.keys(zip.files)[0], 'mimetype');
  assert.equal(await zip.file('mimetype').async('string'), 'application/x-pdff');
  const saved = JSON.parse(await zip.file('document.json').async('string'));
  assert.ok(saved.sections[0].blocks.some((b) => b.ai?.command === 'code'));
  assert.ok(zip.file('original.pdf'), 'original PDF inside');
  assert.equal(await app.evaluate(() => window.pdffApp.isDirty()), false);

  const layout = await layoutSummary(app);
  await app.setInputFiles('#file-input', state.pdffPath);
  await app.waitForFunction((n) => window.pdffApp.getPages().length === n, layout.length);
  await waitForImages(app);
  assert.deepEqual(await layoutSummary(app), layout, 'reopened file lays out identically');
});

test('export: a normal PDF that matches the editor page for page', async () => {
  await captureNextSave(app);
  await app.click('#btn-export');
  const bytes = await savedBytes(app);
  writeFileSync(out('assignment-edited.pdf'), bytes);
  const texts = await pdfTextPages(bytes);
  const pageCount = await app.evaluate(() => window.pdffApp.getPages().length);
  assert.equal(texts.length, pageCount);
  const all = texts.join(' ');
  for (const word of ['Child', 'Question 2', 'A process is a running program', 'Show your work.']) {
    assert.ok(all.includes(word), `${word} in the export`);
  }
  for (const [index, name] of [[0, 'page1'], [1, 'page1-continued']]) {
    const editorShot = await shot(app, index, `06-editor-${name}.png`);
    const result = await compareWithPdf(app, editorShot, bytes, index + 1, out(`07-export-${name}.png`));
    assert.ok(result.rowAgreement >= 0.97, `export ${name} rows match the editor (${result.rowAgreement})`);
    assert.ok(result.meanDiff <= 8, `export ${name} pixels close to the editor (${result.meanDiff})`);
  }
});

test('opening a .pdff file in Chrome hands it to the editor', async () => {
  const fileUrl = pathToFileURL(state.pdffPath).href;
  const page = await context.newPage();
  await page.goto(`chrome-extension://${extensionId}/app/index.html?file=${encodeURIComponent(fileUrl)}`);
  await page.waitForFunction(
    () => window.pdffApp?.ready && (window.pdffApp.getPages().length > 0 || !document.getElementById('file-help').hidden),
    null,
    { timeout: AI_TIMEOUT },
  );
  state.fileAccess = await page.evaluate(() => window.pdffApp.getPages().length > 0);
  if (!state.fileAccess) assert.match(await page.textContent('#file-help'), /Allow access to file URLs/);
  await page.screenshot({ path: out('08-file-url.png') });
  await page.close();

  const tab = await context.newPage();
  const handedOver = context.waitForEvent('page', {
    predicate: (p) => p.url().includes('/app/index.html?file='),
    timeout: AI_TIMEOUT,
  });
  await tab.goto(fileUrl).catch(() => null); // Chrome turns this into a download
  const editorTab = await handedOver;
  assert.match(decodeURIComponent(editorTab.url()), /assignment\.pdff$/);
  await editorTab.close();
  await tab.close();
});

test('opening a second file while the first is converting: the last one wins', async () => {
  const page = await context.newPage();
  watchErrors(page);
  await page.goto(`chrome-extension://${extensionId}/app/index.html`);
  await page.waitForFunction(() => window.pdffApp?.ready);
  const files = [[...readFileSync(state.pdfPath)], [...readFileSync(state.pdffPath)]];
  const result = await page.evaluate(async ([pdf, pdff]) => {
    const first = window.pdffApp.openBytes('first.pdf', pdf); // converting takes a while
    const second = window.pdffApp.openBytes('second.pdff', pdff);
    const outcomes = await Promise.allSettled([first, second]);
    return {
      outcomes: outcomes.map((o) => o.reason?.message ?? o.status),
      title: document.getElementById('doc-title').textContent,
      busy: !document.getElementById('busy').hidden,
    };
  }, files);
  assert.deepEqual(result.outcomes, ['fulfilled', 'fulfilled']);
  assert.equal(result.title, 'second.pdff', 'the file opened last is the one shown');
  assert.equal(result.busy, false, 'the busy screen is gone');
  await page.close();
});

test('no unexpected errors in the pages', () => {
  assert.deepEqual(pageErrors, []);
  process.stdout.write(`# fidelity vs original: ${JSON.stringify(state.fidelity)}\n`);
  process.stdout.write(`# file URL access: ${state.fileAccess}\n`);
});
