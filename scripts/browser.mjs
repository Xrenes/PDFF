// Finds a Chromium build Playwright can drive and launches it, optionally with the
// PDFF extension loaded. Used by the icon generator and the end-to-end tests.
import { existsSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const EXECUTABLES = {
  win32: [['chrome-win64', 'chrome.exe'], ['chrome-win', 'chrome.exe']],
  darwin: [
    ['chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
    ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
  ],
  linux: [['chrome-linux64', 'chrome'], ['chrome-linux', 'chrome']],
};

function cacheDir() {
  if (process.env.PLAYWRIGHT_BROWSERS_PATH) return process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (process.platform === 'win32') {
    return path.join(process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local'), 'ms-playwright');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  return path.join(os.homedir(), '.cache', 'ms-playwright');
}

function bundledChromium() {
  try {
    const exe = chromium.executablePath();
    return existsSync(exe) ? exe : null;
  } catch {
    return null; // this Playwright install has no browser of its own
  }
}

function cachedChromium() {
  const root = cacheDir();
  if (!existsSync(root)) return null;
  const builds = readdirSync(root)
    .filter((name) => /^chromium-\d+$/.test(name))
    .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  for (const build of builds) {
    for (const parts of EXECUTABLES[process.platform] ?? []) {
      const exe = path.join(root, build, ...parts);
      if (existsSync(exe)) return exe;
    }
  }
  return null;
}

/** A Chromium executable: $PDFF_CHROMIUM, Playwright's own build, or any cached build. */
export function findChromium() {
  const fromEnv = process.env.PDFF_CHROMIUM;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const exe = bundledChromium() ?? cachedChromium();
  if (!exe) throw new Error('No Chromium found. Run "npx playwright install chromium" or set PDFF_CHROMIUM.');
  return exe;
}

/** A plain headless Chromium. */
export function launchBrowser() {
  return chromium.launch({ executablePath: findChromium(), headless: true });
}

/**
 * Chromium with an unpacked extension loaded.
 * @returns {Promise<{context: import('playwright').BrowserContext, extensionId: string}>}
 */
export async function launchWithExtension(extensionDir, { headless = true, viewport = { width: 1400, height: 1000 } } = {}) {
  const context = await chromium.launchPersistentContext('', {
    executablePath: findChromium(),
    headless,
    viewport,
    acceptDownloads: true,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  const worker = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
  return { context, extensionId: new URL(worker.url()).host };
}
