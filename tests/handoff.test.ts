import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { startApp } from '../server/app.js';
import { Chart, readChart } from '../server/chart.js';
import { buildExport } from '../server/export.js';
import { agentName, type Brain } from '../server/fake-provider.js';
import { withStorage } from '../server/player.js';
import { findBrowser, PageViewer } from '../server/viewer.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });
const program = findBrowser();
let browser: Browser | null = null;
let starts = false;
beforeAll(async () => {
  if (!program) return;
  const root = tempDir('probe');
  fs.writeFileSync(path.join(root, 'index.html'), 'x');
  starts = await new PageViewer(program).look(root, { path: 'index.html', screen: 'phone', steps: [], wholePage: false }, new AbortController().signal).then(() => true, () => false);
  if (starts) browser = await chromium.launch({ executablePath: program });
}, 60_000);
afterAll(async () => { await browser?.close(); });
const inBrowser = (name: string, test: () => Promise<void>) => it(name, async (context) => {
  if (!starts && !process.env.CI) return context.skip();
  expect(starts, 'a browser that can start').toBe(true);
  await test();
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const CHART = '```chart\n{"type":"bar","title":"Sales","x":["North","South"],"series":[{"name":"","values":[3,-1]}]}\n```';

/** One agent tries each proposal in turn until one is taken. */
async function propose(proposals: Array<Record<string, unknown>>, files: Record<string, string | Buffer>, options: { browser?: string | null; runCode?: boolean } = {}) {
  let at = 0;
  const brain: Brain = (request) => (agentName(request) === 'Ada'
    ? { toolCalls: [{ name: 'finish_turn', arguments: at < proposals.length ? { action: 'propose_handoff', ...proposals[at++] } : { action: 'wait' } }] }
    : { toolCalls: [{ name: 'finish_turn', arguments: { action: /HANDOFF REVIEW/.test(String(request.messages.at(-1)!.content)) ? 'approve_handoff' : 'wait' } }] });
  h = await harness({ brain, browser: options.browser ?? null });
  for (const [name, data] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(h.folder, name)), { recursive: true });
    fs.writeFileSync(path.join(h.folder, name), data);
  }
  const conn = await h.addConnection('Fake');
  const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
  const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder, runCode: options.runCode === true });
  const state = await runEnded(h, id);
  const errors = h.app.db.all<{ content: string }>("SELECT content FROM transcript WHERE run_id = ? AND kind = 'results' ORDER BY id", id).flatMap((row) => JSON.parse(row.content).map((one: any) => JSON.parse(one.result).error)).filter(Boolean) as string[];
  return { id: id as string, state, errors };
}

describe('charts', () => {
  it('say what is wrong with them', () => {
    const chart = (over: object) => readChart(JSON.stringify({ type: 'line', x: ['a', 'b'], series: [{ name: 's', values: [1, 2] }], ...over }));
    expect(chart({})).toMatchObject({ type: 'line' });
    expect(readChart('{')).toMatch(/not valid JSON/);
    expect(chart({ type: 'pie' })).toMatch(/type must be/);
    expect(chart({ series: [{ name: 's', values: [1] }] })).toMatch(/as many values/);
    expect(chart({ series: [{ name: 's', values: [1, '2'] }] })).toMatch(/numbers/);
    expect(chart({ series: [{ values: [1, 2] }, { values: [1, 2] }] })).toMatch(/needs a name/);
    expect(chart({ type: 'stacked_bar', series: [{ name: 's', values: [1, -2] }] })).toMatch(/negative/);
  });

  it('draw every kind, also with gaps, one point, zeros and equal values', () => {
    for (const type of ['bar', 'stacked_bar', 'line'] as const) for (const values of [[1, null, 3], [0, 0, 0], [5, 5, 5], [null, null, null], [0.001, 0.002, 0.003], [1e9, 2e9, 3e9]]) {
      const html = renderToStaticMarkup(createElement(Chart, { chart: { type, title: '<b>', unit: '%', x: ['a', 'b', 'c'], series: [{ name: 'one', values }, { name: 'two', values }] } }));
      expect(html).not.toMatch(/NaN|Infinity|<b>&lt;b|undefined/);
      expect(html).toContain('&lt;b&gt;');
    }
    expect(renderToStaticMarkup(createElement(Chart, { chart: readChart(JSON.stringify({ type: 'line', x: ['a'], series: [{ values: [-4] }] })) as any }))).not.toMatch(/NaN/);
  });
});

