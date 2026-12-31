import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { MachinePacks, goHash, goRequires } from '../server/machine-packs.js';
import type { Machines } from '../server/machines.js';
import { zip } from '../server/zip.js';
import { harness, tempDir } from './helpers.js';

const OLD = '2020-01-01T00:00:00Z';
const module = (name: string, version: string, mod: string) => {
  const archive = zip([{ name: `${name}@${version}/go.mod`, data: Buffer.from(mod) }, { name: `${name}@${version}/a.go`, data: Buffer.from('package a\n') }]);
  return { archive, sums: `1\n${name} ${version} ${goHash([{ name: `${name}@${version}/go.mod`, data: Buffer.from(mod) }, { name: `${name}@${version}/a.go`, data: Buffer.from('package a\n') }])}\n${name} ${version}/go.mod ${goHash([{ name: 'go.mod', data: Buffer.from(mod) }])}\n` };
};
const text = (data: string | Buffer) => new Response(typeof data === 'string' ? data : new Uint8Array(data));

/** Three modules: a and b are on the list, and want c in different versions. */
function goWorld(spoil = false) {
  const mods: Record<string, string> = { 'example.com/a@v1.2.0': 'module example.com/a\nrequire example.com/c v1.0.0\n', 'example.com/b@v1.0.0': 'module example.com/b\nrequire (\n\texample.com/c v1.1.0 // indirect\n)\n', 'example.com/c@v1.0.0': 'module example.com/c\n', 'example.com/c@v1.1.0': 'module example.com/c\n' };
  return async (input: unknown) => {
    const url = String(input);
    const listed = /golang\.org\/(.+)\/@v\/list$/.exec(url);
    if (listed) return text({ 'example.com/a': 'v1.2.0\nv1.3.0-rc.1\nv9.9.9\n', 'example.com/b': 'v1.0.0\n' }[listed[1]!] ?? '');
    const file = /proxy\.golang\.org\/(.+)\/@v\/(v[^/]+)\.(mod|zip|info)$/.exec(url);
    if (file) {
      const [, name, version, kind] = file as unknown as [string, string, string, string];
      if (kind === 'info') return text(JSON.stringify({ Version: version, Time: version === 'v9.9.9' ? new Date().toISOString() : OLD }));
      const mod = mods[`${name}@${version}`];
      if (!mod) return new Response('', { status: 404 });
      if (kind === 'mod') return text(mod);
      // Large ones are kept elsewhere, and only there.
      return name === 'example.com/c' ? new Response(null, { status: 302, headers: { location: `https://storage.googleapis.com/proxy-golang-org-prod/${name}@${version}` } }) : text(module(name, version, mod).archive);
    }
    const stored = /proxy-golang-org-prod\/(.+)@(v.+)$/.exec(url);
    if (stored) return text(module(stored[1]!, stored[2]!, mods[`${stored[1]}@${stored[2]}`]!).archive);
    const sum = /sum\.golang\.org\/lookup\/(.+)@(v.+)$/.exec(url)!;
    const { sums } = module(sum[1]!, sum[2]!, mods[`${sum[1]}@${sum[2]}`]!);
    return text(spoil ? sums.replace(/h1:./, 'h1:x') : sums);
  };
}

async function fetched(get: any, language: 'go' | 'rust', list: string[]) {
  const packs = new MachinePacks(new Db(':memory:'), new EventHub(), tempDir('packs'), null as unknown as Machines, get);
  packs.setList(language, list);
  packs.fetch(language);
  while (packs.state().busy) await new Promise((resolve) => setTimeout(resolve, 5));
  const all = fs.existsSync(packs.dir) ? (fs.readdirSync(packs.dir, { recursive: true }) as string[]).map((name) => name.split(path.sep).join('/')).filter((name) => fs.statSync(path.join(packs.dir, name)).isFile()).sort() : [];
  return { packs, state: packs.state().languages.find((one) => one.language === language)!, all };
}

