import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentName, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { checkArguments, toolsFor } from '../server/runner/tools.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const post = (body: string, extra: Record<string, unknown> = {}) => call('post_message', { body, ...extra });
const finish = (action: string) => call('finish_turn', { action });
const does = (...toolCalls: Array<ReturnType<typeof call>>): FakeReply => ({ toolCalls });
const wait = does(finish('wait'));
const text = (request: FakeRequest) => request.messages.slice(1).map((message) => String(message.content)).join('\n');
const latest = (request: FakeRequest) => String(request.messages.at(-1)!.content);

/** Each agent plays its own list of steps, then waits. */
type Step = FakeReply | ((request: FakeRequest) => FakeReply | Promise<FakeReply>);
function script(parts: Record<string, Step[]>): Brain {
  const at: Record<string, number> = {};
  return (request) => {
    const name = agentName(request);
    const index = at[name] ?? 0;
    at[name] = index + 1;
    const step = parts[name]?.[index] ?? wait;
    return typeof step === 'function' ? step(request) : step;
  };
}

async function start(names: string[], extra: Record<string, unknown> = {}, connection: Record<string, unknown> = {}) {
  const conn = await h!.addConnection('Fake', { maxConcurrent: 6, ...connection });
  const agentIds: string[] = [];
  for (const name of names) agentIds.push(await h!.addAgent(name, conn));
  return (await h!.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds, folder: h!.folder, ...extra })).id;
}
const by = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);
const seen = (id: string, number: number) => h!.api('GET', `/runs/${id}/posts/${number}/seen`);
const has = (state: any, body: string) => state.posts.find((one: any) => one.body === body);

describe('gathering what is new right before a call', () => {
  it('includes what was posted while the agent waited for its turn to send', async () => {
    h = await harness({ brain: script({ Ada: [{ delayMs: 150, ...does(post('PINEAPPLE'), finish('wait')) }] }) });
    const id = await start(['Ada', 'Bo'], {}, { maxConcurrent: 1 });
    await runEnded(h, id);
    expect(text(by('Bo')[0]!)).toContain('PINEAPPLE');
  });

  it('includes what was posted before a failed request is sent again', async () => {
    let failed = false;
    h = await harness({ brain: script({
      Ada: [does(post('PINEAPPLE'), finish('wait'))],
      Bo: [async () => {
        await h!.waitFor(async () => h!.app.db.get('SELECT 1 FROM posts'), 'the post');
        failed = true;
        return { status: 500 };
      }],
    }) });
    const id = await start(['Ada', 'Bo']);
    await runEnded(h, id);
    expect(failed).toBe(true);
    const [first, second] = by('Bo');
    expect(text(first!)).not.toContain('PINEAPPLE');
    expect(text(second!)).toContain('PINEAPPLE');
  });
});

