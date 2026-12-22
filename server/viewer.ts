import fs from 'node:fs';
import path from 'node:path';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import { BoundaryError, FileError, resolveInside } from './workspace.js';

/**
 * Shows agents what a page in the working folder looks like, in a browser that
 * is already on the computer.
 *
 * The page's scripts were written by agents, so the browser is treated as
 * hostile: its own sandbox is on, it starts with an empty profile and without
 * the app's environment variables, and it is closed after every look. The page
 * is served from an address that exists only inside this browser, so it cannot
 * open files by itself; every request is answered from the working folder,
 * through the same checks as an agent's own reads, or refused. Behind that,
 * the browser has no way out: its proxy and every host name fail to resolve,
 * which also covers what request interception does not see (web sockets,
 * WebRTC, preconnects) and this app's own port.
 */

const ORIGIN = 'https://workspace.invalid';

export const SCREENS = {
  phone: { width: 390, height: 844, mobile: true },
  small_phone: { width: 320, height: 640, mobile: true },
  tablet: { width: 820, height: 1180, mobile: true },
  desktop: { width: 1280, height: 800, mobile: false },
} as const;
export type Screen = keyof typeof SCREENS;

export interface Step {
  action: 'click' | 'type' | 'press' | 'scroll';
  selector?: string;
  text?: string;
  key?: string;
}
export const MAX_STEPS = 10;

export interface LookRequest {
  path: string;
  screen: Screen;
  steps: Step[];
  wholePage: boolean;
}

export interface Look {
  path: string;
  title: string;
  /** What the picture does not show, one line each. */
  notes: string[];
  /** The page's visible text, for a model that cannot see the picture. */
  text: string;
  /** JPEG. */
  image: Buffer;
  width: number;
  height: number;
}

/** All looks together, from starting the browser to the picture. */
const LOOK_MS = Number(process.env.TOGETHERNESS_LOOK_MS ?? 30_000);
const STEP_MS = 3000;
/** Lets scripts and transitions finish after loading and after each step. */
const SETTLE_MS = 350;
/** A taller picture is scaled down by providers until its text cannot be read. */
const MAX_PICTURE_HEIGHT = 2400;
const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 3000;
const MAX_NOTES_PER_KIND = 6;
const AT_ONCE = 2;

const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', map: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', txt: 'text/plain', md: 'text/plain', csv: 'text/csv', xml: 'text/xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', wasm: 'application/wasm', webmanifest: 'application/manifest+json',
};

/** What a browser needs from the environment. Anything else, such as API keys, stays out of it. */
const ENV = /^(systemroot|systemdrive|windir|comspec|temp|tmp|tmpdir|home|userprofile|homedrive|homepath|appdata|localappdata|programdata|programfiles|programfiles\(x86\)|programw6432|path|lang|lc_.*|tz|xdg_runtime_dir|number_of_processors|processor_architecture)$/i;

/** The first Edge, Chrome or Chromium installed here, or the one TOGETHERNESS_BROWSER names. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const chosen = env.TOGETHERNESS_BROWSER?.trim();
  if (chosen) return chosen.toLowerCase() !== 'none' && fs.existsSync(chosen) ? chosen : null;
  const candidates: string[] = [];
  if (platform === 'win32') {
    for (const program of ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe']) {
      for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA]) if (base) candidates.push(path.win32.join(base, program));
    }
  } else if (platform === 'darwin') {
    for (const name of ['Google Chrome', 'Microsoft Edge', 'Chromium']) candidates.push(`/Applications/${name}.app/Contents/MacOS/${name}`);
  } else {
    for (const name of ['google-chrome-stable', 'google-chrome', 'microsoft-edge-stable', 'microsoft-edge', 'chromium', 'chromium-browser']) {
      for (const dir of (env.PATH ?? '').split(':')) if (path.isAbsolute(dir)) candidates.push(path.join(dir, name));
    }
  }
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? null;
}

export function browserName(program: string): string {
  return /edge/i.test(program) ? 'Microsoft Edge' : /chromium/i.test(program) ? 'Chromium' : /chrome/i.test(program) ? 'Google Chrome' : path.basename(program);
}

const oneLine = (text: unknown, max = 300) => String(text).replace(/\s+/g, ' ').trim().slice(0, max);
const pause = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/** Things worth telling, without repeats and without letting one kind drown the rest. */
class Notes {
  private lines: string[] = [];
  private counts = new Map<string, number>();