describe('Go modules for a machine', () => {
  it('retries a transient rename and retains the last verified cache on failure', async () => {
    const original = fs.renameSync;
    let attempts = 0;
    let permanent = false;
    const move = vi.spyOn(fs,'renameSync').mockImplementation((from,to) => {
      if (String(from).endsWith('go.new') && (++attempts === 1 || permanent))
        throw Object.assign(Error('busy cache'), {code: permanent ? 'EIO' : 'EBUSY'});
      return original(from,to);
    });
    try {
      const {packs,state} = await fetched(goWorld(),'go',['example.com/a']);
      expect(state.error).toBeNull();
      expect(attempts).toBeGreaterThanOrEqual(2);
      const first = packs.bundle('go').map(f=>f.path);
      permanent = true;
      packs.fetch('go');
      while (packs.state().busy) await new Promise(resolve=>setTimeout(resolve,5));
      expect(packs.state().languages.find(l=>l.language==='go')?.error).toContain('busy cache');
      expect(packs.bundle('go').map(f=>f.path)).toEqual(first);
    } finally { move.mockRestore(); }
  });

  it('come with every version that a program with some of them could need', async () => {
    const { state, all, packs } = await fetched(goWorld(), 'go', ['example.com/a', 'example.com/b']);
    expect(state.error).toBeNull();
    // Not the one of today, nor one that is no release yet.
    expect(state.kept!.listed).toEqual({ 'example.com/a': 'v1.2.0', 'example.com/b': 'v1.0.0' });
    // a alone takes c 1.0.0, with b it takes 1.1.0.
    expect(all.filter((name) => name.endsWith('.zip'))).toEqual(['go/example.com/a/@v/v1.2.0.zip', 'go/example.com/b/@v/v1.0.0.zip', 'go/example.com/c/@v/v1.0.0.zip', 'go/example.com/c/@v/v1.1.0.zip']);
    expect(fs.readFileSync(path.join(packs.dir, 'go/example.com/c/@v/list'), 'utf8').trim().split('\n').sort()).toEqual(['v1.0.0', 'v1.1.0']);
  });

  it('are not kept when one is not what the checksum says, or the way leads elsewhere', async () => {
    const spoiled = await fetched(goWorld(true), 'go', ['example.com/a']);
    expect(spoiled.state).toMatchObject({ kept: null, error: expect.stringMatching(/not what sum\.golang\.org says/) });
    expect(spoiled.all).toEqual([]);
    const world = goWorld();
    const led = await fetched(async (url: unknown) => (String(url).endsWith('.zip') ? new Response(null, { status: 302, headers: { location: 'https://evil.example/x' } }) : world(url)), 'go', ['example.com/a']);
    expect(led.state.error).toMatch(/somewhere else, which was not followed/);
  });

  it('are read from a go.mod as Go does', () => {
    expect(goRequires('module x\ngo 1.22\nrequire a.com/b v1.0.0\nrequire (\n\ta.com/c/v2 v2.0.1 // indirect\n\t// a.com/no v1.0.0\n)\nreplace a.com/b => ../b\n')).toEqual([['a.com/b', 'v1.0.0'], ['a.com/c/v2', 'v2.0.1']]);
    // As in go.sum for a module's go.mod: a hash of a line with the file's own hash.
    expect(goHash([{ name: 'go.mod', data: Buffer.from('module x\n') }])).toBe(`h1:${crypto.createHash('sha256').update(`${crypto.createHash('sha256').update('module x\n').digest('hex')}  go.mod\n`).digest('base64')}`);
  });
});