describe('the record of what an author had seen', () => {
  it('tells posts that crossed from posts that were there', async () => {
    h = await harness({ brain: script({
      Ada: [does(call('write_file', { path: 'a.txt', content: 'one' }), post('Undo or not?', { mentions: ['Bo', 'Cy'] }), finish('wait'))],
      Bo: [async (request) => {
        if (!text(request).includes('Undo or not?')) return wait;
        await h!.waitFor(async () => h!.app.db.get("SELECT 1 FROM posts WHERE body = 'No.'"), 'the other answer');
        return does(post('Yes.', { reply_to: 1 }), finish('wait'));
      }, async () => {
        await h!.waitFor(async () => h!.app.db.get("SELECT 1 FROM posts WHERE body = 'No.'"), 'the other answer');
        return does(post('Yes.', { reply_to: 1 }), finish('wait'));
      }],
      Cy: [(request) => (text(request).includes('Undo or not?') ? does(post('No.', { reply_to: '#1' }), finish('wait')) : wait), does(post('No.', { reply_to: '#1' }), finish('wait'))],
    }) });
    const id = await start(['Ada', 'Bo', 'Cy']);
    const ended = await runEnded(h, id);
    const [question, no, yes] = [has(ended, 'Undo or not?'), has(ended, 'No.'), has(ended, 'Yes.')];
    expect(yes.unseen).toEqual([no.id]);
    expect(no.unseen).toEqual([]);
    expect(yes.startedAt).toBeLessThan(no.at);
    const record = await seen(id, yes.id);
    expect(record.full).toContain(question.id);
    expect(record.meanwhile).toEqual([no.id]);
    // Ada is given both answers, and is told that the second was written without the first.
    expect(by('Ada').map(text).join('\n')).toContain(`#${yes.id} Bo (reply to #${question.id}, thread #${question.id}) (written without seeing #${no.id}, posted meanwhile)`);
    expect(ended.run.postsAs).toBe('full');
  });

  it('keeps an edit after a partial read out of full file context',async()=>{
    h=await harness({brain:script({Ada:[
      does(call('read_file',{path:'part.txt',to_line:1})),
      r=>does(call('edit_file',{path:'part.txt',base_revision:JSON.parse(latest(r)).revision,edits:[{old_text:'first',new_text:'updated'}]})),
      does(post('Edited.'),finish('wait')),
    ]})});
    fs.writeFileSync(path.join(h.folder,'part.txt'),'first\r\nsecond');
    const id=await start(['Ada']);
    const ended=await runEnded(h,id);
    const record=await seen(id,has(ended,'Edited.').id);
    expect(record.files.full).toEqual([]);
    expect(record.files.part).toMatchObject([{path:'part.txt',lines:'1-1 of 2'}]);
    expect(fs.readFileSync(path.join(h.folder,'part.txt'),'utf8')).toBe('updated\r\nsecond');
  });

  it('sends the text again after a trim',async()=>{
    const read=call('read_file',{path:'big.txt'});
    h=await harness({brain:script({Ada:[does(read,finish('continue')),does(finish('continue')),does(read),wait]})});
    const content='x'.repeat(5000);
    fs.writeFileSync(path.join(h.folder,'big.txt'),content);
    const id=await start(['Ada'],{},{kind:'local'});
    await runEnded(h,id);
    expect(JSON.parse(latest(by('Ada').at(-1)!)).content).toBe(content);
  });

  it('ends for a file whose contents were trimmed from the conversation', async () => {
    h = await harness({ brain: script({ Ada: [
      does(call('read_file', { path: 'big.txt' })), does(post('With it.'), finish('continue')), does(finish('continue')), does(post('Without it.'), finish('wait')),
    ] }) });
    fs.writeFileSync(path.join(h.folder, 'big.txt'), 'a line\n'.repeat(500));
    const id = await start(['Ada'], {}, { kind: 'local' });
    const ended = await runEnded(h, id);
    expect((await seen(id, has(ended, 'With it.').id)).files.full).toMatchObject([{ path: 'big.txt' }]);
    expect((await seen(id, has(ended, 'Without it.').id)).files.full).toEqual([]);
    expect((await seen(id, has(ended, 'Without it.').id)).full).toEqual([has(ended, 'With it.').id]);
  });

  it('has nothing to say about posts the user made', async () => {
    h = await harness({ brain: script({ Ada: [{ delayMs: 300, ...wait }] }) });
    const id = await start(['Ada']);
    await h.api('POST', `/runs/${id}/posts`, { body: 'Hello.' });
    const ended = await runEnded(h, id);
    expect(await seen(id, has(ended, 'Hello.').id)).toBeNull();
    expect(has(ended, 'Hello.').startedAt).toBeNull();
  });
});