  add(kind: string, line: string): void {
    if (this.lines.includes(line)) return;
    const count = (this.counts.get(kind) ?? 0) + 1;
    this.counts.set(kind, count);
    if (count <= MAX_NOTES_PER_KIND) this.lines.push(line);
  }

  all(): string[] {
    const more = [...this.counts].filter(([, count]) => count > MAX_NOTES_PER_KIND).map(([kind, count]) => `${count - MAX_NOTES_PER_KIND} more: ${kind}.`);
    return [...this.lines, ...more];
  }
}

export class PageViewer {
  private busy = 0;
  private queue: Array<() => void> = [];

  constructor(readonly program: string) {}

  get name(): string {
    return browserName(this.program);
  }

  /** Throws a BoundaryError or FileError, with a message for the agent, when there is nothing to show. */
  async look(root: string, request: LookRequest, signal: AbortSignal): Promise<Look> {
    const page = resolveInside(root, request.path);
    if (!page.exists) throw new FileError(`No file at ${page.rel}.`);
    if (page.isDirectory || !/\.(html?|svg)$/i.test(page.rel)) throw new FileError(`${page.rel} is not a web page. Name an .html file.`);
    if (this.busy >= AT_ONCE) await new Promise<void>((resolve) => { this.queue.push(resolve); });
    else this.busy += 1;
    try {
      if (signal.aborted) throw new FileError('The run was stopped.');
      return await this.capture(root, page.rel, request, signal);
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.busy -= 1;
    }
  }

