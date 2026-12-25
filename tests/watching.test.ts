import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CodeRunner } from '../server/code.js';
import { agentName, callsMade, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { keepableType } from '../server/media.js';
import { watchRequest } from '../server/runner/tools.js';
import { describeSound, pitchAt } from '../server/sound.js';
import { findBrowser, PageViewer, type WatchRequest } from '../server/viewer.js';
import { listFiles } from '../server/workspace.js';
import { unzipTo } from '../server/zip.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const signal = new AbortController().signal;
const browser = findBrowser();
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

const RATE = 24_000;
const tone = (seconds: number, wave: (t: number) => number) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => wave(i / RATE));
const sine = (hz: number, level = 0.5) => (t: number) => level * Math.sin(2 * Math.PI * hz * t);

/** A WAV file, in plain JavaScript, for agents' programs and for the tests themselves. */
const WAV = `function wav(seconds, wave, rate = 24000) {
  const count = Math.round(seconds * rate);
  const view = new DataView(new ArrayBuffer(44 + count * 2));
  const put = (at, word) => [...word].forEach((letter, i) => view.setUint8(at + i, letter.charCodeAt(0)));
  put(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); put(8, 'WAVEfmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); put(36, 'data'); view.setUint32(40, count * 2, true);
  for (let i = 0; i < count; i += 1) view.setInt16(44 + i * 2, wave(i / rate) * 32767, true);
  return new Uint8Array(view.buffer);
}`;
const wavFile = (seconds: number, hz: number) => Buffer.from((new Function(`${WAV}; return wav(${seconds}, (t) => 0.5 * Math.sin(2 * Math.PI * ${hz} * t));`) as () => Uint8Array)());

describe('putting sound into words', () => {
  it('says when, how loud and how high', () => {
    const samples = tone(2, (t) => (t > 0.5 && t < 1 ? sine(440)(t) : t > 1.5 ? sine(880, 0.1)(t) : 0));
    expect(describeSound(samples, RATE)).toEqual(['0.5 to 1 s: peak -6 dB, about 440 Hz (A4)', '1.5 to 2 s: peak -20 dB, about 880 Hz (A5)']);
    expect(describeSound(tone(1, () => 0), RATE)).toEqual([]);
  });

  it('tells a rising pitch, noise and distortion', () => {
    const [rising] = describeSound(tone(1, (t) => 0.5 * Math.sin(2 * Math.PI * (300 * t + 300 * t * t))), RATE);
    expect(rising).toMatch(/pitch goes from about 4\d\d Hz .* to 7\d\d Hz/);
    let seed = 1;
    expect(describeSound(tone(0.5, () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647 - 0.5) * 0.6; }), RATE)[0]).toContain('no single pitch');
    expect(describeSound(tone(0.5, (t) => Math.max(-1, Math.min(1, sine(200, 3)(t)))), RATE).join()).toContain('distorted');
    for (const hz of [80, 261.6, 1500]) expect(Math.abs(pitchAt(tone(1, sine(hz)), RATE, 0.5)! / hz - 1)).toBeLessThan(0.02);
  });
});

it('checks what to watch before opening anything', () => {
  expect(watchRequest({ path: 'a.html' })).toEqual({ ok: true, request: { path: 'a.html', screen: 'desktop', steps: [], seconds: 3, during: [] } });
  expect(watchRequest({ path: 'a.html', seconds: 60 })).toMatchObject({ ok: false });
  expect(watchRequest({ path: 'a.html', while_watching: [{ action: 'press' }] })).toMatchObject({ ok: false, error: 'while_watching: Step 1 (press) needs a key.' });
  expect(watchRequest({ path: 'a.html', while_watching: [{ action: 'press', key: 'a', at: 2 }, { action: 'press', key: 'b', at: 1 }] })).toMatchObject({ ok: false });
  expect(watchRequest({ path: 'a.html', element: 'p', region: { x: 0, y: 0, width: 5, height: 5 } })).toMatchObject({ ok: false });
});

it('keeps only files whose content is what their name says', () => {
  expect(keepableType('a/jump.wav', wavFile(0.1, 440))).toBe('audio/wav');
  expect(keepableType('jump.exe', wavFile(0.1, 440))).toBeNull();
  expect(keepableType('jump.wav', Buffer.from('MZ\0\0'))).toBeNull();
  expect(keepableType('tune.mid', Buffer.from('MThd\0\0\0\x06'))).toBe('audio/midi');
});