describe('answering several posts at once', () => {
  it('puts one post in every thread it answers and notifies each author once', async () => {
    h = await harness({ brain: script({
      Ada: [does(post('A1'), post('A2'), finish('wait'))],
      Bo: [wait, (request) => (text(request).includes('A2') ? does(post('Both.', { reply_to: [1, 2] }), finish('wait')) : wait)],
      Cy: [],
    }) });
    const id = await start(['Ada', 'Bo', 'Cy'], { digestSeconds: 0 });
    const ended = await runEnded(h, id);
    const both = has(ended, 'Both.');
    expect(both).toMatchObject({ threads: [1, 2], repliesTo: [1, 2], threadId: 1, replyTo: 1 });
    expect(h.app.db.all('SELECT agent_id FROM notifications WHERE post_id = ?', both.id)).toHaveLength(1);
    // A reply to it goes on in both threads, or in the one that is named.
    const board = h.app.runs;
    expect(board.state(id).posts.filter((one) => one.body === 'Both.')).toHaveLength(1);
  });

  it('refuses a thread the answered posts are not in', async () => {
    h = await harness({ brain: script({ Ada: [does(post('One'), post('Two')), does(post('Joined.', { reply_to: [1, 2] })), does(post('Only two.', { reply_to: 3, thread: 2 }), post('Wrong.', { reply_to: 1, thread: 2 }), finish('wait'))] }) });
    const ended = await runEnded(h, await start(['Ada']));
    expect(has(ended, 'Only two.').threads).toEqual([2]);
    expect(has(ended, 'Wrong.')).toBeUndefined();
  });
});

