import { afterEach, describe, expect, it } from 'vitest';
import { agentName, callsMade, turnStart, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const post = (body: string) => ({ name: 'post_message', arguments: { body } });
const finish = (action: string) => ({ name: 'finish_turn', arguments: { action } });
const by = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);
const text = (request: FakeRequest) => request.messages[turnStart(request)]?.content ?? '';
const everything = (name: string) => JSON.stringify(by(name).at(-1)!.messages);

async function start(brain: Brain, first: 'random' | 'Ada' | 'Bo' | 'Cy', extra: Record<string, unknown> = {}, badBo = false) {
  h = await harness({ brain });
  const conn = await h.addConnection('Fake');
  const ids: Record<string, string> = {};
  for (const name of ['Ada', 'Bo', 'Cy']) ids[name] = await h.addAgent(name, badBo && name === 'Bo' ? await h.addConnection('Broken') : conn);
  const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: Object.values(ids), folder: h.folder, firstSpeaker: ids[first] ?? first, ...extra });
  return id as string;
}

describe('opening round', () => {
  it('lets the chosen agent post before anyone else starts, then holds second posts until all have posted', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      const ever = callsMade(request);
      if (ever.length === 0) return { delayMs: me === 'Cy' ? 300 : 0, toolCalls: [post(`${me} first`), post(`${me} too early`), finish('wait')] };
      if (ever.filter((name) => name === 'post_message').length === 2) return { toolCalls: [post(`${me} second`), finish('wait')] };
      return { toolCalls: [finish('wait')] };
    };
    const id = await start(brain, 'Bo');
    const ended = await runEnded(h!, id);
    const bodies = ended.posts.map((entry: any) => entry.body);
    expect(bodies[0]).toBe('Bo first');
    expect(bodies.slice(0, 3).sort()).toEqual(['Ada first', 'Bo first', 'Cy first']);
    expect(bodies).not.toContain('Bo too early');
    expect(bodies).not.toContain('Ada too early');
    expect(bodies).toContain('Bo second');
    // Nobody else was called until Bo's post was up.
    expect(agentName(h!.fake.requests[0]!)).toBe('Bo');
    for (const name of ['Ada', 'Cy']) {
      expect(text(by(name)[0]!)).toContain('Bo first');
      expect(text(by(name)[0]!)).toContain('Bo was picked by Jeffrey to post first.');
      expect(text(by(name)[0]!)).toContain('does not put anyone in charge');
    }
    expect(text(by('Bo')[0]!)).toContain('You were picked by Jeffrey to post first.');
    // Bo rested through the round and was then told, with both other posts, that it was over.
    expect(text(by('Bo')[1]!)).toContain('Everyone has made their first post.');
    expect(text(by('Bo')[1]!)).toContain('Ada first');
    expect(text(by('Bo')[1]!)).toContain('Cy first');
  });

  it('picks another agent when the first one runs out of time, and moves on past an agent that never posts', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      if (me === 'Ada' && callsMade(request).length === 0) return { delayMs: 3500, toolCalls: [finish('wait')] };
      return { toolCalls: callsMade(request).length === 0 ? [post(`${me} here`), finish('wait')] : [finish('wait')] };
    };
    const id = await start(brain, 'Ada', { openingSeconds: 1 });
    const ended = await runEnded(h!, id);
    expect(ended.posts.map((entry: any) => entry.body).sort()).toEqual(['Bo here', 'Cy here']);
    const second = agentName(h!.fake.requests[1]!);
    expect(text(by(second)[0]!)).toContain('Ada had the chance to post first and did not. You were picked at random');
    expect(ended.activity.some((entry: any) => entry.summary.includes('The opening round is over; Ada did not post in it.'))).toBe(true);
  });

  it('passes over a silent agent and one whose provider fails', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      if (me === 'Bo') return { status: 401 };
      if (me === 'Cy') return { toolCalls: [finish('wait')] };
      return { toolCalls: callsMade(request).length === 0 ? [post('Ada here'), finish('wait')] : [finish('wait')] };
    };
    const id = await start(brain, 'Bo', {}, true);
    // The round gets past both; the run then pauses for Bo's provider, as it does without an opening round.
    const ended = await h!.waitFor(async () => {
      const state = await h!.api('GET', `/runs/${id}`);
      return state.run.status === 'paused' ? state : null;
    }, 'run to pause');
    expect(ended.run.pauseReason).toBe('blocked');
    expect(ended.activity.some((entry: any) => entry.summary.includes('The opening round is over; ') && entry.summary.includes('Cy'))).toBe(true);
    expect(ended.posts.filter((entry: any) => entry.kind === 'post').map((entry: any) => entry.body)).toEqual(['Ada here']);
  });

  it('ends idle when nobody ever posts', async () => {
    const id = await start(() => ({ toolCalls: [finish('wait')] }), 'random');
    expect((await runEnded(h!, id)).run.outcome).toBe('idle');
  });

  it('refuses a long first post and an early handoff', async () => {
    const brain: Brain = (request) => {
      const calls = callsMade(request).length;
      if (agentName(request) !== 'Ada') return { delayMs: 200, toolCalls: calls === 0 ? [post('hi'), finish('wait')] : [finish('wait')] };
      if (calls === 0) return { toolCalls: [post('x'.repeat(601))] };
      if (calls === 1) return { toolCalls: [post('short'), { name: 'finish_turn', arguments: { action: 'propose_handoff', handoff: 'Done.' } }] };
      return { toolCalls: [finish('wait')] };
    };
    const id = await start(brain, 'Ada');
    const ended = await runEnded(h!, id);
    expect(ended.posts[0].body).toBe('short');
    expect(everything('Ada')).toContain('at most 600 characters; this one has 601');
    expect(everything('Ada')).toContain('A handoff can be proposed once everyone');
    expect(ended.handoffs).toHaveLength(0);
  });

  it('works with the scripted team, a random start, and rejects a first agent who is not on the run', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const ids = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)];
    await expect(h.api('POST', '/runs', { directive: 'Build.', agentIds: ids.slice(0, 2), folder: h.folder, firstSpeaker: ids[2] })).rejects.toThrow(/not on this run/);
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: h.folder, firstSpeaker: 'random' });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('handoff');
    expect(new Set(ended.posts.slice(0, 3).map((entry: any) => entry.author)).size).toBe(3);
  });
});
