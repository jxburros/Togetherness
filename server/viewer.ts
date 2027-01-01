import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { Browser, BrowserContext, Page, Route } from 'playwright-core';
import type { Bundle, CodeFile, Problem } from './code-worker.js';
import type { PyPackage } from './libraries.js';
import { describeSound, samplesOf } from './sound.js';
import { HEAR, MAKE_FILM, type Film } from './watching.js';
import { CHECK_PYTHON, RUN_JAVASCRIPT, RUN_PYTHON } from './viewer-programs.js';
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
 *
 * Programs run in the same kind of browser: JavaScript as it is, and Python in
 * Pyodide, which is Python built for browsers. They get a copy of the working
 * folder, so nothing they do changes it.
 *
 * PDFs are opened in the same kind of browser, with pdf.js, because reading an
 * untrusted PDF is no safer than running an untrusted page.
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

/** A page of the working folder, and what to do on it first. */
export interface Visit {
  path: string;
  screen: Screen;
  steps: Step[];
}

/** In CSS pixels from the top left corner of the page. */
export interface Region { x: number; y: number; width: number; height: number }

export interface LookRequest extends Visit {
  wholePage: boolean;
  /** Show only this element. */
  element?: string;
  /** Show only this part of the page. */
  region?: Region;
  /** Show the page as it prints, from this sheet on. */
  printFrom?: number;
}

/** A step taken while watching. */
export interface TimedStep extends Step {
  /** Seconds after the watching began. */
  at: number;
  /** For a key: how long it is held down, in seconds. */
  hold?: number;
}

export interface WatchRequest extends Visit {
  seconds: number;
  during: TimedStep[];
  /** Watch only this element's place on the screen, or this part of the screen. */
  element?: string;
  region?: Region;
}
export const MAX_WATCH_SECONDS = 10;

/** What happened on a page over some seconds. */
export interface Watched extends Look {
  seconds: number;
  /** How many moments the picture shows. */
  frames: number;
  /** When the screen changed and when it did not. */
  movement: string;
  /** When there was sound and what kind. Null when it could not be recorded. */
  sound: string[] | null;
  /** The sound itself, if there was any. */
  wav: Buffer | null;
  /** WebM, with the sound. For the user, and for models that take video. */
  clip: Buffer | null;
}

export interface InspectRequest extends Visit {
  /** Describe the elements that match, instead of giving the page's text. */
  selector?: string;
  /** CSS properties to read from those elements. */
  styles: string[];
  /** Where in the page's text to begin. */
  textFrom: number;
}

export interface ElementFacts {
  tag: string;
  text: string;
  attributes: Record<string, string>;
  /** What a field holds now. */
  value?: string;
  visible: boolean;
  box: Region;
  styles?: Record<string, string>;
}

export interface Inspection {
  path: string;
  title: string;
  notes: string[];
  console: string[];
  /** Null when elements were asked for. */
  text: { from: number; length: number; content: string } | null;
  elements: { matched: number; shown: ElementFacts[] } | null;
}

/** Some pages of a PDF. */
export interface PdfView {
  pages: number;
  /** The first and last page in the picture and the text. */
  from: number;
  to: number;
  text: string;
  /** JPEG. */
  image: Buffer;
  width: number;
  height: number;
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

/** What came of a program. */
export interface Ran {
  /** Everything it printed, in order. */
  output: string;
  /** Why it did not finish, or null. */
  error: string | null;
  notes: string[];
  /** Files it made or changed in its copy of the folder. Python only. */
  written: string[];
  /** The ones that were asked for, in full. */
  kept: Array<{ path: string; data: Buffer }>;
  ms: number;
}

interface PythonProgram { entry: string | null; code: string; args: string[]; files: string[]; keep: string[] }
/** What a program's page gives back. Files are Base64. */
interface Outcome { error: string | null; written?: string[]; kept?: Record<string, string>; notes?: string[] }

/** Of the files a program may have kept, together. */
export const MAX_KEPT_BYTES = 10 * 1024 * 1024;
export const MAX_KEPT_FILES = 10;

/** All looks together, from starting the browser to the picture. */
const LOOK_MS = Number(process.env.TOGETHERNESS_LOOK_MS ?? 30_000);
/** A program, from starting the browser to its end. */
const RUN_MS = Number(process.env.TOGETHERNESS_RUN_CODE_MS ?? 60_000);
/** Of what a program prints, from its beginning and from its end. */
const OUTPUT_CHARS = { first: 8000, last: 4000 };
/** What a program may use. Without this, it could take all of the computer's memory. */
const RUN_MEMORY_MB = 1024;
/** Watching, from starting the browser to the finished clip. */
const WATCH_MS = Number(process.env.TOGETHERNESS_WATCH_MS ?? 60_000);
/** Between two frames while watching, at least. */
const FRAME_MS = 80;
const STRIP_FRAMES = 12;
const CLOSE_MS = 3000;
/** A program that has not let the browser answer for this long is taken for dead. Only a single step of its own that takes longer, such as sorting many millions of numbers, could be wronged. */
const SILENT_MS = Number(process.env.TOGETHERNESS_SILENT_MS ?? 8000);
const STEP_MS = 3000;
/** Lets scripts and transitions finish after loading and after each step. */
const SETTLE_MS = 350;
/** A taller picture is scaled down by providers until its text cannot be read. */
const MAX_PICTURE_HEIGHT = 2400;
const MAX_RESOURCE_BYTES = 10 * 1024 * 1024;
const MAX_TEXT_CHARS = 3000;
/** Of a page's text, for one inspection. */
const MAX_INSPECT_CHARS = 12_000;
const MAX_ELEMENTS = 20;
const MAX_ELEMENT_CHARS = 500;
const MAX_CONSOLE_LINES = 60;
/** Pages of a PDF or a printout in one picture, two by two. More would be too small to read. */
export const SHEETS_AT_ONCE = 4;
const MAX_PDF_TEXT_CHARS = 20_000;
const MAX_NOTES_PER_KIND = 6;
const AT_ONCE = 2;

const TYPES: Record<string, string> = {
  html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', map: 'application/json',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon',
  woff: 'font/woff', woff2: 'font/woff2', ttf: 'font/ttf', otf: 'font/otf', txt: 'text/plain', md: 'text/plain', csv: 'text/csv', xml: 'text/xml',
  mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', mp4: 'video/mp4', webm: 'video/webm', wasm: 'application/wasm', webmanifest: 'application/manifest+json',
};

/** With the character set, for text. */
export function fileType(name: string): string {
  const type = TYPES[path.extname(name).slice(1).toLowerCase()] ?? 'application/octet-stream';
  return /^text\/|json|javascript|svg/.test(type) ? `${type}; charset=utf-8` : type;
}

/** The working folder, with what is kept from the agent it is opened for, if anything is. */
export type Folder = string | { root: string; hides: (path: string) => boolean };
const rootOf = (folder: Folder) => (typeof folder === 'string' ? folder : folder.root);
function openIn(folder: Folder, input: string) {
  const file = resolveInside(rootOf(folder), input);
  if (typeof folder !== 'string' && folder.hides(file.rel)) throw new FileError(`${file.rel} is blocked for you`);
  return file;
}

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
      for (const dir of (env.PATH ?? '').split(':')) if (path.posix.isAbsolute(dir) && path.isAbsolute(dir)) candidates.push(path.join(dir, name));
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