describe('alerts', () => {
  const alerts = { postsAs: 'alerts' };

  it('gives the board so far first, then alerts, and in full only what is for the agent or from the user', async () => {
    h = await harness({ brain: script({
      Ada: [{ delayMs: 100, ...does(post('FIRST'), finish('continue')) }, does(post('SECRET SAUCE'), post('FOR BO', { mentions: ['Bo'] }), finish('wait'))],
      Bo: [wait, wait, wait, wait],
    }) });
    const id = await start(['Ada', 'Bo'], alerts, { maxConcurrent: 1 });
    await h.waitFor(async () => by('Bo').length >= 2 || (await h!.api('GET', `/runs/${id}`)).run.status === 'ended', 'Bo to be told');
    await runEnded(h, id);
    const [first, second] = by('Bo');
    expect(text(first!)).toMatch(/The message board so far:\s+#1 Ada\s+FIRST/);
    expect(latest(second!)).toContain('FOR BO');
    expect(latest(second!)).toContain('- #2 Ada, a new thread');
    expect(text(second!)).not.toContain('SECRET SAUCE');
  });

  it('lets an agent open posts, search them and choose what to be given', async () => {
    const results: string[] = [];
    const keep = (reply: FakeReply) => (request: FakeRequest) => { results.push(latest(request)); return reply; };
    h = await harness({ brain: script({
      Ada: [async () => { await h!.waitFor(async () => by('Bo').length, 'Bo'); return does(post('ONE about cats'), post('TWO about dogs'), post('Hey', { mentions: ['Bo'] }), finish('wait')); }, does(post('More on dogs', { reply_to: 2 }), post('More on cats', { reply_to: 1 }), post('ping', { mentions: ['Bo'] }), finish('wait'))],
      Bo: [wait, does(call('read_board', { view: 'unread' })), keep(does(call('read_board', { search: 'DOGS' }))), keep(does(call('read_board', { next_time: { threads: [2] } }))), keep(does(post('go', { mentions: ['Ada'] }), finish('wait'))), wait],
    }) });
    const id = await start(['Ada', 'Bo'], alerts);
    const ended = await runEnded(h, id);
    const [unread, dogs, chosen] = results.map((result) => JSON.parse(result));
    expect(unread.posts).toContain('ONE about cats');
    expect(unread.board.unread).toBe(0);
    expect(dogs.posts).toContain('TWO about dogs');
    expect(dogs.posts).not.toContain('ONE about cats');
    expect(chosen.next_time).toEqual({ views: [], threads: [2], authors: [] });
    const last = latest(by('Bo').at(-1)!);
    expect(last).toContain('More on dogs');
    // It asked for that thread only, so even a mention is an alert now.
    expect(last).not.toContain('More on cats');
    expect(last).toMatch(/#\d+ Ada, a new thread: mentions you/);
    // Opened posts count as in front of it from then on.
    expect((await seen(id, has(ended, 'go').id)).full).toEqual(expect.arrayContaining([1, 2, 3]));
  });

  it('always gives the user\'s posts in full', async () => {
    h = await harness({ brain: script({ Ada: [does(call('read_board', { next_time: {} })), { delayMs: 300, ...does(call('list_files')) }] }) });
    const id = await start(['Ada'], alerts);
    await h.waitFor(async () => by('Ada').length === 2, 'the second call');
    await h.api('POST', `/runs/${id}/posts`, { body: 'STOP THAT' });
    await runEnded(h, id);
    expect(latest(by('Ada')[2]!)).toContain('STOP THAT');
  });

  it('gives everyone every first post of the opening round', async () => {
    const first = (name: string) => does(post(`First post by ${name}`), finish('wait'));
    h = await harness({ brain: script({ Ada: [first('Ada'), wait], Bo: [first('Bo'), wait], Cy: [first('Cy'), wait] }) });
    const conn = await h.addConnection('Fake');
    const ids: string[] = [];
    for (const name of ['Ada', 'Bo', 'Cy']) ids.push(await h.addAgent(name, conn));
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: h.folder, postingOrder: ids, ...alerts });
    await runEnded(h, id);
    for (const other of ['Bo', 'Cy']) expect(text(by('Ada').at(-1)!)).toContain(`    First post by ${other}`);
  });

  it('keep going when a team is brought back', async () => {
    h = await harness({ brain: script({ Ada: [does(post('OLD NEWS'), finish('wait')), wait], Bo: [wait, wait, does(call('read_board', { view: 'unread' }))] }) });
    const id = await start(['Ada', 'Bo'], alerts);
    await runEnded(h, id);
    const before = by('Bo').length;
    await h.api('POST', `/runs/${id}/reassemble`, { body: 'ONE MORE THING', mentions: ['Bo'] });
    const ended = await runEnded(h, id);
    expect(ended.run.postsAs).toBe('alerts');
    const again = by('Bo')[before]!;
    expect(text(again)).toContain('OLD NEWS');
    expect(text(again).split('ONE MORE THING')).toHaveLength(2);
    expect(h.app.db.all("SELECT 1 FROM marks WHERE ended_at IS NULL AND kind = 'responding'")).toEqual([]);
  });

  it('says what does not fit, and every post stays within reach', async () => {
    const long = (n: number) => `${n}: ${'x'.repeat(7000)}`;
    const pages: any[] = [];
    h = await harness({ brain: script({
      Ada: [does(...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => post(long(n))), finish('wait'))],
      Bo: [wait, does(call('read_board', { view: 'unread' })), (request) => { pages.push(JSON.parse(latest(request))); return does(call('read_board', { view: 'unread', })); }, (request) => { pages.push(JSON.parse(latest(request))); return does(call('read_board', { view: 'unread' })); }, (request) => { pages.push(JSON.parse(latest(request))); return wait; }],
    }) });
    await runEnded(h, await start(['Ada', 'Bo'], { ...alerts, digestSeconds: 0 }));
    const found = pages.flatMap((page) => [...page.posts.matchAll(/^ {4}(\d): x/gm)].map((match) => Number(match[1])));
    expect(found).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(pages[0].more).toMatch(/5 more, from #4/);
    expect(pages.at(-1).board.unread).toBe(0);
  });

  it('lists what an author had seen for an agent that asks', async () => {
    let answer: any;
    h = await harness({ brain: script({ Ada: [does(post('One')), does(post('Two')), does(call('read_board', { posts: ['#2'], seen_by_author_of: 2 })), (request) => { answer = JSON.parse(latest(request)); return wait; }] }) });
    await runEnded(h, await start(['Ada'], alerts));
    expect(answer.seen_by_author).toMatchObject({ post: 2, in_front_of_it: [1], posted_while_it_was_writing: [] });
  });

  it('leaves agents that are given posts in full with the tools they had', () => {
    const names = (alerts: boolean) => toolsFor({ look: false, diary: false, globalBoard: false, alerts }).map((tool) => tool.name);
    expect(names(false)).not.toContain('read_board');
    expect(names(true)).toEqual(expect.arrayContaining(['read_board', 'mark_post']));
    expect(checkArguments({ id: '1', name: 'post_message', arguments: { body: 'x', reply_to: 'soon' } }).ok).toBe(false);
  });

  it('never mentions the timeline to an agent', async () => {
    h = await harness();
    await runEnded(h, await start(['Ada', 'Bo'], { ...alerts, postingOrder: 'random' }));
    expect(h.fake.rawBodies.join('\n')).not.toMatch(/timeline|gathered/i);
  });
});

