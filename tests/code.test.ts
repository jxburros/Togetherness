import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { chromium, type BrowserContext } from 'playwright-core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CodeRunner } from '../server/code.js';
import { Db } from '../server/db.js';
import type { EventHub } from '../server/events.js';
import { callsMade, type Brain } from '../server/fake-provider.js';
import { Libraries } from '../server/libraries.js';
import { compareVersions, markerHolds, parseRequirement, parseVersion, satisfies } from '../server/pep440.js';
import { untar } from '../server/registries.js';
import { findBrowser, PageViewer } from '../server/viewer.js';
import { listFiles } from '../server/workspace.js';
import { zip } from '../server/zip.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

const signal = new AbortController().signal;
const browser = findBrowser();
let starts = false;
beforeAll(async () => {
  if (!browser) return;
  const root = tempDir('probe');
  fs.writeFileSync(path.join(root, 'index.html'), 'x');
  starts = await new PageViewer(browser).look(root, { path: 'index.html', screen: 'phone', steps: [], wholePage: false }, signal).then(() => true, () => false);
}, 60_000);
/** Here a missing browser skips these tests; in CI, which has one, it must not go unnoticed. */
const inBrowser = (name: string, test: () => Promise<void>) => it(name, async (context) => {
  if (!starts && !process.env.CI) return context.skip();
  expect(starts, 'a browser that can start').toBe(true);
  await test();
});

// ---- stand-ins for the registries ----

function tar(files: Record<string, string>): Buffer {
  const blocks: Buffer[] = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const head = Buffer.alloc(512);
    head.write(name.startsWith('../') ? name : `package/${name}`, 0);
    head.write(data.length.toString(8).padStart(11, '0'), 124);
    head.write('0', 156);
    blocks.push(head, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]);
}

const OLD = '2020-01-01T00:00:00Z';
type NpmRelease = { files: Record<string, string>; dependencies?: Record<string, string>; at?: string; damaged?: boolean };

function registries(npm: Record<string, Record<string, NpmRelease>>, pypi: Record<string, Array<{ version: string; at?: string; requires?: string[]; tag?: string }>> = {}) {
  const asked: string[] = [];
  const files = new Map<string, Buffer>();
  const get = (async (input: string | URL | Request) => {
    const url = String(input);
    asked.push(url);
    const file = files.get(url);
    if (file) return new Response(new Uint8Array(file));
    const python = /^https:\/\/pypi\.org\/simple\/([^/]+)\/$/.exec(url)?.[1];
    if (python) {
      const releases = pypi[python];
      if (!releases) return new Response('', { status: 404 });
      return Response.json({ files: releases.map(({ version, at = OLD, requires = [], tag = 'py3-none-any' }) => {
        const filename = `${python}-${version}-${tag}.whl`;
        const data = zip([{ name: `${python}/__init__.py`, data: `version = "${version}"` }, { name: `${python}-${version}.dist-info/METADATA`, data: `Name: ${python}\n${requires.map((line) => `Requires-Dist: ${line}\n`).join('')}\nText` }]);
        files.set(`https://files.pythonhosted.org/${filename}`, data);
        return { filename, url: `https://files.pythonhosted.org/${filename}`, hashes: { sha256: crypto.createHash('sha256').update(data).digest('hex') }, 'upload-time': at };
      }) });
    }
    const name = decodeURIComponent(url.replace('https://registry.npmjs.org/', ''));
    const releases = npm[name];
    if (!releases) return new Response('', { status: 404 });
    const versions = Object.fromEntries(Object.entries(releases).map(([version, release]) => {
      const data = zlib.gzipSync(tar({ 'package.json': JSON.stringify({ name, version, main: 'index.js' }), ...release.files }));
      const tarball = `https://registry.npmjs.org/${name}/-/${version}.tgz`;
      files.set(tarball, release.damaged ? Buffer.from('other') : data);
      return [version, { dependencies: release.dependencies, dist: { tarball, integrity: `sha512-${crypto.createHash('sha512').update(data).digest('base64')}` } }];
    }));
    return Response.json({ 'dist-tags': { latest: Object.keys(versions).at(-1) }, versions, time: Object.fromEntries(Object.entries(releases).map(([version, release]) => [version, release.at ?? OLD])) });
  }) as typeof fetch;
  return { get, asked };
}