describe('what a handoff shows', () => {
  it('is checked before it goes to review, and kept by the app', async () => {
    const good = `Done.\n\n![A dot](./art/my%20dot.png)\n\n![Drawing](a.svg)\n\n${CHART}\n\n![out](https://example.com/x.png)`;
    const { id, state, errors } = await propose([
      { handoff: '![gone](nope.png)\n\n```chart\n{}\n```' },
      { handoff: 'x', start: [{ path: 'notes.txt', label: 'Go' }] },
      { handoff: 'x', start: [{ path: 'gone.html', label: 'Go' }] },
      { handoff: 'x', start: [{ path: 'tool.js', label: 'Go' }] },
      { handoff: good },
      { handoff: good.replace(/\n\n!\[out.*/, ''), start: [{ path: 'index.html', label: 'Open it' }], show_page: 'index.html' },
    ], { 'art/my dot.png': PNG, 'a.svg': '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>', 'index.html': 'hi', 'notes.txt': 'x', 'tool.js': '1' });
    expect(errors[0]).toMatch(/A chart cannot be drawn: type must be.*"nope\.png" cannot be shown: No file/);
    expect(errors[1]).toMatch(/cannot be started/);
    expect(errors[2]).toMatch(/No file at gone\.html/);
    expect(errors[3]).toMatch(/programs cannot be run here/);
    expect(errors[4]).toMatch(/example\.com/);
    expect(state.run.outcome).toBe('handoff');
    const [handoff] = state.handoffs;
    expect(handoff.extras).toEqual({ start: [{ path: 'index.html', label: 'Open it', kind: 'page', args: [] }], page: 'index.html' });
    expect(h!.fake.requests.some((request) => JSON.stringify(request.messages).includes('Start button \\"Open it\\": opens index.html'))).toBe(true);

    // The app's own copy, whatever becomes of the file.
    fs.rmSync(path.join(h!.folder, 'art'), { recursive: true });
    const file = (name: string) => fetch(`${h!.app.url}/api/runs/${id}/handoffs/${handoff.id}/file?path=${encodeURIComponent(name)}`);
    const picture = await file('art/my dot.png');
    expect(picture.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await picture.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await file('a.svg')).headers.get('content-security-policy')).toMatch(/default-src 'none'/);
    expect((await file('index.html')).status).toBe(404);

    const zip = buildExport(h!.app.db, h!.app.runs, id).data.toString('latin1');
    expect(zip).toContain(`handoff/${handoff.id}/art/my dot.png`);
  });

  it('puts the saved values before a page\'s own scripts and keeps its doctype first', () => {
    expect(withStorage('<!-- a -->\n<!DOCTYPE html><html><head>')).toMatch(/^<!-- a -->\n<!DOCTYPE html><script>/);
    expect(withStorage('\uFEFF<p>')).toMatch(/^<script>/);
  });
});

