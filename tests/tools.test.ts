import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { agentName, callsMade, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { mediaType } from '../server/media.js';
import { estimateRequestTokens } from '../server/usage.js';
import { findBrowser, PageViewer } from '../server/viewer.js';
import { BoundaryError, ConflictError, FileError, Workspace } from '../server/workspace.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

const ada = { id: 'a', name: 'Ada' };
const bo = { id: 'b', name: 'Bo' };

/** A small PDF with one line of text on each page. */
function makePdf(lines: string[]): Buffer {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${lines.length} /Kids [${lines.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const [i, line] of lines.entries()) {
    const stream = `BT /F1 24 Tf 72 700 Td (${line}) Tj ET`;
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`, `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  }
  let out = '%PDF-1.4\n%\xff\xff\xff\xff\n';
  const at = objects.map((body, i) => { const start = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return start; });
  const table = out.length;
  out += `xref\n0 ${at.length + 1}\n0000000000 65535 f \n${at.map((start) => `${String(start).padStart(10, '0')} 00000 n \n`).join('')}trailer << /Size ${at.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const WAV = Buffer.concat([Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'), Buffer.alloc(60)]);

describe('the working folder', () => {
  let root: string;
  let db: Db;
  let ws: Workspace;
  beforeEach(() => {
    root = tempDir('tools');
    db = new Db(':memory:');
    ws = new Workspace(db, 'run', root);
  });
  afterEach(() => db.close());

  it('moves a file, keeps its history, and restores both ends', () => {
    fs.writeFileSync(path.join(root, 'old.txt'), 'one');
    const { revision } = ws.read('old.txt');
    expect(() => ws.move(ada, 'old.txt', 'new/name.txt', 'stale')).toThrow(ConflictError);
    expect(() => ws.move(ada, 'old.txt', '../out.txt', revision)).toThrow(BoundaryError);
    expect(() => ws.move(ada, 'old.txt', '.env', revision)).toThrow(BoundaryError);
    expect(ws.move(ada, 'old.txt', 'new/name.txt', revision)).toEqual({ from: 'old.txt', to: 'new/name.txt', revision });
    expect(fs.existsSync(path.join(root, 'old.txt'))).toBe(false);
    expect(ws.read('new/name.txt').content).toBe('one');

    ws.write(ada, 'taken.txt', 'x', undefined);
    expect(() => ws.move(ada, 'new/name.txt', 'taken.txt', revision)).toThrow(/already exists\. Nothing was moved/);
    expect(ws.versions('old.txt').versions.map(({ what, by }) => [what, by])).toEqual([['before the run', null], ['moved to new/name.txt', 'Ada']]);
    expect(ws.versions('new/name.txt').versions).toMatchObject([{ revision, what: 'moved from old.txt', by: 'Ada' }]);

    expect(ws.restore(null, false).map(({ path: file, status }) => [file, status])).toEqual([['new/name.txt', 'removed'], ['old.txt', 'restored'], ['taken.txt', 'removed']]);
    expect(fs.readFileSync(path.join(root, 'old.txt'), 'utf8')).toBe('one');
  });

  it('moves a file back to where it was', () => {
    const { revision } = ws.write(ada, 'a.txt', 'x', undefined);
    ws.move(ada, 'a.txt', 'b.txt', revision);
    ws.move(bo, 'b.txt', 'a.txt', revision);
    expect(ws.changedFiles().map((file) => [file.path, file.deleted, file.disk])).toEqual([['a.txt', false, 'as_written'], ['b.txt', true, 'as_written']]);
  });

  it('does not move what its records could not restore', () => {
    fs.writeFileSync(path.join(root, 'a.png'), PNG);
    expect(() => ws.move(ada, 'a.png', 'b.png', ws.list().files[0]!.revision)).toThrow(/not a text file/);
    expect(fs.existsSync(path.join(root, 'a.png'))).toBe(true);
  });

  it('searches text files by line', () => {
    ws.write(ada, 'src/a.js', 'let total = 1;\r\nTOTAL += cost(a.b);\n', undefined);
    ws.write(ada, 'src/b.js', `${'x'.repeat(500)}total${'y'.repeat(500)}`, undefined);
    ws.write(ada, 'srcs.txt', 'total', undefined);
    fs.writeFileSync(path.join(root, '.env'), 'total=secret');
    fs.writeFileSync(path.join(root, 'a.png'), Buffer.concat([PNG, Buffer.from('total')]));
    const find = (query: string, more = {}) => ws.search({ query, regex: false, matchCase: false, ...more });
    expect(find('total').matches.map(({ path: file, line }) => `${file}:${line}`)).toEqual(['src/a.js:1', 'src/a.js:2', 'src/b.js:1', 'srcs.txt:1']);
    expect(find('total', { path: 'src' }).files).toBe(2);
    expect(find('TOTAL', { matchCase: true }).matches).toEqual([{ path: 'src/a.js', line: 2, text: 'TOTAL += cost(a.b);' }]);
    expect(find('a.b)').matches).toHaveLength(1);
    expect(find('^let \\w+', { regex: true }).matches).toHaveLength(1);
    expect(find('total', { path: 'src/b.js' }).matches[0]!.text).toMatch(/^…x+totaly+…$/);
    expect(() => find('(', { regex: true })).toThrow(/not a valid regular expression/);
    expect(() => find('x', { path: '../' })).toThrow(BoundaryError);
    ws.write(ada, 'many.txt', 'hit\n'.repeat(150), undefined);
    expect(find('hit')).toMatchObject({ more: true, matches: { length: 100 } });
  });

  it('stops a search whose expression would never finish', () => {
    ws.write(ada, 'a.txt', `${'a'.repeat(60)}!`, undefined);
    const started = Date.now();
    expect(() => ws.search({ query: '^(a+)+$', regex: true, matchCase: false })).toThrow(/took too long/);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('knows versions from outside the run, and says so', () => {
    fs.writeFileSync(path.join(root, 'a.txt'), '1');
    const first = ws.read('a.txt').revision;
    expect(ws.versions('a.txt').versions).toMatchObject([{ revision: first, what: 'as it is; not changed in this run' }]);
    ws.write(ada, 'a.txt', '2', first);
    fs.writeFileSync(path.join(root, 'a.txt'), '3');
    const outside = ws.read('a.txt').revision;
    expect(ws.versions('a.txt').versions.map((version) => version.what)).toEqual(['before the run', 'rewrote', 'changed outside the run']);
    ws.write(bo, 'a.txt', '4', outside);
    expect(ws.textAt('a.txt', first)).toBe('1');
    expect(ws.textAt('a.txt', outside)).toBe('3');
    expect(() => ws.textAt('a.txt', 'nope')).toThrow(FileError);
  });

  it('tells media by its content, and points read_file at the right tool', () => {
    expect(mediaType(makePdf(['x']))).toEqual({ kind: 'file', mime: 'application/pdf' });
    expect(mediaType(PNG)?.mime).toBe('image/png');
    expect(mediaType(WAV)?.kind).toBe('audio');
    expect(mediaType(Buffer.from([0xff, 0xfb, 0x90, 0x00]))?.mime).toBe('audio/mpeg');
    expect(mediaType(Buffer.from('\0\0\0\x20ftypisom', 'latin1'))?.mime).toBe('video/mp4');
    expect(mediaType(Buffer.from('\0\0\0\x20ftypM4A ', 'latin1'))?.mime).toBe('audio/mp4');
    expect(mediaType(Buffer.from('\0\0\0\x20ftypheic', 'latin1'))).toBeNull();
    for (const text of ['', 'hello', '<svg/>', 'RIFF raff']) expect(mediaType(Buffer.from(text)), text).toBeNull();
    fs.writeFileSync(path.join(root, 'doc.pdf'), makePdf(['x']));
    expect(() => ws.read('doc.pdf')).toThrow(/not a text file\. Use read_media/);
    fs.writeFileSync(path.join(root, 'big.png'), Buffer.concat([PNG, Buffer.alloc(4 * 1024 * 1024)]));
    expect(() => ws.media('big.png')).toThrow(/4\.0 MB; the most that can be opened is 3\.5 MB/);
    expect(() => ws.media('../x.pdf')).toThrow(BoundaryError);
  });
});

describe('the tools in a run', () => {
  let h: Harness | undefined;
  afterEach(async () => {
    await h?.close();
    h = undefined;
  });
  const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
  const wait = { toolCalls: [call('finish_turn', { action: 'wait' })] };
  const results = (request: FakeRequest) => request.messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(String(message.content)));
  const parts = (raw: string) => (JSON.parse(raw).messages as any[]).flatMap((message) => (Array.isArray(message.content) ? message.content : [])).filter((part) => part.type !== 'text');
  const inOrder = (...replies: Array<FakeReply | ((request: FakeRequest) => FakeReply)>): Brain => {
    let at = 0;
    return (request) => { const reply = replies[Math.min(at, replies.length - 1)]!; at += 1; return typeof reply === 'function' ? reply(request) : reply; };
  };
  async function solo(brain: Brain, files: Record<string, Buffer | string>, can: Record<string, boolean>, browser: string | null = null) {
    h = await harness({ brain, browser });
    for (const [name, data] of Object.entries(files)) fs.writeFileSync(path.join(h.folder, name), data);
    const connectionId = await h.addConnection('Fake');
    const agent = await h.api('POST', '/agents', { name: 'Ada', connectionId, model: 'fake-team', capabilitiesByHand: can });
    return runEnded(h, (await h.api('POST', '/runs', { directive: 'Build.', agentIds: [agent.id], folder: h.folder })).id);
  }

  it('sends pictures, sound, video and PDFs as they are to a model that takes them', async () => {
    const pdf = makePdf(['x']);
    const open = (name: string) => call('read_media', { path: name });
    await solo(inOrder({ toolCalls: [open('a.png'), open('a.wav'), open('a.mp4'), open('a.pdf'), open('a.png')] }, wait), { 'a.png': PNG, 'a.wav': WAV, 'a.mp4': Buffer.from('\0\0\0\x20ftypisom0000', 'latin1'), 'a.pdf': pdf }, { vision: true, audio: true, video: true, documents: true });
    expect(parts(h!.fake.rawBodies[1]!)).toMatchObject([
      { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG.toString('base64')}` } },
      { type: 'input_audio', input_audio: { data: WAV.toString('base64'), format: 'wav' } },
      { type: 'video_url' },
      { type: 'file', file: { filename: 'a.pdf', file_data: `data:application/pdf;base64,${pdf.toString('base64')}` } },
    ]);
    expect(results(h!.fake.requests[1]!)[4].error).toMatch(/At most 4 pictures or files/);
  });

  it('refuses what a model is known not to take', async () => {
    await solo(inOrder({ toolCalls: [call('read_media', { path: 'a.wav' }), call('read_media', { path: 'a.pdf' }), call('read_media', { path: 'note.txt' })] }, wait), { 'a.wav': WAV, 'a.pdf': makePdf(['x']), 'note.txt': 'hi' }, { audio: false, documents: false });
    const errors = results(h!.fake.requests[1]!).map((result) => result.error);
    expect(errors[0]).toBe('a.wav (audio/wav, 1 KB) was not opened: your model does not take audio.');
    expect(errors[1]).toMatch(/no browser to read the file with/);
    expect(errors[2]).toMatch(/Use read_file for text/);
    expect(h!.fake.rawBodies.flatMap(parts)).toEqual([]);
  });

  it('takes back only the kind of file the provider refused', async () => {
    const ended = await solo((request) => {
      const sent = parts(h!.fake.rawBodies.at(-1)!);
      if (sent.some((part) => part.type === 'input_audio')) return { status: 400, error: { message: 'This model does not support audio input.' } };
      const opened = callsMade(request).filter((name) => name === 'read_media').length;
      return opened === 0 ? { toolCalls: [call('read_media', { path: 'a.png' }), call('read_media', { path: 'a.wav' })] } : opened === 2 ? { toolCalls: [call('read_media', { path: 'a.wav' })] } : wait;
    }, { 'a.png': PNG, 'a.wav': WAV }, {});
    expect(ended.agents[0].state).not.toBe('blocked');
    const last = h!.fake.rawBodies.at(-1)!;
    expect(parts(last)).toMatchObject([{ type: 'image_url' }]);
    expect(last).toContain('(not shown: your model does not take audio.)');
    expect(results(h!.fake.requests.at(-1)!).at(-1).error).toMatch(/does not take audio/);
  });

  it('counts a file by its price, not its bytes', async () => {
    expect(estimateRequestTokens([{ content: [{ type: 'file', dataBase64: 'a'.repeat(4_000_000) }] }], null)).toBeLessThan(2000);
  });

  it('closes the oldest files when too much is open', async () => {
    const big = Buffer.concat([WAV, Buffer.alloc(6 * 1024 * 1024)]);
    // The stand-in would charge for every byte, and reach the spending cap.
    const open = (name: string) => ({ toolCalls: [call('read_media', { path: name })], usage: { prompt_tokens: 100, completion_tokens: 10 } });
    await solo(inOrder(open('1.wav'), open('2.wav'), open('3.wav'), wait), { '1.wav': big, '2.wav': big, '3.wav': big }, { audio: true });
    const last = h!.fake.rawBodies.at(-1)!;
    expect(parts(last)).toHaveLength(2);
    expect(last).toContain('The file 1.wav: (closed to make room for another file; open it again if you need it)');
  });

  it('tells a teammate about a move, and that it already knows the content', async () => {
    let told = '';
    let boTurns = 0;
    h = await harness({
      brain: (request) => {
        const done = callsMade(request);
        if (agentName(request) === 'Ada') {
          if (!done.length) return { toolCalls: [call('write_file', { path: 'a.txt', content: 'x\ny\n' }), call('post_message', { body: 'look', mentions: ['Bo'] })] };
          if (!done.includes('move_file')) return { delayMs: 400, toolCalls: [call('move_file', { path: 'a.txt', to: 'b.txt', base_revision: results(request)[0].revision }), call('post_message', { body: 'moved', mentions: ['Bo'] })] };
          return wait;
        }
        boTurns += 1;
        told = JSON.stringify(request.messages);
        return done.includes('read_file') || !told.includes('a.txt') ? wait : { toolCalls: [call('read_file', { path: 'a.txt' })] };
      },
    });
    const connection = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [await h.addAgent('Ada', connection), await h.addAgent('Bo', connection)], folder: h.folder, limits: { openingSeconds: 1, secondChanceSeconds: 1 } });
    await runEnded(h, id);
    expect(boTurns).toBeGreaterThan(1);
    expect(told).toContain('a.txt: moved to b.txt by Ada');
    expect(told).toContain('b.txt: moved from a.txt by Ada; you have seen this version');
  });

  it('lists and compares versions, and searches', async () => {
    await solo(inOrder(
      { toolCalls: [call('write_file', { path: 'a.txt', content: 'one\ntwo\n' })] },
      (request) => ({ toolCalls: [call('edit_file', { path: 'a.txt', base_revision: results(request)[0].revision, edits: [{ old_text: 'two', new_text: '2' }] }), call('compare_versions', { path: 'a.txt' })] }),
      (request) => ({ toolCalls: [call('compare_versions', { path: 'a.txt', from: results(request)[2].versions[0].revision, to: null }), call('compare_versions', { path: 'a.txt', from: 'zzz' }), call('compare_versions', { path: 'none.txt' }), call('search_files', { query: 'ONE', path: null })] }),
      wait,
    ), {}, {});
    const [, , list, diff, unknown, missing, found] = results(h!.fake.requests.at(-1)!);
    expect(list.versions.map((version: any) => version.what)).toEqual(['created by Ada', 'edited by Ada']);
    expect(diff.changes).toContain('-two\n+2');
    expect(unknown.error).toMatch(/no revision zzz/);
    expect(missing.error).toMatch(/No file at none\.txt/);
    expect(found).toMatchObject({ ok: true, matches: [{ path: 'a.txt', line: 1, text: 'one' }], files_searched: 1 });
  });

  const program = findBrowser();
  const signal = new AbortController().signal;
  const inBrowser = (name: string, test: () => Promise<void>) => it(name, async (context) => {
    const starts = !!program && await new PageViewer(program).pdf(makePdf(['x']), 1, signal).then(() => true, () => false);
    if (!starts && !process.env.CI) return context.skip();
    expect(starts, 'a browser that can start').toBe(true);
    await test();
  });

  inBrowser('reads a PDF for a model that does not take them', async () => {
    const pdf = makePdf(['first line', 'two', 'three', 'four', 'fifth line']);
    const ended = await solo(inOrder({ toolCalls: [call('read_media', { path: 'a.pdf' }), call('read_media', { path: 'a.pdf', from_page: 5 }), call('read_media', { path: 'a.pdf', from_page: 6 }), call('read_media', { path: 'bad.pdf' })] }, wait), { 'a.pdf': pdf, 'bad.pdf': '%PDF-1.4 nothing' }, { documents: false, vision: true }, program);
    const [first, second, past, bad] = results(h!.fake.requests[1]!);
    expect(first).toMatchObject({ pages: 5, shown: 'pages 1 to 4', text: expect.stringContaining('--- page 1 ---\nfirst line\n'), next: 'Pass from_page 5 for more.' });
    expect(second).toMatchObject({ shown: 'page 5', text: expect.stringContaining('fifth line') });
    expect(past.error).toBe('There is no page 6: the last one is 5.');
    expect(bad.error).toBe('This file could not be read as a PDF.');
    expect(parts(h!.fake.rawBodies[1]!).map((part) => part.type)).toEqual(['image_url', 'image_url']);
    expect(ended.looks).toMatchObject([{ screen: 'pdf', notes: ['Shows pages 1 to 4 of 5.'] }, { screen: 'pdf' }]);
  });

  inBrowser('gives the text of a PDF its provider refused after all', async () => {
    const ended = await solo((request) => {
      if (parts(h!.fake.rawBodies.at(-1)!).some((part) => part.type === 'file')) return { status: 400, error: { message: 'Invalid content type.' } };
      return callsMade(request).length ? wait : { toolCalls: [call('read_media', { path: 'a.pdf' })] };
    }, { 'a.pdf': makePdf(['first line']) }, { documents: true }, program);
    expect(ended.agents[0].state).not.toBe('blocked');
    expect(JSON.stringify(h!.fake.requests.at(-1)!.messages)).toContain('your model does not take PDF files. This is the text in it.)\\n--- page 1 ---\\nfirst line');
  });
});