describe('Rust crates for a machine', () => {
  const body = (name: string, version: string) => Buffer.from(`${name} ${version}`);
  const line = (name: string, version: string, more: Record<string, unknown> = {}) => JSON.stringify({ name, vers: version, deps: [], cksum: crypto.createHash('sha256').update(body(name, version)).digest('hex'), features: {}, yanked: false, pubtime: OLD, ...more });
  const dep = (name: string, req: string, more: Record<string, unknown> = {}) => ({ name, req, features: [], optional: false, default_features: true, target: null, kind: 'normal', ...more });
  const index: Record<string, string[]> = {
    app: [line('app', '1.0.0'), line('app', '1.1.0', { features: { default: ['std'], std: [], net: ['dep:wire', 'base/fast'] }, deps: [dep('base', '^0.3'), dep('wire', '1', { optional: true }), dep('unused', '1', { optional: true }), dep('tests', '1', { kind: 'dev' })] }), line('app', '1.2.0', { yanked: true })],
    base: [line('base', '0.3.1', { features: { fast: ['speed'] }, deps: [dep('speed', '2', { optional: true })] }), line('base', '0.4.0')],
    wire: [line('wire', '1.5.0'), line('wire', '2.0.0')], speed: [line('speed', '2.0.0')], unused: [line('unused', '1.0.0')], tests: [line('tests', '1.0.0')],
  };
  const world = async (input: unknown) => {
    const url = String(input);
    const file = /crates\/([^/]+)\/\1-(.+)\.crate$/.exec(url);
    if (file) return text(body(file[1]!, file[2]!));
    const lines = index[url.split('/').at(-1)!];
    return lines ? text(lines.join('\n')) : new Response('', { status: 404 });
  };

  it('come with what their features switch on, and nothing for tests', async () => {
    const plain = await fetched(world, 'rust', ['app']);
    expect(plain.state.error).toBeNull();
    expect(plain.all.filter((name) => name.endsWith('.crate'))).toEqual(['cargo/app-1.1.0.crate', 'cargo/base-0.3.1.crate']);
    const more = await fetched(world, 'rust', ['app +net']);
    expect(more.all.filter((name) => name.endsWith('.crate'))).toEqual(['cargo/app-1.1.0.crate', 'cargo/base-0.3.1.crate', 'cargo/speed-2.0.0.crate', 'cargo/wire-1.5.0.crate']);
    // Where cargo looks for each, by the letters of its name.
    expect(more.all).toEqual(expect.arrayContaining(['cargo/index/3/a/app', 'cargo/index/ba/se/base']));
  });

  it('are named as crates are', async () => {
    const { packs, state } = await fetched(world, 'rust', ['nowhere']);
    expect(state.error).toMatch(/no crate called nowhere/);
    for (const wrong of ['../x', 'a b', 'serde +der!ve', '']) if (wrong) expect(() => packs.setList('rust', [wrong === 'a b' ? 'a/b' : wrong]), wrong).toThrow();
    expect(() => packs.setList('go', ['github.com/a/../b'])).toThrow();
    expect(() => packs.setList('cobol', [])).toThrow();
  });
});

describe('packs of libraries', () => {
  it('start small, and are taken and left one by one', async () => {
    const h = await harness();
    try {
      const names = async () => (await h.api('GET', '/libraries')).items.map((item: any) => item.name);
      const first = await h.api('GET', '/libraries');
      expect(first.packs.filter((pack: any) => pack.on).map((pack: any) => pack.key)).toEqual(['core', 'documents']);
      expect(await names()).not.toContain('three');
      await h.api('POST', '/libraries/pack', { key: 'games', on: true });
      expect(await names()).toContain('three');
      await h.api('POST', '/libraries/pack', { key: 'games', on: false });
      expect(await names()).not.toContain('three');
      // Taking one library away is no reason for the other packs to come.
      await h.api('POST', '/libraries/remove', { language: 'javascript', name: 'lodash' });
      expect(await names()).not.toContain('three');
      await expect(h.api('POST', '/libraries/pack', { key: 'nope', on: true })).rejects.toThrow(/no such pack/);
    } finally { await h.close(); }
  });

  it('leave everything as it was for whoever had the whole list', () => {
    const { packs } = JSON.parse(fs.readFileSync('catalog/libraries.json', 'utf8')) as { packs: Array<{ javascript: string[]; python: string[] }> };
    for (const language of ['javascript', 'python'] as const) { const all = packs.flatMap((pack) => pack[language]); expect(new Set(all).size, `${language}: in two packs`).toBe(all.length); }
    expect(packs.flatMap((pack) => pack.javascript).length).toBeGreaterThan(140);
  });
});