describe('marks', () => {
  it('show what somebody is doing, answer nothing, and end by themselves', async () => {
    const at: any[] = [];
    const look = async () => { at.push(await h!.api('GET', `/runs/${id}`)); };
    let id = '';
    h = await harness({ brain: script({
      Ada: [does(post('Who fixes it?', { mentions: ['Bo'], ask: 'yes_no' }), finish('wait')), wait],
      Bo: [wait, does(call('mark_post', { post_id: 1, mark: 'on_it' }), call('mark_post', { post_id: 1, mark: 'responding' })), async () => { await look(); return does(post('Me.', { reply_to: 1, mentions: ['Ada'] })); }, async () => { await look(); return does(call('mark_post', { post_id: 1, mark: 'done' }), finish('wait')); }],
    }) });
    id = await start(['Ada', 'Bo'], { postsAs: 'alerts' });
    const ended = await runEnded(h, id);
    const marks = (state: any) => has(state, 'Who fixes it?').marks.map((mark: any) => [mark.author, mark.kind, mark.done]);
    expect(marks(at[0])).toEqual([['Bo', 'on_it', false], ['Bo', 'responding', false]]);
    expect(has(at[0], 'Who fixes it?').ask.waitingOn).toEqual(['Bo']);
    expect(marks(at[1])).toEqual([['Bo', 'on_it', false]]);
    expect(marks(ended)).toEqual([['Bo', 'on_it', true]]);
    expect(by('Ada').map(latest).join('\n')).toContain('Bo is on it: #1.');
  });

  it('stop saying "responding" when the turn ends, and tell a second taker about the first', async () => {
    let result: any;
    h = await harness({ brain: script({
      Ada: [does(post('Work.', { mentions: ['Bo', 'Cy'] }), finish('wait')), wait],
      Bo: [wait, does(call('mark_post', { post_id: 1, mark: 'on_it' }), call('mark_post', { post_id: 1, mark: 'responding' }), finish('wait'))],
      Cy: [wait, async () => { await h!.waitFor(async () => h!.app.db.get('SELECT 1 FROM marks'), 'a mark'); return does(call('mark_post', { post_id: 1, mark: 'on_it' })); }, (request) => { result = JSON.parse(latest(request).startsWith('{') ? latest(request) : String(request.messages.findLast((message) => message.role === 'tool')!.content)); return wait; }],
    }) });
    const ended = await runEnded(h, await start(['Ada', 'Bo', 'Cy'], { postsAs: 'alerts' }));
    expect(has(ended, 'Work.').marks.filter((mark: any) => mark.kind === 'responding')).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.also_marked[0]).toMatch(/^Bo: (on_it|responding), since /);
  });

  it('can be set by the user', async () => {
    h = await harness({ brain: script({ Ada: [does(post('Help?'), call('list_files')), { delayMs: 400, ...does(call('list_files')) }] }) });
    const id = await start(['Ada'], { postsAs: 'alerts' });
    await h.waitFor(async () => by('Ada').length === 2, 'the second call');
    await h.api('POST', `/runs/${id}/posts/1/mark`, { mark: 'responding' });
    await expect(h.api('POST', `/runs/${id}/posts/1/mark`, { mark: 'maybe' })).rejects.toThrow(/mark must be/);
    const ended = await runEnded(h, id);
    expect(latest(by('Ada')[2]!)).toContain('Jeffrey is responding: #1.');
    expect(has(ended, 'Help?').marks).toEqual([]);
  });
});