const hub = { emit() {} } as unknown as EventHub;

/** Libraries with nothing on the list but what the test adds. */
function library(get: typeof fetch, dataDir = tempDir('libraries'), busy = () => false) {
  const db = new Db(':memory:');
  const libraries = new Libraries(db, hub, dataDir, busy, get);
  for (const { language, name } of libraries.wanted()) libraries.remove({ language, name });
  return libraries;
}

async function fetched(libraries: Libraries, newer = false) {
  libraries.fetch(newer);
  while (libraries.status().fetching) await new Promise((resolve) => setTimeout(resolve, 5));
  return Object.fromEntries(libraries.status().items.map((item) => [item.name, item.have ?? item.error]));
}

/** As if Python had been fetched, without the ten megabytes. It cannot run. */
function withPython(dataDir: string) {
  const { pyodide } = JSON.parse(fs.readFileSync('catalog/libraries.json', 'utf8'));
  const dir = path.join(dataDir, 'libraries', 'py', pyodide.version);
  fs.mkdirSync(dir, { recursive: true });
  for (const name of ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip']) fs.writeFileSync(path.join(dir, name), 'x');
  fs.writeFileSync(path.join(dir, 'pyodide-lock.json'), JSON.stringify({ info: { python: '3.14.2' }, packages: {} }));
  return dir;
}

describe('fetching libraries', () => {
  it('brings what a library needs, each package in the version it asks for', async () => {
    const { get } = registries({
      top: { '1.0.0': { files: { 'index.js': '' }, dependencies: { low: '^1.0.0', side: '*' } } },
      side: { '1.0.0': { files: { 'index.js': '' }, dependencies: { low: '^2.0.0' } } },
      low: { '1.5.0': { files: { 'index.js': '' } }, '2.0.0': { files: { 'index.js': '' } } },
    });
    const libraries = library(get);
    libraries.add({ language: 'javascript', name: 'top' });
    expect(await fetched(libraries)).toEqual({ top: '1.0.0' });
    const { packages } = libraries.available.javascript;
    expect(packages['top@1.0.0']!.deps).toEqual({ low: 'low@1.5.0', side: 'side@1.0.0' });
    expect(packages['side@1.0.0']!.deps).toEqual({ low: 'low@2.0.0' });
    expect(libraries.names('javascript')).toEqual(['top']);
  });

  it('passes over versions less than a week old, unless one is named', async () => {
    const { get } = registries({ fresh: { '1.0.0': { files: { 'index.js': '' } }, '1.1.0': { files: { 'index.js': '' }, at: new Date().toISOString() } }, brandnew: { '1.0.0': { files: { 'index.js': '' }, at: new Date().toISOString() } } });
    const libraries = library(get);
    libraries.add({ language: 'javascript', name: 'fresh' });
    libraries.add({ language: 'javascript', name: 'brandnew' });
    expect(await fetched(libraries)).toEqual({ fresh: '1.0.0', brandnew: expect.stringContaining('less than 7 days old') });
    libraries.add({ language: 'javascript', name: 'fresh', version: '1.1.0' });
    expect(await fetched(libraries)).toMatchObject({ fresh: '1.1.0' });
  });

  it('refuses downloads that do not match, and dependencies from elsewhere, and keeps the rest', async () => {
    const { get, asked } = registries({
      good: { '1.0.0': { files: { 'index.js': '' } } },
      damaged: { '1.0.0': { files: { 'index.js': '' }, damaged: true } },
      elsewhere: { '1.0.0': { files: { 'index.js': '' }, dependencies: { good: 'https://example.com/good.tgz' } } },
      git: { '1.0.0': { files: { 'index.js': '' }, dependencies: { good: 'github:someone/good' } } },
    });
    const libraries = library(get);
    for (const name of ['good', 'damaged', 'elsewhere', 'git', 'unknown']) libraries.add({ language: 'javascript', name });
    expect(await fetched(libraries)).toEqual({
      good: '1.0.0', damaged: expect.stringContaining('checksum'), elsewhere: expect.stringContaining('only versions from npm'), git: expect.stringContaining('only versions from npm'), unknown: expect.stringContaining('no package called unknown'),
    });
    expect(asked.every((url) => url.startsWith('https://registry.npmjs.org/'))).toBe(true);
    expect(Object.keys(libraries.available.javascript.packages)).toEqual(['good@1.0.0']);
  });

  it('keeps an archive inside its folder', () => {
    expect(() => untar(tar({ '../../../evil.js': 'x' }), () => true)).toThrow(/unsafe/);
    expect(untar(tar({ 'a.js': 'x', 'b.bin': 'y' }), (name) => name.endsWith('.js')).map((file) => file.name)).toEqual(['a.js']);
  });

  it('checks names and versions before asking anyone', () => {
    const libraries = library(registries({}).get);
    for (const name of ['', '../x', 'https://example.com/x.tgz', 'a b', 'x@1.0.0']) expect(() => libraries.add({ language: 'javascript', name }), name).toThrow(/npm knows it by/);
    expect(() => libraries.add({ language: 'python', name: 'x; import os' })).toThrow(/PyPI knows it by/);
    expect(() => libraries.add({ language: 'javascript', name: 'x', version: '^1' })).toThrow(/exact version/);
    libraries.add({ language: 'python', name: 'Some_Thing' });
    expect(() => libraries.add({ language: 'python', name: 'some-thing' })).toThrow(/already/);
  });

  it('chooses Python packages by their rules, and only ones that need no building', async () => {
    const dataDir = tempDir('libraries');
    withPython(dataDir);
    const { get } = registries({}, {
      parent: [{ version: '1.0', requires: ['child<2', 'windows-only; sys_platform == "win32"', 'extra-only; extra == "more"'] }, { version: '2.0rc1' }],
      child: [{ version: '1.9' }, { version: '1.10' }, { version: '2.0' }],
      native: [{ version: '1.0', tag: 'cp314-cp314-win_amd64' }],
      linked: [{ version: '1.0', requires: ['child @ https://example.com/child.whl'] }],
    });
    const libraries = library(get, dataDir);
    for (const name of ['parent', 'native', 'linked']) libraries.add({ language: 'python', name });
    expect(await fetched(libraries)).toEqual({ parent: '1.0', native: expect.stringContaining('written in Python alone'), linked: expect.stringContaining('not a version from PyPI') });
    expect(libraries.available.python!.packages).toMatchObject({ parent: { imports: ['parent'], depends: ['child'] }, child: { version: '1.10' } });
  });

  it('drops what was taken off the list, but not under a run, and loses nothing when newer versions cannot be had', async () => {
    const { get } = registries({ one: { '1.0.0': { files: { 'index.js': '' }, dependencies: { two: '*' } } }, two: { '1.0.0': { files: { 'index.js': '' } } }, three: { '1.0.0': { files: { 'index.js': '' } } } });
    let online = true;
    let busy = false;
    const libraries = library(((...args: Parameters<typeof fetch>) => (online ? get(...args) : Promise.reject(new Error('offline')))) as typeof fetch, undefined, () => busy);
    libraries.add({ language: 'javascript', name: 'one' });
    libraries.add({ language: 'javascript', name: 'three' });
    await fetched(libraries);
    online = false;
    expect(await fetched(libraries, true)).toEqual({ one: '1.0.0', three: '1.0.0' });
    expect(libraries.status().items[0]!.error).toContain('could not be reached');
    online = true;
    busy = true;
    libraries.remove({ language: 'javascript', name: 'one' });
    expect(libraries.names('javascript')).toEqual(['three']);
    expect(() => libraries.fetch(true)).toThrow(/every run/);
    await fetched(libraries);
    expect(fs.readdirSync(libraries.jsDir).sort()).toEqual(['one@1.0.0', 'three@1.0.0', 'two@1.0.0']);
    busy = false;
    await fetched(libraries);
    expect(fs.readdirSync(libraries.jsDir)).toEqual(['three@1.0.0']);
    libraries.remove({ language: 'javascript', name: 'three' });
    expect(fs.readdirSync(libraries.jsDir)).toEqual([]);
  });
});

describe('Python version rules', () => {
  it('puts versions in order', () => {
    const order = ['1.0.dev1', '1.0a1', '1.0b2', '1.0rc1', '1.0', '1.0.post1', '1.1', '1!0.1'];
    expect([...order].reverse().sort((a, b) => compareVersions(parseVersion(a)!, parseVersion(b)!))).toEqual(order);
    expect(compareVersions(parseVersion('1.0')!, parseVersion('1.0.0')!)).toBe(0);
  });

  it('reads ranges and conditions', () => {
    const fits = (version: string, range: string) => satisfies(parseVersion(version)!, range);
    expect([fits('2.3', '>=2,<3'), fits('3.0', '>=2,<3'), fits('1.4.9', '~=1.4.2'), fits('1.5', '~=1.4.2'), fits('1.4.7', '==1.4.*'), fits('1.4.7', '!=1.4.*'), fits('3.0rc1', '<3'), fits('1.0', '^1')]).toEqual([true, false, true, false, true, false, false, false]);
    expect(parseRequirement('Foo_Bar[x, y] (>=1.0) ; python_version < "3"')).toEqual({ name: 'foo-bar', extras: ['x', 'y'], range: '>=1.0', marker: 'python_version < "3"' });
    expect(parseRequirement('foo @ git+https://example.com/x')).toBeNull();
    const holds = (marker: string, extras: string[] = []) => markerHolds(marker, '3.14.2', extras);
    expect([holds('python_version >= "3.9"'), holds('python_version < "3.9" or sys_platform == "win32"'), holds('(extra == "a" and os_name == "posix")', ['a']), holds('extra == "a"'), holds('platform_machine not in "arm64 aarch64"')]).toEqual([true, false, true, false, true]);
    expect(() => holds('something == "else"')).toThrow();
  });
});

function folder(files: Record<string, string>): string {
  const root = tempDir('code');
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  return root;
}

const libs = async () => {
  const libraries = library(registries({
    greet: { '1.0.0': { files: { 'index.js': "const word = require('word'); exports.greet = (name) => word + ' ' + name;", 'index.d.ts': 'export function greet(name: string): string;' }, dependencies: { word: '1' } } },
    word: { '1.0.0': { files: { 'index.js': "module.exports = 'hello';" } } },
    // Written for Node.js, with other files for browsers; and with a name of its own that is also passed in.
    both: { '1.0.0': { files: {
      'package.json': JSON.stringify({ name: 'both', version: '1.0.0', main: './node.js', browser: { './node.js': './web.js', fs: false } }),
      'node.js': "require('net');", 'web.js': "const global = 'web'; module.exports = { where: global, fs: require('fs') };",
    } } },
    sneaky: { '1.0.0': { files: { 'package.json': JSON.stringify({ name: 'sneaky', version: '1.0.0', main: '../../../secret.js' }) } } },
  }).get);
  fs.writeFileSync(path.join(path.dirname(libraries.dir), 'secret.js'), "module.exports = 'secret';");
  for (const name of ['greet', 'sneaky', 'both']) libraries.add({ language: 'javascript', name });
  expect(await fetched(libraries)).toEqual({ greet: '1.0.0', sneaky: '1.0.0', both: '1.0.0' });
  return libraries;
};

describe('checking code', () => {
  const check = async (files: Record<string, string>, only?: string, libraries = library(registries({}).get)) => {
    const root = folder(files);
    return new CodeRunner(libraries, null).check(root, listFiles(root).files, only, 500_000, signal);
  };

  it('finds mistakes without running anything', async () => {
    const found = await check({
      'a.ts': 'import { greet } from "greet";\nconst n: number = greet("x");\nexport { n };',
      'b.js': 'const x = 1;\nx = 2;\ndocument.querySelector("a").value = 3;',
      'c.js': 'function (',
      'd.json': '{\n  "a": 1,\n}',
      'e.py': 'def f(:',
    }, undefined, await libs());
    expect(found.problems.map((problem) => `${problem.path}:${problem.line}`)).toEqual(['d.json:3', 'a.ts:2', 'b.js:2', ...found.problems.filter((problem) => problem.path === 'c.js').map(() => 'c.js:1')]);
    expect(found.problems.some((problem) => problem.path === 'c.js')).toBe(true);
    expect(found.notChecked).toEqual(['e.py']);
  });

  it('keeps to one file or folder, and to the working folder', async () => {
    const files = { 'src/a.js': 'let = ;', 'b.js': 'let = ;', 'notes.txt': 'x' };
    expect(new Set((await check(files, 'src')).problems.map((problem) => problem.path))).toEqual(new Set(['src/a.js']));
    await expect(check(files, 'notes.txt')).rejects.toThrow(/not of a kind/);
    await expect(check(files, '../x.js')).rejects.toThrow(/may not contain/);
  });
});

describe('running code', () => {
  const run = async (files: Record<string, string>, request: { path?: string; code?: string; args?: string[] }, libraries = library(registries({}).get)) => {
    const root = folder(files);
    return new CodeRunner(libraries, new PageViewer(browser!)).run(root, listFiles(root).files, { language: 'javascript', args: [], keep: [], ...request }, 500_000, signal);
  };

  inBrowser('runs TypeScript with its imports, and names the line that failed', async () => {
    const ran = await run({
      'src/main.ts': 'import { half } from "./half.js";\nimport data from "../data.json";\nimport { greet } from "greet";\nconsole.log(greet("you"), data, process.argv[2]);\nsetTimeout(() => console.log(half(3)), 20);',
      'src/half.ts': 'export interface Unused {\n  a: number;\n}\nexport function half(n: number): number {\n  if (n % 2) throw new Error("odd");\n  return n / 2;\n}',
      'data.json': '{"a":[1,2]}',
    }, { path: 'src/main.ts', args: ['--fast'] }, await libs());
    expect(ran.output).toBe('hello you { a: [ 1, 2 ] } --fast\n');
    expect(ran.error).toMatch(/^Error: odd\n\s+at half \(src\/half\.ts:5:\d+\)/);
  });

  inBrowser('waits for a computer that is slow to open the page programs run in', async () => {
    const launch = chromium.launch.bind(chromium);
    const spy = vi.spyOn(chromium, 'launch').mockImplementation(async (options) => {
      const started = await launch(options);
      const newContext = started.newContext.bind(started);
      started.newContext = async (...given) => {
        const context = await newContext(...given);
        const route = context.route.bind(context);
        context.route = ((url, handler, more) => route(url, async (asked, request) => {
          // Longer than a step on a page may take.
          if (request.url().endsWith('/.app/page')) await new Promise((resolve) => { setTimeout(resolve, 3500); });
          return handler(asked, request);
        }, more)) as BrowserContext['route'];
        return context;
      };
      return started;
    });
    try {
      expect(await run({}, { code: 'console.log("a")' })).toMatchObject({ output: 'a\n', error: null });
    } finally {
      spy.mockRestore();
    }
  });

  inBrowser('takes the files a library has for browsers', async () => {
    expect(await run({}, { code: 'import both from "both"; console.log(both);' }, await libs())).toMatchObject({ output: '{ where: "web", fs: {} }\n', error: null });
  });

  inBrowser('has no network, no hidden files and no way out of a library', async () => {
    const ran = await run({ '.env': 'KEY=1' }, { code: `
      for (const url of ['https://example.com/', 'http://127.0.0.1:47317/api/meta']) await fetch(url).then(() => console.log('reached'), () => console.log('refused'));
      console.log((await fetch('/.env')).status);
      try { await import('sneaky'); console.log('read'); } catch (error) { console.log(error.code); }
      try { await import('fs'); } catch (error) { console.log(error.message); }` }, await libs());
    expect(ran.error).toBeNull();
    expect(ran.output.split('\n').slice(0, 5)).toEqual(['refused', 'refused', '404', 'MODULE_NOT_FOUND', expect.stringContaining('part of Node.js')]);
    expect(ran.notes.join()).toContain('no internet here: https://example.com/');
  });

  inBrowser('reports exit codes and keeps the ends of a long output', async () => {
    expect(await run({}, { code: 'console.log("a"); process.exit(3); console.log("b")' })).toMatchObject({ output: 'a\n', error: 'It ended with exit code 3.' });
    const long = await run({}, { code: 'for (let i = 0; i < 5000; i += 1) console.log("line " + i)' });
    expect(long.output).toMatch(/^line 0\n[\s\S]*characters left out[\s\S]*line 4999\n$/);
    expect(long.output.length).toBeLessThan(13_000);
  });

  inBrowser('does not take a busy program for a dead one', async () => {
    const busy = (work: string) => run({}, { code: `const start = Date.now(); let n = 0; while (Date.now() - start < 6000) { ${work} } console.log('done');` });
    const ran = await Promise.all([busy('n += 1;'), busy('/^(a+)+$/.test("a".repeat(24) + "b");')]);
    expect(ran).toMatchObject([{ output: 'done\n', error: null }, { output: 'done\n', error: null }]);
  });

  inBrowser('survives a program that runs out of memory', async () => {
    // What it printed says how far it got, if this ever fails.
    expect(await run({}, { code: 'const all = []; for (;;) { all.push(new Array(1e6).fill(Math.random())); if (all.length % 20 === 0) console.log(all.length, Math.round(performance.now())); }' })).toMatchObject({ error: expect.stringContaining('memory') });
  });
});

describe('agents with code', () => {
  let h: Harness | undefined;
  afterEach(async () => { await h?.close(); h = undefined; });
  const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
  const start = async (brain: Brain, options: Record<string, unknown>, program: string | null) => {
    h = await harness({ brain, browser: program });
    const connection = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [await h.addAgent('Ada', connection)], folder: h.folder, ...options });
    return runEnded(h, id);
  };
  const tools = () => JSON.parse(h!.fake.rawBodies[0]!).tools.map((tool: any) => tool.function.name) as string[];
  const results = () => h!.fake.requests.at(-1)!.messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(String(message.content)));

  it('are offered it only when the run says so, and only checking without a browser', async () => {
    const wait: Brain = () => ({ toolCalls: [call('finish_turn', { action: 'wait' })] });
    await start(wait, {}, null);
    expect(tools()).not.toContain('check_code');
    await h!.close();
    await start((request) => ({ toolCalls: [callsMade(request).length ? call('finish_turn', { action: 'wait' }) : call('run_code', { code: '1', language: 'javascript' })] }), { runCode: true }, null);
    expect(tools()).toContain('check_code');
    expect(tools()).not.toContain('run_code');
    expect(results()[0].error).toContain('Unknown tool: run_code');
  });

  inBrowser('run what they wrote, and the user can see it', async () => {
    const ended = await start((request) => ({
      toolCalls: callsMade(request).length ? [call('finish_turn', { action: 'wait' })] : [
        call('write_file', { path: 'a.js', content: 'console.log(1 + 1); nothing();' }), call('check_code'), call('run_code', { path: 'a.js' }), call('run_code', { code: 'print(1)', language: 'python' }), call('run_code', {}),
      ],
    }), { runCode: true }, browser);
    const [, checked, ran, python, neither] = results();
    expect(checked).toMatchObject({ ok: true, files_checked: 1, problems: [{ path: 'a.js', line: 1 }] });
    expect(ran).toMatchObject({ ok: true, finished: false, output: '2\n', error: expect.stringContaining('nothing is not defined') });
    expect(python.ok).toBe(false);
    expect(neither.error).toContain('either path or code');
    expect(ended.codeRuns).toMatchObject([{ agent: 'Ada', path: 'a.js', failed: true }]);
    expect(await h!.api('GET', `/runs/${ended.run.id}/code/${ended.codeRuns[0].id}`)).toMatchObject({ output: '2\n' });
    expect(JSON.parse(h!.fake.rawBodies[0]!).messages[0].content).toContain('You can run code with run_code');
  });
});
