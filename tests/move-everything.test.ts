import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp, type RunningApp } from '../server/app.js';
import { revisionOf } from '../server/workspace.js';
import { unzipTo } from '../server/zip.js';
import { harness, runEnded, skipDiskFlushes, tempDir, type Harness } from './helpers.js';
import { call, does, finish, script, when } from './script.js';

/**
 * One installation with something in every table, moved to an empty one and
 * compared: every table, every page, every export, a team brought back and a
 * run started from a setup.
 *
 * It fails when a table or a page is added that it does not know. Whoever adds
 * one decides here what a move does with it, and puts something in it.
 */

let h: Harness | null = null;
let other: RunningApp | null = null;
afterEach(async () => {
  await h?.close();
  await other?.close();
  h = null;
  other = null;
});

/** Every table, and what a move does with it. */
const TABLES: Record<string, 'moves' | 'moves, with its paths changed' | 'stays behind' | 'moves, apart from what belongs to the computer'> = {
  settings: 'moves, apart from what belongs to the computer',
  connections: 'moves, apart from what belongs to the computer',
  secrets: 'moves', models: 'moves', allowances: 'moves', cycles: 'moves', requests: 'moves',
  devices: 'stays behind', outside_tools: 'stays behind', search_vectors: 'stays behind',
  agents: 'moves', agent_notes: 'moves', agent_tags: 'moves', agent_badges: 'moves', agent_changes: 'moves', agent_skills: 'moves', pictures: 'moves',
  runs: 'moves, with its paths changed', folders: 'moves, with its paths changed', setups: 'moves, with its paths changed',
  run_agents: 'moves', posts: 'moves', responses: 'moves', transcript: 'moves', looks: 'moves', made_files: 'moves', private_messages: 'moves', leadership: 'moves',
  handoffs: 'moves', handoff_files: 'moves', report_cards: 'moves', diary_entries: 'moves', spaces: 'moves', space_events: 'moves', space_tools: 'moves',
  global_boards: 'moves', global_posts: 'moves', global_reads: 'moves', calls: 'moves', context_items: 'moves', marks: 'moves', reading: 'moves',
  notifications: 'moves', activity: 'moves', file_originals: 'moves', file_changes: 'moves', code_runs: 'moves', web_requests: 'moves', web_reads: 'moves', outside_calls: 'moves',
  decisions: 'moves', takeovers: 'moves',
  workspaces: 'moves, with its paths changed', machines: 'moves, apart from what belongs to the computer',
};

/** Every page's data, by the route that serves it. `:run` and `:agent` are filled in with each of them. */
const PAGES = [
  '/connections', '/free-presets', '/agents', '/agents/deleted', '/skills', '/models/used', '/models/history?model=fake-team', '/agents/:agent', '/setups', '/runs/:run/setup', '/runs', '/runs/:run', '/runs/:run/files',
  '/runs/:run/decisions', '/labels', '/badges', '/awards', '/space-tools', '/global-boards', '/global-boards/:board', '/runs/:run/export/parts', '/agents/:agent/export/parts',
];
/** Routes that are not compared as pages, and why. */
const NOT_PAGES: Record<string, string> = {
  '/catalog': 'bundled with the runner',
  '/machine-packs/:language/download': 'a download from this local package cache',
  '/runs/:id/renders/:render': 'large renders stay on the originating host for separate download',
  '/events': 'a stream', '/meta': 'about the app and the computer', '/updates': 'about the app', '/move': 'what would be moved from here', '/move/here': 'about this computer', '/move/file': 'the move itself',
  '/libraries': 'on the computer', '/machines': 'compared as a table', '/machine-packs': 'on the computer', '/search': 'worked out from the tables', '/search/state': 'worked out from the tables', '/machines/runner': 'a file of the app', '/tools': 'stay behind', '/connections/:id/available-models': 'asks the provider', '/connections/:id/price-updates': 'asks the catalog',
  '/fs': 'the disk of the computer', '/folders': 'checked by itself below', '/folders/leftovers': 'the disk of the computer', '/runs/:id/clear': 'the disk of the computer',
  '/agents/:id/export': 'compared as an export', '/runs/:id/export': 'compared as an export', '/transcripts/export': 'compared as an export',
  '/pictures/:id': 'compared below', '/runs/:id/changes/:change': 'compared below', '/runs/:id/file': 'compared below', '/runs/:id/code/:ran': 'compared below', '/runs/:id/tool-calls/:call': 'compared below',
  '/runs/:id/looks/:look': 'compared below', '/runs/:id/looks/:look/clip': 'compared below', '/runs/:id/handoffs/:handoff/file': 'compared below', '/runs/:id/made/:made': 'compared below', '/runs/:id/posts/:post/seen': 'compared below',
};

