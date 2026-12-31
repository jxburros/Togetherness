import { onDemand } from '../server/runner/demand.js';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { callsMade, type Brain } from '../server/fake-provider.js';
import { outsidePath, simpleSchema } from '../server/outside-tools.js';
import { blocksNetwork, findProgram, toolEnvironment } from '../server/tool-process.js';
import { Db } from '../server/db.js';
import { ToolCopy } from '../server/tool-copy.js';
import { Workspace } from '../server/workspace.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

const STAND_IN = path.join(import.meta.dirname, 'fake-tool.mjs');
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const MASTER = Buffer.from([0x50, 0x4b, 3, 4, 0, 1, 2, 3]);
const maker = (more: Record<string, unknown> = {}) => ({ name: 'Maker', command: process.execPath, args: [STAND_IN, '{folder}'], endings: ['.vixl'], trusted: true, ...more });
const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; delete process.env.TOGETHERNESS_TOOL_MS; });

/** Makes the given calls one at a time. */
const steps = (...calls: Array<ReturnType<typeof call>>): Brain => (request) => ({ toolCalls: [calls[callsMade(request).length] ?? call('finish_turn', { action: 'wait' })] });
const results = () => h!.fake.requests.at(-1)!.messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(String(message.content)));

async function run(brain: Brain, prepare: (folder: string) => void = () => undefined, tool: Record<string, unknown> = {}) {
  h = await harness({ brain });
  prepare(h.folder);
  const { id } = await h.api('POST', '/tools', maker(tool));
  const ada = await h.addAgent('Ada', await h.addConnection('Fake'));
  const started = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [ada], folder: h.folder, tools: { [id]: true } });
  return runEnded(h, started.id);
}