  private async capture(root: string, rel: string, request: LookRequest, signal: AbortSignal): Promise<Look> {
    const { chromium } = await import('playwright-core');
    let browser: Browser;
    try {
      browser = await chromium.launch({
        executablePath: this.program,
        headless: true,
        // Off unless asked for. If it cannot start, there is no look: never fall back to running without it.
        chromiumSandbox: true,
        env: Object.fromEntries(Object.entries(process.env).filter(([name, value]) => ENV.test(name) && value !== undefined)) as Record<string, string>,
        handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
        timeout: LOOK_MS,
        args: [
          '--proxy-server=http://blocked.invalid:1', '--proxy-bypass-list=<-loopback>', '--host-resolver-rules=MAP * ~NOTFOUND',
          '--webrtc-ip-handling-policy=disable_non_proxied_udp', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--dns-prefetch-disable', '--no-pings',
        ],
      });
    } catch (error) {
      console.error('[viewer] the browser did not start', error);
      throw new FileError(`The page could not be shown: ${this.name} did not start on this computer.`);
    }
    const close = () => { void browser.close().catch(() => undefined); };
    signal.addEventListener('abort', close, { once: true });
    const notes = new Notes();
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new FileError(`The page did not finish within ${Math.round(LOOK_MS / 1000)} seconds, so there is no picture. A script on it may be running without end.`)), LOOK_MS);
    });
    try {
      const work = this.show(browser, root, rel, request, notes);
      // Closing the browser at the deadline makes the abandoned work fail; nobody is waiting for it.
      work.catch(() => undefined);
      return await Promise.race([work, deadline]);
    } catch (error) {
      if (error instanceof FileError || error instanceof BoundaryError) throw error;
      if (signal.aborted) throw new FileError('The run was stopped.');
      throw new FileError(`The page could not be shown: ${oneLine(error instanceof Error ? error.message : error)}`);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', close);
      await browser.close().catch(() => undefined);
    }
  }

  private async show(browser: Browser, root: string, rel: string, request: LookRequest, notes: Notes): Promise<Look> {
    const screen = SCREENS[request.screen];
    const context = await browser.newContext({
      viewport: { width: screen.width, height: screen.height },
      isMobile: screen.mobile, hasTouch: screen.mobile,
      deviceScaleFactor: 1, acceptDownloads: false, serviceWorkers: 'block', permissions: [],
    });
    context.setDefaultTimeout(STEP_MS);
    // WebRTC does not go through request interception. The browser's switches keep it off the network; this takes it away as well.
    await context.addInitScript('delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;');
    await context.route('**/*', (route) => this.answer(route, root, notes));
    await context.routeWebSocket(/.*/, (socket) => {
      notes.add('blocked connections', `Not connected, because there is no network here: ${oneLine(socket.url(), 200)}`);
      void socket.close();
    });
    const page = await context.newPage();
    this.listen(context, page, notes);

    const address = `${ORIGIN}/${rel.split('/').map(encodeURIComponent).join('/')}`;
    await page.goto(address, { waitUntil: 'load', timeout: LOOK_MS });
    await pause(SETTLE_MS);
    for (const [index, step] of request.steps.entries()) {
      try {
        await perform(page, step);
      } catch (error) {
        notes.add('steps', `Step ${index + 1} (${describeStep(step)}) did not work, and the steps after it were skipped: ${whyNot(error)}`);
        break;
      }
      await pause(SETTLE_MS);
    }

    const facts = await page.evaluate<Facts>(MEASURE(screen.width));
    if (facts.width > screen.width) notes.add('layout', `The page is ${facts.width} pixels wide on a screen of ${screen.width}, so it scrolls sideways.${facts.wide.length ? ` Reaching past the edge: ${facts.wide.join(', ')}.` : ''}`);
    const cut = request.wholePage && facts.height > MAX_PICTURE_HEIGHT;
    if (cut) notes.add('layout', `The page is ${facts.height} pixels tall; the picture shows the first ${MAX_PICTURE_HEIGHT}. Use a scroll step to see further down.`);
    else if (!request.wholePage && facts.height > screen.height) notes.add('layout', `The page is ${facts.height} pixels tall; the picture shows one screen of ${screen.height}, starting at ${facts.top}.`);
    if (facts.modules) notes.add('disk', 'The page loads JavaScript modules. They work here, but browsers refuse them when the file is opened straight from disk without a web server.');

    const height = request.wholePage ? Math.min(MAX_PICTURE_HEIGHT, Math.max(screen.height, facts.height)) : screen.height;
    const image = await page.screenshot({
      type: 'jpeg', quality: 85, timeout: LOOK_MS,
      ...(request.wholePage ? { fullPage: true, clip: { x: 0, y: 0, width: screen.width, height } } : {}),
    });
    return { path: rel, title: oneLine(facts.title, 200), notes: notes.all(), text: facts.text.slice(0, MAX_TEXT_CHARS), image, width: screen.width, height };
  }

  /** Every request the page makes ends here: a file from the working folder, or nothing. */
  private async answer(route: Route, root: string, notes: Notes): Promise<void> {
    const request = route.request();
    const refuse = () => route.abort('blockedbyclient').catch(() => undefined);
    let url: URL;
    try { url = new URL(request.url()); } catch { return void await refuse(); }
    if (url.origin !== ORIGIN) {
      notes.add('blocked addresses', `Not loaded, because there is no internet here: ${oneLine(url.href, 200)}`);
      return void await refuse();
    }
    let name = url.pathname;
    try {
      name = decodeURIComponent(url.pathname).replace(/^\/+/, '');
      // Browsers ask for this by themselves.
      if (name === 'favicon.ico' && !fs.existsSync(path.join(root, name))) return void await route.fulfill({ status: 204 });
      if (request.method() !== 'GET') throw new FileError('there is no server to send it to');
      const file = resolveInside(root, name);
      if (!file.exists || file.isDirectory) throw new FileError('there is no such file');
      if (fs.statSync(file.abs).size > MAX_RESOURCE_BYTES) throw new FileError('it is too large');
      if (['fetch', 'xhr'].includes(request.resourceType())) notes.add('disk', `The page fetches ${file.rel}. That works here, but browsers refuse it when the file is opened straight from disk without a web server.`);
      const type = TYPES[path.extname(file.rel).slice(1).toLowerCase()] ?? 'application/octet-stream';
      await route.fulfill({ status: 200, contentType: /^text\/|json|javascript|svg/.test(type) ? `${type}; charset=utf-8` : type, body: fs.readFileSync(file.abs) });
    } catch (error) {
      if (error instanceof FileError || error instanceof BoundaryError) notes.add('missing files', `Not loaded: ${oneLine(name, 200)} (${oneLine(error.message)})`);
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' }).catch(() => undefined);
    }
  }

  private listen(context: BrowserContext, page: Page, notes: Notes): void {
    page.on('pageerror', (error) => notes.add('script errors', `Script error: ${oneLine(error.stack?.split('\n').slice(0, 2).join(' ').replaceAll(`${ORIGIN}/`, '') || error.message)}`));
    page.on('console', (message) => {
      // Files that did not load are already listed.
      if (message.type() === 'error' && !/^Failed to load resource/.test(message.text())) notes.add('console errors', `Console error: ${oneLine(message.text().replaceAll(`${ORIGIN}/`, ''))}`);
    });
    page.on('dialog', (dialog) => {
      notes.add('dialogs', `The page showed a message box (${dialog.type()}), which was accepted: "${oneLine(dialog.message(), 200)}"`);
      dialog.accept().catch(() => undefined);
    });
    context.on('page', (other) => {
      if (other === page) return;
      notes.add('new windows', 'The page opened another window, which was closed.');
      other.close().catch(() => undefined);
    });
  }
}

