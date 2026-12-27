import { afterEach, describe, expect, it } from 'vitest';
import { featuresOf, offered, openFeatures, unwrap } from '../server/runner/features.js';
import { toolsFor } from '../server/runner/tools.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { call, does, finish, resultsOf, script, sentTo, type Step } from './script.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const use = (tool: string, args?: unknown) => call('use_feature', { tool, ...(args === undefined ? {} : { arguments: typeof args === 'string' ? args : JSON.stringify(args) }) });
const ALL = toolsFor({ look: true, diary: true, globalBoard: true, space: true, code: { javascript: [], python: [] }, privately: true, leaders: true, web: { level: 'ask', sites: [] }, alerts: true, standby: true, profiles: true, passing: true, decisions: true, machine: { name: 'Box', about: '' } });

async function run(steps: Record<string, Step[]>, options: Record<string, unknown> = {}, connection: Record<string, unknown> = {}) {
  h = await harness({ brain: script(steps) });
  const conn = await h.addConnection('Fake', connection);
  const ids: string[] = [];
  for (const name of Object.keys(steps)) ids.push(await h.addAgent(name, conn));
  const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: h.folder, postsAs: 'alerts', ...options });
  return { id: id as string, ended: await runEnded(h, id) };
}

describe('what an agent is sent', () => {
  it('is the same small core however much a run has, and leaves nothing out', () => {
    const core = offered(ALL);
    expect(core.map((tool) => tool.name)).toEqual(offered(toolsFor({ look: false, diary: false, globalBoard: false, alerts: true })).map((tool) => tool.name));
    // Every tool is in the core, part of one that is, or behind features.
    const reachable = new Set([...core.map((tool) => tool.name), ...featuresOf(ALL).flatMap((one) => one.tools.map((tool) => tool.name)), ...['list', 'read', 'search', 'versions', 'media'].map((what) => unwrap({ name: 'read_folder', arguments: { do: what } }).name), 'mark_post']);
    expect(ALL.map((tool) => tool.name).filter((name) => !reachable.has(name))).toEqual([]);
    expect(JSON.stringify(core).length).toBeLessThan(JSON.stringify(ALL).length / 2);
  });

  it('lists features in few words, and explains one by its name or by a tool of it', () => {
    const listed = openFeatures(ALL, [], undefined).features as string[];
    expect(listed).toHaveLength(14);
    expect(JSON.stringify(listed).length).toBeLessThan(700);
    expect(openFeatures(ALL, [], 'Pages')).toEqual(openFeatures(ALL, [], 'look_at_page'));
    expect(openFeatures(ALL, [], 'cooking')).toMatchObject({ ok: false, error: expect.stringContaining('There are: clock, pages') });
  });

  it('points to features in the standing prompt of every request, and never changes during a run', async () => {
    await run({ Ada: [does(call('features')), does(call('features', { open: 'diary' })), does(use('diary', { entry: 'x' })), does(finish('wait'))] }, { diary: true });
    const bodies = h!.fake.rawBodies.map((raw) => JSON.parse(raw));
    expect(bodies.length).toBeGreaterThan(3);
    for (const body of bodies) expect(body.messages[0].content).toContain('There are more tools and surfaces than the ones in front of you, if you need something. features lists them.');
    expect(new Set(bodies.map((body) => JSON.stringify(body.tools))).size).toBe(1);
  });
});