describe('what agents are shown of a tool', () => {
  it('selects the directory per agent and keeps a decision-led agent in full',()=>{
    const small=[{schemas:[],instructions:'Short'}] as any;
    const big=[{schemas:[],instructions:'a'.repeat(12001)}] as any;
    expect(onDemand(small,'auto',false)).toBe(false);
    expect(onDemand(big,'auto',false)).toBe(true);
    expect(onDemand(big,'demand',true)).toBe(false);
    expect(onDemand(big,'full',false)).toBe(false);
  });
  it('opens descriptions, validates and uses real tools without changing the prefix', async () => {
    h=await harness({brain:steps(call('open_tools',{names:['maker_save']}),call('use_tool',{name:'maker_sav',arguments:{}}),
      call('use_tool',{name:'maker_save',arguments:{path:42}}),call('use_tool',{name:'maker_save',arguments:{path:'output.txt',text:'ok'}}))});
    const {id}=await h.api('POST','/tools',maker());
    const ada=await h.addAgent('Ada',await h.addConnection('Fake'));
    const started=await h.api('POST','/runs',{directive:'Build',agentIds:[ada],folder:h.folder,tools:{[id]:true},descriptions:'demand'});
    await runEnded(h,started.id);
    const answers=results();
    expect(answers[0].tools[0].instructions).toContain('Use maker_save');
    expect(answers[1].error).toContain('maker_save');
    expect(answers[2].parameters).toBeDefined();
    expect(answers[3]).toMatchObject({ok:true,tool:'maker_save'});
    expect(fs.readFileSync(path.join(h.folder,'output.txt'),'utf8')).toBe('ok');
    expect(h.fake.requests[0]!.messages[0]!.content).not.toContain('Use maker_save');
    for(const r of h.fake.requests) expect(r.tools).toEqual(h.fake.requests[0]!.tools);
  });
  it('is a schema without unions and references', () => {
    const simple = simpleSchema({
      type: 'object', additionalProperties: false, required: ['a', 'gone'], $defs: { Way: { type: 'string', enum: ['x', 'y'] }, Loop: { type: 'object', properties: { next: { $ref: '#/$defs/Loop' } } } },
      properties: { a: { anyOf: [{ type: 'boolean' }, { type: 'array', items: { type: 'string' } }, { type: 'null' }], default: null, description: 'Check it' }, way: { $ref: '#/$defs/Way' }, size: { type: ['integer', 'null'], default: 3 }, level: { type: 'integer', enum: [1, 2] }, any: {}, loop: { $ref: '#/$defs/Loop' } },
    });
    expect(simple).toMatchObject({
      type: 'object', required: ['a'],
      properties: { a: { type: 'boolean', description: 'Check it. Also taken: a list (string).' }, way: { type: 'string', enum: ['x', 'y'] }, size: { type: 'integer', description: 'Default: 3.' }, level: { type: 'integer', description: 'One of: 1, 2.' }, any: { type: 'string' } },
    });
    expect(JSON.stringify(simple)).not.toMatch(/\$ref|anyOf|additionalProperties|"null"/);
    expect(simpleSchema(undefined)).toEqual({ type: 'object', properties: {} });
  });

  it('refuses arguments that point out of the folder, and leaves other text alone', () => {
    const folder = tempDir('copy');
    for (const bad of [path.join(folder, '..', 'x'), '../x', 'a/../../x', 'C:\\Users\\x', '\\\\server\\share', '~/notes', 'file:///etc/passwd', import.meta.dirname, path.join(import.meta.dirname, 'new.txt')]) {
      expect(outsidePath({ options: [{ path: bad }] }, folder), bad).toBe(bad);
    }
    for (const fine of ['a/b.png', path.join(folder, 'a.png'), './a', 'a/../b', '/layers/0/name', '/', 'Open 9-5/6', 'well... / yes', 'https://example.com/a', 'one\n/etc/passwd']) expect(outsidePath({ text: fine }, folder), fine).toBeNull();
  });

  it('keeps keys out of the environment, and does not look for programs in relative places', () => {
    const env = toolEnvironment('/t', { PATH: '/bin', OPENAI_API_KEY: 'k', TOGETHERNESS_PORT: '1', NODE_OPTIONS: '--x', LC_ALL: 'C' });
    expect(env).toMatchObject({ PATH: '/bin', LC_ALL: 'C', TEMP: '/t', VIXL_OFFLINE: '1', HTTPS_PROXY: 'http://127.0.0.1:9' });
    expect(Object.keys(env)).not.toEqual(expect.arrayContaining(['OPENAI_API_KEY']));
    expect(env.NODE_OPTIONS ?? env.TOGETHERNESS_PORT).toBeUndefined();
    expect(findProgram('fake-tool.mjs', { PATH: `tests${path.delimiter}.` })).toBeNull();
    expect(findProgram('fake-tool.mjs', { PATH: import.meta.dirname })).toBe(STAND_IN);
  });
});

describe('the list in Settings', () => {
  it('takes programs that offer tools, and says why others do not do', async () => {
    h = await harness();
    const refuse = (more: Record<string, unknown>) => expect(h!.api('POST', '/tools', maker(more))).rejects;
    await refuse({ trusted: false }).toThrow('trust');
    await refuse({ command: 'https://example.com/mcp' }).toThrow('not addresses');
    await refuse({ command: 'no-such-program-here' }).toThrow('was found');
    await refuse({ command: './tool' }).toThrow('full path');
    await refuse({ endings: ['.exe'] }).toThrow('run when they are opened');
    await refuse({ endings: ['../x'] }).toThrow('not the ending');
    await refuse({ args: ['-e', 'console.error("no idea"); process.exit(2)'] }).toThrow('no idea');
    expect((await h.api('GET', '/tools')).tools).toEqual([]);

    const { id } = await h.api('POST', '/tools', maker());
    await refuse({ name: 'maker' }).toThrow('already a tool');
    const [tool] = (await h.api('GET', '/tools')).tools;
    expect(tool).toMatchObject({ id, name: 'Maker', version: '1.2', endings: ['.vixl'], missing: false });
    expect(tool.tools).toContainEqual({ name: 'save', description: 'Does save.', on: true });
    await h.api('POST', `/tools/${id}/check`);
    await h.api('DELETE', `/tools/${id}`);
    expect((await h.api('GET', '/tools')).tools).toEqual([]);
  });
});