async function perform(page: Page, step: Step): Promise<void> {
  if (step.action === 'press') return page.keyboard.press(step.key ?? '');
  if (step.action === 'type') return page.locator(step.selector ?? '').first().fill(step.text ?? '');
  const target = step.selector ? page.locator(step.selector) : await byText(page, step.text ?? '');
  // Prefer one that can be seen: tabs and dialogs keep hidden copies around.
  const visible = target.filter({ visible: true });
  const chosen = (await visible.count()) ? visible.first() : target.first();
  if (step.action === 'scroll') return chosen.evaluate("(element) => element.scrollIntoView({ block: 'start', behavior: 'instant' })", null);
  return chosen.click();
}

/** Exactly this text if something has it, otherwise anything containing it. */
async function byText(page: Page, text: string) {
  const exact = page.getByText(text, { exact: true });
  return (await exact.filter({ visible: true }).count()) ? exact : page.getByText(text);
}

function describeStep(step: Step): string {
  return [step.action, step.selector, step.text ? `"${oneLine(step.text, 60)}"` : '', step.key].filter(Boolean).join(' ');
}

/** The useful line of a browser-automation error. */
function whyNot(error: unknown): string {
  const text = error instanceof Error ? error.message.replace(/\u001b\[[0-9;]*m/g, '') : String(error);
  const covered = /<[^\n]*> (?:from <[^\n]*> subtree )?intercepts pointer events/.exec(text);
  if (covered) return `it is covered by another element: ${oneLine(covered[0], 200)}`;
  if (/element is not visible/.test(text)) return 'it is on the page but not visible.';
  if (/element is not enabled/.test(text)) return 'it is disabled.';
  if (/Timeout/.test(text)) return 'nothing on the page matched it.';
  return oneLine(text.split('\n')[0], 200);
}

interface Facts {
  title: string;
  width: number;
  height: number;
  top: number;
  wide: string[];
  modules: boolean;
  text: string;
}

/** Runs inside the page. Kept as text because build tools may rewrite a function in ways that only work here. */
const MEASURE = (screenWidth: number) => `(() => {
  const root = document.documentElement;
  const scrolls = (element) => {
    for (let at = element.parentElement; at && at !== document.body; at = at.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(at).overflowX)) return true;
    return false;
  };
  const name = (element) => element.tagName.toLowerCase() + (element.id ? '#' + element.id : [...element.classList].slice(0, 2).map((entry) => '.' + entry).join(''));
  const wide = root.scrollWidth <= ${screenWidth} || !document.body ? [] : [...document.body.querySelectorAll('*')]
    .filter((element) => { const box = element.getBoundingClientRect(); return box.width > 0 && box.right + scrollX > ${screenWidth} + 1 && !scrolls(element); })
    .map(name);
  return {
    title: String(document.title),
    width: root.scrollWidth,
    height: Math.max(root.scrollHeight, document.body ? document.body.scrollHeight : 0),
    top: Math.round(scrollY),
    wide: [...new Set(wide)].slice(0, 4),
    modules: !!document.querySelector('script[type="module"][src]'),
    text: document.body ? document.body.innerText || '' : '',
  };
})()`;
