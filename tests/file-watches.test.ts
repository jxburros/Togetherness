import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { agentName, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { FolderEvents } from '../server/folder-events.js';
import { Space, spaceMarkdown, spaceOf } from '../server/space.js';
import { keepEarlierDesigns, savedTools } from '../server/space-tools.js';
import { Workspace } from '../server/workspace.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

function make(...agents: string[]) {
  const db = new Db(':memory:');
  const told: Array<{ to: string; message: string }> = [];
  const space = new Space(db, new EventHub(), 'run', agents, { log: () => undefined, tell: (to, message) => { told.push({ to, message }); }, present: () => agents, postExists: () => true });
  const act = (agent: string, ...steps: Array<Record<string, unknown>>): any => space.call(agent, { steps });
  const ok = (agent: string, ...steps: Array<Record<string, unknown>>) => expect(act(agent, ...steps)).toMatchObject({ ok: true });
  return { db, space, act, ok, told, view: () => spaceOf(db, 'run') };
}
const parts = { do: 'make', object: 'parts', fields: [{ name: 'file', type: 'link' }, { name: 'owner', type: 'agent' }, { name: 'state', type: 'choice', choices: ['fresh', 'stale'] }] };

describe('a watch on files', () => {
  it('wakes for a file, a folder or everything, but nobody for their own change', () => {
    const { ok, space, told, view } = make('Ada', 'Bo');
    ok('Ada', { do: 'watch', name: 'one', file: './Plan.md' }, { do: 'watch', name: 'dir', file: 'src/', on: 'made', wake: ['Bo'] }, { do: 'watch', name: 'all', file: '.', on: 'removed', wake: ['Ada', 'Bo'] });
    space.filesChanged([{ path: 'plan.md', what: 'changed', by: 'Bo' }]);
    space.filesChanged([{ path: 'plan.md', what: 'changed', by: 'Ada' }, { path: 'src2/a.js', what: 'made', by: 'Ada' }]);
    expect(told).toEqual([{ to: 'Ada', message: '"one": plan.md was changed, by Bo.' }]);
    told.length = 0;
    space.filesChanged([{ path: 'src/a.js', what: 'made', by: null }, { path: 'src/b.js', what: 'changed', by: null }, { path: 'c', what: 'removed', by: null }]);
    expect(told).toEqual([{ to: 'Bo', message: '"dir": src/a.js was made, from outside the run.' }, { to: 'Bo', message: '"all": c was removed, from outside the run.' }, { to: 'Ada', message: '"all": c was removed, from outside the run.' }].sort((a, b) => b.to.localeCompare(a.to)));
    expect(view().files.map((rule) => [rule.name, rule.used])).toEqual([['one', 1], ['dir', 1], ['all', 1]]);
    expect(space.news('Bo')).toEqual(['- Watches on files: changed by Ada']);
    expect(spaceMarkdown(view())).toContain('wakes Ada when Plan.md, or a file in it, is made, changed or removed');
    expect(space.call('Bo', {}).file_watches).toHaveLength(3);
    ok('Bo', { do: 'remove', name: 'one' });
    expect(view().files).toHaveLength(2);
  });

  it('can change the entries that link to the file, which other watches notice', () => {
    const { ok, space, told, view } = make('Ada', 'Bo', 'Cy');
    ok('Ada', parts, { do: 'add', object: 'parts', values: { file: 'a.js:3-9', owner: 'Bo', state: 'fresh' } }, { do: 'add', object: 'parts', values: { file: 'b.js', owner: 'Cy', state: 'fresh' } },
      { do: 'watch', object: 'parts', name: 'moved on', file: '$file', on: 'changed', if: [{ field: 'state', is: 'equal', value: 'fresh' }], values: { state: 'stale' }, wake: ['$owner'] },
      { do: 'watch', object: 'parts', name: 'stale', if: [{ field: 'state', is: 'equal', value: 'stale' }], wake: ['Cy'] });
    space.filesChanged([{ path: 'a.js', what: 'changed', by: 'Ada' }]);
    expect(view().objects[0]!.entries.map((entry) => entry.values.state)).toEqual(['stale', 'fresh']);
    expect(told.map((one) => one.to).sort()).toEqual(['Bo', 'Cy']);
    // It no longer fits, so the next change does nothing.
    space.filesChanged([{ path: 'a.js', what: 'changed', by: 'Ada' }]);
    expect(told).toHaveLength(2);
    expect(view().objects[0]!.rules.map((rule) => rule.name)).toContain('moved on');
    ok('Ada', { do: 'remove', object: 'parts' });
    expect(space.watchesFiles).toBe(false);
  });

  it('refuses paths outside the folder and what makes no sense', () => {
    const { act } = make('Ada');
    act('Ada', parts);
    for (const bad of [{ file: '../x' }, { file: '/etc/passwd' }, { file: '.env' }, { file: 'a/.git/config' }, { file: 'a', values: { state: 'stale' } }, { file: 'a', on: 'read' }, { file: 'a', object: 'parts' }, { file: '$owner', object: 'parts' }, { file: '$file' }, { file: 'a', wake: ['$owner'] }]) expect(act('Ada', { do: 'watch', name: 'w', ...bad }).ok, JSON.stringify(bad)).toBe(false);
  });
});

describe('what happens in the folder', () => {
  it('is told apart by who did it, once a file has stopped changing', () => {
    const root = tempDir('events');
    const workspace = new Workspace(new Db(':memory:'), 'run', root);
    fs.writeFileSync(path.join(root, 'old.md'), 'old');
    const events = new FolderEvents(workspace);
    const Ada = { id: 'a', name: 'Ada' };
    const { revision } = workspace.write(Ada, 'new.md', 'one', undefined);
    workspace.write(Ada, 'new.md', 'two', revision);
    expect(events.byAgents()).toEqual([[{ path: 'new.md', what: 'made', by: 'Ada' }]]);
    expect(events.byAgents()).toEqual([]);
    fs.writeFileSync(path.join(root, 'mine.csv'), 'a');
    fs.writeFileSync(path.join(root, '.env'), 'secret');
    expect(events.fromOutside()).toEqual([]);
    fs.writeFileSync(path.join(root, 'mine.csv'), 'a,b');
    expect(events.fromOutside()).toEqual([]);
    expect(events.fromOutside()).toEqual([{ path: 'mine.csv', what: 'made', by: null }]);
    // Saved again as it was: only the time differs.
    fs.utimesSync(path.join(root, 'old.md'), 1, 1);
    expect(events.fromOutside(true)).toEqual([]);
    fs.rmSync(path.join(root, 'old.md'));
    expect(events.fromOutside(true)).toEqual([{ path: 'old.md', what: 'removed', by: null }]);
    expect(events.fromOutside(true)).toEqual([]);
  });
});

describe('tools teams made', () => {
  it('are saved by themselves, without what was in them, and stay when the team removes them', () => {
    const { ok, db } = make('Ada', 'Bo');
    ok('Ada', { ...parts, about: 'What is where' }, { do: 'add', object: 'parts', values: { file: 'secret-plan.md', owner: 'Bo' } });
    ok('Bo', { do: 'action', object: 'parts', name: 'freshen', steps: [{ do: 'change', values: { state: 'fresh' } }] }, { do: 'use', object: 'parts', name: 'freshen', entry: 'E1' });
    expect(savedTools(db)).toMatchObject([{ name: 'parts', about: 'What is where', madeBy: 'Ada', entries: 1, uses: 1, dropped: false, team: ['Ada', 'Bo'], fields: ['file (link)', 'owner (agent)', 'state (choice: fresh | stale)'], rules: [{ block: 'action', name: 'freshen', by: 'Bo' }] }]);
    expect(db.get<{ design: string }>('SELECT design FROM space_tools')!.design).not.toContain('secret-plan');
    ok('Bo', { do: 'remove', object: 'parts' });
    ok('Bo', parts);
    expect(savedTools(db).map((tool) => tool.dropped).sort()).toEqual([false, true]);
  });

  it('come along from runs before the app saved them', () => {
    const { ok, db } = make('Ada');
    ok('Ada', parts);
    db.run('DELETE FROM space_tools');
    // As stored up to 0.20.0.
    const state = JSON.parse(db.get<{ state: string }>('SELECT state FROM spaces')!.state);
    delete state.files;
    db.run('UPDATE spaces SET state = ?', JSON.stringify(state));
    keepEarlierDesigns(db);
    keepEarlierDesigns(db);
    expect(savedTools(db)).toMatchObject([{ name: 'parts', madeBy: 'Ada' }]);
    expect(spaceOf(db, 'run').files).toEqual([]);
  });
});

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('on a run', () => {
  it('wakes a waiting agent for a teammate\'s file and for one the user puts in the folder, and the tools outlive the run', async () => {
    const said = (request: FakeRequest) => JSON.stringify(request.messages);
    const wait = { name: 'finish_turn', arguments: { action: 'wait' } };
    let bo = 0;
    const brain: Brain = (request) => {
      const text = said(request);
      if (agentName(request) === 'Ada') return { toolCalls: [text.includes('"defined') || text.includes('defined\\"') ? wait : { name: 'shared_workspace', arguments: { steps: [parts, { do: 'watch', name: 'drop', file: '.' }] } }] };
      bo += 1;
      if (bo === 1) return { toolCalls: [{ name: 'write_file', arguments: { path: 'from-bo.md', content: 'x' } }], delayMs: 400 } as any;
      // Keeps the run going while the user's file is noticed.
      return bo === 2 ? { toolCalls: [wait], delayMs: 6000 } as any : { toolCalls: [wait] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const ids = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const folder = tempDir('work');
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder, sharedSpace: true });
    const heard = (what: string) => h!.fake.requests.some((request) => agentName(request) === 'Ada' && said(request).includes(what));
    await h.waitFor(() => heard('from-bo.md was made, by Bo'), 'Ada to hear of the file by Bo');
    fs.writeFileSync(path.join(folder, 'from-user.csv'), 'a,b');
    await h.waitFor(() => heard('from-user.csv was made, from outside the run'), 'Ada to hear of the file by the user');
    await h.api('POST', `/runs/${id}/stop`);
    await runEnded(h, id);
    expect(await h.api('GET', '/space-tools')).toMatchObject([{ name: 'parts', run: { id, number: 1 } }]);
    await h.api('DELETE', `/runs/${id}`);
    const [tool] = await h.api<any[]>('GET', '/space-tools');
    expect(tool.run).toEqual({ id: null, number: 1, title: null });
    await h.api('DELETE', `/space-tools/${tool.id}`);
    expect(await h.api('GET', '/space-tools')).toEqual([]);
  });
});
