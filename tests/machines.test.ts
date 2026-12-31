import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:tls';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Brain } from '../server/fake-provider.js';
import { commandRequest, commandTool } from '../server/runner/tools.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

/** The runner is one plain file without types, so that it can be copied to a machine as it is. */
let Runner: any;
let module: any;
beforeAll(async () => {
  // @ts-expect-error It has no types.
  module = await import('../runner/togetherness-runner.mjs');
  ({ Runner } = module);
});

let h: Harness | undefined;
const servers: Server[] = [];
afterEach(async () => {
  await h?.close();
  h = undefined;
  for (const server of servers.splice(0)) server.close();
});

async function machine() {
  const runner = new Runner(tempDir('machine'));
  const code: string = runner.code();
  const server: Server = await runner.listen(0, '127.0.0.1', code);
  servers.push(server);
  return { runner, code, port: (server.address() as AddressInfo).port, server };
}

const waits = { name: 'finish_turn', arguments: { action: 'wait' } };

describe('a machine', () => {
  it('offers only fixed library operations with command access off', async () => {
    let step = 0;
    const seen: string[][] = [];
    h = await harness({brain:req => {
      seen.push((req.tools as any[]).map(t=>t.function.name));
      return {toolCalls:[step++ ? waits : {name:'numpy',arguments:{values:[1,2,3]}}]};
    }});
    const {code,port,runner} = await machine();
    expect(()=>runner.fixed('numpy','file',{values:[1],args:['-c','bad']})).toThrow(/unexpected/);
    expect(()=>runner.fixed('pint','file',{value:1,from:'1+2',to:'meters'})).toThrow(/unexpected/);
    expect(()=>runner.fixed('networkx','file',{source:'a',target:'b',edges:[[1,2]]})).toThrow(/unexpected/);
    runner.inspectEntry = async () => ({file:'test-python',version:'1',status:'Ready'});
    const sent:unknown[]=[];
    runner.fixed = (...args:unknown[]) => { sent.push(args); return {mean:2}; };
    const {id:machineId}=await h.api('POST','/machines',{name:'Lab',kind:'vm',address:'127.0.0.1',port,code});
    await h.api('POST','/workspaces',{name:'Lab',path:h.folder,machineId});
    await h.api('POST','/catalog',{machineId,ids:['numpy']});
    const tool=(await h.api('GET','/tools')).tools[0];
    const ada=await h.addAgent('Ada',await h.addConnection('Fake'));
    const {id}=await h.api('POST','/runs',{directive:'Test',agentIds:[ada],folder:h.folder,tools:{[tool.id]:true},commands:false});
    const state=await runEnded(h,id);
    expect(sent).toEqual([['numpy','test-python',{values:[1,2,3]}]]);
    expect(state.outsideCalls[0]).toMatchObject({tool:'numpy',failed:false});
    expect(seen.flat()).toContain('numpy');
    expect(seen.flat()).not.toContain('run_command');
    expect(runner.sent.size).toBe(0);
  });

  it('exports only named large renders and keeps downloads out of agent files', async () => {
    let step = 0;
    const script = "const fs=require('fs');for(const name of ['scene.wav','skip.wav','bad.wav']){fs.writeFileSync(name,name==='bad.wav'?'not audio':'RIFF0000WAVE');fs.truncateSync(name,26*1024*1024)}";
    h = await harness({brain:()=>({toolCalls:[step++ ? waits : {name:'node_js',arguments:{
      args:['-e',script],keep:['scene.wav','bad.wav','*.wav'],
    }}]})});
    const { code, port, runner } = await machine();
    const { id:machineId } = await h.api('POST','/machines',{name:'Lab',kind:'vm',address:'127.0.0.1',port,code});
    await h.api('POST','/workspaces',{name:'Lab',path:h.folder,machineId});
    await h.api('POST','/catalog',{machineId,ids:['node_js']});
    const node = (await h.api('GET','/tools')).tools[0];
    const ada = await h.addAgent('Ada',await h.addConnection('Fake'));
    const {id} = await h.api('POST','/runs',{directive:'Test',agentIds:[ada],folder:h.folder,tools:{[node.id]:true},commands:true});
    const end = await runEnded(h,id);
    expect(end.renders).toMatchObject([{agent:'Ada',name:'scene.wav',ready:true,bytes:26*1024*1024}]);
    expect(fs.existsSync(path.join(h.folder,'scene.wav'))).toBe(false);
    await h.waitFor(()=>fs.readdirSync(runner.spaces).length===0,'workspace removed');
    const file = end.renders[0].id;
    const route = '/runs/'+id+'/renders/'+file;
    await expect(h.api('GET','/runs/other/renders/'+file)).rejects.toThrow(/unavailable/);
    const response = await fetch(h.app.url+'/api'+route);
    expect(response.headers.get('content-disposition')).toContain('attachment');
    expect((await response.arrayBuffer()).byteLength).toBe(26*1024*1024);
    await h.api('DELETE',route);
    await expect(h.api('GET',route)).rejects.toThrow(/unavailable/);
  }, 60000);

  it('serializes show writers, isolates other shows and releases cancelled or failed turns', async () => {
    const runner = new Runner(tempDir('shows'));
    const show = 'show-' + crypto.randomUUID();
    const other = 'show-' + crypto.randomUUID();
    const signal = new AbortController().signal;
    const cancel = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const events: string[] = [];
    const first = runner.withShow(show, signal, async (db: string) => {
      events.push('first');
      fs.writeFileSync(db, 'scene one');
      await gate;
      events.push('exit');
    });
    const skipped = runner.withShow(show, cancel.signal, () => events.push('cancelled'));
    cancel.abort();
    const broken = runner.withShow(show, signal, () => { throw Error('bad operation'); });
    const last = runner.withShow(show, signal, (db: string) => {
      events.push('last');
      return fs.readFileSync(db, 'utf8');
    });
    await runner.withShow(other, signal, (db: string) => expect(fs.existsSync(db)).toBe(false));
    expect(events).toEqual(['first']);
    release();
    await Promise.all([first, expect(skipped).rejects.toThrow(), expect(broken).rejects.toThrow('bad operation'), expect(last).resolves.toBe('scene one')]);
    expect(events).toEqual(['first', 'exit', 'last']);
    expect(runner.writers.size).toBe(0);
    runner.wipe(show);
    expect(fs.existsSync(runner.space(show))).toBe(false);
    await expect(runner.withShow('../escape', signal, () => {})).rejects.toThrow();
  });

  it('checks the catalog on its assigned runner and imports only requested output',async()=>{
    let step=0;
    h=await harness({brain:()=>({toolCalls:[step++ ? waits : {name:'node_js',arguments:{args:['-e',"const fs=require('fs'); fs.writeFileSync('kept.txt','workspace');fs.writeFileSync('hidden.txt','no')"],keep:['kept.txt']}}]})});
    const {code,port,server,runner}=await machine();
    const {id:machineId}=await h.api('POST','/machines',{name:'Lab',kind:'vm',address:'127.0.0.1',port,code});
    await h.api('POST','/workspaces',{name:'Lab',path:h.folder,machineId});
    const entries=await h.api('GET','/catalog');
    expect(new Set(entries.map((e:any)=>e.id)).size).toBe(71);
    expect(entries.filter((e:any)=>e.location==='Host')).toHaveLength(2);
    const add=()=>h!.api('POST','/catalog',{machineId,ids:['node_js','openalex','web_search','node_js']});
    await add();await add();
    const {tools}=await h.api('GET','/tools');
    expect(tools.length).toBe(3);
    const node=tools.find((t:any)=>t.catalog.id==='node_js');
    expect(node.catalog).toMatchObject({machineId,status:'Ready'});
    const ada=await h.addAgent('Ada',await h.addConnection('Fake'));
    const form={directive:'Test',agentIds:[ada],folder:h.folder,tools:{[node.id]:true}};
    await expect(h.api('POST','/runs',form)).rejects.toThrow(/commands/);
    const {id}=await h.api('POST','/runs',{...form,commands:true});
    const ended=await runEnded(h,id);
    expect(ended.outsideCalls[0]).toMatchObject({tool:'node_js',failed:false});
    expect(fs.readFileSync(path.join(h.folder,'kept.txt'),'utf8')).toBe('workspace');
    expect(fs.existsSync(path.join(h.folder,'hidden.txt'))).toBe(false);
    await h.waitFor(()=>fs.readdirSync(runner.spaces).length===0,'catalog workspace removed');
    server.close();
    await add();
    expect((await h.api('GET','/tools')).tools.find((t:any)=>t.id===node.id).catalog.status).toBe('Offline');
  });
  it('is added with its address and pairing code, and only then', async () => {
    h = await harness();
    const { code, port } = await machine();
    const add = (more: Record<string, unknown>) => h!.api('POST', '/machines', { name: 'Box', kind: 'vm', address: '127.0.0.1', port, code, ...more });
    await expect(add({ code: 'AAAAA-AAAAA-AAAAA-AAAAA-AAAAA' })).rejects.toThrow(/did not accept the pairing code/);
    await expect(add({ code: 'short' })).rejects.toThrow(/25 letters and digits/);
    await expect(add({ address: '8.8.8.8' })).rejects.toThrow(/not on this network/);
    await expect(add({ port: 1 })).rejects.toThrow(/no runner is listening/);
    // As it may be typed: small letters, without dashes, the port with the address.
    const { id } = await add({ code: code.toLowerCase().replaceAll('-', ''), address: `127.0.0.1:${port}`, port: '' });
    const [box] = await h.api('GET', '/machines');
    expect(box).toMatchObject({ id, name: 'Box', kind: 'vm', paired: true, info: { platform: process.platform }, problem: null });
    expect(JSON.stringify(box)).not.toContain(code);
    expect(box.info.tools.node).toMatch(/^v\d/);
  });

  it('keeps to its own folders, whatever it is sent', async () => {
    const { runner } = await machine();
    for (const name of ['../out', '/etc/passwd', 'a/../../out', 'a//b', '', 'a\\b', '.']) expect(() => runner.put('space', name, Buffer.from('x')), name).toThrow(/Not a file name/);
    for (const id of ['../x', '', 'a/b', '.']) expect(() => runner.space(id), id).toThrow();
    // A command left a link in its folder; what is sent later must not follow it. Windows lets only administrators make one.
    if (process.platform === 'win32') return;
    const outside = tempDir('outside');
    runner.need('space', []);
    fs.symlinkSync(outside, path.join(runner.space('space'), 'link'));
    runner.put('space', 'link/file.txt', Buffer.from('x'));
    expect(fs.readdirSync(outside)).toEqual([]);
    fs.writeFileSync(path.join(outside, 'secret'), 's');
    fs.symlinkSync(path.join(outside, 'secret'), path.join(runner.space('space'), 'peek'));
    expect(() => runner.get('space', 'peek')).toThrow(/no file/);
  });

  it('looks for its programs side by side, so that slow ones do not add up', async () => {
    // Windows starts only .exe files by name, and these are scripts.
    if (process.platform === 'win32') return;
    const runner = new Runner(tempDir('machine'));
    const bin = tempDir('bin');
    const slow = ['node', 'npm', 'python3', 'go', 'cargo', 'rustc'];
    for (const name of slow) fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n/bin/sleep 1\necho ${name} 1.0\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\necho broken\nexit 1\n', { mode: 0o755 });
    runner.environment = () => ({ PATH: bin });
    const began = Date.now();
    const { tools } = await runner.about();
    expect(tools).toEqual(Object.fromEntries(slow.map((name) => [name, `${name} 1.0`])));
    expect(Date.now() - began).toBeLessThan(4000);
  });

  it('is asked for only by computers nearby', () => {
    for (const address of ['10.0.0.5', '192.168.1.2', '172.16.0.1', '169.254.3.4', '127.0.0.1', '::1', 'fe80::1%eth0', 'fd12::1', '::ffff:192.168.1.2']) expect(module.isNear(address), address).toBe(true);
    for (const address of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '11.0.0.1', '', undefined]) expect(module.isNear(address), String(address)).toBe(false);
  });
});