describe('using a feature', () => {
  it('works opened or not, with its arguments as text or as an object, and says what was wrong', async () => {
    const { id, ended } = await run({ Ada: [
      does(use('diary', { entry: 'First.' }), call('use_feature', { tool: 'diary', arguments: { entry: 'Second.' } }), use('diary')),
      does(use('check_clock'), use('private_diary'), use('diary', '{"entry":'), use('diary', { entry: 4 }), call('use_feature', {})), does(finish('wait'))] }, { diary: true });
    const [, , opened, clock, unknown, broken, wrong, none] = await resultsOf(h!, id, 'Ada');
    expect(ended.diary.map((entry: any) => entry.body)).toEqual(['First.', 'Second.']);
    expect(opened.entries).toHaveLength(2);
    expect(clock.team_calls_left).toBeGreaterThan(0);
    expect(unknown.error).toBe('There is no tool called "private_diary". features lists what there is.');
    expect(broken).toMatchObject({ ok: false, error: expect.stringContaining('malformed JSON'), arguments_of_the_tool: { type: 'object' } });
    expect(wrong).toMatchObject({ ok: false, arguments_of_the_tool: { properties: { entry: { type: 'string' } } } });
    expect(none.error).toContain('missing required argument: tool');
  });

  it('is no way around a rule of the team, for a feature or for reading', async () => {
    const vote = (args: Record<string, unknown>) => use('team_leader', args);
    const yes: Step = (request) => (/asks for a vote/.test(JSON.stringify(request.messages)) ? does(vote({ do: 'vote', vote: 'yes' }), finish('wait')) : null);
    const ruled: Step = (request) => (/Go on\./.test(JSON.stringify(request.messages)) ? does(use('diary'), call('read_folder', { do: 'list' }), call('read_folder', { do: 'search', query: 'x' }), finish('wait')) : null);
    const leads: Step = (request) => (/now leads the team/.test(JSON.stringify(request.messages)) ? does(vote({ do: 'restrict', what: 'tool', tool: 'check_code' }), vote({ do: 'restrict', what: 'tool', tool: 'read_folder' }), call('post_message', { body: 'Go on.', mentions: ['Bo'] }), finish('wait')) : null);
    const { id } = await run({ Ada: [does(vote({ do: 'propose_leader', agent: 'Ada', powers: ['tools'] }), finish('wait')), leads], Bo: [yes, ruled] }, { leaders: true, diary: true, runCode: true });
    const bo = await resultsOf(h!, id, 'Bo');
    expect(bo.filter((result) => /has restricted read_folder/.test(result.error ?? ''))).toHaveLength(2);
    expect(bo.some((result) => result.entries)).toBe(true);
  });

  it('is described in the prompt for a model that cannot call tools natively', async () => {
    const { ended } = await run({ Ada: [does(call('features')), does(use('diary', { entry: 'By text.' })), does(finish('wait'))] }, { diary: true }, { toolMode: 'promptJson' });
    expect(ended.diary.map((entry: any) => entry.body)).toEqual(['By text.']);
    expect(String(sentTo(h!, 'Ada')[0]!.messages[0]!.content)).toMatch(/- features: [\s\S]*- use_feature: /);
  });
});

describe('the merged tools', () => {
  it('read the folder and mark posts, and name themselves when something is missing', async () => {
    const { id, ended } = await run({
      Ada: [does(call('write_file', { path: 'a.txt', content: 'one\ntwo\n' })), does(call('read_folder', { do: 'list' }), call('read_folder', { do: 'read', path: 'a.txt' }), call('read_folder', { do: 'search', query: 'two', path: '', from_page: 1 }), call('read_folder', { do: 'versions', path: 'a.txt' }), call('read_folder', { do: 'read' }), call('read_folder', { do: 'burn' }), call('post_message', { body: 'Hi.' }), finish('wait'))],
      Bo: [(request) => (/#1 Ada/.test(JSON.stringify(request.messages)) ? does(call('respond_to_post', { post_id: 1, mark: 'on_it' }), finish('wait')) : null)],
    });
    const [, list, read, search, versions, missing, unknown] = await resultsOf(h!, id, 'Ada');
    expect(list.files).toMatchObject([{ path: 'a.txt' }]);
    expect(read.content).toBe('one\ntwo\n');
    expect(search.matches).toHaveLength(1);
    expect(versions.versions.length).toBeGreaterThan(0);
    expect(missing.error).toBe('Tool read_folder missing required argument: path');
    expect(unknown.error).toContain('do is outside its enum');
    expect(ended.posts[0].marks).toMatchObject([{ author: 'Bo', kind: 'on_it' }]);
  });
});