describe('an agent with a tool', () => {
  it('works on a copy, and what it makes is saved as its own change', async () => {
    const ended = await run(steps(
      call('maker_save', { path: 'out/a.txt', text: 'one' }), call('maker_save', { path: 'poster.vixl', bytes: MASTER.toString('base64') }), call('maker_save', { path: 'old.png', bytes: PNG }), call('maker_save', { path: 'x.bin', bytes: MASTER.toString('base64') }),
      call('maker_save', { path: '.state', text: 'mine' }), call('maker_remove', { path: 'note.txt' }), call('maker_read', { path: 'note.txt' }), call('maker_save', { path: 'note.txt', text: 'after' }), call('maker_look'), call('maker_complain'),
      call('maker_save', { path: 'poster.vixl', bytes: Buffer.concat([MASTER, MASTER]).toString('base64') }),
    ), (folder) => {
      fs.writeFileSync(path.join(folder, 'note.txt'), 'before');
      fs.writeFileSync(path.join(folder, 'old.png'), Buffer.concat([Buffer.from(PNG, 'base64'), Buffer.from([0])]));
    });
    const [text, master, old, unknown, state, removed, back, changed, look, complaint, again] = results();
    expect(text).toMatchObject({ ok: true, files_saved: [{ path: 'out/a.txt', bytes: 3 }] });
    // Where the copy is stays the app's business.
    expect(text.result.saved.replaceAll('\\', '/')).toBe('./out/a.txt');
    expect(master.files_saved).toMatchObject([{ path: 'poster.vixl' }]);
    // A picture from before the run could not be brought back, so it is left alone.
    expect(old).toMatchObject({ files_saved: [{ path: 'old-2.png' }], notes: [expect.stringContaining('old.png was there before the run')] });
    expect(unknown.not_saved).toMatchObject([{ path: 'x.bin', why: expect.stringContaining('not of a kind') }]);
    expect(state.files_saved ?? state.not_saved).toBeUndefined();
    expect(removed.not_saved).toMatchObject([{ path: 'note.txt', why: expect.stringContaining('cannot delete') }]);
    expect(back.result).toBe('before');
    expect(changed.files_saved).toMatchObject([{ path: 'note.txt' }]);
    expect(look.pictures).toEqual(['In the next message.']);
    expect(complaint).toMatchObject({ ok: false, error: 'that is not possible' });
    expect(again.files_saved).toMatchObject([{ path: 'poster.vixl', bytes: 16 }]);
    const { folder } = h!;
    expect(fs.readdirSync(folder).sort()).toEqual(['note.txt', 'old-2.png', 'old.png', 'out', 'poster.vixl']);
    expect(fs.readFileSync(path.join(folder, 'old.png')).length).toBe(Buffer.from(PNG, 'base64').length + 1);

    expect(ended.run.tools).toMatchObject([{ name: 'Maker', agents: null }]);
    expect(ended.outsideCalls[0]).toMatchObject({ agent: 'Ada', program: 'Maker', tool: 'maker_save', failed: false, files: ['out/a.txt'] });
    expect(JSON.parse((await h!.api('GET', `/runs/${ended.run.id}/tool-calls/${ended.outsideCalls[0].id}`)).args)).toEqual({ path: 'out/a.txt', text: 'one' });
    const first = JSON.parse(h!.fake.rawBodies[0]!);
    expect(first.messages[0].content).toContain('Jeffrey has also given you Maker (maker_save,');
    expect(first.messages[0].content).toContain('Use maker_save to save.');
    // The text can be put back like any other change.
    await h!.api('POST', `/runs/${ended.run.id}/restore`, {});
    expect(fs.readFileSync(path.join(folder, 'note.txt'), 'utf8')).toBe('before');
    await h!.waitFor(() => fs.readdirSync(path.join(h!.dataDir, 'tool-copies')).length === 0, 'the copies to be gone');
  });

  it('sees what changed in the folder, but not hidden files', async () => {
    await run(steps(call('maker_read', { path: 'a.txt' }), call('write_file', { path: 'a.txt', content: 'mine' }), call('maker_read', { path: 'a.txt' }), call('maker_read', { path: '.env' })), (folder) => fs.writeFileSync(path.join(folder, '.env'), 'KEY=1'));
    expect(results().filter((result) => result.result).map((result) => result.result)).toEqual(['nothing there', 'mine', 'nothing there']);
  });

  it('cannot use it to reach out of the folder, the network or a model', async () => {
    const server = net.createServer((socket) => socket.end()).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    process.env.SOME_API_KEY = 'private';
    try {
      const onLinux = process.platform === 'linux';
      await run(steps(call('maker_read', { path: '../../togetherness.sqlite' }), call('maker_about'), call('maker_roots'), call('maker_sample'), call('maker_connect', { port: (server.address() as net.AddressInfo).port }), ...(onLinux ? [call('maker_link')] : [])));
      const [out, about, roots, sample, connect, link] = results();
      expect(out).toMatchObject({ ok: false, error: expect.stringContaining('outside the working folder') });
      expect(about.result.env.SOME_API_KEY).toBeUndefined();
      expect(about.result.beside).toEqual([]);
      expect(roots.result).toMatchObject([{ name: 'Working folder' }]);
      expect(sample.result).toBe('refused');
      if (blocksNetwork()) expect(connect.result).toContain('no network');
      if (onLinux) {
        expect(link.files_saved).toBeUndefined();
        expect(fs.readdirSync(h!.folder)).toEqual([]);
      }
    } finally {
      delete process.env.SOME_API_KEY;
      server.close();
    }
  });

  it('gets a fresh start after a program crashed or hung', async () => {
    process.env.TOGETHERNESS_TOOL_MS = '1500';
    const ended = await run(steps(call('maker_about'), call('maker_about'), call('maker_crash'), call('maker_about'), call('maker_hang'), call('maker_about')));
    const [one, two, crash, three, hang, four] = results();
    expect([one, two, three, four].map((result) => result.result.calls)).toEqual([1, 2, 1, 1]);
    expect(crash.error).toMatch(/ended by itself \(code 3\).*it hurts/);
    expect(hang.error).toContain('did not answer within 2 seconds');
    expect(ended.outsideCalls.filter((entry: { failed: boolean }) => entry.failed)).toHaveLength(2);
  });
});

