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

/** Scrolls a spot of an upright page (x, y in points) to the middle of the window; returns it in window pixels. */
async function spotOnPage(page, pageIndex, x, y) {
  await page.evaluate(({ index, top }) => {
    const el = document.querySelector(`.page[data-page-index="${index}"]`);
    const viewport = document.getElementById('viewport');
    const scale = window.pdffApp.scale();
    const offset = el.getBoundingClientRect().top - viewport.getBoundingClientRect().top + top * scale;
    viewport.scrollTop += offset - viewport.clientHeight / 2;
  }, { index: pageIndex, top: y });
  const box = await page.locator(`.page[data-page-index="${pageIndex}"]`).boundingBox();
  const scale = await page.evaluate(() => window.pdffApp.scale());
  return { x: box.x + x * scale, y: box.y + y * scale };
}

/** Scrolls a spot of a page into view and clicks it (x, y in points). */
async function clickOnPage(page, pageIndex, x, y, options = {}) {
  const spot = await spotOnPage(page, pageIndex, x, y);
  await page.mouse.click(spot.x, spot.y, options);
}

/** Moves the mouse over a spot of a page, as before pressing Alt+C. */
async function pointAtPage(page, pageIndex, x, y) {
  const spot = await spotOnPage(page, pageIndex, x, y);
  await page.mouse.move(spot.x, spot.y);
}

/** The code prompt typed into last: Alt+C, the request, Enter, and the finished answer. */
async function askForCode(page, request) {
  await page.waitForSelector('.editor-input.code-prompt:not([hidden])');
  await page.keyboard.type(request);
  await page.keyboard.press('Enter');
  await waitForAi(page);
  return groqLog.at(-1).body.messages;
}

const view = (page) => page.evaluate(() => ({
  zoom: window.pdffApp.zoom(), fit: window.pdffApp.fit(), rotation: window.pdffApp.rotation(), current: window.pdffApp.currentPage(),
}));
const memory = (page) => page.evaluate(() => window.pdffApp.memory().map((turn) => turn.prompt));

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

/** Each page of a PDF: its text and its size in points. */
async function pdfPages(bytes) {
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, verbosity: 0 });
  const pdf = await task.promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n += 1) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const [x0, y0, x1, y1] = page.view;
    pages.push({ text: content.items.map((i) => i.str).join(' '), width: x1 - x0, height: y1 - y0 });
  }
  await task.destroy();
  return pages;
}

async function pdfTextPages(bytes) {
  return (await pdfPages(bytes)).map((page) => page.text);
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
  assert.match(request.body.messages.at(-1).content, /Question 1/);
  assert.match(request.body.messages.at(-1).content, /Request: fork a child process$/);
  await shot(app, 0, '03-code-answer.png');
});