  /** Kinds that mean nothing here. */
  constructor(private ignored: string[] = []) {}

  add(kind: string, line: string): void {
    if (this.ignored.includes(kind)) return;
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

/** What the page wrote to its console, in order. */
class ConsoleLines {
  private lines: string[] = [];
  private left = 0;

  add(type: string, text: string): void {
    if (this.lines.length < MAX_CONSOLE_LINES) this.lines.push(`${type}: ${text.slice(0, 1000)}`);
    else this.left += 1;
  }

  all(): string[] {
    return this.left ? [...this.lines, `(${this.left} more lines were left out)`] : this.lines;
  }
}

/** What a program printed. Of a long output, the beginning and the end are kept. */
class Output {
  private first = '';
  private last = '';
  private dropped = 0;

  add(line: string): void {
    let text = `${line}\n`;
    const room = OUTPUT_CHARS.first - this.first.length;
    if (room > 0) { this.first += text.slice(0, room); text = text.slice(room); }
    this.last += text;
    // Not at every line: cutting a string is not free.
    if (this.last.length > OUTPUT_CHARS.last * 4) this.cut();
  }

  private cut(): void {
    const over = this.last.length - OUTPUT_CHARS.last;
    if (over > 0) { this.dropped += over; this.last = this.last.slice(over); }
  }

  all(): string {
    this.cut();
    return this.dropped ? `${this.first}\n(${this.dropped} characters left out)\n${this.last}` : this.first + this.last;
  }
}

/** The time was up. */
class LateError extends FileError {}
/** The page went away by itself. */
class CrashError extends FileError {}

function pageFile(root: Folder, input: string): string {
  const page = openIn(root, input);
  if (!page.exists) throw new FileError(`No file at ${page.rel}.`);
  if (page.isDirectory || !/\.(html?|svg)$/i.test(page.rel)) throw new FileError(`${page.rel} is not a web page. Name an .html file.`);
  return page.rel;
}

const clipText = (text: string) => (text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}\n(This is the first ${MAX_TEXT_CHARS} of ${text.length} characters. inspect_dom gives the rest.)` : text);
const sheets = (from: number, to: number) => (from === to ? `sheet ${from}` : `sheets ${from} to ${to}`);

export class PageViewer {
  private busy = 0;
  private queue: Array<() => void> = [];

  constructor(readonly program: string) {}

  get name(): string {
    return browserName(this.program);
  }

  /** Throws a BoundaryError or FileError, with a message for the agent, when there is nothing to show. */
  async look(root: Folder, request: LookRequest, signal: AbortSignal): Promise<Look> {
    const rel = pageFile(root, request.path);
    return this.withBrowser(signal, (browser) => this.show(browser, root, rel, request));
  }

  /** What moves on a page over some seconds, and what it sounds like. */
  async watch(root: Folder, request: WatchRequest, signal: AbortSignal): Promise<Watched> {
    const rel = pageFile(root, request.path);
    // The recorder has to run before anyone has clicked. What a visitor's browser would hold back is in the notes.
    return this.withBrowser(signal, (browser) => this.film(browser, root, rel, request), WATCH_MS, ['--autoplay-policy=no-user-gesture-required']);
  }

  /** What a picture cannot tell: the page's text, its console and facts about its elements. */
  async inspect(root: Folder, request: InspectRequest, signal: AbortSignal): Promise<Inspection> {
    const rel = pageFile(root, request.path);
    return this.withBrowser(signal, (browser) => this.describe(browser, root, rel, request));
  }

  /** A picture and the text of up to SHEETS_AT_ONCE pages. */
  async pdf(data: Buffer, from: number, signal: AbortSignal): Promise<PdfView> {
    return this.withBrowser(signal, (browser) => readPdf(browser, data, from));
  }

  /** Runs a program that has been put together by code-worker.ts. */
  async runJavaScript(root: Folder, bundle: Bundle, args: string[], keep: string[], signal: AbortSignal): Promise<Ran> {
    return this.runProgram(root, signal, RUN_JAVASCRIPT, (name) => (name === 'job' ? { type: 'application/json', body: JSON.stringify({ ...bundle, args, keep, limit: MAX_KEPT_BYTES }) } : null));
  }

  /** Runs a Python program with the packages that have been fetched. `dir` holds Python itself and those packages. */
  async runPython(root: Folder, python: { dir: string; packages: PyPackage[] }, program: PythonProgram, signal: AbortSignal): Promise<Ran> {
    return this.runProgram(root, signal, RUN_PYTHON, pythonFiles(python.dir, { ...program, limit: MAX_KEPT_BYTES, lock: lockOf(python.dir, python.packages) }));
  }

  /** Mistakes in how Python files are written. They are read, not run. */
  async checkPython(dir: string, files: CodeFile[], signal: AbortSignal): Promise<Problem[]> {
    return this.withBrowser(signal, async (browser) => {
      const page = await this.programPage(browser, null, new Notes(), pythonFiles(dir, { files, lock: lockOf(dir, []) }));
      return page.evaluate<Problem[]>(CHECK_PYTHON);
    }, RUN_MS);
  }

  private async runProgram(root: Folder, signal: AbortSignal, runner: string, own: OwnFiles): Promise<Ran> {
    const notes = new Notes(['disk', 'missing files']);
    const output = new Output();
    let started = Date.now();
    const done = (error: string | null, outcome: Partial<Outcome> = {}): Ran => ({
      output: output.all(), error, notes: [...notes.all(), ...(outcome.notes ?? []).map((line) => oneLine(line))], written: outcome.written ?? [], ms: Date.now() - started,
      kept: Object.entries(outcome.kept ?? {}).map(([name, data]) => ({ path: name, data: Buffer.from(data, 'base64') })),
    });
    try {
      return await this.withBrowser(signal, async (browser) => {
        started = Date.now();
        const page = await this.programPage(browser, root, notes, own);
        page.on('console', (message) => {
          // The browser's own remarks; blocked addresses are in the notes.
          if (!/^Failed to load resource/.test(message.text())) output.add(message.text());
        });
        // Told directly: the call into the page may not notice that the page is gone.
        const crashed = new Promise<never>((_resolve, reject) => { page.on('crash', () => reject(new CrashError('It ended abruptly.'))); });
        const watch = new AbortController();
        const result = await Promise.race([page.evaluate<Outcome>(runner), crashed, gone(page, watch.signal)]).finally(() => watch.abort());
        // What was printed last may still be on its way.
        await pause(50);
        return done(result.error, result);
      }, RUN_MS, [`--js-flags=--max-old-space-size=${RUN_MEMORY_MB} --wasm-max-mem-pages=${RUN_MEMORY_MB * 16}`]);
    } catch (error) {
      if (error instanceof LateError) return done(`Stopped after ${Math.round(RUN_MS / 1000)} seconds: it was still running.`);
      if (!signal.aborted && (error instanceof CrashError || (error instanceof FileError && /Target crashed/.test(error.message)))) return done(`${error instanceof CrashError ? error.message : 'It ended abruptly.'} The usual reason is running out of memory: about ${RUN_MEMORY_MB / 1024} GB is available.`);
      throw error;
    }
  }

  /** An empty page that can load the files the app gives it under /.app/, the working folder's if there is one, and nothing else. */
  private async programPage(browser: Browser, root: Folder | null, notes: Notes, own: OwnFiles): Promise<Page> {
    const context = await this.newContext(browser, SCREENS.desktop, root, notes);
    await context.route(`${ORIGIN}/.app/**`, async (route) => {
      const name = decodeURIComponent(new URL(route.request().url()).pathname).slice('/.app/'.length);
      const file = name === 'page' ? { type: 'text/html', body: '<!doctype html><title>Program</title><body></body>' } : own(name);
      await (file ? route.fulfill({ status: 200, contentType: file.type, body: file.body }) : route.fulfill({ status: 404, body: '' })).catch(() => undefined);
    });
    const page = await context.newPage();
    page.on('dialog', (dialog) => { dialog.dismiss().catch(() => undefined); });
    context.on('page', (other) => { if (other !== page) other.close().catch(() => undefined); });
    // Opening it is not a step: a computer that is busy or has just started can take longer than one may.
    await page.goto(`${ORIGIN}/.app/page`, { timeout: LOOK_MS });
    return page;
  }

  private async withBrowser<T>(signal: AbortSignal, work: (browser: Browser) => Promise<T>, most = LOOK_MS, more: string[] = []): Promise<T> {
    if (this.busy >= AT_ONCE) await new Promise<void>((resolve) => { this.queue.push(resolve); });
    else this.busy += 1;
    try {
      if (signal.aborted) throw new FileError('The run was stopped.');
      return await this.launch(signal, work, most, more);
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.busy -= 1;
    }
  }

  private async launch<T>(signal: AbortSignal, use: (browser: Browser) => Promise<T>, most: number, more: string[]): Promise<T> {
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
          '--webrtc-ip-handling-policy=disable_non_proxied_udp', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--dns-prefetch-disable', '--no-pings', ...more,
        ],
      });
    } catch (error) {
      console.error('[viewer] the browser did not start', error);
      throw new FileError(`The page could not be shown: ${this.name} did not start on this computer.`);
    }
    const close = () => { void browser.close().catch(() => undefined); };
    signal.addEventListener('abort', close, { once: true });
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new LateError(`The page did not finish within ${Math.round(most / 1000)} seconds, so there is nothing to show. A script on it may be running without end.`)), most);
    });
    try {
      const work = use(browser);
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
      // After a crash the browser can take long to go. It is made to, but nobody has to wait for that.
      await Promise.race([browser.close().catch(() => undefined), pause(CLOSE_MS)]);
    }
  }

  /** A window onto the working folder, or onto nothing if that is null, and never onto a network. */
  private async newContext(browser: Browser, screen: { width: number; height: number; mobile: boolean }, root: Folder | null, notes: Notes): Promise<BrowserContext> {
    const context = await browser.newContext({
      viewport: { width: screen.width, height: screen.height },
      isMobile: screen.mobile, hasTouch: screen.mobile,
      deviceScaleFactor: 1, acceptDownloads: false, serviceWorkers: 'block', permissions: [],
    });
    context.setDefaultTimeout(STEP_MS);
    // WebRTC does not go through request interception. The browser's switches keep it off the network; this takes it away as well.
    await context.addInitScript('delete window.RTCPeerConnection; delete window.webkitRTCPeerConnection;');
    await context.route('**/*', (route) => (root === null ? route.abort('blockedbyclient').catch(() => undefined) : this.answer(route, root, notes)));
    await context.routeWebSocket(/.*/, (socket) => {
      notes.add('blocked connections', `Not connected, because there is no network here: ${oneLine(socket.url(), 200)}`);
      void socket.close();
    });
    return context;
  }

  /** Opens the page and carries out the steps. */
  private async open(browser: Browser, root: Folder, rel: string, request: Visit, notes: Notes, heard?: ConsoleLines, first?: string): Promise<Page> {
    const context = await this.newContext(browser, SCREENS[request.screen], root, notes);
    if (first) await context.addInitScript(first);
    const page = await context.newPage();
    this.listen(context, page, notes, heard);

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
    return page;
  }

  private async show(browser: Browser, root: Folder, rel: string, request: LookRequest): Promise<Look> {
    const notes = new Notes();
    const screen = SCREENS[request.screen];
    const page = await this.open(browser, root, rel, request, notes);
    const facts = await page.evaluate<Facts>(MEASURE(screen.width));
    const about = { path: rel, title: oneLine(facts.title, 200), text: clipText(facts.text) };
    if (request.printFrom !== undefined) {
      const printed = await printout(browser, page, request.printFrom);
      notes.add('print', `Printed, this page takes ${printed.pages} ${printed.pages === 1 ? 'sheet' : 'sheets'} of ${printed.paper}. The picture shows ${sheets(printed.from, printed.to)}, left to right and then down. Background colours are left out, as browsers do unless told otherwise.${printed.to < printed.pages ? ' Set print_from to see later sheets.' : ''}`);
      return { ...about, notes: notes.all(), image: printed.image, width: printed.width, height: printed.height };
    }
    if (facts.width > screen.width) notes.add('layout', `The page is ${facts.width} pixels wide on a screen of ${screen.width}, so it scrolls sideways.${facts.wide.length ? ` Reaching past the edge: ${facts.wide.join(', ')}.` : ''}`);
    if (facts.modules) notes.add('disk', 'The page loads JavaScript modules. They work here, but browsers refuse them when the file is opened straight from disk without a web server.');

    let shot: { fullPage?: boolean; clip?: Region } = {};
    if (request.element !== undefined || request.region) {
      shot = request.region ? { fullPage: true, clip: regionClip(request.region, facts) } : await elementShot(page, request.element!, screen);
      const wanted = shot.clip!;
      const clip = { ...wanted, width: Math.min(wanted.width, MAX_PICTURE_HEIGHT), height: Math.min(wanted.height, MAX_PICTURE_HEIGHT) };
      shot.clip = clip;
      const what = request.region ? 'the region asked for' : request.element!;
      notes.add('layout', clip.width < wanted.width || clip.height < wanted.height
        ? `The picture shows the first ${clip.width}x${clip.height} pixels of ${what}, which is ${wanted.width}x${wanted.height}. Use region to see the rest.`
        : `The picture shows only ${what}, ${clip.width}x${clip.height} pixels.`);
    } else if (request.wholePage) {
      const height = Math.min(MAX_PICTURE_HEIGHT, Math.max(screen.height, facts.height));
      // Too tall for one picture: begin where the steps scrolled to, so that a scroll step shows what is further down.
      const y = Math.max(0, Math.min(facts.top, facts.height - height));
      shot = { fullPage: true, clip: { x: 0, y, width: screen.width, height } };
      if (facts.height > height) notes.add('layout', `The page is ${facts.height} pixels tall; the picture shows ${height} of them, starting at ${y}. Use a scroll step or region to see ${y + height < facts.height ? 'further down' : 'the rest'}.`);
    } else if (facts.height > screen.height) {
      notes.add('layout', `The page is ${facts.height} pixels tall; the picture shows one screen of ${screen.height}, starting at ${facts.top}.`);
    }
    const image = await page.screenshot({ type: 'jpeg', quality: 85, timeout: LOOK_MS, ...shot });
    return { ...about, notes: notes.all(), image, width: shot.clip?.width ?? screen.width, height: shot.clip?.height ?? screen.height };
  }

  private async film(browser: Browser, root: Folder, rel: string, request: WatchRequest): Promise<Watched> {
    const notes = new Notes();
    const screen = SCREENS[request.screen];
    const page = await this.open(browser, root, rel, request, notes, undefined, HEAR);
    const facts = await page.evaluate<Facts>(MEASURE(screen.width));
    let clip: Region = { x: 0, y: 0, width: screen.width, height: screen.height };
    if (request.element !== undefined || request.region) {
      let wanted = request.region;
      if (!wanted) {
        const shot = await elementShot(page, request.element!, screen);
        const scrolled = shot.fullPage ? await page.evaluate<{ x: number; y: number }>('({ x: Math.round(scrollX), y: Math.round(scrollY) })') : { x: 0, y: 0 };
        wanted = { ...shot.clip, x: shot.clip.x - scrolled.x, y: shot.clip.y - scrolled.y };
      }
      const [x, y] = [Math.max(0, Math.round(wanted.x)), Math.max(0, Math.round(wanted.y))];
      clip = { x, y, width: Math.min(screen.width - x, Math.round(wanted.width)), height: Math.min(screen.height - y, Math.round(wanted.height)) };
      if (clip.width < 1 || clip.height < 1) throw new FileError(`That part is not on the screen, which is ${screen.width}x${screen.height} pixels. Scroll to it with a step first.`);
      notes.add('layout', `Shows only the ${clip.width}x${clip.height} pixels at ${x}, ${y} on the screen.`);
    }

    // A page can take away what the recorder needs; the pictures are still worth having.
    const hears = await page.evaluate<boolean>('window.__togethernessHearing ? __togethernessHearing.begin().then(() => true, () => false) : false').catch(() => false);
    const began = Date.now();
    const since = () => (Date.now() - began) / 1000;
    const acting = (async () => {
      for (const [index, step] of request.during.entries()) {
        await pause(Math.max(0, step.at * 1000 - (Date.now() - began)));
        if (since() >= request.seconds) { notes.add('steps', `Step ${index + 1} while watching (${describeStep(step)}) was not reached in time.`); break; }
        try {
          if (step.action === 'press') await page.keyboard.press(step.key ?? '', { delay: Math.min((step.hold ?? 0.08) * 1000, Math.max(80, (request.seconds - since()) * 1000)) });
          else await perform(page, step);
        } catch (error) {
          notes.add('steps', `Step ${index + 1} while watching (${describeStep(step)}) did not work, and the steps after it were skipped: ${whyNot(error)}`);
          break;
        }
      }
    })();
    const frames: Array<{ at: number; data: Buffer }> = [];
    do {
      const at = since();
      frames.push({ at, data: await page.screenshot({ type: 'jpeg', quality: 80, timeout: LOOK_MS, clip }) });
      await pause(Math.max(0, FRAME_MS - (since() - at) * 1000));
    } while (since() < request.seconds);
    const heard = hears ? await page.evaluate<{ sound: string; early: boolean }>('__togethernessHearing.end()').catch(() => null) : null;
    await acting;
    const after = await page.evaluate<Facts>(MEASURE(screen.width));
    // So that a busy page does not disturb what is put together next.
    await page.context().close();

    const strip = pick(frames.map((frame) => frame.at), request.seconds);
    const columns = Math.min(strip.length, clip.width > clip.height ? 4 : 6);
    const fit = (width: number, height: number) => { const scale = Math.min(2, width / clip.width, height / clip.height); return { width: Math.max(1, Math.round(clip.width * scale)), height: Math.max(1, Math.round(clip.height * scale)) }; };
    const film = await makeFilm(browser, frames.map((frame) => frame.data), heard && Buffer.from(heard.sound, 'base64'), {
      times: frames.map((frame) => frame.at), strip, columns, cell: fit(Math.floor(1560 / columns) - 6, 560), clip: fit(Math.min(640, clip.width), Math.min(844, clip.height)), seconds: request.seconds, sound: heard !== null,
    });
    const wav = film.wav === null ? null : Buffer.from(film.wav, 'base64');
    const { samples, rate } = wav ? samplesOf(wav) : { samples: new Float32Array(), rate: 1 };
    const sound = wav && describeSound(samples, rate);
    if (sound?.length && heard!.early) notes.add('sound', 'Some of the sound was started before anyone had clicked or pressed a key. Browsers usually keep a page silent until then, so a visitor might not hear it.');
    return {
      path: rel, title: oneLine(after.title || facts.title, 200), text: clipText(after.text), notes: notes.all(), seconds: request.seconds,
      image: Buffer.from(film.strip, 'base64'), width: film.width, height: film.height, frames: strip.length,
      movement: movementOf(frames), sound, wav: sound?.length ? wav : null, clip: film.clip === null ? null : Buffer.from(film.clip, 'base64'),
    };
  }

  private async describe(browser: Browser, root: Folder, rel: string, request: InspectRequest): Promise<Inspection> {
    const notes = new Notes();
    const heard = new ConsoleLines();
    const page = await this.open(browser, root, rel, request, notes, heard);
    const facts = await page.evaluate<Facts>(MEASURE(SCREENS[request.screen].width));
    const seen = { path: rel, title: oneLine(facts.title, 200), notes: notes.all(), console: heard.all() };
    if (request.selector === undefined) {
      const content = facts.text.slice(request.textFrom, request.textFrom + MAX_INSPECT_CHARS);
      return { ...seen, text: { from: request.textFrom, length: facts.text.length, content }, elements: null };
    }
    try {
      const all = page.locator(request.selector);
      // No named functions inside: build tools rewrite those into calls to a helper the page does not have.
      const shown = await all.evaluateAll((elements: any[], { styles, most, chars }) => elements.slice(0, most).map((element) => {
        const box = element.getBoundingClientRect();
        const look = (globalThis as any).getComputedStyle(element);
        return {
          tag: element.tagName.toLowerCase() as string,
          text: String(element.innerText ?? element.textContent ?? '').trim().slice(0, chars),
          attributes: Object.fromEntries([...element.attributes].slice(0, 20).map((entry: any) => [entry.name, String(entry.value).slice(0, 200)])),
          visible: box.width > 0 && box.height > 0 && look.visibility !== 'hidden' && look.display !== 'none',
          box: { x: Math.round(box.x + (globalThis as any).scrollX), y: Math.round(box.y + (globalThis as any).scrollY), width: Math.round(box.width), height: Math.round(box.height) },
          ...('value' in element && typeof element.value === 'string' ? { value: element.value.slice(0, chars) } : {}),
          ...(styles.length ? { styles: Object.fromEntries(styles.map((name) => [name, look.getPropertyValue(name)])) } : {}),
        };
      }), { styles: request.styles, most: MAX_ELEMENTS, chars: MAX_ELEMENT_CHARS });
      return { ...seen, text: null, elements: { matched: await all.count(), shown } };
    } catch (error) {
      throw new FileError(`The selector could not be used: ${whyNot(error)}`);
    }
  }

  /** Every request the page makes ends here: a file from the working folder, or nothing. */
  private async answer(route: Route, root: Folder, notes: Notes): Promise<void> {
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
      if (name === 'favicon.ico' && !fs.existsSync(path.join(rootOf(root), name))) return void await route.fulfill({ status: 204 });
      if (request.method() !== 'GET') throw new FileError('there is no server to send it to');
      const file = openIn(root, name);
      if (!file.exists || file.isDirectory) throw new FileError('there is no such file');
      if (fs.statSync(file.abs).size > MAX_RESOURCE_BYTES) throw new FileError('it is too large');
      if (['fetch', 'xhr'].includes(request.resourceType())) notes.add('disk', `The page fetches ${file.rel}. That works here, but browsers refuse it when the file is opened straight from disk without a web server.`);
      await route.fulfill({ status: 200, contentType: fileType(file.rel), body: fs.readFileSync(file.abs) });
    } catch (error) {
      if (error instanceof FileError || error instanceof BoundaryError) notes.add('missing files', `Not loaded: ${oneLine(name, 200)} (${oneLine(error.message)})`);
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not found' }).catch(() => undefined);
    }
  }

