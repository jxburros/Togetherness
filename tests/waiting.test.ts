import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentName, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { vi.restoreAllMocks(); await h?.close(); h = undefined; });

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const does = (...toolCalls: Array<ReturnType<typeof call>>): FakeReply => ({ toolCalls });
const wait = (extra: Record<string, unknown> = {}) => call('finish_turn', { action: 'wait', ...extra });
const textOf = (request: FakeRequest) => request.messages.map((message) => String(message.content)).join('\n');
const sentTo = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);
const results = (request: FakeRequest) => request.messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(String(message.content)));
const PLAYERS = ['Bo', 'Cy', 'Di', 'Ed'];

/**
 * Ada asks everyone something and waits. Each player answers with a post, a private message and an acknowledgement,
 * in separate model calls, so that each could wake her. `silent` never acknowledge.
 */
async function round(quiet: boolean, silent: string[] = [], extra: Record<string, unknown> = {}) {
  let asked = 0;
  let again = 0;
  const step: Record<string, number> = {};
  const brain: Brain = (request) => {
    const name = agentName(request);
    if (name === 'Ada') {
      if (!asked) {
        asked = -1;
        return does(call('post_message', { body: 'Ready?', mentions: PLAYERS, ask: 'acknowledge' }));
      }
      if (asked < 0) asked = results(request).find((result) => result.post_id)!.post_id;
      again += 1;
      return does(wait(quiet ? { until_answered: asked, ...extra } : {}));
    }
    const post = /#(\d+) Ada/.exec(textOf(request))?.[1];
    if (!post) return does(wait());
    step[name] = (step[name] ?? 0) + 1;
    if (step[name] === 1) return does(call('post_message', { body: `${name} speaks`, reply_to: Number(post) }));
    if (step[name] === 2) return does(call('send_private_message', { to: ['Ada'], body: `${name} whispers` }));
    if (step[name] === 3 && !silent.includes(name)) return does(call('respond_to_post', { post_id: Number(post) }), wait());
    return does(wait());
  };
  h = await harness({ brain });
  const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
  const agentIds: string[] = [];
  for (const name of ['Ada', ...PLAYERS]) agentIds.push(await h.addAgent(name, conn));
  const { id } = await h.api('POST', '/runs', { directive: 'Play.', agentIds, folder: h.folder, privateMessages: true });
  return { id: id as string, waits: () => again };
}

