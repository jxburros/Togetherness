import dgram from 'node:dgram';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { agentName, callsMade, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { lookRequest } from '../server/runner/tools.js';
import { estimateRequestTokens } from '../server/usage.js';
import { findBrowser, PageViewer, type LookRequest } from '../server/viewer.js';
import { unzipTo } from '../server/zip.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const finish = (action: string) => call('finish_turn', { action });
const write = (file: string, content: string) => call('write_file', { path: file, content });
const lastResult = (request: FakeRequest) => JSON.parse(String(request.messages.filter((message) => message.role === 'tool').at(-1)!.content));
const signal = new AbortController().signal;

const browser = findBrowser();
/** Here a missing browser skips these tests; in CI, which has one, it must not go unnoticed. */
let starts = false;
beforeAll(async () => {
  if (!browser) return;
  const root = tempDir('probe');
  fs.writeFileSync(path.join(root, 'index.html'), 'x');
  starts = await new PageViewer(browser).look(root, { path: 'index.html', screen: 'phone', steps: [], wholePage: false }, signal).then(() => true, () => false);
}, 60_000);
const inBrowser = (name: string, test: () => Promise<void>) => it(name, async (context) => {
  if (!starts && !process.env.CI) return context.skip();
  expect(starts, 'a browser that can start').toBe(true);
  await test();
});

async function run(brain: Brain, names = ['Ada'], program: string | null = browser) {
  h = await harness({ brain, browser: program });
  const conn = await h.addConnection('Fake');
  const agentIds: string[] = [];
  for (const name of names) agentIds.push(await h.addAgent(name, conn));
  const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder });
  return runEnded(h, id);
}

describe('offering the page viewer', () => {
  it('leaves the tool out, and says so, when there is no browser', async () => {
    const ended = await run((request) => ({ toolCalls: [callsMade(request).length ? finish('wait') : call('look_at_page', { path: 'index.html' })] }), ['Ada'], null);
    const first = JSON.parse(h!.fake.rawBodies[0]!);
    expect(first.tools.map((tool: any) => tool.function.name)).not.toContain('look_at_page');
    expect(first.messages[0].content).toContain('You cannot run code, open a browser or reach the internet.');
    expect(lastResult(h!.fake.requests[1]!).error).toMatch(/Unknown tool: look_at_page/);
    expect(ended.looks).toEqual([]);
  });

  it('finds an installed browser, or the one it is told to use', () => {
    const dir = tempDir('bin');
    const program = path.join(dir, 'chromium');
    fs.writeFileSync(program, '');
    expect(findBrowser({ PATH: `/nowhere:${dir}` }, 'linux')).toBe(process.platform === 'win32' ? null : program);
    expect(findBrowser({ PATH: '/nowhere' }, 'linux')).toBeNull();
    expect(findBrowser({ TOGETHERNESS_BROWSER: program }, 'linux')).toBe(program);
    expect(findBrowser({ TOGETHERNESS_BROWSER: 'none', PATH: dir }, 'linux')).toBeNull();
  });

  it('checks the steps before opening anything', () => {
    expect(lookRequest({ path: 'a.html' })).toEqual({ ok: true, request: { path: 'a.html', screen: 'desktop', steps: [], wholePage: false } });
    expect(lookRequest({ path: 'a.html', steps: [{ action: 'click', text: 'Go' }, { action: 'type', text: 'x' }] })).toMatchObject({ ok: false, error: 'Step 2 (type) needs a selector and text.' });
    expect(lookRequest({ path: 'a.html', steps: Array(11).fill({ action: 'press', key: 'Tab' }) })).toMatchObject({ ok: false });
  });

  it('counts a picture by its price, not its bytes', () => {
    const picture = (bytes: number) => estimateRequestTokens([{ content: [{ type: 'text', text: 'x' }, { type: 'image', dataBase64: 'a'.repeat(bytes) }] }], null);
    expect(picture(400_000)).toBe(picture(4));
    expect(picture(4)).toBeLessThan(2000);
  });
});