  private listen(context: BrowserContext, page: Page, notes: Notes, heard?: ConsoleLines): void {
    page.on('pageerror', (error) => notes.add('script errors', `Script error: ${oneLine(error.stack?.split('\n').slice(0, 2).join(' ').replaceAll(`${ORIGIN}/`, '') || error.message)}`));
    page.on('console', (message) => {
      heard?.add(message.type(), message.text().replaceAll(`${ORIGIN}/`, ''));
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

/** The frames nearest to moments spread evenly over the time. */
function pick(times: number[], seconds: number): number[] {
  const count = Math.min(STRIP_FRAMES, times.length);
  const wanted = Array.from({ length: count }, (_, i) => (count > 1 ? (i * seconds) / (count - 1) : 0));
  return [...new Set(wanted.map((moment) => times.reduce((best, at, i) => (Math.abs(at - moment) < Math.abs(times[best]! - moment) ? i : best), 0)))];
}

/** Two pictures of the same thing are the same to the byte. */
function movementOf(frames: Array<{ at: number; data: Buffer }>): string {
  const changes = frames.flatMap((frame, i) => (i && !frame.data.equals(frames[i - 1]!.data) ? [i] : []));
  if (!changes.length) return 'Nothing on the screen changed.';
  const spans: Array<[number, number]> = [];
  for (const i of changes) {
    const last = spans.at(-1);
    if (last && frames[i]!.at - last[1] < 0.3) last[1] = frames[i]!.at; else spans.push([frames[i - 1]!.at, frames[i]!.at]);
  }
  const shown = spans.slice(0, 10).map(([from, to]) => `${from.toFixed(1)} to ${to.toFixed(1)} s`).join(', ');
  return `The screen was changing from ${shown}${spans.length > 10 ? ' and later' : ''}. Otherwise it stood still.`;
}

/** Puts frames and sound together in a tab that has only those. */
async function makeFilm(browser: Browser, frames: Buffer[], sound: Buffer | null, job: Parameters<typeof MAKE_FILM>[0]): Promise<Film> {
  const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', permissions: [] });
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
      if (url.pathname === '/') return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' });
      if (url.pathname === '/sound' && sound) return route.fulfill({ status: 200, contentType: 'audio/webm', body: sound });
      const frame = frames[Number(/^\/frame\/(\d+)$/.exec(url.pathname)?.[1] ?? NaN)];
      return frame ? route.fulfill({ status: 200, contentType: 'image/jpeg', body: frame }) : route.fulfill({ status: 404, body: '' });
    });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/`);
    return await page.evaluate<Film>(MAKE_FILM(job));
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** The app's own files for a program's page, by the name they have under /.app/. */
type OwnFiles = (name: string) => { type: string; body: string | Buffer } | null;

function pythonFiles(dir: string, job: object): OwnFiles {
  return (name) => {
    if (name === 'job') return { type: 'application/json', body: JSON.stringify(job) };
    const file = /^python\/([\w.+-]+)$/.exec(name)?.[1];
    if (!file || !fs.existsSync(path.join(dir, file))) return null;
    return { type: TYPES[path.extname(file).slice(1)] ?? 'application/octet-stream', body: fs.readFileSync(path.join(dir, file)) };
  };
}

/** The list Pyodide loads packages by, with only those that are here. */
function lockOf(dir: string, packages: PyPackage[]): object {
  const { info } = JSON.parse(fs.readFileSync(path.join(dir, 'pyodide-lock.json'), 'utf8')) as { info: object };
  return {
    info,
    packages: Object.fromEntries(packages.map(({ name, version, file, sha256, imports, depends }) => [name, { name, version, file_name: file, sha256, imports, depends, install_dir: 'site', package_type: 'package', unvendored_tests: false }])),
  };
}

/**
 * Fails once the page is dead. Chrome does not always say so in time: after a
 * program runs out of memory, the system can take its time over the remains,
 * which from outside look like a program that is busy. But a running program is
 * interrupted for this question, whatever it is doing, and a dead one is not.
 */
async function gone(page: Page, signal: AbortSignal): Promise<never> {
  const never = new Promise<never>(() => undefined);
  try {
    const session = await page.context().newCDPSession(page);
    await session.send('Performance.enable');
    while (!signal.aborted) {
      const answered = await Promise.race([session.send('Performance.getMetrics').then(() => true), pause(SILENT_MS).then(() => false)]);
      if (!answered && !signal.aborted) throw new CrashError('It stopped responding.');
      await pause(500);
    }
  } catch (error) {
    if (error instanceof CrashError) throw error;
    // The page or the browser is closing; whoever closed it knows why.
  }
  return never;
}

async function perform(page: Page, step: Step): Promise<void> {
  if (step.action === 'press') return page.keyboard.press(step.key ?? '');
  if (step.action === 'type') return page.locator(step.selector ?? '').first().fill(step.text ?? '');
  const target = step.selector ? page.locator(step.selector) : await byText(page, step.text ?? '');
  // Prefer one that can be seen: tabs and dialogs keep hidden copies around.
  const visible = target.filter({ visible: true });
  const chosen = (await visible.count()) ? visible.first() : target.first();
  // A function, not its text: Playwright evaluates text without calling what it evaluates to.
  if (step.action === 'scroll') return chosen.evaluate((element: { scrollIntoView(options: object): void }) => { element.scrollIntoView({ block: 'start', behavior: 'instant' }); });
  return chosen.click();
}

function regionClip(region: Region, facts: Facts): Region {
  const x = Math.round(region.x);
  const y = Math.round(region.y);
  const width = Math.min(Math.round(region.width), facts.width - x);
  const height = Math.min(Math.round(region.height), facts.height - y);
  if (width < 1 || height < 1) throw new FileError(`That region is outside the page, which is ${facts.width}x${facts.height} pixels.`);
  return { x, y, width, height };
}

/** What to photograph to show one element: part of the screen if it fits there, otherwise part of the whole page. */
async function elementShot(page: Page, selector: string, screen: { width: number; height: number }): Promise<{ fullPage?: boolean; clip: Region }> {
  let box: Region | null;
  try {
    const matches = page.locator(selector);
    const visible = matches.filter({ visible: true });
    const chosen = (await visible.count()) ? visible.first() : matches.first();
    await chosen.scrollIntoViewIfNeeded();
    await pause(SETTLE_MS);
    box = await chosen.boundingBox();
  } catch (error) {
    throw new FileError(`${oneLine(selector, 200)} could not be shown: ${whyNot(error)}`);
  }
  if (!box || box.width < 1 || box.height < 1) throw new FileError(`${oneLine(selector, 200)} takes up no room on the page.`);
  const x = Math.floor(box.x);
  const y = Math.floor(box.y);
  const clip = { x, y, width: Math.ceil(box.x + box.width) - x, height: Math.ceil(box.y + box.height) - y };
  if (x >= 0 && y >= 0 && x + clip.width <= screen.width && y + clip.height <= screen.height) return { clip };
  const scrolled = await page.evaluate<{ x: number; y: number }>('({ x: Math.round(scrollX), y: Math.round(scrollY) })');
  const left = Math.max(0, x + scrolled.x);
  const top = Math.max(0, y + scrolled.y);
  return { fullPage: true, clip: { x: left, y: top, width: clip.width, height: clip.height } };
}

/** The page as the browser would print it: on Letter paper with ordinary margins, unless its own styles say otherwise. */
async function printout(browser: Browser, page: Page, from: number): Promise<PdfView & { paper: string }> {
  const margin = '0.4in';
  const data = await page.pdf({ format: 'Letter', preferCSSPageSize: true, margin: { top: margin, right: margin, bottom: margin, left: margin } });
  return readPdf(browser, data, from);
}

const PDFJS = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));

/** Opens a PDF with pdf.js in a tab that can load the reader and this one file, and nothing else. */
async function readPdf(browser: Browser, data: Buffer, from: number): Promise<PdfView & { paper: string }> {
  const context = await browser.newContext({ viewport: { width: 1000, height: 1000 }, deviceScaleFactor: 1, acceptDownloads: false, serviceWorkers: 'block', permissions: [] });
  try {
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      const name = decodeURIComponent(url.pathname);
      if (url.origin !== ORIGIN) return route.abort('blockedbyclient');
      if (name === '/') return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: '<!doctype html><style>body{margin:0;background:#888;width:max-content}#sheets{display:grid;gap:12px;padding:12px;align-items:start}canvas{display:block;background:#fff}</style><div id="sheets"></div>' });
      if (name === '/file.pdf') return route.fulfill({ status: 200, contentType: 'application/pdf', body: data });
      const file = path.join(PDFJS, path.posix.normalize(name.replace(/^\/pdfjs\//, '/')));
      if (!name.startsWith('/pdfjs/') || !file.startsWith(PDFJS + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404, body: '' });
      return route.fulfill({ status: 200, contentType: /\.mjs$/.test(file) ? 'text/javascript' : /\.wasm$/.test(file) ? 'application/wasm' : 'application/octet-stream', body: fs.readFileSync(file) });
    });
    const page = await context.newPage();
    await page.goto(`${ORIGIN}/`);
    const read = await page.evaluate<{ error: string } | { error: null; pages: number; to: number; text: string; paper: string; width: number; height: number }>(READ_PDF(from));
    if (read.error !== null) throw new FileError(read.error);
    const image = await page.locator('#sheets').screenshot({ type: 'jpeg', quality: 85, timeout: LOOK_MS });
    return { pages: read.pages, from, to: read.to, text: read.text, paper: read.paper, image, width: read.width, height: read.height };
  } finally {
    await context.close().catch(() => undefined);
  }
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

/** Runs in the PDF tab; text for the same reason as MEASURE. Draws the pages and returns what they say. */
const READ_PDF = (from: number) => `(async () => {
  const pdfjs = await import('/pdfjs/build/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.min.mjs';
  let pdf;
  try {
    pdf = await pdfjs.getDocument({ url: '/file.pdf', isEvalSupported: false, enableXfa: false, cMapUrl: '/pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: '/pdfjs/standard_fonts/', wasmUrl: '/pdfjs/wasm/', iccUrl: '/pdfjs/iccs/' }).promise;
  } catch (error) {
    return { error: error && error.name === 'PasswordException' ? 'This PDF is protected with a password.' : 'This file could not be read as a PDF.' };
  }
  const from = ${Math.trunc(from)};
  if (from > pdf.numPages) return { error: 'There is no page ' + from + ': the last one is ' + pdf.numPages + '.' };
  const to = Math.min(pdf.numPages, from + ${SHEETS_AT_ONCE} - 1);
  const sheets = document.getElementById('sheets');
  sheets.style.gridTemplateColumns = 'repeat(' + Math.min(2, to - from + 1) + ', max-content)';
  let text = '';
  let paper = '';
  for (let number = from; number <= to; number += 1) {
    const page = await pdf.getPage(number);
    const size = page.getViewport({ scale: 1 });
    if (!paper) {
      const inches = [size.width / 72, size.height / 72];
      const known = [['Letter', 8.5, 11], ['A4', 8.27, 11.69], ['Legal', 8.5, 14], ['A3', 11.69, 16.54], ['A5', 5.83, 8.27]];
      const near = (a, b) => Math.abs(a - b) < 0.03;
      const found = known.find(([, w, h]) => (near(inches[0], w) && near(inches[1], h)) || (near(inches[0], h) && near(inches[1], w)));
      paper = found ? found[0] + (inches[0] > inches[1] ? ' (landscape)' : '') : inches.map((side) => side.toFixed(1)).join(' x ') + ' inches';
    }
    const viewport = page.getViewport({ scale: Math.min(800 / size.width, 1100 / size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    sheets.append(canvas);
    await page.render({ canvas, viewport }).promise;
    const content = await page.getTextContent();
    text += '--- page ' + number + ' ---\\n' + content.items.map((item) => (item.str || '') + (item.hasEOL ? '\\n' : '')).join('').trim() + '\\n';
  }
  if (text.length > ${MAX_PDF_TEXT_CHARS}) text = text.slice(0, ${MAX_PDF_TEXT_CHARS}) + '\\n(cut off here: too long)';
  return { error: null, pages: pdf.numPages, to, text, paper, width: Math.ceil(sheets.offsetWidth), height: Math.ceil(sheets.offsetHeight) };
})()`;