describe('a copy of the folder', () => {
  it('never overwrites what a teammate changed meanwhile, or what a leader has blocked', () => {
    const root = tempDir('work');
    const workspace = new Workspace(new Db(':memory:'), 'run', root);
    const copy = new ToolCopy(workspace, tempDir('copy'));
    const [ada, bo] = [{ id: 'a', name: 'Ada' }, { id: 'b', name: 'Bo' }];
    const back = (refuse: (path: string) => string | null = () => null) => copy.bringBack(ada, ['.vixl'], refuse);
    const there = (name: string) => fs.readFileSync(path.join(root, name), 'utf8');
    const here = (name: string) => path.join(copy.root, name);
    const first = workspace.write(bo, 'a.txt', 'one', undefined);
    copy.bringIn(workspace.list().files);
    workspace.write(bo, 'a.txt', 'by Bo', first.revision);
    fs.writeFileSync(here('a.txt'), 'by the tool');
    expect(back()).toMatchObject({ kept: [], notKept: [{ path: 'a.txt', why: expect.stringContaining('teammate changed it') }] });
    copy.bringIn(workspace.list().files);
    expect(fs.readFileSync(here('a.txt'), 'utf8')).toBe('by Bo');
    expect(back()).toEqual({ kept: [], notKept: [] });

    // As long as what was there, and with the same times: a coarse clock would show no difference.
    const { atime, mtime } = fs.statSync(here('a.txt'));
    fs.writeFileSync(here('a.txt'), 'again');
    fs.utimesSync(here('a.txt'), atime, mtime);
    expect(back((name) => `No changing ${name}.`).notKept).toEqual([{ path: 'a.txt', why: 'No changing a.txt.' }]);
    expect(there('a.txt')).toBe('by Bo');
    // A file the agent may no longer see leaves the copy.
    copy.bringIn([]);
    expect(fs.existsSync(here('a.txt'))).toBe(false);
    expect(back()).toEqual({ kept: [], notKept: [] });
  });
});