describe('starting what was made', () => {
  it('only opens what the handoff names, and only from the run\'s folder', async () => {
    const { id, state } = await propose([{ handoff: 'x', start: [{ path: 'index.html', label: 'Go' }] }], { 'index.html': '<!doctype html><p>hi', '.env': 'KEY=1', 'a.js': '1' });
    const at = `${h!.app.url}/open/${id}/${state.handoffs[0].id}`;
    expect((await fetch(`${at}/1`)).status).toBe(404);
    expect((await fetch(`${at}/page`)).status).toBe(404);
    const page = await fetch(`${at}/0`);
    const src = /src:"([^"]+)"/.exec(await page.text())![1]!;
    const own = await fetch(h!.app.url + src);
    expect(own.headers.get('content-security-policy')).toMatch(/^sandbox allow-scripts (?!.*allow-same-origin)/);
    expect((await fetch(h!.app.url + src.replace('index.html', 'a.js'))).headers.get('content-type')).toMatch(/javascript/);
    for (const wrong of ['.env', '..%2f..%2fetc%2fpasswd', '%2e%2e/x', 'nope.html', '%zz']) expect((await fetch(h!.app.url + src.replace('index.html', wrong))).status, wrong).toBeGreaterThanOrEqual(400);
    expect((await fetch(`${h!.app.url}/play/wrong/index.html`)).status).toBe(404);
    // Another page on this computer is not this app's own.
    const post = (origin: string) => fetch(`${h!.app.url}/api/runs/${id}/pause`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: '{}' });
    expect((await post('http://127.0.0.1:9')).status).toBe(403);
    expect((await post('null')).status).toBe(403);
    expect((await post(h!.app.url)).status).not.toBe(403);
  });

  it('needs a sign-in on a server', async () => {
    const app = await startApp({ dataDir: tempDir('data'), port: 0, webDir: null, browser: null, server: { networks: () => [] } });
    try { expect((await fetch(`${app.url}/open/a/1/0`)).status).toBe(401); } finally { await app.close(); }
  });

  inBrowser('opens a page that works and saves, and cannot reach the app or the internet', async () => {
    const page = `<!doctype html><title>Game</title><link rel="stylesheet" href="s.css"><h1>Game</h1><p id="out"></p><script type="module">
      import { word } from './m.js';
      const out = {};
      localStorage.count = Number(localStorage.getItem('count') || 0) + 1;
      out.count = localStorage.getItem('count'); out.word = word;
      out.data = await fetch('d.json').then(r => r.json()).catch(e => 'failed');
      const tries = { api: () => fetch(location.origin === 'null' ? new URL('/api/runs', location.href) : '/api/runs'), quit: () => fetch(new URL('/api/quit', location.href), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), net: () => fetch('https://example.com/') };
      for (const [name, go] of Object.entries(tries)) out[name] = await go().then(() => 'reached', () => 'refused');
      try { out.parent = parent.document.title } catch { out.parent = 'refused' }
      out.styled = getComputedStyle(document.querySelector('h1')).color;
      document.getElementById('out').textContent = JSON.stringify(out);
    </script>`;
    const { id, state, errors } = await propose([{ handoff: 'x', start: [{ path: 'game/index.html', label: 'Play' }] }], { 'game/index.html': page.replace(/const tries = .*\n.*\n/, ''), 'game/s.css': 'h1{color:rgb(1,2,3)}', 'game/two.html': '<p id="n"></p><script>localStorage.other = 1; n.textContent = "count " + localStorage.getItem("count")</script>', 'game/m.js': 'export const word = "yes";', 'game/d.json': '[1]' }, { browser: program });
    expect(errors).toEqual([]);
    fs.writeFileSync(path.join(h!.folder, 'game/index.html'), page);
    const context = await browser!.newContext();
    try {
      const tab = await context.newPage();
      const asked: string[] = [];
      tab.on('request', (request) => asked.push(request.url()));
      const read = async () => {
        await tab.goto(`${h!.app.url}/open/${id}/${state.handoffs[0].id}/0`);
        const out = tab.frameLocator('#app').locator('#out');
        await out.filter({ hasText: '{' }).waitFor();
        return JSON.parse((await out.textContent())!);
      };
      expect(await read()).toEqual({ count: '1', word: 'yes', data: [1], api: 'refused', quit: 'refused', net: 'refused', parent: 'refused', styled: 'rgb(1, 2, 3)' });
      // Saved, though such a frame has no storage of its own.
      expect((await read()).count).toBe('2');
      // Also on another page of the same app, and back.
      const app = tab.frames().find((one) => one.url().includes('/play/'))!;
      await app.evaluate("location.href = 'two.html'");
      await tab.frameLocator('#app').getByText('count 2').waitFor();
      expect((await read()).count).toBe('3');
      // Nor can it leave for another address and take something along.
      const frame = tab.frames().find((one) => one.url().includes('/play/'))!;
      await frame.evaluate("location.href = 'https://example.com/?secret'").catch(() => undefined);
      await tab.waitForTimeout(500);
      expect(tab.frames().every((one) => !one.url().startsWith('https://example.com'))).toBe(true);
      expect(tab.url()).toContain('/open/');
    } finally { await context.close(); }
  });

  inBrowser('tells the agent once about a page with errors, and tries programs out', async () => {
    const { id, state, errors } = await propose([
      { handoff: 'x', start: [{ path: 'bad.html', label: 'Go' }] },
      { handoff: 'x', start: [{ path: 'bad.html', label: 'Go' }, { path: 'fails.js', label: 'Run' }] },
      { handoff: 'x', start: [{ path: 'bad.html', label: 'Go' }, { path: 'works.js', label: 'Run', args: ['Ann'] }] },
    ], { 'bad.html': '<script>nope()</script>', 'fails.js': 'throw new Error("broken")', 'works.js': 'console.log("Hello " + process.argv[2])' }, { browser: program, runCode: true });
    expect(errors[0]).toMatch(/Script error: .*nope is not defined.*does not hold the handoff back a second time/);
    expect(errors[1]).toMatch(/^Not proposed yet\. fails\.js failed when it was run: .*broken/s);
    expect(errors).toHaveLength(2);
    expect(state.run.outcome).toBe('handoff');
    expect(await h!.api('POST', `/runs/${id}/handoffs/${state.handoffs[0].id}/start/1`)).toMatchObject({ output: 'Hello Ann\n', error: null });
    await expect(h!.api('POST', `/runs/${id}/handoffs/${state.handoffs[0].id}/start/0`)).rejects.toThrow(/no such program/);
  });
});