describe('numbers', () => {
  it('start at 1 in every run, for agents and in every address, over ids that never repeat', async () => {
    let answer: Brain = () => wait;
    h = await harness({ brain: (request) => answer(request) });
    const conn = await h.addConnection('Fake', { maxConcurrent: 6 });
    const ids = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const uids: Record<string, number[]> = { posts: [], handoffs: [] };
    for (const round of [1, 2]) {
      const brain = script({
        Ada: [does(post(`Shall we? ${round}`, { mentions: ['Bo'], ask: 'yes_no' }), finish('wait')), does(call('finish_turn', { action: 'propose_handoff', handoff: `Done ${round}.` })), wait],
        Bo: [(request) => (text(request).includes('Shall we') ? does(call('respond_to_post', { post_id: 1, choice: 'Yes' }), post('On it.', { reply_to: 1 }), finish('wait')) : wait), (request) => (text(request).includes('HANDOFF REVIEW: Ada proposed handoff #1.') ? does(call('finish_turn', { action: 'approve_handoff' })) : does(call('respond_to_post', { post_id: 1, choice: 'Yes' }), post('On it.', { reply_to: 1 }), finish('wait'))), does(call('finish_turn', { action: 'approve_handoff' }))],
      });
      const offered = h.fake.requests.length;
      answer = brain;
      const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: h.folder, postsAs: 'alerts' });
      const ended = await runEnded(h, id);
      expect(ended.run.outcome).toBe('handoff');
      expect(ended.posts.map((one: any) => one.id)).toEqual(ended.posts.map((_one: any, index: number) => index + 1));
      expect(has(ended, 'On it.')).toMatchObject({ repliesTo: [1], threads: [1], replyTo: 1, threadId: 1 });
      expect(has(ended, `Shall we? ${round}`).responses).toHaveLength(1);
      expect(ended.handoffs.map((one: any) => one.id)).toEqual([1]);
      expect(ended.posts.find((one: any) => one.handoffId !== null).handoffId).toBe(1);
      expect((await seen(id, has(ended, 'On it.').id)).full).toContain(1);
      expect(ended.run.reason).toContain('Handoff #1 by Ada');
      expect(h.fake.requests.slice(offered).map(text).join('\n')).toContain('#1 Ada');
      uids.posts!.push(...ended.posts.map((one: any) => one.uid));
      uids.handoffs!.push(...ended.handoffs.map((one: any) => one.uid));
    }
    for (const list of Object.values(uids)) expect(new Set(list).size).toBe(list.length);
  });

  it('stay as they were on runs from before', async () => {
    h = await harness({ brain: script({ Ada: [does(post('One'), post('Two', { reply_to: 1 }), finish('wait'))] }) });
    const id = await start(['Ada']);
    await runEnded(h, id);
    // As an older version left it: ids that began long before this run, and no numbers.
    const dataDir = h.dataDir;
    h.app.db.raw.exec(`DROP INDEX posts_number; ALTER TABLE posts DROP COLUMN number; UPDATE posts SET id = id + 40, thread_id = thread_id + 40, reply_to = reply_to + 40`);
    await h.close();
    h = await harness({ dataDir });
    const { posts } = await h.api('GET', `/runs/${id}`);
    expect(posts.map((one: any) => [one.id, one.uid, one.repliesTo])).toEqual([[41, 41, []], [42, 42, [41]]]);
  });
});