describe('who gets a tool', () => {
  it('is up to the user, and nobody is told of a tool they do not have', async () => {
    h = await harness({ brain: (request) => ({ toolCalls: [callsMade(request).length ? call('finish_turn', { action: 'wait' }) : call('maker_look')] }) });
    const { id } = await h.api('POST', '/tools', maker());
    await h.api('POST', `/tools/${id}/switch`, { tool: 'hang', on: false });
    const connection = await h.addConnection('Fake');
    const [ada, bo] = [await h.addAgent('Ada', connection), await h.addAgent('Bo', connection)];
    const body = { directive: 'Build.', agentIds: [ada, bo], folder: h.folder, tools: { [id]: [ada] } };
    await expect(h.api('POST', '/runs', { ...body, tools: { [id]: ['someone'] } })).rejects.toThrow('not on this run');
    const started = await h.api('POST', '/runs', body);
    const ended = await runEnded(h, started.id);
    const about = (name: string) => JSON.parse(h!.fake.rawBodies.find((raw) => raw.includes(`You are ${name},`))!);
    const names = (name: string) => about(name).tools.map((tool: any) => tool.function.name);
    expect(names('Ada')).toContain('maker_look');
    expect(names('Ada')).not.toContain('maker_hang');
    expect(names('Bo')).not.toContain('maker_look');
    expect(about('Bo').messages[0].content).not.toContain('Maker');
    expect(ended.run.tools).toMatchObject([{ agents: ['Ada'] }]);
    expect(ended.outsideCalls.map((entry: { agent: string }) => entry.agent)).toEqual(['Ada']);

    const setup = await h.api('GET', `/runs/${started.id}/setup`);
    expect(setup.form.tools).toEqual({ [id]: [ada] });
    await h.api('DELETE', `/tools/${id}`);
    expect(await h.api('GET', `/runs/${started.id}/setup`)).toMatchObject({ form: { tools: {} }, notes: expect.arrayContaining([expect.stringContaining('not on your list any more')]) });
  });

  it('cannot change while a run uses it, and stopping the run ends the program', async () => {
    h = await harness({ brain: (request) => ({ toolCalls: [callsMade(request).length ? call('maker_hang') : call('maker_look')] }) });
    const { id } = await h.api('POST', '/tools', maker());
    const ada = await h.addAgent('Ada', await h.addConnection('Fake'));
    const started = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [ada], folder: h.folder, tools: { [id]: true } });
    await h.waitFor(async () => (await h!.api('GET', `/runs/${started.id}`)).outsideCalls.length === 1, 'the first call');
    await expect(h.api('DELETE', `/tools/${id}`)).rejects.toThrow('A run is using');
    await h.api('POST', `/runs/${started.id}/stop`);
    await h.waitFor(() => fs.readdirSync(path.join(h!.dataDir, 'tool-copies')).length === 0, 'the program and its copy to be gone');
    await h.api('DELETE', `/tools/${id}`);
  });
});