describe('waiting until everyone has answered', () => {
  it('wakes the one who asked once, with everything that was said', async () => {
    const loud = await round(false);
    await runEnded(h!, loud.id);
    const before = sentTo('Ada').length;
    await h!.close();

    const quiet = await round(true);
    const state = await runEnded(h!, quiet.id);
    // One to ask, one to wait, and one when everyone has answered.
    expect(sentTo('Ada')).toHaveLength(3);
    expect(before).toBeGreaterThan(3);
    const last = textOf(sentTo('Ada').at(-1)!);
    for (const name of PLAYERS) {
      expect(last).toContain(`${name} speaks`);
      expect(last).toContain(`${name} whispers`);
    }
    expect(last).not.toContain('Still missing');
    expect(state.run.outcome).toBe('idle');
  });

  it('wakes once when somebody never answers, says who, and lets the run end', async () => {
    const quiet = await round(true, ['Di']);
    const state = await runEnded(h!, quiet.id);
    const last = textOf(sentTo('Ada').at(-1)!);
    expect(last).toMatch(/Still missing: Di\. Nobody else has anything to do\./);
    expect(last).toContain('Di whispers');
    expect(sentTo('Ada').length).toBeLessThanOrEqual(3);
    expect(state.run.outcome).toBe('idle');
  });

  it('wakes again after a reminder that brings no answer, also in a later run', async () => {
    let asked = 0;
    let woken = 0;
    let earlier = true;
    h = await harness({ brain: (request) => {
      if (earlier || agentName(request) !== 'Ada') return does(wait());
      if (!asked) { asked = -1; return does(call('post_message', { body: 'Ready?', mentions: ['Bo'], ask: 'acknowledge' })); }
      if (asked < 0) asked = results(request).find((result) => result.post_id)!.post_id;
      const told = textOf(request).split('Still missing: Bo.').length - 1;
      if (told > woken) {
        woken = told;
        if (told === 1) return does(call('post_message', { body: 'Still waiting for Bo.', reply_to: asked, mentions: ['Bo'] }), wait({ until_answered: asked }));
      }
      return does(wait({ until_answered: asked }));
    } });
    const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    // Posts are numbered from 1 in every run, so in a later one their numbers are not their ids.
    const first = await h.api('POST', '/runs', { directive: 'Play.', agentIds, folder: h.folder });
    await h.api('POST', `/runs/${first.id}/posts`, { body: 'Hello.' });
    await runEnded(h, first.id, 15_000);
    earlier = false;
    const { id } = await h.api('POST', '/runs', { directive: 'Play.', agentIds, folder: h.folder });
    await runEnded(h, id, 15_000);
    expect(asked).toBe(1);
    expect(woken).toBe(2);
  });

  it('names the user when only their answer is missing, and then waits for it', async () => {
    let asked = 0;
    h = await harness({ brain: (request) => {
      if (!asked) { asked = -1; return does(call('post_message', { body: 'Red or blue?', mentions: ['Jeffrey'], ask: 'choice', choices: ['Red', 'Blue'] })); }
      if (asked < 0) asked = results(request).find((result) => result.post_id)!.post_id;
      return does(wait({ until_answered: asked }));
    } });
    const ada = await h.addAgent('Ada', await h.addConnection('Fake'));
    const { id } = await h.api('POST', '/runs', { directive: 'Ask.', agentIds: [ada], folder: h.folder });
    await h.waitFor(async () => (await h!.api('GET', `/runs/${id}`)).run.pauseReason === 'question', 'the question');
    expect(textOf(sentTo('Ada').at(-1)!)).toContain('Still missing: Jeffrey.');
    expect((await h.api('GET', '/runs')).runs[0].asks).toBe(1);
    await h.api('POST', `/runs/${id}/posts/${asked}/respond`, { choice: 'Red' });
    expect((await runEnded(h, id)).run.outcome).toBe('idle');
  });

  it('ends when two agents wait for each other', async () => {
    const asked: Record<string, number> = {};
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      if (!asked[name]) { asked[name] = -1; return does(call('post_message', { body: 'You first.', mentions: [name === 'Ada' ? 'Bo' : 'Ada'], ask: 'acknowledge' })); }
      if (asked[name]! < 0) asked[name] = results(request).find((result) => result.post_id)!.post_id;
      return does(wait({ until_answered: asked[name] }));
    } });
    const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Play.', agentIds, folder: h.folder });
    const state = await runEnded(h, id, 15_000);
    expect(state.run.outcome).toBe('idle');
    expect(h.fake.requests.length).toBeLessThan(12);
  });

  it('is refused for a post that asks nothing, or is not theirs', async () => {
    let tries = 0;
    h = await harness({ brain: (request) => {
      if (agentName(request) !== 'Ada') return does(wait());
      tries += 1;
      if (tries === 1) return does(call('post_message', { body: 'Just so you know.' }));
      if (tries === 2) return does(wait({ until_answered: results(request)[0].post_id }));
      return does(wait({ until_answered: null, minutes: null }));
    } });
    const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Play.', agentIds, folder: h.folder });
    await runEnded(h, id);
    expect(textOf(sentTo('Ada').at(-1)!)).toMatch(/is not a post of yours that asks for responses/);
  });

  it('wakes when the time is over although the others are still busy', async () => {
    let asked = 0;
    let busy = true;
    h = await harness({ brain: async (request) => {
      if (agentName(request) === 'Bo') {
        while (busy) await new Promise((resolve) => setTimeout(resolve, 20));
        return does(wait());
      }
      if (/The time you gave is over/.test(textOf(request))) busy = false;
      else if (!asked) { asked = -1; return does(call('post_message', { body: 'Ready?', mentions: ['Bo'], ask: 'acknowledge' })); }
      if (asked < 0) asked = results(request).find((result) => result.post_id)!.post_id;
      return does(wait({ until_answered: asked, minutes: 1 }));
    } });
    const conn = await h.addConnection('Fake', { maxConcurrent: 3 });
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Play.', agentIds, folder: h.folder });
    await h.waitFor(() => asked > 0 && sentTo('Bo').length > 0, 'Ada to wait');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(sentTo('Ada')).toHaveLength(2);
    const now = Date.now.bind(Date);
    vi.spyOn(Date, 'now').mockImplementation(() => now() + 61_000);
    await h.waitFor(() => !busy, 'Ada to be told that the time is over', 10_000);
    expect(textOf(sentTo('Ada').at(-1)!)).toContain('Still missing: Bo.');
    // The clock stays ahead: turning it back would hold up requests that are timed by it.
    await runEnded(h, id);
  });

  it('does not keep the user waiting', async () => {
    // Bo is slow to answer for as long as the test says.
    let asked = 0;
    let hold = true;
    h = await harness({ brain: async (request) => {
      if (agentName(request) === 'Bo') {
        while (hold) await new Promise((resolve) => setTimeout(resolve, 20));
        return does(wait());
      }
      if (/Message from the boss/.test(textOf(request))) hold = false;
      else if (!asked) { asked = -1; return does(call('post_message', { body: 'Ready?', mentions: ['Bo'], ask: 'acknowledge' })); }
      if (asked < 0) asked = results(request).find((result) => result.post_id)!.post_id;
      return does(wait({ until_answered: asked }));
    } });
    const conn = await h.addConnection('Fake', { maxConcurrent: 3 });
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Play.', agentIds, folder: h.folder });
    await h.waitFor(() => asked > 0 && sentTo('Ada').length === 2 && sentTo('Bo').length > 0, 'Ada to wait');
    await h.api('POST', `/runs/${id}/posts`, { body: 'Message from the boss', mentions: ['Ada'] });
    await h.waitFor(() => !hold, 'Ada to hear the user while Bo is still busy');
    await runEnded(h, id);
  });
});