const get = async (app: RunningApp, route: string) => {
  const response = await fetch(`${app.url}/api${route}`);
  expect(response.status, route).toBe(200);
  return response.json() as Promise<any>;
};
const bytes = async (app: RunningApp, route: string) => {
  const response = await fetch(`${app.url}/api${route}`);
  expect(response.status, route).toBe(200);
  return Buffer.from(await response.arrayBuffer());
};
const tablesOf = (app: RunningApp) => app.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((row) => row.name);
const rows = (app: RunningApp, table: string) => app.db.all<Record<string, unknown>>(`SELECT * FROM ${table} ORDER BY rowid`).map((row) => Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value instanceof Uint8Array ? `bytes:${Buffer.from(value).toString('base64')}` : value])));

describe('moving everything', () => {
  it('knows every table and every page', () => {
    const source = fs.readFileSync(new URL('../server/app.ts', import.meta.url), 'utf8');
    const routes = [...source.matchAll(/api\.get\('([^']+)'/g)].map((match) => match[1]!);
    const known = new Set([...PAGES.map((route) => route.split('?')[0]!.replace(/:(run|agent|board)\b/g, ':id')), ...Object.keys(NOT_PAGES)]);
    expect(routes.filter((route) => !known.has(route)), 'pages this test does not know: say here whether a move has to carry them').toEqual([]);
  });

  it('carries all of it, and the work goes on', { timeout: 120_000 }, async () => {
    const made = await fill();
    const from = h!.app;
    // Nothing is forgotten: every table is known, and has something in it.
    expect(tablesOf(from).filter((table) => !TABLES[table]), 'tables this test does not know: say here what a move does with them, and put something in them').toEqual([]);
    expect(Object.keys(TABLES).filter((table) => !tablesOf(from).includes(table))).toEqual([]);
    expect(Object.keys(TABLES).filter((table) => from.db.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`)!.n === 0), 'tables with nothing in them').toEqual([]);

    const before = { tables: Object.fromEntries(Object.keys(TABLES).map((table) => [table, rows(from, table)])), pages: await pages(from, made), exports: await exportsOf(from, made), files: await records(from, made) };
    // The export of a run tells of the new parts of it.
    const exported = before.exports[`/runs/${made.run}/export`]!;
    const report = exported.get('report.html')!.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');
    for (const said of [
      'Cy Standby, activated by Ada: Check the notes. (can change only notes.md)', 'Vi Answers posts that ask it something, and votes. Activated by Ada', 'The work of an agent that cannot go on goes to the team, after 5 minutes away.',
      'Decision model: fake-decision. Agents could ask it. Also used for: who a post matters to (recorded only).', 'Ada who can activate standby agents, and what those can do everything a team vote no',
      'Bo cannot change docs', "Cy's work went to Ada. Cy passed it on.", 'Are the notes complete? yes (90%) Given to Ada. right: It was.', 'Recorded only. Would have been handed to Bo at once.', 'Humour',
    ]) expect(report).toContain(said);
    expect(exported.get('takeovers.md')).toMatch(/Cy's last post, #\d+:\nCy here\./);
    expect(exported.get('decisions.md')).toMatch(/Asked by an agent, Ada, about notes\.md: Are the notes complete\? \*\*yes \(90%\)\*\* Given to Ada\. Marked right \(It was\.\)/);
    expect(JSON.parse(exported.get('run.json')!)).toMatchObject({ takeovers: [{ from: 'Cy', to: 'Ada', writtenBy: 'agent' }], decisionTotals: { marked: { right: 1 } }, labels: expect.arrayContaining([expect.objectContaining({ name: 'Humour' })]) });
    // The export of an agent tells what it is now, what was changed about it and where it comes from.
    const ada = before.exports[`/agents/${made.ids.Ada}/export`]!.get('setup.md')!;
    expect(ada).toMatch(/^# Ada: runs and setup\n\nNow: fake-team · version 2\n/);
    expect(ada).toMatch(/Changed, version 2\. Plans were missing\.\n  - instructions: You are Ada\. → You are Ada, and you plan first\./);
    expect(ada).toMatch(/Note \(a correction or a note: the same agent\)\. The provider changed its model today\./);
    expect(ada).toContain("It took over Cy's work.");
    expect(before.exports[`/agents/${made.ids.Cy}/export`]!.get('setup.md')).toContain('On standby, activated by Ada. Its work went to Ada.');
    const heir = before.exports[`/agents/${made.ids['Ann II']}/export`]!;
    expect([...heir.values()].join('\n')).toMatch(/Carries on from Ann\. Their history is theirs, and is linked here, not copied\.[^]*Inherited, and not confirmed for this agent yet\.[^]*Planning: Excellent \(inherited, not confirmed\)/);
    expect(JSON.parse(before.exports[`/agents/${made.ids.Bo}/export`]!.get('agent.json')!).agent).toMatchObject({ version: 1, description: 'Careful with words.', skills: [{ name: 'Editing', level: 'strong', remark: 'Shortens well.' }] });
    // Left out, decisions are in no part of it.
    const without = await exportsOf(from, { ...made, runs: [], ids: {} }, [`/runs/${made.run}/export?parts=report,data,board`]);
    const less = without[`/runs/${made.run}/export?parts=report,data,board`]!;
    expect([...less.keys()]).toEqual(['README.txt', 'board.md', 'report.html', 'run.json', 'takeovers.md']);
    expect([...less.values()].join('\n')).not.toMatch(/Are the notes complete|Humour/);
    const response = await fetch(`${from.url}/api/move/file?keys=1`);
    expect(response.status).toBe(200);
    const data = Buffer.from(await response.arrayBuffer());

    const dataDir = tempDir('server-data');
    const into = path.join(tempDir('server'), 'Work');
    other = skipDiskFlushes(await startApp({ dataDir, port: 0, webDir: null, browser: null }));
    const sent = await fetch(`${other.url}/api/move?${new URLSearchParams({ into })}`, { method: 'POST', headers: { 'Content-Type': 'application/gzip' }, body: new Uint8Array(data) });
    expect(sent.status).toBe(200);
    // The connections came along. What they reached on the old computer did not, and the app says so.
    expect(await sent.json()).toMatchObject({
      runs: 2, agents: 6, keys: true, needKeys: [], notMoved: [],
      local: [{ connection: 'Main', models: ['fake-team', 'fake-two'], decision: [] }, { connection: 'Ollama', models: ['fake-decision', 'fake-team'], decision: ['fake-decision'] }],
    });
    await other.close();
    other = skipDiskFlushes(await startApp({ dataDir, port: 0, webDir: null, browser: null }));
    const to = other;

    // Paths are those of the new place, and nothing else in a record is different.
    const folder = path.join(into, path.basename(made.state.run.folder));
    const swaps: Array<[string, string]> = [[made.state.run.folder, folder], [made.project, path.join(into, path.basename(made.project))], [made.lab, path.join(into, 'Lab')], [made.home, into]];
    // A path inside text that is itself JSON is escaped once more for each layer, which shows on Windows.
    const escaped = (text: string, depth: number): string => (depth ? escaped(JSON.stringify(text).slice(1, -1), depth - 1) : text);
    const moved = (value: unknown) => {
      let text = JSON.stringify(value);
      for (const depth of [3, 2, 1]) for (const [was, is] of swaps) text = text.replaceAll(escaped(was, depth), escaped(is, depth));
      return JSON.parse(text);
    };
    for (const [table, what] of Object.entries(TABLES)) {
      const [was, is] = [before.tables[table]!, rows(to, table)];
      if (what === 'stays behind') expect(is, table).toEqual([]);
      else if (what === 'moves') expect(is, table).toEqual(was);
      else if (what === 'moves, with its paths changed') expect(is, table).toEqual(moved(was));
      else if (table === 'machines') expect(is, table).toEqual(was);
      else if (table === 'connections') expect(is, table).toEqual(was.map((row) => ({ ...row, last_test_ok: null, last_test_message: null, last_test_at: null })));
      else {
        // Settings: where files are, who may sign in, and what has not been tested here belong to the computer.
        const own = (row: Record<string, unknown>) => /^(homeFolder$|access\.|moved\.local$)/.test(String(row.key));
        expect(is.filter((row) => !own(row)), table).toEqual(was.filter((row) => !own(row)));
        expect(to.db.getSetting('homeFolder', null)).toBe(into);
        expect(to.db.getSetting('moved.local', null)).toEqual([made.main, made.own]);
        expect(is.filter((row) => String(row.key).startsWith('access.'))).toEqual([]);
      }
    }

    // Every page shows what it showed, and every export holds what it held.
    const after = { pages: await pages(to, made), exports: await exportsOf(to, made), files: await records(to, made) };
    // What a setup says is missing is checked below.
    const one = (setup: any) => ({ ...setup, notes: setup.notes.filter((note: string) => !/reached a program on the computer|is not on your list any more/.test(note)), form: { ...setup.form, tools: null } });
    const said = (route: string, page: any) => (route === '/setups' ? page.map(one) : route.endsWith('/setup') ? one(page) : page);
    for (const [route, page] of Object.entries(before.pages)) expect(here(said(route, after.pages[route])), route).toEqual(here(said(route, moved(page))));
    expect(Object.keys(after.exports)).toEqual(Object.keys(before.exports));
    for (const [name, files] of Object.entries(before.exports)) {
      expect([...after.exports[name]!.keys()], name).toEqual([...files.keys()]);
      for (const [file, content] of files) expect(after.exports[name]!.get(file), `${name}: ${file}`).toBe(/\.(json|html|md|patch|txt)$/.test(file) ? moved(content) : content);
    }
    expect(after.files).toEqual(before.files);
    expect((await get(to, '/folders')).folders).toMatchObject([{ name: 'Project', path: path.join(into, path.basename(made.project)), exists: true }]);
    for (const file of ['notes.md', 'more.md', 'tune.wav']) expect(fs.readFileSync(path.join(folder, file)), file).toEqual(fs.readFileSync(path.join(made.state.run.folder, file)));
    expect((await get(to, '/tools')).tools ?? []).toEqual([]);

    // A setup that names standby agents, a takeover and a decision model opens, and says what has not been seen here yet.
    const untested = (await get(to, '/setups')).find((setup: any) => setup.name === 'Usual');
    expect(untested.notes).toEqual([
      'Main reached a program on the computer this was moved from, and has not been tested here. Ada, Bo, Cy need a model from it. Test it under Providers.',
      'Ollama reached a program on the computer this was moved from, and has not been tested here. Vi, its decision model need a model from it. Test it under Providers.',
      'A tool it gave agents is not on your list any more and is left out.',
    ]);
    expect((await get(to, '/connections')).map((connection: any) => [connection.name, connection.movedHere])).toEqual([['Main', true], ['Ollama', true]]);
    const post = async (route: string, body: unknown = {}) => {
      const answer = await fetch(`${to.url}/api${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      expect(answer.status, `${route}: ${await answer.clone().text()}`).toBe(200);
      return answer.json() as Promise<any>;
    };
    for (const id of [made.main, made.own]) expect(await post(`/connections/${id}/test`)).toMatchObject({ ok: true });
    expect((await get(to, '/connections')).map((connection: any) => connection.movedHere)).toEqual([false, false]);
    const setup = (await get(to, '/setups')).find((one: any) => one.name === 'Usual');
    expect(setup.notes).toEqual(['A tool it gave agents is not on your list any more and is left out.']);
    expect(setup.form).toMatchObject({ agentIds: [made.ids.Ada, made.ids.Bo], standbyIds: [made.ids.Cy, made.ids.Vi], takeover: { mode: 'team' }, decisions: { model: made.model, ask: true, routing: 'record' }, leaders: true });

    // The team comes back with the agent it had activated, and with what it had decided.
    await post(`/runs/${made.run}/reassemble`, { body: 'Go on.' });
    const again = await h!.waitFor(async () => { const state = await get(to, `/runs/${made.run}`); return state.run.status === 'ended' ? state : null; }, 'the team on the new computer');
    expect(again.agents.map((agent: any) => [agent.name, agent.standby, agent.activatedBy])).toEqual([['Ada', false, null], ['Bo', false, null], ['Cy', true, 'Ada'], ['Vi', true, 'Ada']]);
    expect(again.leadership.leaders.map((leader: any) => leader.name)).toEqual(['Ada']);
    expect(again.takeovers).toHaveLength(1);
    expect(again.agents.find((agent: any) => agent.name === 'Cy').calls).toBeGreaterThan(made.state.agents.find((agent: any) => agent.name === 'Cy').calls);

    // A run from the setup starts, with its standby agent and its decision model.
    const form = setup.form;
    const { id: next } = await post('/runs', { directive: 'Once more.', agentIds: form.agentIds, standbyIds: form.standbyIds, newFolder: true, leaders: form.leaders, sharedSpace: form.sharedSpace, diary: form.diary, privateMessages: form.privateMessages, profiles: form.profiles, reserved: form.reserved, takeover: form.takeover, decisions: form.decisions });
    const second = await h!.waitFor(async () => { const state = await get(to, `/runs/${next}`); return state.run.status === 'ended' ? state : null; }, 'the run from the setup');
    expect(second.run.folder.startsWith(into)).toBe(true);
    expect(second.agents.map((agent: any) => [agent.name, agent.standby])).toEqual([['Ada', false], ['Bo', false], ['Cy', true], ['Vi', true]]);
    expect(second.run.decisionSetup).toMatchObject({ model: made.model, ask: true });
    // The agents are who they were: the move is no change to any of them.
    expect(rows(to, 'agent_changes')).toEqual(before.tables.agent_changes);
    expect(rows(to, 'agents').map((agent) => [agent.name, agent.version, agent.succeeds, agent.sunset_at])).toEqual(before.tables.agents!.map((agent) => [agent.name, agent.version, agent.succeeds, agent.sunset_at]));
    expect((await get(to, `/agents/${made.ids['Ann II']}`)).inherited).toEqual((before.pages[`/agents/${made.ids['Ann II']}`] as any).inherited);
  });

  it('takes in a file from a version before all this, and brings it up to date', async () => {
    h = await harness();
    const connection = await h.addConnection('Main', { apiKey: 'sk-very-secret' });
    const ids = [await h.addAgent('Ada', connection), await h.addAgent('Bo', connection)];
    const idle = await h.addAgent('Cy', connection);
    await h.api('PUT', '/folders/home', { path: tempDir('home') });
    const { id: run } = await h.api('POST', '/runs', { directive: 'Do it.', agentIds: ids, newFolder: true });
    const state = await runEnded(h, run);
    await h.api('POST', '/setups', { name: 'Usual', runId: run });
    // The database as 0.21 left it: without the tables and columns that came after.
    const raw = h.app.db.raw;
    for (const table of ['agent_changes', 'agent_skills', 'decisions', 'takeovers']) raw.exec(`DROP TABLE ${table}`);
    const later: Record<string, string[]> = {
      agents: ['description', 'description_inherited', 'locked_at', 'version', 'sunset_at', 'succeeds', 'may_move', 'lead_connection_id', 'lead_model'],
      run_agents: ['standby', 'activated_by', 'activated_at', 'task', 'profile', 'agent_version', 'saw_own', 'may_move', 'kind', 'lead'],
      runs: ['profiles', 'reserved', 'takeover', 'decisions'], connections: ['decision_form'], models: ['decision'],
    };
    for (const [table, columns] of Object.entries(later)) for (const column of columns) raw.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    const stored = JSON.parse(h.app.db.get<{ form: string }>('SELECT form FROM setups')!.form);
    for (const key of ['standbyIds', 'profiles', 'reserved', 'takeover', 'decisions']) delete stored[key];
    h.app.db.run('UPDATE setups SET form = ?', JSON.stringify(stored));
    raw.exec('PRAGMA user_version = 2');
    const data = await bytes(h.app, '/move/file?keys=1');

    const dataDir = tempDir('server-data');
    const into = path.join(tempDir('server'), 'Work');
    other = skipDiskFlushes(await startApp({ dataDir, port: 0, webDir: null, browser: null }));
    const sent = await fetch(`${other.url}/api/move?${new URLSearchParams({ into })}`, { method: 'POST', headers: { 'Content-Type': 'application/gzip' }, body: new Uint8Array(data) });
    expect(await sent.json()).toMatchObject({ runs: 1, agents: 3, local: [{ connection: 'Main', models: ['fake-team'], decision: [] }] });
    await other.close();
    other = skipDiskFlushes(await startApp({ dataDir, port: 0, webDir: null, browser: null }));

    expect(tablesOf(other).filter((table) => !TABLES[table])).toEqual([]);
    expect(Object.keys(TABLES).filter((table) => !tablesOf(other!).includes(table))).toEqual([]);
    // Agents that had been on a run are locked as they were. One that never made a call is not.
    expect((await get(other, '/agents')).map((agent: any) => [agent.name, agent.locked, agent.version])).toEqual([['Ada', true, 1], ['Bo', true, 1], ['Cy', false, 1]]);
    expect((await get(other, `/agents/${idle}`)).name).toBe('Cy');
    const moved = await get(other, `/runs/${run}`);
    expect(moved.posts).toEqual(state.posts);
    expect(moved.agents.map((agent: any) => [agent.name, agent.standby, agent.voter])).toEqual([['Ada', false, false], ['Bo', false, false]]);
    expect(moved).toMatchObject({ takeovers: [], decisions: [] });
    expect((await get(other, '/setups'))[0].form).toMatchObject({ agentIds: ids, standbyIds: [], takeover: { mode: 'wait' }, decisions: { model: null } });
    const answer = await fetch(`${other.url}/api/runs/${run}/reassemble`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Go on.' }) });
    expect(answer.status).toBe(200);
    await h.waitFor(async () => (await get(other!, `/runs/${run}`)).run.status === 'ended', 'the team on the new computer');
  });
});

type Made = Awaited<ReturnType<typeof fill>>;

/**
 * A page without what belongs to the computer or to the app as it is running:
 * whether a connection was tested here, and whether agents can still be asked
 * for report cards, which ends with every restart.
 */
function here(page: unknown): unknown {
  return JSON.parse(JSON.stringify(page, (key, value) => (['movedHere', 'lastTest', 'canAskForCards'].includes(key) ? undefined : value)));
}

/** The data of every page. */
async function pages(app: RunningApp, made: Made): Promise<Record<string, unknown>> {
  const found: Record<string, unknown> = {};
  for (const route of PAGES) {
    const each = route.includes(':agent') ? Object.values(made.ids).map((id) => route.replace(':agent', id)) : route.includes(':run') ? made.runs.map((id) => route.replace(':run', id)) : [route.replace(':board', made.board)];
    for (const one of each) found[one] = await get(app, one);
  }
  return found;
}

/** Every export, as its files. One that holds a single file is sent as that file. */
async function exportsOf(app: RunningApp, made: Pick<Made, 'runs' | 'ids'>, more: string[] = []): Promise<Record<string, Map<string, string>>> {
  const found: Record<string, Map<string, string>> = {};
  const text = (name: string) => /\.(json|html|md|patch|txt)$/.test(name);
  for (const route of [...made.runs.map((id) => `/runs/${id}/export`), ...Object.values(made.ids).map((id) => `/agents/${id}/export`), ...(made.runs.length ? ['/transcripts/export'] : []), ...more]) {
    const response = await fetch(`${app.url}/api${route}`);
    expect(response.status, route).toBe(200);
    const data = Buffer.from(await response.arrayBuffer());
    if (response.headers.get('content-type') !== 'application/zip') {
      found[route] = new Map([[response.headers.get('content-type')!.includes('json') ? 'one.json' : 'one.md', data.toString('utf8')]]);
      continue;
    }
    const out = tempDir('export');
    unzipTo(data, out);
    const top = path.join(out, fs.readdirSync(out)[0]!);
    found[route] = new Map((fs.readdirSync(top, { recursive: true }) as string[]).filter((name) => fs.statSync(path.join(top, name)).isFile()).sort().map((name) => [name.replaceAll('\\', '/'), text(name) ? fs.readFileSync(path.join(top, name), 'utf8') : fs.readFileSync(path.join(top, name)).toString('base64')]));
  }
  return found;
}

/** Single records and files that pages open. */
async function records(app: RunningApp, made: Made): Promise<Record<string, string>> {
  const run = `/runs/${made.run}`;
  const routes = [
    `/pictures/${made.picture}`, `${run}/changes/1`, `${run}/file?path=notes.md`, `${run}/code/1`, `${run}/tool-calls/1`, `${run}/looks/1`, `${run}/looks/1/clip`,
    `${run}/handoffs/1/file?path=notes.md`, `${run}/made/1`, `${run}/posts/2/seen`,
  ];
  const found: Record<string, string> = {};
  for (const route of routes) found[route] = (await bytes(app, route)).toString('base64');
  return found;
}

/** The smallest picture there is. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** An installation in which everything has been used. */
async function fill() {
  h = await harness({
    brain: script({
      Ada: [
        does(
          call('activate', { agent: 'Vi', task: 'Answer our questions.' }),
          call('team_leader', { do: 'propose_leader', agent: 'Ada', powers: ['files', 'standby'] }),
          call('shared_workspace', { steps: [{ do: 'make', object: 'words', fields: [{ name: 'word', type: 'text' }] }, { do: 'add', object: 'words', values: [{ field: 'word', value: 'one' }] }] }),
          call('write_file', { path: 'notes.md', content: '# Notes\n\nOne.\n' }),
          call('diary', { entry: 'Started well.' }),
          call('send_private_message', { to: ['Bo'], body: 'Between us.' }),
          call('post_to_global_board', { title: 'Hello', body: 'From this run.' }),
          call('post_message', { body: 'Vote please.', mentions: ['Bo'], ask: 'yes_no' }),
          finish('wait'),
        ),
        when(/now leads the team/, does(
          call('team_leader', { do: 'restrict', what: 'change', path: 'docs', agents: ['Bo'] }),
          call('activate', { agent: 'Cy', task: 'Check the notes.', files: ['notes.md'], change_only: ['notes.md'] }),
          call('ask_decision', { question: 'Are the notes complete?', options: ['yes', 'no'], files: ['notes.md'] }),
          call('teammate_profile', { agent: 'Bo' }),
          finish('wait'),
        )),
      ],
      Bo: [
        when(/Vote please/, does(call('team_leader', { do: 'vote', vote: 'yes' }), call('respond_to_post', { post_id: 3, choice: 'yes' }), call('write_file', { path: 'more.md', content: 'Two.\n' }), finish('wait'))),
        when(/Cy here/, does(finish('propose_handoff', { handoff: 'Done. See notes.md.' }))),
      ],
      Cy: [does(call('post_message', { body: 'Cy here.' }), call('pass_work', { done: 'Read the notes.', not_done: 'Nothing.', to: 'Ada' }), finish('wait'))],
      // Ann works alone, on a run that shows posts as alerts.
      Ann: [does(call('post_message', { body: 'Ann here.' }), call('read_board', { next_time: { views: [], threads: [1], authors: ['Jeffrey'] } }), call('mark_post', { post_id: 1, mark: 'on_it' }), call('mark_post', { post_id: 1, mark: 'done' }), finish('propose_handoff', { handoff: 'A plan.' }))],
    }),
  });
  const home = tempDir('home');
  const project = tempDir('project');
  fs.writeFileSync(path.join(project, 'readme.md'), 'A project.\n');
  await h.api('PUT', '/folders/home', { path: home });
  const { id: named } = await h.api('POST', '/folders', { name: 'Project', path: project });
  const main = await h.addConnection('Main', { apiKey: 'sk-very-secret' });
  await h.api('PUT', `/connections/${main}/models`, { model: 'fake-two', inputRate: 1, outputRate: 2 });
  await h.api('POST', `/connections/${main}/allowances`, { name: 'Free', models: ['fake-team'], period: 'day', requests: 500 });
  const own = await h.addConnection('Ollama', { kind: 'local', maxConcurrent: 1 });
  const model = await h.addDecisionModel(own, 'systemone');
  const ids: Record<string, string> = {};
  for (const name of ['Ada', 'Bo', 'Cy', 'Ann']) ids[name] = await h.addAgent(name, main, `You are ${name}.`);
  ids.Vi = (await h.api('POST', '/agents', { name: 'Vi', connectionId: own, model: model.model, picture: `data:image/png;base64,${PNG}` })).id;
  await h.api('PUT', `/agents/${ids.Bo}/profile`, { description: 'Careful with words.', skills: [{ name: 'Editing', level: 'strong', remark: 'Shortens well.' }] });
  await h.api('PUT', `/agents/${ids.Ann}/profile`, { description: 'Draws plans.', skills: [{ name: 'Planning', level: 'excellent' }] });
  await h.api('POST', `/agents/${ids.Ada}/notes`, { body: 'Likes lists.' });
  await h.api('POST', '/tags', { agentIds: [ids.Ada, ids.Bo], tag: 'writers' });
  await h.api('POST', `/agents/${ids.Ada}/marks`, { text: 'The provider changed its model today.' });
  const { id: board } = await h.api('POST', '/global-boards', { name: 'Everyone' });

  const { id: run } = await h.api('POST', '/runs', {
    directive: 'Write the notes.', agentIds: [ids.Ada, ids.Bo], standbyIds: [ids.Cy, ids.Vi], newFolder: true, leaders: true, sharedSpace: true, diary: true, privateMessages: true, reportCards: true, globalBoardId: board, web: { level: 'sites', sites: ['example.org'] },
    profiles: { own: { description: true, skills: true }, mates: { description: true, skills: true }, standby: { description: true, skills: true, capabilities: true } },
    takeover: { mode: 'team' }, decisions: { model, ask: true, routing: 'record' },
  });
  await runEnded(h, run);
  const { id: alone } = await h.api('POST', '/runs', { directive: 'Draw a plan.', agentIds: [ids.Ann], folderId: named, postsAs: 'alerts' });
  await runEnded(h, alone);

  // After the run: a badge, report cards, labels, a mark on a decision, a setup, and an agent that was changed, sunset and succeeded.
  await h.api('POST', `/runs/${run}/badges`, { agentId: ids.Bo, badge: 'best-contributor', note: 'Kept it short.' });
  await h.api('PUT', '/labels', { labels: [{ name: 'Humour', question: 'Is this post funny?' }] });
  await h.api('POST', `/runs/${run}/labels`, { model });
  await h.api('PATCH', `/decisions/${h.app.db.get<{ id: number }>('SELECT id FROM decisions ORDER BY id')!.id}`, { mark: 'right', note: 'It was.' });
  await h.api('PATCH', `/agents/${ids.Ada}`, { name: 'Ada', connectionId: main, model: 'fake-team', instructions: 'You are Ada, and you plan first.', unlock: { kind: 'change', reason: 'Plans were missing.' } });
  await h.api('POST', `/agents/${ids.Ann}/sunset`);
  ids['Ann II'] = (await h.api('POST', `/agents/${ids.Ann}/successor`, { connectionId: main, model: 'fake-two' })).id;
  await h.api('POST', '/setups', { name: 'Usual', runId: run });
  await h.api('POST', '/setups', { name: 'By hand', form: { directive: 'x', agentIds: [ids.Ada], standbyIds: [ids.Bo], place: named, takeover: { mode: 'agent', to: ids.Ada, awayMinutes: 9 }, decisions: { model, circles: 'act' } } });

  // What needs a browser, the internet or a program of Jeffrey's to come about is put in as it would have been written.
  const db = h.app.db;
  const folder = (await h.api('GET', `/runs/${run}`)).run.folder as string;
  const now = Date.now();
  const who = [ids.Bo!, 'Bo'] as const;
  const tune = Buffer.from('RIFF0000WAVEfmt ');
  fs.writeFileSync(path.join(folder, 'tune.wav'), tune);
  db.run("INSERT INTO made_files (run_id, path, agent_id, agent_name, op, type, bytes, revision, ts) VALUES (?, 'tune.wav', ?, ?, 'made', 'audio/wav', 16, ?, ?)", run, ...who, revisionOf(tune), now);
  db.run("INSERT INTO looks (run_id, agent_id, agent_name, path, screen, steps, notes, image, ts, seconds, sound, clip) VALUES (?, ?, ?, 'index.html', 'desktop', '[]', '[]', ?, ?, 1.5, NULL, ?)", run, ...who, Buffer.from([0xff, 0xd8, 0xff, 0xd9]), now, Buffer.from('clip'));
  db.run('UPDATE looks SET number = 1');
  db.run("INSERT INTO handoff_files (handoff_id, path, type, data) VALUES (?, 'notes.md', 'text/markdown', ?)", db.get<{ id: number }>('SELECT id FROM handoffs WHERE run_id = ?', run)!.id, Buffer.from('# Notes\n'));
  db.run("INSERT INTO code_runs (run_id, agent_id, agent_name, path, language, code, args, output, error, ms, ts) VALUES (?, ?, ?, NULL, 'javascript', 'console.log(1)', '[]', '1\n', NULL, 5, ?)", run, ...who, now);
  db.run("INSERT INTO web_reads (run_id, agent_id, agent_name, url, final_url, title, error, ts) VALUES (?, ?, ?, 'https://example.org/', NULL, 'Example', NULL, ?)", run, ...who, now);
  db.run("INSERT INTO web_requests (post_id, run_id, agent_id, agent_name, url, host, ts) VALUES (?, ?, ?, ?, 'https://example.com/a', 'example.com', ?)", db.get<{ id: number }>('SELECT id FROM posts WHERE run_id = ? AND number = 2', run)!.id, run, ...who, now);
  db.run("INSERT INTO outside_tools (id,name,command,args,endings,off,served,checked_at,created_at) VALUES ('t', 'Tool', '/bin/sh', '[]', '[]', '[]', '[]', 0, 0)");
  db.run("INSERT INTO outside_calls (run_id, agent_id, agent_name, program, tool, args, result, failed, files, ms, ts) VALUES (?, ?, ?, 'Tool', 'do', '{}', 'ok', 0, '[]', 3, ?)", run, ...who, now);
  db.run("INSERT INTO devices (id, token_hash, place, name, created_at, last_seen) VALUES ('d', 'hash', 'away', 'Phone', ?, ?)", now, now);
  db.run("INSERT OR IGNORE INTO global_reads (board_id, thread, run_id, team, agent_id, agent_name, ts) VALUES (?, 1, ?, 1, ?, ?, ?)", board, run, ...who, now);
  // A setup that gave agents one of Jeffrey's tools.
  const usual = db.get<{ id: string; form: string }>("SELECT id, form FROM setups WHERE name = 'Usual'")!;
  db.run('UPDATE setups SET form = ? WHERE id = ?', JSON.stringify({ ...JSON.parse(usual.form), tools: { t: true } }), usual.id);

  const state = await h.api('GET', `/runs/${run}`);
  db.run("INSERT INTO search_vectors (key, hash, vector) VALUES ('run x', 'h', ?)", Buffer.alloc(8));
  // A second workspace with a machine of its own. The machine is not there; what is kept about it moves all the same.
  const lab = path.join(tempDir('lab'), 'Lab');
  fs.mkdirSync(lab);
  db.run("INSERT INTO machines (id, name, kind, address, port, code, info, created_at) VALUES ('machine_1', 'Box', 'vm', '192.168.56.10', 47400, 'AAAAAAAAAAAAAAAAAAAAAAAAA', '{}', 1)");
  await h.api('POST', '/workspaces', { name: 'Lab', path: lab, machineId: 'machine_1' });
  return { lab, home, project, named, main, own, model, ids, board, run, runs: [run, alone as string], state, picture: db.get<{ id: string }>('SELECT id FROM pictures')!.id };
}