describe('workspaces', () => {
  it('can be several, each with its own folder and machine', async () => {
    h = await harness();
    const { code, port } = await machine();
    const { id: box } = await h.api('POST', '/machines', { name: 'Box', kind: 'vm', address: '127.0.0.1', port, code });
    const [home, lab] = [tempDir('home'), tempDir('lab')];
    await h.api('PUT', '/folders/home', { path: home });
    const { id: space } = await h.api('POST', '/workspaces', { name: 'Lab', path: lab, machineId: box });
    await expect(h.api('POST', '/workspaces', { name: 'lab', path: tempDir('x') })).rejects.toThrow(/already a workspace/);
    await expect(h.api('POST', '/workspaces', { name: 'Other', path: lab })).rejects.toThrow(/already the folder/);
    expect((await h.api('GET', '/folders')).workspaces).toMatchObject([{ id: 'main', name: 'Main', path: home, main: true, machineId: null }, { id: space, name: 'Lab', path: lab, machineId: box }]);
    const conn = await h.addConnection('Fake');
    const ada = await h.addAgent('Ada', conn);
    const { id } = await h.api('POST', '/runs', { directive: 'Go.', agentIds: [ada], newFolder: true, workspaceId: space, commands: true });
    const state = await runEnded(h, id);
    expect(path.dirname(state.run.folder)).toBe(lab);
    expect(state.run.machine).toEqual({ id: box, name: 'Box' });
    // The form that would start it again knows both.
    expect((await h.api('GET', `/runs/${id}/setup`)).form).toMatchObject({ place: `in:${space}`, commands: true });
    await expect(h.api('DELETE', '/workspaces/main')).rejects.toThrow(/first workspace stays/);
    await h.api('DELETE', `/machines/${box}`);
    expect((await h.api('GET', '/folders')).workspaces[1].machineId).toBeNull();
    await h.api('DELETE', `/workspaces/${space}`);
    expect(fs.existsSync(lab)).toBe(true);
  });
});