test('/explain explains the question right above it', async () => {
  const q2 = await bandBox(app, 'difference between a process');
  await clickOnPage(app, q2.pageIndex, 150, q2.y + q2.h + 8);
  await typeCommand(app, '/explain');
  await app.keyboard.press('Enter');
  await waitForAi(app);
  const prompt = groqLog.at(-1).body.messages.at(-1).content;
  assert.match(prompt, /Text to explain:\n"""\n[\s\S]*difference between a process and a thread/);
  assert.match((await aiBlock(app, 'explain')).text, /A process is a running program/);
});

test('/fix fixes the printed code, and page 1 continues on a new page', async () => {
  const code = await bandBox(app, '#include <stdio.h>');
  await clickOnPage(app, code.pageIndex, 150, code.y + code.h + 8);
  await typeCommand(app, '/fix');
  await app.keyboard.press('Enter');
  await waitForAi(app);
  assert.match(groqLog.at(-1).body.messages.at(-1).content, /Code to fix:[\s\S]*i < 5/);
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

test('viewer: thumbnails, the page box, zoom, fit and rotate', async () => {
  await settle(app);
  const count = await app.evaluate(() => window.pdffApp.getPages().length);
  await app.waitForFunction((n) => document.querySelectorAll('#thumbs .thumb canvas').length === n, count);
  assert.equal(await app.getAttribute('#page-total', 'data-total'), String(count));
  assert.equal(await app.locator('#thumbs .thumb[aria-current="page"]').count(), 1, 'the page in view is marked');

  await app.locator('#thumbs .thumb').nth(count - 1).click();
  await app.waitForFunction((n) => window.pdffApp.currentPage() === n - 1, count);
  assert.equal(await app.inputValue('#page-input'), String(count), 'the page box follows');
  assert.equal(await app.locator('#thumbs .thumb').nth(count - 1).getAttribute('aria-current'), 'page');
  await app.fill('#page-input', '1');
  await app.press('#page-input', 'Enter');
  await app.waitForFunction(() => window.pdffApp.currentPage() === 0);
  assert.equal(await app.inputValue('#page-input'), '1');

  const pageWidth = async () => (await app.locator('.page[data-page-index="0"]').boundingBox()).width;
  const actual = await pageWidth();
  await app.click('#btn-zoom-in');
  assert.equal((await view(app)).zoom, 1.1);
  assert.equal(await app.inputValue('#zoom-input'), '110%');
  assert.ok(Math.abs((await pageWidth()) - actual * 1.1) < 2, 'the pages grow with the zoom');
  await app.fill('#zoom-input', '50');
  await app.press('#zoom-input', 'Enter');
  assert.equal((await view(app)).zoom, 0.5);
  assert.equal(await app.inputValue('#zoom-input'), '50%');
  await app.click('#btn-zoom-out');
  assert.equal((await view(app)).zoom, 0.33);
  await app.keyboard.press('Control+0');
  assert.deepEqual([(await view(app)).zoom, (await view(app)).fit], [1, null], 'Ctrl+0: actual size');

  // Fitting works on the page in view: make that page 1.
  await app.fill('#page-input', '1');
  await app.press('#page-input', 'Enter');
  await app.waitForFunction(() => window.pdffApp.currentPage() === 0);
  await app.click('#btn-fit');
  assert.equal((await view(app)).fit, 'page');
  const fitted = await app.locator('.page[data-page-index="0"]').boundingBox();
  const area = await app.locator('#viewport').boundingBox();
  assert.ok(fitted.height <= area.height && fitted.y >= area.y, 'the whole page shows');
  await app.click('#btn-fit');
  assert.equal((await view(app)).fit, 'width');
  const wide = await app.locator('.page[data-page-index="0"]').boundingBox();
  assert.ok(wide.width <= area.width && wide.width > area.width - 60, `the page is as wide as the window (${wide.width} of ${area.width})`);

  await app.click('#btn-rotate');
  assert.equal((await view(app)).rotation, 270);
  const turned = await app.locator('.page[data-page-index="0"]').boundingBox();
  assert.ok(turned.width > turned.height, 'the page lies on its side');
  assert.ok(turned.width <= area.width, 'and still fits the width');
  await app.waitForFunction(() => {
    const frame = document.querySelector('#thumbs .thumb-frame').getBoundingClientRect();
    return frame.width > frame.height;
  }, null, { timeout: 2000 });
  await app.screenshot({ path: out('10-viewer-rotated.png') });

  // Writing on a turned page turns it upright first; a code prompt closed empty changes nothing.
  await app.mouse.move(turned.x + turned.width / 2, turned.y + turned.height / 2);
  await app.keyboard.press('Alt+c');
  await app.waitForSelector('.editor-input.code-prompt:not([hidden])');
  assert.equal((await view(app)).rotation, 0);
  await app.keyboard.press('Escape');
  await app.waitForSelector('.editor-input', { state: 'hidden' });
  assert.equal(await app.evaluate(() => window.pdffApp.isDirty()), false, 'no unsaved change');
  assert.equal(await app.isDisabled('#btn-undo'), true, 'no undo step');

  await app.click('#btn-sidebar');
  assert.equal(await app.locator('#sidebar').isVisible(), false);
  await app.click('#btn-sidebar');
  assert.equal(await app.locator('#sidebar').isVisible(), true);
  await app.keyboard.press('Control+0');
  assert.deepEqual(await view(app), { zoom: 1, fit: null, rotation: 0, current: 0 });
});

test("the PDF's own text can be selected, and found with Ctrl+F", async () => {
  assert.ok(await app.locator('.band .tl').count() > 20, 'the text lies over the page pictures');
  const line = app.locator('.tl', { hasText: 'Write a C program that creates' }).first();
  await line.scrollIntoViewIfNeeded();
  const r = await line.boundingBox();
  await app.mouse.move(r.x + 1, r.y + r.height / 2);
  await app.mouse.down();
  await app.mouse.move(r.x + r.width * 0.6, r.y + r.height / 2, { steps: 6 });
  await app.mouse.up();
  assert.match(await app.evaluate(() => window.getSelection().toString()), /^Write a C program/);
  await app.waitForTimeout(400); // longer than a double-click: a drag never opens a text box
  assert.equal(await app.locator('.editor-input').isHidden(), true, 'selecting does not start writing');

  const found = await app.evaluate(() => {
    window.getSelection().removeAllRanges();
    return window.find('Compare FCFS and Round Robin');
  });
  assert.equal(found, true, 'find in page sees the text of the PDF');
  assert.equal(await app.evaluate(() => window.find('Compare FCFS and Round Robin')), false, 'once: thumbnails add no copies');
  await app.evaluate(() => window.getSelection().removeAllRanges());
});

test('print: one sheet per page at its real size, upright, without the viewer around it', async () => {
  await app.keyboard.press('Control+=');
  await app.keyboard.press('Control+[');
  const before = await view(app);
  assert.deepEqual([before.zoom, before.rotation], [1.1, 270]);
  await app.evaluate(() => {
    window.printCalls = 0;
    window.print = () => {
      window.printCalls += 1;
    };
  });
  await app.click('#btn-print');
  await app.waitForFunction(() => window.printCalls === 1);

  const pages = await app.evaluate(() => window.pdffApp.getPages().map((p) => ({ width: p.width, height: p.height })));
  await app.emulateMedia({ media: 'print' });
  const printView = await app.evaluate(() => ({
    toolbar: getComputedStyle(document.getElementById('toolbar')).display,
    sidebar: getComputedStyle(document.getElementById('sidebar')).display,
  }));
  assert.deepEqual(printView, { toolbar: 'none', sidebar: 'none' });
  const pdf = await app.pdf({ preferCSSPageSize: true, printBackground: true });
  await app.emulateMedia({ media: null });
  writeFileSync(out('11-printed.pdf'), pdf);
  const sheets = await pdfPages(pdf);
  assert.equal(sheets.length, pages.length, 'one sheet for each page');
  sheets.forEach((sheet, i) => {
    assert.ok(Math.abs(sheet.width - pages[i].width) < 1 && Math.abs(sheet.height - pages[i].height) < 1,
      `sheet ${i + 1} is ${sheet.width}x${sheet.height}, the page ${pages[i].width}x${pages[i].height}`);
  });
  // Chrome writes code word by word, so spaces are squeezed before searching.
  const text = sheets.map((sheet) => sheet.text).join(' ').replace(/\s+/g, ' ');
  for (const words of ['Question 1', 'Child PID', 'A process is a running program', 'Show your work.', 'Written by the PDFF test']) {
    assert.ok(text.includes(words), `${words} printed`);
  }
  const after = await view(app);
  assert.deepEqual([after.zoom, after.rotation], [1.1, 270], 'the view is back as it was');
  await app.keyboard.press('Control+]');
  await app.keyboard.press('Control+0');
});

test('Alt+C: a plain request becomes C code right there, and follow-ups remember the earlier programs', async () => {
  assert.deepEqual(await memory(app), ['fork a child process'], 'the saved file kept its memory');
  const q6Before = await bandBox(app, 'Question 6');
  const q5 = await bandBox(app, 'Write a shell script');
  await pointAtPage(app, q5.pageIndex, 150, q5.y + q5.h + 10);
  await app.keyboard.press('Alt+c');
  await app.waitForSelector('.editor-input.code-prompt:not([hidden])');
  assert.equal(await app.locator('.editor-hint').isHidden(), true, 'no hints: just the cursor');
  await app.keyboard.type('also print the parent PID');
  assert.equal(await app.inputValue('.editor-input'), 'also print the parent PID', 'the request shows as it is typed');
  await app.screenshot({ path: out('12-alt-c-prompt.png'), clip: await app.locator('.editor-input').boundingBox().then((b) => ({ x: b.x - 120, y: b.y - 80, width: 700, height: 200 })) });
  await app.keyboard.press('Enter');
  await waitForAi(app);

  const first = groqLog.at(-1).body.messages;
  assert.deepEqual(first.map((m) => m.role), ['system', 'user', 'assistant', 'user']);
  assert.match(first[0].content, /compilable program/);
  assert.match(first[0].content, /earlier messages are requests made in this document/);
  assert.equal(first[1].content, 'Request: fork a child process');
  assert.match(first[2].content, /pid_t pid = fork\(\);/);
  assert.match(first[3].content, /Write a shell script/);
  assert.match(first[3].content, /Request: also print the parent PID$/);

  const answer = await aiBlock(app, 'code');
  assert.deepEqual([answer.ai.prompt, answer.ai.status, answer.source], ['also print the parent PID', 'done', 'ai']);
  assert.match(answer.text, /^```c\n#include <stdio.h>/);
  const q6After = await bandBox(app, 'Question 6');
  assert.ok(absolute(q6After) > absolute(q6Before) + 100, 'the rest of the page moved down');
  await shot(app, q6After.pageIndex, '13-alt-c-answer.png');

  // The follow-up: point just above question 6, under the new answer.
  await pointAtPage(app, q6After.pageIndex, 150, q6After.y - 12);
  await app.keyboard.press('Alt+c');
  const second = await askForCode(app, 'now make it round robin with quantum 4');
  assert.deepEqual(second.slice(1, -1).filter((m) => m.role === 'user').map((m) => m.content), [
    'Request: fork a child process', 'Request: also print the parent PID',
  ]);
  assert.match(second.at(-1).content, /Request: now make it round robin with quantum 4$/);
  const home = (await doc()).sections.find((s) => s.blocks.some((b) => b.id === answer.id));
  const blocks = home.blocks.map((b) => b.ai?.prompt ?? b.text.slice(0, 12));
  const at = blocks.indexOf('also print the parent PID');
  assert.equal(blocks[at + 1], 'now make it round robin with quantum 4', 'written right under the first answer');
  assert.deepEqual(await memory(app), ['fork a child process', 'also print the parent PID', 'now make it round robin with quantum 4']);

  // Asking again for the middle answer remembers only what came before it.
  await app.hover(`.item.line[data-block-id="${answer.id}"]`);
  await app.click('.block-tools button[data-action="regenerate"]');
  await waitForAi(app);
  const again = groqLog.at(-1).body.messages;
  assert.deepEqual(again.filter((m) => m.role === 'user').map((m) => m.content.split('\n').at(-1)), [
    'Request: fork a child process', 'Request: also print the parent PID',
  ]);
});

test('Forget clears the memory of this document; undo brings it back; a new document starts with none', async () => {
  await app.click('#btn-more');
  assert.match(await app.textContent('#btn-forget'), /Forget the AI's memory \(3 programs\)/);
  await app.click('#btn-forget');
  assert.deepEqual(await memory(app), []);
  await app.waitForSelector('.toast', { state: 'attached' });
  assert.match(await app.locator('.toast').last().textContent(), /forgot the 3 earlier programs/);
  await app.keyboard.press('Control+z');
  assert.equal((await memory(app)).length, 3, 'undo remembers again');
  await app.keyboard.press('Control+y');
  assert.deepEqual(await memory(app), []);

  const q5 = await bandBox(app, 'Write a shell script');
  await pointAtPage(app, q5.pageIndex, 150, q5.y + q5.h + 10);
  await app.keyboard.press('Alt+c');
  const fresh = await askForCode(app, 'priority scheduling for 4 processes');
  assert.equal(fresh.length, 2, 'after forgetting, nothing earlier is sent');
  assert.deepEqual(await memory(app), ['priority scheduling for 4 processes'], 'and it remembers from here on');

  await app.click('#btn-more');
  await app.click('#btn-new'); // the "not saved" question is accepted
  await app.waitForFunction(() => window.pdffApp.getPages().length === 1 && window.pdffApp.getDoc().sections[0].blocks.length === 0);
  assert.deepEqual(await memory(app), []);
  await app.click('#btn-code');
  const blank = await askForCode(app, 'FCFS for 3 processes');
  assert.equal(blank.length, 2, 'a new document has no memory');
  assert.equal((await aiBlock(app, 'code')).ai.prompt, 'FCFS for 3 processes');
});

test('Change: Alt+C over printed code asks what changed, rewrites it with the changes marked, and undo brings it back', async () => {
  await app.evaluate((bytes) => window.pdffApp.openBytes('assignment.pdf', bytes), [...readFileSync(state.pdfPath)]);
  await app.waitForFunction(() => window.pdffApp.getPages().length === 2, null, { timeout: AI_TIMEOUT });
  await waitForImages(app);
  const original = '#include <stdio.h>\nint main() {\n  for (int i = 1; i < 5; i++) printf("%d\\n", i)\n}';
  const code = await bandBox(app, '#include <stdio.h>');
  await pointAtPage(app, code.pageIndex, 150, code.y + code.h / 2);
  await app.waitForSelector('.block-tools:not([hidden]) button[data-action="change"]');
  await app.keyboard.press('Alt+c');
  await app.waitForSelector('.editor-input.code-prompt:not([hidden])');
  assert.match(await app.getAttribute('.editor-input', 'aria-label'), /Change request/);
  assert.equal(await app.locator(`.item.band.change-target[data-block-id="${code.id}"]`).count(), 1, 'the program is outlined');
  await app.keyboard.type('the teacher counts to 10 and returns 0');
  await app.screenshot({ path: out('16-change-prompt.png') });
  await app.keyboard.press('Enter');
  await waitForAi(app);

  const sent = groqLog.at(-1).body.messages;
  assert.match(sent[0].content, /keep the program's own comments/);
  assert.ok(sent.at(-1).content.includes(`Program to change:\n\`\`\`\n${original}\n\`\`\``), sent.at(-1).content);
  const changed = await aiBlock(app, 'change');
  assert.equal(changed.changedFrom, original);
  const blocks = (await doc()).sections[0].blocks;
  const at = blocks.findIndex((b) => b.id === changed.id);
  assert.equal(blocks[at - 1].text, 'the teacher counts to 10 and returns 0', 'the request stays above as a note');
  assert.equal(await bandBox(app, '#include <stdio.h>'), null, 'the printed listing made way');
  assert.equal(await app.locator('.item.mark.changed').count(), 1);
  assert.equal(await app.locator('.item.mark.added').count(), 1);
  assert.match(await app.getAttribute('.item.line.code[title^="Changed"]', 'title'), /It was:\nfor \(int i = 1; i < 5/);
  await shot(app, 0, '17-change-marked.png');

  await app.keyboard.press('Control+z');
  await app.waitForFunction(() => !document.querySelector('.item.mark'));
  assert.ok(await bandBox(app, '#include <stdio.h>'), 'undo brings the printed program back');

  // Pasting the teacher's whole program: it goes in as it is, without the AI.
  const asked = groqLog.length;
  const back = await bandBox(app, '#include <stdio.h>');
  await pointAtPage(app, back.pageIndex, 150, back.y + back.h / 2);
  await app.keyboard.press('Alt+c');
  await app.waitForSelector('.editor-input.code-prompt:not([hidden])');
  await app.fill('.editor-input', original.replace('i < 5', 'i <= 5'));
  await app.keyboard.press('End');
  await app.keyboard.press('Enter');
  await app.waitForFunction(() => document.querySelectorAll('.item.mark.changed').length === 1);
  assert.equal(groqLog.length, asked, 'no AI request');
  assert.match(await app.locator('.toast').last().textContent(), /Code updated: 1 line changed/);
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
      title: document.getElementById('doc-title').dataset.title,
      busy: !document.getElementById('busy').hidden,
    };
  }, files);
  assert.deepEqual(result.outcomes, ['fulfilled', 'fulfilled']);
  assert.equal(result.title, 'second.pdff', 'the file opened last is the one shown');
  assert.equal(result.busy, false, 'the busy screen is gone');
  await page.close();
});

test('launcher: the key, a PDF and Done open it in a new tab', async () => {
  const launcher = await context.newPage();
  watchErrors(launcher);
  await launcher.setViewportSize({ width: 440, height: 640 });
  await launcher.goto(`chrome-extension://${extensionId}/launcher/launcher.html`);
  await launcher.waitForFunction((key) => document.getElementById('api-key').value === key, API_KEY);
  assert.equal(await launcher.getAttribute('#api-key', 'type'), 'password', 'the key is hidden');
  assert.equal(await launcher.inputValue('#font-family'), 'auto', 'the text format starts on Auto');
  await launcher.screenshot({ path: out('14-launcher.png') });

  await launcher.fill('#api-key', '');
  await launcher.click('#done');
  assert.match(await launcher.textContent('#status'), /Paste your Groq API key first/);
  assert.equal(await launcher.getAttribute('#api-key', 'aria-invalid'), 'true');
  await launcher.fill('#api-key', API_KEY);

  // Browse…: the file goes to the new tab inside the browser; nothing is uploaded.
  await launcher.setInputFiles('#file-input', state.pdfPath);
  assert.equal(await launcher.inputValue('#pdf-path'), path.basename(state.pdfPath));
  const picked = context.waitForEvent('page', { timeout: AI_TIMEOUT });
  await launcher.click('#done');
  const viewer = await picked;
  watchErrors(viewer);
  await viewer.waitForFunction(() => window.pdffApp?.ready && window.pdffApp.getPages().length === 2, null, { timeout: AI_TIMEOUT });
  assert.doesNotMatch(viewer.url(), /handoff|job/, 'the hand-off is used once and leaves the address');
  await launcher.waitForFunction(() => document.getElementById('status').textContent === 'Opened: 2 pages.', null, { timeout: AI_TIMEOUT });
  assert.equal(await launcher.getAttribute('#status', 'data-kind'), 'ok');
  await launcher.screenshot({ path: out('15-launcher-opened.png') });
  await viewer.close();

  // A typed path, quoted the way Windows' "Copy as path" does it.
  await launcher.fill('#pdf-path', `"${state.pdfPath}"`);
  const typed = context.waitForEvent('page', { timeout: AI_TIMEOUT });
  await launcher.click('#done');
  const second = await typed;
  watchErrors(second);
  await second.waitForFunction(() => window.pdffApp?.ready && window.pdffApp.getPages().length === 2, null, { timeout: AI_TIMEOUT });
  assert.equal(new URL(second.url()).searchParams.get('file'), pathToFileURL(state.pdfPath).href);
  await launcher.waitForFunction(() => document.getElementById('status').textContent === 'Opened: 2 pages.', null, { timeout: AI_TIMEOUT });
  await second.close();

  await launcher.fill('#pdf-path', 'lab.pdf');
  await launcher.click('#done');
  assert.match(await launcher.textContent('#status'), /not a full path/);
  await launcher.fill('#pdf-path', 'C:\\Users\\me\\notes.txt');
  await launcher.click('#done');
  assert.match(await launcher.textContent('#status'), /must end in \.pdf or \.pdff/);
  await launcher.close();
});

test('the toolbar button opens the PDFF window, and only one of it', async () => {
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  const url = `chrome-extension://${extensionId}/launcher/launcher.html`;
  const opened = context.waitForEvent('page', { timeout: AI_TIMEOUT });
  await worker.evaluate(() => openLauncher()); // what a click on the toolbar button runs
  const launcher = await opened;
  await launcher.waitForURL(url);
  await launcher.waitForFunction(() => document.getElementById('api-key').value !== '');
  assert.equal(await launcher.evaluate(async () => (await chrome.windows.getCurrent()).type), 'popup', 'a small window of its own');
  assert.equal(await launcher.evaluate(() => document.activeElement.id), 'pdf-path', 'with a key saved, the path box is ready to type in');
  await worker.evaluate(() => openLauncher());
  const open = await worker.evaluate(async (u) => (await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [u] })).length, url);
  assert.equal(open, 1, 'a second click brings the same window back');
  await launcher.close();
});

test('no unexpected errors in the pages', () => {
  assert.deepEqual(pageErrors, []);
  process.stdout.write(`# fidelity vs original: ${JSON.stringify(state.fidelity)}\n`);
  process.stdout.write(`# file URL access: ${state.fileAccess}\n`);
});