it('sends sound to OpenAI the way its Responses API takes it, and leaves the rest alone', async () => {
  h = await harness();
  const wav = wavFile(0.1, 440).toString('base64');
  const sent: any[] = [];
  const answer = 'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[],"usage":{"input_tokens":1,"output_tokens":1}}}\n\n';
  const transport = (async (_url: unknown, init: RequestInit) => { sent.push(JSON.parse(String(init.body))); return new Response(answer, { headers: { 'Content-Type': 'text/event-stream' } }); }) as unknown as typeof fetch;
  const { providers } = h.app;
  const { id } = await h.api('POST', '/connections', { name: 'OpenAI', provider: 'openai', apiKey: 'k', capNoMore: 1, capStop: 2 });
  const row = providers.row(id)!;
  const plain = { role: 'user' as const, content: 'data:audio/ in words stays' };
  const messages = [plain, { role: 'user' as const, content: [
    { type: 'text' as const, text: 'Listen:' }, { type: 'audio' as const, mimeType: 'audio/wav', dataBase64: wav, filename: 'a.wav' }, { type: 'file' as const, mimeType: 'application/pdf', dataBase64: 'JVBERi0=', filename: 'b.pdf' },
  ] }];
  const given = providers.sendable(row, messages);
  expect(given[0]).toBe(plain);
  for await (const event of providers.handler.stream(providers.connection(row, transport), { model: 'gpt-6.3-astra', messages: given })) expect(event.type).not.toBe('error');
  expect(sent[0].input.map((item: any) => item.content)).toEqual([plain.content, [
    { type: 'input_text', text: 'Listen:' }, { type: 'input_audio', audio_url: `data:audio/wav;base64,${wav}` }, { type: 'input_file', filename: 'b.pdf', file_data: 'data:application/pdf;base64,JVBERi0=' },
  ]]);

  expect([providers.cannotSend(row, 'audio'), providers.cannotSend(row, 'audio', 'audio/mpeg'), providers.cannotSend(row, 'audio', 'audio/flac'), providers.cannotSend(row, 'video')]).toEqual([false, false, true, true]);
  const other = await h.api('POST', '/connections', { name: 'Google', provider: 'google', apiKey: 'k', capNoMore: 1, capStop: 2 });
  expect(providers.cannotSend(providers.row(other.id)!, 'video')).toBe(false);
});