describe('running commands', () => {
  it('asks for what it needs and nothing else', () => {
    expect(commandRequest({ command: 'ls' })).toEqual({ ok: true, request: { command: 'ls', seconds: 120, keep: [] } });
    expect(commandRequest({ command: ' ' }).ok).toBe(false);
    expect(commandRequest({ command: 'ls', seconds: 5000 }).ok).toBe(false);
    expect(commandTool({ name: 'Box', about: 'It runs Linux.' }).description).toContain('No internet');
  });

  it('happens on the machine, in a copy, and brings back only what belongs in the folder', async () => {
    const results: any[] = [];
    let step = 0;
    const commands: Array<Record<string, unknown>> = [
      { command: 'node -e "const fs=require(\'fs\');fs.appendFileSync(\'a.txt\',\'more\');fs.writeFileSync(\'new.txt\',\'n\');fs.mkdirSync(\'out/deep\',{recursive:true});fs.writeFileSync(\'out/deep/r.txt\',\'kept\');fs.rmSync(\'b.txt\');console.log(process.env.HOME.includes(\'machine\'), process.env.OPENAI_API_KEY)"', keep: ['out'] },
      // What it left there is still there, and what it deleted is back.
      { command: 'node -e "const fs=require(\'fs\');console.log(fs.existsSync(\'new.txt\'),fs.existsSync(\'b.txt\'),fs.readFileSync(\'a.txt\',\'utf8\'));process.exit(3)"' },
      { command: 'node -e "setInterval(()=>{},1000)"', seconds: 1 },
    ];
    const brain: Brain = (request) => {
      const last = request.messages.at(-1)!;
      if (last.role === 'tool') results.push(JSON.parse(last.content!));
      return { toolCalls: [step < commands.length ? { name: 'run_command', arguments: commands[step++]! } : waits] };
    };
    h = await harness({ brain });
    const { code, port, runner } = await machine();
    const { id: box } = await h.api('POST', '/machines', { name: 'Box', kind: 'vm', address: '127.0.0.1', port, code });
    fs.writeFileSync(path.join(h.folder, 'a.txt'), 'one ');
    fs.writeFileSync(path.join(h.folder, 'b.txt'), 'two');
    fs.writeFileSync(path.join(h.folder, '.env'), 'SECRET=1');
    await h.api('POST', '/workspaces', { name: 'Lab', path: h.folder, machineId: box });
    const conn = await h.addConnection('Fake');
    const ada = await h.addAgent('Ada', conn);
    const { id } = await h.api('POST', '/runs', { directive: 'Go.', agentIds: [ada], folder: h.folder, commands: true });
    let sent: string[] = [];
    await h.waitFor(() => { if (runner.sent.size) sent = [...[...runner.sent.values()][0].keys()]; return results.length >= 2; }, 'two commands');
    const state = await runEnded(h, id);

    expect(results[0]).toMatchObject({ ok: true, exit_code: 0, output: 'true undefined\n' });
    expect(results[0].files_saved.map((file: any) => file.path).sort()).toEqual(['a.txt', 'out/deep/r.txt']);
    expect(results[0].new_files_left_there).toEqual(['new.txt']);
    expect(results[0].notes.join()).toMatch(/deleted b\.txt from your copy/);
    expect(results[1]).toMatchObject({ ok: true, exit_code: 3, output: 'true true one more\n' });
    expect(results[2]).toMatchObject({ exit_code: null, stopped: expect.stringContaining('1 second') });
    // Nothing the app hides from agents went there.
    expect(sent).not.toContain('.env');
    expect(fs.readFileSync(path.join(h.folder, 'a.txt'), 'utf8')).toBe('one more');
    expect(fs.readFileSync(path.join(h.folder, 'b.txt'), 'utf8')).toBe('two');
    expect(fs.existsSync(path.join(h.folder, 'new.txt'))).toBe(false);
    // It is recorded like an agent's own edits, so it can be seen and undone.
    expect(h.app.db.all<{ path: string; agent_name: string }>('SELECT path, agent_name FROM file_changes ORDER BY id')).toEqual([{ path: 'a.txt', agent_name: 'Ada' }, { path: 'out/deep/r.txt', agent_name: 'Ada' }]);
    expect(state.outsideCalls ?? h.app.runs.outsideCalls(id)).toMatchObject([{ program: 'Box', tool: 'run_command', failed: false }, { failed: true }, { failed: true }]);
    // Its copy on the machine goes with the run.
    await h.waitFor(() => fs.readdirSync(runner.spaces).length === 0, 'the copy to be cleared');
  }, 30_000);

  it('is offered only where a machine is, and says when it is gone', async () => {
    const seen: any[] = [];
    let tools: string[] = [];
    let asked = false;
    const brain: Brain = (request) => {
      tools = (request.tools as any[]).map((tool) => tool.function.name);
      const last = request.messages.at(-1)!;
      if (last.role === 'tool') seen.push(JSON.parse(last.content!));
      if (!tools.includes('run_command') || asked) return { toolCalls: [waits] };
      asked = true;
      return { toolCalls: [{ name: 'run_command', arguments: { command: 'ls' } }] };
    };
    h = await harness({ brain });
    const { code, port, server } = await machine();
    const { id: box } = await h.api('POST', '/machines', { name: 'Box', kind: 'computer', address: '127.0.0.1', port, code });
    const ada = await h.addAgent('Ada', await h.addConnection('Fake'));
    const go = async (commands: boolean) => runEnded(h!, (await h!.api('POST', '/runs', { directive: 'Go.', agentIds: [ada], folder: h!.folder, commands })).id);
    await go(true);
    expect(tools).not.toContain('run_command');
    await h.api('POST', '/workspaces', { name: 'Lab', path: h.folder, machineId: box });
    await go(false);
    expect(tools).not.toContain('run_command');
    await new Promise((resolve) => { server.close(resolve); });
    await go(true);
    expect(tools).toContain('run_command');
    expect(seen.find((one) => /no runner is listening/.test(one.error ?? ''))).toBeTruthy();
    await h.api('POST', `/machines/${box}/check`);
    expect((await h.api('GET', '/machines'))[0].problem).toMatch(/no runner is listening/);
  });
});

