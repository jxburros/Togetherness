import fs from 'node:fs';
import path from 'node:path';
import { findBrowser, PageViewer } from '../server/viewer.js';
import { tempDir } from './helpers.js';

/**
 * Runs once, before the test files do. Five of them use the browser, and side
 * by side each would start it for the first time. On a machine that has just
 * been set up, as in CI, that has taken longer than the app waits for it.
 * Started once by itself, with sound, it is quick from then on.
 */
export default async function warmBrowser(): Promise<void> {
  const browser = findBrowser();
  if (!browser) return;
  const root = tempDir('warm');
  fs.writeFileSync(path.join(root, 'index.html'), '<!doctype html><script>const audio = new AudioContext(); const note = audio.createOscillator(); note.connect(audio.destination); note.start();</script>');
  // If it cannot start, the tests that need it say so.
  await new PageViewer(browser).watch(root, { path: 'index.html', screen: 'phone', steps: [], seconds: 0.5, during: [] }, new AbortController().signal).catch(() => undefined);
  fs.rmSync(root, { recursive: true, force: true });
}