describe('watching a page', () => {
  const watch = async (files: Record<string, string | Buffer>, request: Partial<WatchRequest> = {}) => {
    const root = tempDir('watch');
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(root, name), content);
    return new PageViewer(browser!).watch(root, { path: 'index.html', screen: 'small_phone', steps: [], seconds: 2, during: [], ...request }, signal);
  };
  const head = '<!doctype html><meta name="viewport" content="width=device-width"><title>Test</title>';

  inBrowser('shows movement and hears notes that a key sets off', async () => {
    const seen = await watch({ 'index.html': `${head}<div id="ball" style="position:absolute;top:50px;left:0;width:40px;height:40px;background:red"></div><script>
      let audio;
      addEventListener('keydown', (event) => {
        if (event.repeat) return;
        document.title = 'Held';
        ball.animate([{ left: '0' }, { left: '250px' }], { duration: 600, fill: 'forwards' });
        audio = audio || new AudioContext();
        const note = audio.createOscillator();
        note.frequency.value = 660;
        const quiet = audio.createGain();
        quiet.gain.value = 0.25;
        note.connect(quiet).connect(audio.destination);
        note.start();
        note.stop(audio.currentTime + 0.5);
        const pressed = performance.now();
        note.onended = () => { document.body.append(' note over after ' + Math.round(performance.now() - pressed) + ' ms '); };
      });
      addEventListener('keyup', () => { document.body.append('let go'); });
    </script>` }, { seconds: 3, during: [{ action: 'press', key: 'ArrowRight', at: 0.6, hold: 0.3 }] });
    expect([...seen.image.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    expect(seen.frames).toBeGreaterThan(5);
    expect(seen.movement).toMatch(/^The screen was changing from 0\.[4-9]/);
    expect(seen.text).toContain('let go');
    expect(seen.sound).toHaveLength(1);
    expect(seen.sound![0]).toMatch(/^[\d.]+ to [\d.]+ s: peak -1\d dB, about 6[56]\d Hz \(E5\)$/);
    const [from, to] = seen.sound![0]!.match(/[\d.]+/g)!.map(Number) as [number, number];
    // Never before the key, and as long as the note. A busy machine can take a while to begin with sound, so its place in the recording is compared with when the page says it was over.
    expect(from).toBeGreaterThanOrEqual(0.5);
    expect(Math.abs(to - from - 0.5)).toBeLessThanOrEqual(0.15);
    const over = 0.6 + Number(/note over after (\d+) ms/.exec(seen.text)![1]) / 1000;
    expect(Math.abs(to - over), `heard until ${to} s, over at ${over} s`).toBeLessThanOrEqual(0.4);
    expect(seen.wav!.toString('latin1', 0, 4)).toBe('RIFF');
    expect([...seen.clip!.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(seen.notes.join()).not.toContain('before anyone had clicked');
  });

  inBrowser('hears sound files, at their volume and once, and says when a visitor would not', async () => {
    const seen = await watch({
      'index.html': `${head}<p>still</p><script>
        const sound = new Audio('beep.wav');
        sound.volume = 0.5;
        const audio = new AudioContext();
        const other = new Audio('high.wav');
        audio.createMediaElementSource(other).connect(audio.destination);
        setTimeout(() => sound.play(), 300);
        setTimeout(() => other.play(), 1300);
      </script>`,
      'beep.wav': wavFile(0.4, 440), 'high.wav': wavFile(0.4, 880),
    }, { seconds: 2.5 });
    expect(seen.movement).toBe('Nothing on the screen changed.');
    expect(seen.sound).toHaveLength(2);
    expect(seen.sound![0]).toMatch(/peak -1[1-3] dB, about 4[34]\d Hz \(A4\)/);
    expect(seen.sound![1]).toMatch(/peak -[5-7] dB, about 8[78]\d Hz \(A5\)/);
    expect(seen.notes.join()).toContain('before anyone had clicked');
  });

  inBrowser('watches one element where it is, on a silent page', async () => {
    const seen = await watch({ 'index.html': `${head}<div style="height:1500px"></div><canvas id="c" width="100" height="50"></canvas>` }, { element: '#c', seconds: 0.5 });
    expect(seen.notes.join()).toMatch(/Shows only the 100x5\d? pixels/);
    expect(seen).toMatchObject({ sound: [], wav: null });
    expect(seen.clip).not.toBeNull();
  });
});

describe('keeping files that programs make', () => {
  inBrowser('brings back what was asked for, and nothing from a program that failed', async () => {
    const root = tempDir('keep');
    const code = new CodeRunner({ names: () => [], pythonDir: null, jsDir: root, available: { javascript: { roots: {}, packages: {} } } } as any, new PageViewer(browser!));
    const run = (source: string, keep: string[]) => code.run(root, listFiles(root).files, { code: source, language: 'javascript', args: [], keep }, 500_000, signal);
    const ran = await run("saveFile('./out/a.txt', 'hé'); saveFile('b.bin', new Uint8Array([0, 255])); await saveFile('c.txt', 'x');", ['out/a.txt', 'b.bin', 'none.txt']);
    expect(ran).toMatchObject({ error: null, written: ['b.bin', 'c.txt', 'out/a.txt'] });
    expect(ran.kept.map((file) => [file.path, [...file.data]])).toEqual([['out/a.txt', [104, 0xc3, 0xa9]], ['b.bin', [0, 255]]]);
    expect(await run("await saveFile('a.txt', 'x'); throw new Error('no');", ['a.txt'])).toMatchObject({ kept: [], written: ['a.txt'] });
    expect((await run("await saveFile('a.txt', 5);", ['a.txt'])).error).toContain('saveFile takes');
    expect((await run("await saveFile('a.txt', new Uint8Array(11 * 1024 * 1024));", ['a.txt'])).notes.join()).toContain('larger than 10 MB');
  });

  const last = (request: FakeRequest) => JSON.parse(String(request.messages.filter((message) => message.role === 'tool').at(-1)!.content));
  const make = (name: string, hz: number, more: Record<string, unknown> = {}) => call('run_code', { language: 'javascript', code: `${WAV}\nawait saveFile(${JSON.stringify(name)}, wav(0.5, (t) => 0.5 * Math.sin(2 * Math.PI * ${hz} * t)));`, keep: [name], ...more });

  inBrowser('puts sounds in the folder, tells teammates, and leaves them out of history', async () => {
    const results: any[] = [];
    const script = [
      () => make('sounds/jump.wav', 440), () => make('sounds/jump.wav', 660), () => make('mine.wav', 440), () => make('notes.txt', 440), () => make('../out.wav', 440),
      () => call('run_code', { language: 'javascript', code: "await saveFile('data.json', '{}');", keep: ['data.json'] }),
      () => call('read_media', { path: 'sounds/jump.wav' }),
      () => call('post_message', { body: 'Made it.', mentions: ['Bo'] }),
      () => call('finish_turn', { action: 'wait' }),
    ];
    const brain: Brain = (request) => {
      if (agentName(request) !== 'Ada') return { toolCalls: [call('finish_turn', { action: 'wait' })] };
      const done = callsMade(request).length;
      if (done) results[done - 1] ??= last(request);
      return { toolCalls: [(script[done] ?? script.at(-1)!)()] };
    };
    h = await harness({ brain, browser });
    fs.writeFileSync(path.join(h.folder, 'mine.wav'), wavFile(0.2, 300));
    const conn = await h.addConnection('Fake');
    const ada = (await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'fake-team', capabilitiesByHand: { audio: true, vision: true } })).id;
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [ada, await h.addAgent('Bo', conn)], folder: h.folder, runCode: true });
    const state = await runEnded(h, id);

    expect(results[0].files_kept).toEqual([{ path: 'sounds/jump.wav', revision: expect.any(String), bytes: 24_044 }]);
    expect(results[1].files_kept).toHaveLength(1);
    // The user's own, which could not be brought back.
    expect(results[2].not_kept[0].why).toMatch(/could not be brought back/);
    expect(fs.readFileSync(path.join(h.folder, 'mine.wav')).equals(wavFile(0.2, 300))).toBe(true);
    expect(results[3].not_kept[0].why).toMatch(/another ending/);
    expect(results[4].error).toMatch(/may not contain/);
    expect(results[5].files_kept[0].path).toBe('data.json');
    expect(results[6]).toMatchObject({ ok: true, type: 'audio/wav' });

    expect(state.files.map((file: any) => file.path)).toEqual(['data.json']);
    expect(state.made).toMatchObject([{ path: 'sounds/jump.wav', agent: 'Ada', type: 'audio/wav', there: true }]);
    const bo = h.fake.requests.filter((request) => agentName(request) === 'Bo').map((request) => JSON.stringify(request.messages)).join();
    expect(bo).toContain('sounds/jump.wav: made with a program by Ada (audio/wav, 23 KB)');

    const url = `${h.app.url}/api/runs/${id}/made/${state.made[0].id}`;
    const part = await fetch(url, { headers: { Range: 'bytes=0-3' } });
    expect([part.status, part.headers.get('content-range'), await part.text()]).toEqual([206, 'bytes 0-3/24044', 'RIFF']);
    const unpacked = tempDir('export');
    unzipTo(Buffer.from(await (await fetch(`${h.app.url}/api/runs/${id}/export`)).arrayBuffer()), unpacked);
    const [top] = fs.readdirSync(unpacked);
    expect(fs.readFileSync(path.join(unpacked, top!, 'files', 'sounds', 'jump.wav')).length).toBe(24_044);

    fs.rmSync(path.join(h.folder, 'sounds/jump.wav'));
    expect((await h.api('GET', `/runs/${id}`)).made[0].there).toBe(false);
    expect((await fetch(url)).status).toBe(404);
  });

  inBrowser('gives a model that hears the sound, and any other the words', async () => {
    const page = '<!doctype html><title>Beep</title><script>const a = new AudioContext(); const o = a.createOscillator(); o.connect(a.destination); o.start();</script>';
    const brain: Brain = (request) => ({ toolCalls: [[
      call('write_file', { path: `${agentName(request)}.html`, content: page }), call('watch_page', { path: `${agentName(request)}.html`, seconds: 0.6, screen: 'small_phone' }), call('finish_turn', { action: 'wait' }),
    ][Math.min(2, callsMade(request).length)]!] });
    h = await harness({ brain, browser });
    const conn = await h.addConnection('Fake');
    const agentIds: string[] = [];
    for (const [name, audio] of [['Ada', true], ['Bo', false]] as const) agentIds.push((await h.api('POST', '/agents', { name, connectionId: conn, model: 'fake-team', capabilitiesByHand: { audio, vision: true } })).id);
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder });
    const state = await runEnded(h, id);
    const sent = (name: string) => JSON.stringify(h!.fake.requests.filter((request) => agentName(request) === name).at(-1)!.messages);
    expect(sent('Ada')).toContain('"input_audio"');
    expect(sent('Bo')).not.toContain('"input_audio"');
    for (const name of ['Ada', 'Bo']) {
      expect(sent(name)).toContain('image_url');
      expect(sent(name)).toMatch(/about 4[34]\d Hz \(A4\)/);
    }
    expect(state.looks).toHaveLength(2);
    expect(state.looks[0]).toMatchObject({ seconds: 0.6, clip: true });
    const clip = await fetch(`${h.app.url}/api/runs/${id}/looks/${state.looks[0].id}/clip`);
    expect(clip.headers.get('content-type')).toBe('video/webm');
    expect((await clip.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  });
});