describe('looking at a page', () => {
  const look = async (files: Record<string, string>, request: Partial<LookRequest> = {}) => {
    const root = tempDir('page');
    for (const [name, content] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
      fs.writeFileSync(path.join(root, name), content);
    }
    return new PageViewer(browser!).look(root, { path: 'index.html', screen: 'phone', steps: [], wholePage: false, ...request }, signal);
  };
  const head = '<!doctype html><meta name="viewport" content="width=device-width"><title>Test</title>';

  inBrowser('carries out steps and reports what is wrong with the page', async () => {
    const seen = await look({
      'index.html': `${head}<link rel="stylesheet" href="missing.css"><button onclick="document.querySelector('p').textContent = document.querySelector('input').value">Show it</button><input><p></p><div id="wide" style="width:600px">wide</div><script src="js/app.js"></script>`,
      'js/app.js': 'console.error("careful"); nothingHere();',
    }, { steps: [{ action: 'type', selector: 'input', text: 'typed words' }, { action: 'click', text: 'Show it' }, { action: 'click', text: 'No such thing' }] });
    expect(seen.title).toBe('Test');
    expect(seen.text).toContain('typed words');
    expect([...seen.image.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    const notes = seen.notes.join('\n');
    expect(notes).toMatch(/Script error: ReferenceError: nothingHere is not defined.*js\/app\.js/);
    expect(notes).toContain('Console error: careful');
    expect(notes).toContain('Not loaded: missing.css (there is no such file)');
    expect(notes).toMatch(/scrolls sideways\. Reaching past the edge: div#wide/);
    expect(notes).toContain('Step 3 (click "No such thing") did not work');
  });

  inBrowser('says when a page only works through a web server', async () => {
    const seen = await look({ 'index.html': `${head}<p>before</p><script type="module" src="app.js"></script>`, 'app.js': 'document.querySelector("p").textContent = (await (await fetch("data.json")).json()).word;', 'data.json': '{"word":"loaded"}' });
    expect(seen.text).toContain('loaded');
    expect(seen.notes.filter((note) => /straight from disk/.test(note))).toHaveLength(2);
  });

  inBrowser('gives the page no way to the network, this computer or hidden files', async () => {
    const hits: string[] = [];
    const tcp = net.createServer((socket) => { hits.push('tcp'); socket.on('error', () => undefined); });
    const udp = dgram.createSocket('udp4').on('message', () => { hits.push('udp'); });
    await new Promise<void>((resolve) => { tcp.listen(0, '127.0.0.1', resolve); });
    await new Promise<void>((resolve) => { udp.bind(0, '127.0.0.1', resolve); });
    const port = (tcp.address() as net.AddressInfo).port;
    try {
      const seen = await look({
        '.env': 'SECRET=hidden-value',
        'index.html': `${head}<pre></pre><iframe src="http://127.0.0.1:${port}/frame"></iframe><img src="file:///etc/hostname"><link rel="preconnect" href="http://127.0.0.1:${port}"><script>
          const say = (text) => { document.querySelector('pre').textContent += text + '\\n'; };
          for (const url of ['.env', '../outside', 'http://127.0.0.1:${port}/api', 'http://localhost:${port}/api', 'https://example.com/']) fetch(url).then(async (r) => say(r.status + ' ' + await r.text()), () => say('refused ' + url));
          navigator.sendBeacon('http://127.0.0.1:${port}/beacon', 'x');
          new WebSocket('ws://127.0.0.1:${port}/socket');
          new Worker(URL.createObjectURL(new Blob(["fetch('http://127.0.0.1:${port}/worker').catch(() => 0); new WebSocket('ws://127.0.0.1:${port}/worker')"])));
          window.open('http://127.0.0.1:${port}/window');
          say('rtc ' + typeof window.RTCPeerConnection);
          const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:127.0.0.1:${udp.address().port}' }] });
          peer.createDataChannel('x'); peer.createOffer().then((offer) => peer.setLocalDescription(offer));
        </script>`,
      });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(hits).toEqual([]);
      expect(seen.text).not.toContain('hidden-value');
      expect(seen.text).toContain('rtc undefined');
      expect(seen.text).toContain('refused https://example.com/');
    } finally {
      tcp.close();
      udp.close();
    }
  });

  inBrowser('refuses paths outside the folder and files that are not pages', async () => {
    await expect(look({}, { path: '../index.html' })).rejects.toThrow(/may not contain/);
    await expect(look({}, { path: 'index.html' })).rejects.toThrow(/No file at index\.html/);
    await expect(look({ 'app.js': '' }, { path: 'app.js' })).rejects.toThrow(/not a web page/);
  });
});

describe('looking during a run', () => {
  const page = '<!doctype html><title>Hello</title><h1>Hello there</h1>';
  const steps = (parts: Array<FakeReply | ((request: FakeRequest) => FakeReply)>): Brain => {
    let at = 0;
    return (request) => { const step = parts[Math.min(at, parts.length - 1)]!; at += 1; return typeof step === 'function' ? step(request) : step; };
  };
  const pictures = (raw: string) => (JSON.parse(raw).messages as any[]).flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((part) => part.type === 'image_url');

  inBrowser('sends the picture to the model and keeps it for the user', async () => {
    const ended = await run(steps([
      { toolCalls: [write('index.html', page), call('look_at_page', { path: 'index.html', screen: 'phone' })] },
      { toolCalls: [finish('wait')] },
    ]));
    expect(pictures(h!.fake.rawBodies[1]!)).toHaveLength(1);
    expect(pictures(h!.fake.rawBodies[1]!)[0].image_url.url).toMatch(/^data:image\/jpeg;base64,/);
    expect(ended.looks).toMatchObject([{ agent: 'Ada', path: 'index.html', screen: 'phone', steps: [] }]);
    const image = await fetch(`${h!.app.url}/api/runs/${ended.run.id}/looks/${ended.looks[0].id}`);
    expect(image.headers.get('content-type')).toBe('image/jpeg');

    const zipped = await fetch(`${h!.app.url}/api/runs/${ended.run.id}/export`);
    const out = tempDir('export');
    unzipTo(Buffer.from(await zipped.arrayBuffer()), out);
    const root = path.join(out, fs.readdirSync(out)[0]!);
    expect(fs.readdirSync(path.join(root, 'looks'))).toEqual(['0001-ada-index-html-phone.jpg']);
    expect(fs.readFileSync(path.join(root, 'report.html'), 'utf8')).toContain('Ada looked at index.html (phone)');
    // The record points at the picture; its bytes are not in the text files.
    expect(fs.readFileSync(path.join(root, 'run.json'), 'utf8')).not.toContain('base64');
  });

  inBrowser('falls back to the page\'s text for a model that takes no pictures', async () => {
    let refused = 0;
    const ended = await run((request) => {
      const raw = h!.fake.rawBodies.at(-1)!;
      if (pictures(raw).length) { refused += 1; return { status: 400, error: { message: 'This model does not support image input.' } }; }
      const looks = callsMade(request).filter((name) => name === 'look_at_page').length;
      if (!looks) return { toolCalls: [write('index.html', page), call('look_at_page', { path: 'index.html' })] };
      return { toolCalls: [looks === 1 ? call('look_at_page', { path: 'index.html' }) : finish('wait')] };
    });
    expect(refused).toBe(1);
    expect(ended.agents[0].state).not.toBe('blocked');
    const conversation = JSON.stringify(h!.fake.requests.at(-1)!.messages);
    expect(conversation).toContain('your model does not take pictures. This is the text on the page.');
    expect(lastResult(h!.fake.requests.at(-1)!)).toMatchObject({ ok: true, text: expect.stringContaining('Hello there') });
  });

  inBrowser('never sends a picture to an agent whose model is known to lack vision', async () => {
    h = await harness({ browser, brain: steps([{ toolCalls: [write('index.html', page), call('look_at_page', { path: 'index.html' })] }, { toolCalls: [finish('wait')] }]) });
    const connectionId = await h.addConnection('Fake');
    const agent = await h.api('POST', '/agents', { name: 'Ada', connectionId, model: 'fake-team', capabilitiesByHand: { vision: false } });
    await runEnded(h, (await h.api('POST', '/runs', { directive: 'Build.', agentIds: [agent.id], folder: h.folder })).id);
    expect(h.fake.rawBodies.flatMap(pictures)).toEqual([]);
    expect(lastResult(h.fake.requests[1]!)).toMatchObject({ picture: expect.stringContaining('vision is not available to you'), text: expect.stringContaining('Hello there') });
  });

  inBrowser('lets a reviewer look before giving a verdict', async () => {
    const ended = await run((request) => {
      const done = callsMade(request);
      if (agentName(request) === 'Ada') return { toolCalls: done.length ? [finish('wait')] : [write('index.html', page), call('finish_turn', { action: 'propose_handoff', handoff: 'Done.' })] };
      if (!JSON.stringify(request.messages).includes('HANDOFF REVIEW')) return { delayMs: 100, toolCalls: [finish('wait')] };
      return { toolCalls: [done.includes('look_at_page') ? finish('approve_handoff') : call('look_at_page', { path: 'index.html' })] };
    }, ['Ada', 'Bo']);
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.looks.map((entry: any) => entry.agent)).toEqual(['Bo']);
  });
});
