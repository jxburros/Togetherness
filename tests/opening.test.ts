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
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Resolves once this agent has sent its nth request: with one place at a time, that also means earlier places have passed. */
const asked = (name: string, times = 1) => h!.waitFor(() => by(name).length >= times, `request ${times} from ${name}`);
const posts = (state: any) => state.posts.filter((entry: any) => entry.kind === 'post').map((entry: any) => entry.body);
const logged = (state: any, part: string) => state.activity.some((entry: any) => entry.summary.includes(part));

async function start(brain: Brain, order: string[] | 'random', extra: Record<string, unknown> = {}, separate: string[] = []) {
  h = await harness({ brain });
  const conn = await h.addConnection('Fake');
  const ids: Record<string, string> = {};
  for (const name of ['Ada', 'Bo', 'Cy']) ids[name] = await h.addAgent(name, separate.includes(name) ? await h.addConnection(`For ${name}`) : conn);
  const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: Object.values(ids), folder: h.folder, postingOrder: order === 'random' ? order : order.map((name) => ids[name]), ...extra });
  return id as string;
}

describe('opening round', () => {
  it('takes first posts one at a time in the chosen order, and holds second posts until the round is over', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      const ever = callsMade(request);
      if (ever.length === 0) return { delayMs: me === 'Cy' ? 200 : 0, toolCalls: [post(`${me} first`), ...(me === 'Ada' ? [] : [post(`${me} too early`)]), finish('wait')] };
      return { toolCalls: me === 'Cy' && ever.filter((name) => name === 'post_message').length === 2 ? [post('Cy second'), finish('wait')] : [finish('wait')] };
    };
    const id = await start(brain, ['Cy', 'Bo', 'Ada']);
    const ended = await runEnded(h!, id);
    expect(posts(ended)).toEqual(['Cy first', 'Bo first', 'Ada first', 'Cy second']);
    expect(h!.fake.requests.slice(0, 3).map(agentName)).toEqual(['Cy', 'Bo', 'Ada']);
    expect(text(by('Bo')[0]!)).toContain('Cy first');
    expect(text(by('Ada')[0]!)).toContain('Cy first');
    expect(text(by('Ada')[0]!)).toContain('Bo first');
    for (const name of ['Ada', 'Bo', 'Cy']) {
      const opening = text(by(name)[0]!);
      expect(opening).toContain('one opening post on the board, one at a time, capped at 600 characters.');
      expect(opening).toContain('It is now your turn to post: you have 90 seconds, with one 60-second second chance later.');
      // Agents are not told the order, how it came about, or who is waiting.
      expect(opening).not.toMatch(/order|random|chosen|picked|selected|in charge|Jeffrey|teammates right now/i);
    }
    expect(text(by('Cy')[0]!)).not.toMatch(/\b(Bo|Ada)\b/);
    expect(text(by('Cy')[1]!)).toContain('Everyone has made their first post.');
  });

  it('moves on after the first-post time and gives a second chance at the end', async () => {
    const brain: Brain = async (request) => {
      const me = agentName(request);
      const calls = callsMade(request).length;
      if (me === 'Ada' && calls === 0) {
        await asked('Bo');
        return { toolCalls: [{ name: 'list_files', arguments: {} }] };
      }
      if (me === 'Ada' && calls === 1) return { toolCalls: [finish('wait')] };
      if (me === 'Ada' && calls === 2) return { toolCalls: [post('Ada at last'), finish('wait')] };
      // Ada's turn has to be over before its second chance comes.
      if (me === 'Bo' && calls === 0) await asked('Ada', 2).then(() => sleep(300));
      return { toolCalls: calls === 0 ? [post(`${me} here`), finish('wait')] : [finish('wait')] };
    };
    const id = await start(brain, ['Ada', 'Bo', 'Cy'], { openingSeconds: 2 });
    const ended = await runEnded(h!, id);
    expect(posts(ended)).toEqual(['Bo here', 'Cy here', 'Ada at last']);
    expect(text(by('Bo')[0]!)).not.toContain('Ada');
    expect(text(by('Ada')[2]!)).toContain('This is your second chance: you have 60 seconds');
    expect(logged(ended, 'Everyone has made their first post.')).toBe(true);
  });

  it('holds a late first post for the second chance, where it can be changed or left as it is', async () => {
    const brain: Brain = async (request) => {
      const me = agentName(request);
      const calls = callsMade(request).length;
      // Both late posts have to be in before Cy's ends the first pass.
      if (me === 'Cy' && calls === 0) await sleep(400);
      if (me === 'Cy') return { toolCalls: calls === 0 ? [post('Cy here'), finish('wait')] : [finish('wait')] };
      if (calls === 0) await asked(me === 'Ada' ? 'Bo' : 'Cy');
      if (calls === 0) return { toolCalls: [post(`${me} late`), post(`${me} extra`)] };
      if (me === 'Ada' && calls === 2) return { toolCalls: [post('Ada changed'), finish('wait')] };
      return { toolCalls: [finish('continue')].map((call) => (calls > 2 ? finish('wait') : call)) };
    };
    const id = await start(brain, ['Ada', 'Bo', 'Cy'], { openingSeconds: 2 });
    const ended = await runEnded(h!, id);
    expect(posts(ended)).toEqual(['Cy here', 'Ada changed', 'Bo late']);
    expect(everything('Ada')).toContain('Your time to post had passed, so this post is being held');
    expect(text(by('Ada')[1]!)).toContain('the held post is published as you wrote it:\n\nAda late');
    // The posts made in the meantime come with the second chance.
    expect(text(by('Ada')[1]!)).toContain('Cy here');
    expect(logged(ended, 'Everyone has made their first post.')).toBe(true);
  });

  it('ends the round when a second chance runs out', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      const calls = callsMade(request).length;
      if (me === 'Bo' && calls === 0) return { delayMs: 5500, toolCalls: [finish('wait')] };
      return { toolCalls: calls === 0 ? [post(`${me} here`), finish('wait')] : [finish('wait')] };
    };
    const id = await start(brain, ['Ada', 'Bo', 'Cy'], { openingSeconds: 2, secondChanceSeconds: 1 });
    const ended = await runEnded(h!, id);
    expect(posts(ended)).toEqual(['Ada here', 'Cy here']);
    expect(logged(ended, 'Bo was given a second chance')).toBe(true);
    expect(logged(ended, 'The opening round is over; Bo did not post in it.')).toBe(true);
    // The reminder was never delivered, so Bo is only told that the round is over.
    expect(everything('Bo')).not.toContain('This is your second chance');
  });

  it('holds file changes and notes until the round is over, and costs a posted agent no calls meanwhile', async () => {
    const write = (me: string) => ({ name: 'write_file', arguments: { path: `${me}.txt`, content: me } });
    const brain: Brain = (request) => {
      const me = agentName(request);
      const calls = callsMade(request).length;
      if (calls === 0) {
        const note = me === 'Bo' ? [{ name: 'respond_to_post', arguments: { post_id: 1, note: 'a second message' } }] : [];
        return { delayMs: me === 'Cy' ? 500 : 0, toolCalls: [write(me), ...note, post(`${me} here`)] };
      }
      return { toolCalls: by(me).length === 2 ? [write(me), finish('wait')] : [finish('wait')] };
    };
    const id = await start(brain, ['Ada', 'Bo', 'Cy']);
    const ended = await runEnded(h!, id);
    expect(h!.fake.requests.slice(0, 3).map(agentName)).toEqual(['Ada', 'Bo', 'Cy']);
    for (const name of ['Ada', 'Bo', 'Cy']) expect(everything(name)).toContain('Files can be changed once the opening round is over');
    expect(everything('Bo')).toContain('but not add a note');
    expect(ended.files.map((file: any) => file.path).sort()).toEqual(['Ada.txt', 'Bo.txt', 'Cy.txt']);
    const over = ended.activity.find((entry: any) => entry.summary.startsWith('Everyone has made'));
    for (const entry of ended.activity.filter((item: any) => item.kind === 'file')) expect(entry.id).toBeGreaterThan(over.id);
  });

  it('gets past an agent whose provider fails', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      if (me === 'Bo') return { status: 401 };
      return { toolCalls: callsMade(request).length === 0 ? [post(`${me} here`), finish('wait')] : [finish('wait')] };
    };
    const id = await start(brain, ['Bo', 'Ada', 'Cy'], {}, ['Bo']);
    // As without an opening round, the run pauses for Bo's provider once the others are done.
    const paused = await h!.waitFor(async () => {
      const state = await h!.api('GET', `/runs/${id}`);
      return state.run.status === 'paused' ? state : null;
    }, 'run to pause');
    expect(paused.run.pauseReason).toBe('blocked');
    expect(posts(paused)).toEqual(['Ada here', 'Cy here']);
    expect(logged(paused, 'The opening round is over; Bo did not post in it.')).toBe(true);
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
      if (calls === 1) return { toolCalls: [{ name: 'post_message', arguments: { body: 'x'.repeat(590), mentions: ['Bo'], ask: 'choice', choices: ['yes please', 'no'] } }] };
      if (calls === 2) return { toolCalls: [post('y'.repeat(600)), { name: 'finish_turn', arguments: { action: 'propose_handoff', handoff: 'Done.' } }] };
      return { toolCalls: [finish('wait')] };
    };
    const id = await start(brain, ['Ada', 'Bo', 'Cy']);
    const ended = await runEnded(h!, id);
    expect(posts(ended)[0]).toBe('y'.repeat(600));
    expect(everything('Ada')).toContain('at most 600 characters; this one has 601');
    expect(everything('Ada')).toContain('choices included; this one has 602');
    expect(everything('Ada')).toContain('A handoff can be proposed once the opening round is over');
    expect(ended.handoffs).toHaveLength(0);
  });

  it('works with the scripted team in a random order, and rejects an incomplete order', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const ids = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)];
    for (const postingOrder of [ids.slice(0, 2), [ids[0], ids[0], ids[1]], 'alphabetical']) {
      await expect(h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: h.folder, postingOrder })).rejects.toThrow(/every selected agent once/);
    }
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: h.folder, postingOrder: 'random' });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('handoff');
    expect(new Set(ended.posts.slice(0, 3).map((entry: any) => entry.author)).size).toBe(3);
  });
});
