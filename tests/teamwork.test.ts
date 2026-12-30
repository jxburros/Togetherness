import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseFileRef } from '../server/board.js';
import { agentName, callsMade, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const finish = (action: string, extra: Record<string, unknown> = {}) => call('finish_turn', { action, ...extra });
const said = (request: FakeRequest) => request.messages.filter((message) => message.role === 'user').map((message) => String(message.content));
const heard = (request: FakeRequest, text: string) => said(request).some((message) => message.includes(text));

/** Each agent plays its own list of steps; the last one repeats. A step may look at the request. */
type Step = FakeReply | ((request: FakeRequest) => FakeReply);
function script(parts: Record<string, Step[]>): Brain {
  const at: Record<string, number> = {};
  return (request) => {
    const name = agentName(request);
    const steps = parts[name]!;
    const index = at[name] ?? 0;
    at[name] = index + 1;
    const step = steps[Math.min(index, steps.length - 1)]!;
    return typeof step === 'function' ? step(request) : step;
  };
}

async function start(names: string[]) {
  const conn = await h!.addConnection('Fake');
  const agentIds: string[] = [];
  for (const name of names) agentIds.push(await h!.addAgent(name, conn));
  return (await h!.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds, folder: h!.folder })).id;
}
const state = (id: string) => h!.api('GET', `/runs/${id}`);
const paused = (id: string) => h!.waitFor(async () => {
  const current = await state(id);
  return current.run.status === 'paused' ? current : null;
}, 'run to pause');

describe('conversation history', () => {
  /** Answers api.anthropic.com, refusing a conversation whose beginning differs from when its thinking was signed. */
  function stubClaude(steps: Array<Array<{ name: string; input: unknown }>>) {
    const seen: { bodies: any[]; refused: number } = { bodies: [], refused: 0 };
    const clean = (value: unknown) => JSON.stringify(value, (key, inner) => (key === 'cache_control' ? undefined : inner));
    // A string and a single text block are the same content.
    const canon = (messages: any[]) => messages.map((message) => ({ role: message.role, content: typeof message.content === 'string' ? [{ type: 'text', text: message.content }] : message.content }));
    const systemOf = (body: any) => (typeof body.system === 'string' ? body.system : (body.system ?? []).map((part: any) => part.text).join(''));
    const sign = (body: any, count: number) => crypto.createHash('sha256').update(systemOf(body) + clean(body.tools) + clean(canon(body.messages.slice(0, count)))).digest('hex');
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: any, init?: any) => {
      const url = String(input?.url ?? input);
      if (!url.startsWith('https://api.anthropic.com/')) return real(input, init);
      const body = JSON.parse(init.body);
      seen.bodies.push(body);
      for (const [index, message] of body.messages.entries()) {
        for (const part of Array.isArray(message.content) ? message.content : []) {
          if (part.type === 'thinking' && part.signature !== sign(body, index)) {
            seen.refused += 1;
            return new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `messages.${index}.content.0: Invalid \`signature\` in \`thinking\` block` } }), { status: 400, headers: { 'Content-Type': 'application/json' } });
          }
        }
      }
      const calls = steps[Math.min(seen.bodies.length - seen.refused, steps.length) - 1]!;
      const events: any[] = [
        { type: 'message_start', message: { id: 'm', type: 'message', role: 'assistant', model: body.model, content: [], usage: { input_tokens: 100, output_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Considering it.' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: sign(body, body.messages.length) } },
        { type: 'content_block_stop', index: 0 },
        ...calls.flatMap((entry, i) => [
          { type: 'content_block_start', index: i + 1, content_block: { type: 'tool_use', id: `t${seen.bodies.length}_${i}`, name: entry.name, input: {} } },
          { type: 'content_block_delta', index: i + 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify(entry.input) } },
          { type: 'content_block_stop', index: i + 1 },
        ]),
        { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 20 } },
        { type: 'message_stop' },
      ];
      return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    return seen;
  }

  async function claudeRun() {
    h = await harness();
    fs.writeFileSync(path.join(h.folder, 'big.txt'), 'a long line of text\n'.repeat(500));
    const { id: connection } = await h.api('POST', '/connections', { name: 'Claude', provider: 'anthropic', apiKey: 'test-key', kind: 'managed', toolMode: 'native', maxConcurrent: 1, capNoMore: 5, capStop: 6 });
    await h.api('PUT', `/connections/${connection}/models`, { model: 'claude-test', inputRate: 1, outputRate: 2 });
    const { id: agent } = await h.api('POST', '/agents', { name: 'Annie', connectionId: connection, model: 'claude-test', instructions: '' });
    return (await h.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds: [agent], folder: h.folder })).id;
  }
  const read = { name: 'read_file', input: { path: 'big.txt' } };
  const next = { name: 'finish_turn', input: { action: 'continue' } };
  const wait = { name: 'finish_turn', input: { action: 'wait' } };

  it('is only ever added to, so a provider that signs its thinking keeps accepting it', async () => {
    const claude = stubClaude([[read], [next], [read], [next], [read], [next], [wait]]);
    const id = await claudeRun();
    const ended = await runEnded(h!, id);
    expect(claude.refused).toBe(0);
    expect(claude.bodies).toHaveLength(7);
    expect(ended.agents[0]).toMatchObject({ turns: 4 });
    // The thinking really was sent back.
    expect(JSON.stringify(claude.bodies.at(-1))).toContain('Considering it.');
    expect(new Set(claude.bodies.map((body) => JSON.stringify(body.tools))).size).toBe(1);
  });

  it('recovers by dropping the signed thinking if the provider refuses it anyway', async () => {
    const claude = stubClaude([[read], [next], [wait]]);
    const id = await (async () => {
      const real = globalThis.fetch;
      let tampered = false;
      vi.stubGlobal('fetch', async (input: any, init?: any) => {
        if (!tampered && String(input?.url ?? input).startsWith('https://api.anthropic.com/') && String(init?.body).includes('Considering it.')) {
          tampered = true;
          return real(input, { ...init, body: String(init.body).replace('Build.', 'Changed.') });
        }
        return real(input, init);
      });
      return claudeRun();
    })();
    const ended = await runEnded(h!, id);
    expect(claude.refused).toBe(1);
    expect(ended.agents[0].state).not.toBe('blocked');
    expect(ended.activity.some((entry: any) => /earlier reasoning; it was dropped/.test(entry.summary))).toBe(true);
  });
});

describe('talking during a turn', () => {
  it('shows a message to a teammate who is in the middle of a turn', async () => {
    let shown = false;
    h = await harness({ brain: script({
      Ada: [{ toolCalls: [call('post_message', { body: 'I am taking app.js.', mentions: ['Bo'] }), finish('wait')] }],
      Bo: [
        { delayMs: 250, toolCalls: [call('list_files')] },
        (request) => { shown = heard(request, 'arrived while you were working') && heard(request, 'I am taking app.js.'); return { toolCalls: [finish('wait')] }; },
      ],
    }) });
    const ended = await runEnded(h, await start(['Ada', 'Bo']));
    expect(shown).toBe(true);
    // It was delivered once: Bo needed no second turn for it.
    expect(ended.agents.find((agent: any) => agent.name === 'Bo').turns).toBe(1);
  });

  it('wakes only the teammates a reply mentions, and still shows it to the thread later', async () => {
    let later = '';
    h = await harness({ brain: script({
      Ada: [{ toolCalls: [call('post_message', { body: 'Q1?', mentions: ['Bo'] }), finish('wait')] }, (request) => { later = said(request).at(-1)!; return { toolCalls: [finish('wait')] }; }],
      Bo: [
        { delayMs: 200, toolCalls: [call('list_files')] },
        { toolCalls: [call('post_message', { body: 'Yes. Cy, your turn.', reply_to: 1, mentions: ['Cy'] }), finish('wait')] },
        { toolCalls: [finish('wait')] },
      ],
      Cy: [{ toolCalls: [finish('wait')] }, { delayMs: 200, toolCalls: [call('post_message', { body: 'Q2?', reply_to: 2, mentions: ['Bo'] }), finish('wait')] }, { toolCalls: [finish('wait')] }],
    }) });
    const ended = await runEnded(h, await start(['Ada', 'Bo', 'Cy']));
    // Ada opened the thread and was named in neither reply: one turn at the end for both, not one each.
    expect(ended.agents.find((agent: any) => agent.name === 'Ada').turns).toBe(2);
    expect(later).toContain('Reply in your thread, addressed to others:');
    expect(later).toContain('Cy, your turn.');
    expect(later).toContain('Q2?');
  });

  it('tells the team once when an agent cannot continue', async () => {
    const briefings: string[] = [];
    h = await harness({ brain: script({
      Ada: [{ status: 400, error: { message: `This model does not exist. ${'Some words. '.repeat(40)} Key test-key-123 was used. Use another one.` } }],
      Bo: [(request) => { briefings.push(...said(request)); return { delayMs: 150, toolCalls: [finish('wait')] }; }],
    }) });
    const conn = await h.addConnection('Fake', { apiKey: 'test-key-123' });
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const ended = await paused((await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder })).id);
    const notices = ended.posts.filter((post: any) => post.kind === 'system' && /Ada cannot continue/.test(post.body));
    expect(notices).toHaveLength(1);
    // The end of a long error is where providers say what to do.
    expect(notices[0].body).toContain('Use another one.');
    expect(notices[0].body).not.toContain('test-key-123');
    expect(briefings.some((text) => /Ada cannot continue/.test(text))).toBe(true);
    expect(briefings.some((text) => /Your teammates right now:\n- Ada: cannot continue/.test(text))).toBe(true);
    // A refused request is not billed.
    expect(ended.usage[0].usage.capTally).toBeCloseTo(ended.usage[0].usage.provider.cost, 10);
  });
});

describe('handoff review', () => {
  it('lets the proposer replace a handoff after one objection while another review is still running', async () => {
    let slowSaw: string[] = [];
    let lateVerdict = '';
    const review = (request: FakeRequest) => /HANDOFF REVIEW/.test(said(request).at(-1)!);
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      const done = callsMade(request);
      if (name === 'Ada') {
        if (!done.length) return { delayMs: 100, toolCalls: [finish('propose_handoff', { handoff: 'First version.' })] };
        if (heard(request, 'objected to handoff #1') && !heard(request, 'handoff #2')) return { toolCalls: [finish('propose_handoff', { handoff: 'Second version.' })] };
        return { toolCalls: [finish('wait')] };
      }
      if (!review(request) && !heard(request, 'HANDOFF REVIEW')) return { toolCalls: [finish('wait')] };
      if (name === 'Bo') return { toolCalls: [heard(request, 'Second version.') ? finish('approve_handoff') : finish('object_to_handoff', { issue: 'The README is missing.' })] };
      // Cy takes long over the first proposal and answers it after it was replaced.
      if (heard(request, 'Second version.')) {
        slowSaw = said(request);
        lateVerdict = request.messages.filter((message) => message.role === 'tool').map((message) => message.content).join('\n');
        return { toolCalls: [finish('approve_handoff')] };
      }
      return { delayMs: 600, toolCalls: [finish('approve_handoff')] };
    } });
    const ended = await runEnded(h, await start(['Ada', 'Bo', 'Cy']));
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.handoffs.map((handoff: any) => [handoff.id, handoff.status])).toEqual([[2, 'accepted'], [1, 'objected']]);
    expect(ended.handoffs[0].reviews).toHaveLength(2);
    // The late approval of the old text did not count for the new one.
    expect(lateVerdict).toMatch(/Handoff #2 is the one under review now/);
    expect(slowSaw.filter((text) => text.includes('Second version.'))).toHaveLength(1);
    // The board points at the handoff instead of repeating it.
    const proposal = ended.posts.find((post: any) => post.handoffId === 2);
    expect(proposal.body).not.toContain('Second version.');
  });
});

describe('file changes by teammates', () => {
  const write = (file: string, content: string) => call('write_file', { path: file, content });
  const edit = (request: FakeRequest, file: string, from: string, to: string) => call('edit_file', { path: file, base_revision: revisionIn(request, file), edits: [{ old_text: from, new_text: to }] });
  /** The newest revision of a file among the tool results the agent holds. */
  const revisionIn = (request: FakeRequest, file: string) => request.messages.filter((message) => message.role === 'tool')
    .map((message) => JSON.parse(String(message.content))).filter((result) => result.path === file && result.revision).at(-1).revision;
  const last = (request: FakeRequest) => said(request).at(-1)!;
  const reviewsOf = (request: FakeRequest) => said(request).filter((text) => text.includes('HANDOFF REVIEW'));

  it('are told to an agent when it next acts, once, without waking anyone', async () => {
    const bo: string[][] = [];
    h = await harness({ brain: script({
      Ada: [{ toolCalls: [write('app.js', 'one\n')] }, { delayMs: 400, toolCalls: [finish('wait')] }],
      Bo: [
        { delayMs: 200, toolCalls: [call('list_files')] },
        (request) => { bo.push(said(request)); return { toolCalls: [call('list_files')] }; },
        (request) => { bo.push(said(request)); return { toolCalls: [finish('wait')] }; },
      ],
      Cy: [{ toolCalls: [finish('wait')] }],
    }) });
    const ended = await runEnded(h, await start(['Ada', 'Bo', 'Cy']));
    expect(bo[0]!.at(-1)).toContain('- app.js: created by Ada; you have not read it');
    expect(bo[1]!.join('\n').split('- app.js: created by Ada')).toHaveLength(2);
    expect(ended.agents.find((agent: any) => agent.name === 'Cy').turns).toBe(1);
  });

  it('are not reported to the author or to someone who has already read the new version', async () => {
    const seen: string[] = [];
    h = await harness({ brain: script({
      Ada: [{ toolCalls: [write('app.js', 'one\n')] }, (request) => { seen.push(...said(request)); return { delayMs: 300, toolCalls: [finish('wait')] }; }],
      Bo: [{ delayMs: 200, toolCalls: [call('read_file', { path: 'app.js' })] }, (request) => { seen.push(...said(request)); return { toolCalls: [finish('wait')] }; }],
    }) });
    await runEnded(h, await start(['Ada', 'Bo']));
    expect(seen.join('\n')).not.toContain('app.js');
  });

  it('are not reported to someone who has since changed or deleted the file', async () => {
    h = await harness({ brain: script({
      Ada: [{ toolCalls: [write('a.md', 'one\n'), write('b.md', 'one\n')] }, { delayMs: 500, toolCalls: [finish('wait')] }],
      Bo: [
        { delayMs: 200, toolCalls: [call('read_file', { path: 'a.md' }), call('read_file', { path: 'b.md' })] },
        (request) => ({ toolCalls: [edit(request, 'a.md', 'one', 'two'), call('delete_file', { path: 'b.md', base_revision: revisionIn(request, 'b.md') })] }),
        { toolCalls: [finish('wait')] },
      ],
    }) });
    await runEnded(h, await start(['Ada', 'Bo']));
    const news = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name).some((request) => heard(request, 'Files your teammates changed'));
    expect(fs.readdirSync(h.folder)).toEqual(['a.md']);
    expect(news('Bo')).toBe(false);
  });

  it('withdraw approvals given before them, and show the reviewer the difference', async () => {
    let again = '';
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      const done = callsMade(request);
      if (name === 'Ada') return { toolCalls: done.length ? [finish('wait')] : [write('app.js', 'one\ntwo\n'), finish('propose_handoff', { handoff: 'It is done.' })] };
      const reviews = reviewsOf(request);
      if (!reviews.length) return { delayMs: 100, toolCalls: [finish('wait')] };
      if (name === 'Bo') {
        if (reviews.length > 1) { again = last(request); return { toolCalls: [finish('approve_handoff')] }; }
        return { toolCalls: [done.includes('read_file') ? finish('approve_handoff') : call('read_file', { path: 'app.js' })] };
      }
      // Cy reads the file, and changes it after Bo has approved.
      if (!done.includes('read_file')) return { toolCalls: [call('read_file', { path: 'app.js' })] };
      return { delayMs: 500, toolCalls: [edit(request, 'app.js', 'two', 'three'), finish('approve_handoff')] };
    } });
    const ended = await runEnded(h, await start(['Ada', 'Bo', 'Cy']));
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.handoffs).toHaveLength(1);
    expect(ended.handoffs[0].reviews.map((review: any) => [review.name, review.verdict])).toEqual([['Cy', 'approve'], ['Bo', 'approve']]);
    expect(again).toContain('after you approved handoff #1 by Ada, the files listed below changed, so your approval waits for a word on them. Everything else is as it was when you approved it: only the change is left to look at.');
    expect(again).toMatch(/app\.js: created by Ada, edited by Cy; changed since you last saw it:/);
    expect(again).toContain('-two');
    expect(again).toContain('+three');
    expect(ended.posts.filter((post: any) => post.kind === 'system' && /Cy changed app\.js while handoff #1 was under review\. Asked about the change: Bo\./.test(post.body))).toHaveLength(1);
  });

  it('are not reopened by a write that changes nothing', async () => {
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      const done = callsMade(request);
      if (name === 'Ada') return { toolCalls: done.length ? [finish('wait')] : [write('app.js', 'one\n'), finish('propose_handoff', { handoff: 'It is done.' })] };
      if (!reviewsOf(request).length) return { delayMs: 100, toolCalls: [finish('wait')] };
      if (name === 'Bo') return { toolCalls: [finish('approve_handoff')] };
      if (!done.includes('read_file')) return { toolCalls: [call('read_file', { path: 'app.js' })] };
      return { delayMs: 400, toolCalls: [call('write_file', { path: 'app.js', content: 'one\n', base_revision: revisionIn(request, 'app.js') }), finish('approve_handoff')] };
    } });
    const ended = await runEnded(h, await start(['Ada', 'Bo', 'Cy']));
    expect(ended.handoffs[0].reviews.map((review: any) => review.name)).toEqual(['Bo', 'Cy']);
    expect(ended.posts.some((post: any) => /was under review/.test(post.body))).toBe(false);
  });

  it('send back an approval written before the reviewer heard of them', async () => {
    let returned = '';
    let shown = '';
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      const done = callsMade(request);
      if (name === 'Ada') return { toolCalls: done.length ? [finish('wait')] : [write('app.js', 'one\n'), finish('propose_handoff', { handoff: 'It is done.' })] };
      if (!reviewsOf(request).length) return { delayMs: 100, toolCalls: [finish('wait')] };
      if (!done.includes('read_file')) return { toolCalls: [call('read_file', { path: 'app.js' })] };
      if (name === 'Cy') return { delayMs: 200, toolCalls: [edit(request, 'app.js', 'one', 'two'), finish('approve_handoff')] };
      // Bo is slow: its approval leaves after Cy's change has landed.
      if (done.filter((entry) => entry === 'finish_turn').length > 1) {
        returned = String(request.messages.filter((message) => message.role === 'tool').at(-1)!.content);
        shown = last(request);
        return { toolCalls: [finish('approve_handoff')] };
      }
      return { delayMs: 700, toolCalls: [finish('approve_handoff')] };
    } });
    const ended = await runEnded(h, await start(['Ada', 'Bo', 'Cy']));
    expect(ended.run.outcome).toBe('handoff');
    expect(returned).toContain('a teammate changed a file while you were reviewing');
    expect(shown).toContain('+two');
    expect(ended.handoffs[0].reviews.map((review: any) => [review.name, review.verdict])).toEqual([['Cy', 'approve'], ['Bo', 'approve']]);
  });

  it('hold a handoff once when one landed while it was being written', async () => {
    const results: string[] = [];
    let update = '';
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      const done = callsMade(request);
      if (name === 'Bo') {
        if (reviewsOf(request).length) return { toolCalls: [finish('approve_handoff')] };
        return { delayMs: 150, toolCalls: done.length ? [finish('wait')] : [write('styles.css', 'a {}\n'), finish('wait')] };
      }
      if (!done.length) return { delayMs: 500, toolCalls: [finish('propose_handoff', { handoff: 'First text.' })] };
      if (done.length === 1) {
        results.push(String(request.messages.filter((message) => message.role === 'tool').at(-1)!.content));
        update = last(request);
        return { toolCalls: [finish('propose_handoff', { handoff: 'Corrected text.' })] };
      }
      return { toolCalls: [finish('wait')] };
    } });
    const ended = await runEnded(h, await start(['Ada', 'Bo']));
    expect(results[0]).toContain('file changes arrived while you were writing this');
    expect(update).toContain('- styles.css: created by Bo; you have not read it');
    expect(ended.handoffs.map((handoff: any) => handoff.body)).toEqual(['Corrected text.']);
  });

  it('come back with an edit that was made too late, which can then be redone without reading again', async () => {
    let conflict: any;
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      const done = callsMade(request);
      if (!done.length) return { toolCalls: [call('read_file', { path: 'list.md' })] };
      if (name === 'Ada') return { delayMs: 200, toolCalls: [done.includes('edit_file') ? finish('wait') : edit(request, 'list.md', 'ada: -', 'ada: hello')] };
      const edits = done.filter((entry) => entry === 'edit_file').length;
      if (edits === 0) return { delayMs: 600, toolCalls: [edit(request, 'list.md', 'bo: -', 'bo: hi')] };
      if (edits > 1) return { toolCalls: [finish('wait')] };
      conflict = JSON.parse(String(request.messages.filter((message) => message.role === 'tool').at(-1)!.content));
      return { toolCalls: [call('edit_file', { path: 'list.md', base_revision: conflict.current_revision, edits: [{ old_text: 'bo: -', new_text: 'bo: hi' }] })] };
    } });
    fs.writeFileSync(path.join(h.folder, 'list.md'), 'ada: -\n\nbo: -\n');
    await runEnded(h, await start(['Ada', 'Bo']));
    expect(conflict).toMatchObject({ ok: false, conflict: true });
    expect(conflict.changes_since).toContain('+ada: hello');
    expect(fs.readFileSync(path.join(h.folder, 'list.md'), 'utf8')).toBe('ada: hello\n\nbo: hi\n');
    // The conflict was the news: Bo is not told a second time.
    expect(h.fake.requests.filter((request) => agentName(request) === 'Bo').some((request) => heard(request, 'Files your teammates changed'))).toBe(false);
  });

  it('replaces a very long diff with a plain notice', async () => {
    let again = '';
    const long = (word: string) => Array.from({ length: 900 }, (_, i) => `${word} ${i}`).join('\n');
    h = await harness({ brain: (request) => {
      const name = agentName(request);
      const done = callsMade(request);
      if (name === 'Ada') return { toolCalls: done.length ? [finish('wait')] : [write('app.js', long('old')), finish('propose_handoff', { handoff: 'It is done.' })] };
      const reviews = reviewsOf(request);
      if (!reviews.length) return { delayMs: 100, toolCalls: [finish('wait')] };
      if (!done.includes('read_file')) return { toolCalls: [call('read_file', { path: 'app.js' })] };
      if (name === 'Bo') { if (reviews.length > 1) again = last(request); return { toolCalls: [finish('approve_handoff')] }; }
      return { delayMs: 500, toolCalls: [call('write_file', { path: 'app.js', content: long('new'), base_revision: revisionIn(request, 'app.js') }), finish('approve_handoff')] };
    } });
    await runEnded(h, await start(['Ada', 'Bo', 'Cy']));
    expect(again).toContain('app.js: created by Ada, edited by Cy; you last saw an older version');
    expect(again).not.toContain('+new');
  });
});

describe('quick responses', () => {
  it('records acknowledgements and answers, and wakes the asker for answers', async () => {
    let told = false;
    h = await harness({ brain: script({
      Ada: [
        { toolCalls: [call('post_message', { body: 'Use tabs?', mentions: ['Bo'], ask: 'yes_no' }), finish('wait')] },
        (request) => { told = heard(request, 'Bo answered "Yes" to your post #1: fine by me'); return { toolCalls: [finish('wait')] }; },
      ],
      Bo: [
        { delayMs: 150, toolCalls: [call('list_files')] },
        { toolCalls: [call('respond_to_post', { post_id: 1, choice: 'maybe' })] },
        { toolCalls: [call('respond_to_post', { post_id: 1, choice: 'yes', note: 'fine by me' }), finish('wait')] },
      ],
    }) });
    const ended = await runEnded(h, await start(['Ada', 'Bo']));
    expect(told).toBe(true);
    const post = ended.posts.find((candidate: any) => candidate.id === 1);
    expect(post.ask).toEqual({ choices: ['Yes', 'No'], of: ['Bo'], waitingOn: [] });
    expect(post.responses).toMatchObject([{ author: 'Bo', choice: 'Yes', note: 'fine by me' }]);
  });

  it('pauses for a question to Jeffrey instead of ending, and carries on with the answer', async () => {
    let answer = '';
    h = await harness({ brain: script({
      Ada: [
        { toolCalls: [call('post_message', { body: 'Which colour?', mentions: ['Jeffrey'], ask: 'choice', choices: ['Red', 'Blue'] }), finish('wait')] },
        (request) => { answer = said(request).at(-1)!; return { toolCalls: [finish('wait')] }; },
      ],
    }) });
    const id = await start(['Ada']);
    const waiting = await paused(id);
    expect(waiting.run.pauseReason).toBe('question');
    expect(waiting.run.reason).toMatch(/waiting for your answer to #1/);
    await expect(h.api('POST', `/runs/${id}/posts/1/respond`, { choice: 'Green' })).rejects.toThrow(/Red/);
    await h.api('POST', `/runs/${id}/posts/1/respond`, { choice: 'Blue' });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('idle');
    expect(answer).toContain('Jeffrey answered "Blue" to your post #1');
  });

  it('lets Jeffrey resume without answering', async () => {
    let told = false;
    h = await harness({ brain: script({
      Ada: [
        { toolCalls: [call('post_message', { body: 'Ship it?', mentions: ['Jeffrey'], ask: 'yes_no' }), finish('wait')] },
        (request) => { told = heard(request, 'without answering #1'); return { toolCalls: [finish('wait')] }; },
      ],
    }) });
    const id = await start(['Ada']);
    await paused(id);
    await h.api('POST', `/runs/${id}/resume`);
    expect((await runEnded(h, id)).run.outcome).toBe('idle');
    expect(told).toBe(true);
  });
});

describe('pointing at code', () => {
  it('reads line references in the usual forms', () => {
    expect(parseFileRef('src/app.js:40')).toMatchObject({ path: 'src/app.js', start: 40, end: 40 });
    expect(parseFileRef('src/app.js:40-60')).toMatchObject({ path: 'src/app.js', start: 40, end: 60 });
    expect(parseFileRef('src/app.js#L40-L60')).toMatchObject({ path: 'src/app.js', start: 40, end: 60 });
    expect(parseFileRef('src/app.js')).toMatchObject({ path: 'src/app.js', start: null, end: null });
  });

  it('shows the file as it was when the post was made', async () => {
    h = await harness({ brain: script({ Ada: [
      { toolCalls: [call('write_file', { path: 'a.txt', content: 'one\ntwo\n' }), call('post_message', { body: 'See this.', files: ['a.txt:2'] })] },
      { toolCalls: [call('delete_file', { path: 'a.txt', expected_revision: crypto.createHash('sha256').update('one\ntwo\n').digest('hex') }), call('write_file', { path: 'b.txt', content: 'b' })] },
      { toolCalls: [finish('wait')] },
    ] }) });
    const id = await start(['Ada']);
    const ended = await runEnded(h, id);
    const ref = ended.posts[0].files[0];
    expect(ref).toMatchObject({ path: 'a.txt', start: 2, end: 2 });
    expect(ref.revision).toBeTruthy();
    fs.writeFileSync(path.join(h.folder, 'a.txt'), 'changed\n');
    const old = await h.api('GET', `/runs/${id}/file?path=a.txt&revision=${ref.revision}`);
    expect(old).toMatchObject({ content: 'one\ntwo\n', isLatest: false });
    expect(await h.api('GET', `/runs/${id}/file?path=a.txt`)).toMatchObject({ content: 'changed\n', isLatest: true });
    await expect(h.api('GET', `/runs/${id}/file?path=${encodeURIComponent('../../etc/passwd')}`)).rejects.toThrow();
  });
});

describe('export', () => {
  /** Reads an archive through its central directory, checking sizes and checksums on the way. */
  function unzip(buffer: Buffer): Map<string, string> {
    const files = new Map<string, string>();
    const end = buffer.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
    let at = buffer.readUInt32LE(end + 16);
    for (let i = buffer.readUInt16LE(end + 10); i > 0; i -= 1) {
      const [crc, packed, size] = [16, 20, 24].map((offset) => buffer.readUInt32LE(at + offset)) as [number, number, number];
      const nameLength = buffer.readUInt16LE(at + 28);
      const local = buffer.readUInt32LE(at + 42);
      const name = buffer.toString('utf8', at + 46, at + 46 + nameLength);
      const data = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
      const content = zlib.inflateRawSync(buffer.subarray(data, data + packed));
      expect(content.length).toBe(size);
      expect(zlib.crc32(content)).toBe(crc);
      files.set(name.split('/').slice(1).join('/'), content.toString('utf8'));
      at += 46 + nameLength;
    }
    return files;
  }
  const download = async (id: string) => {
    const response = await fetch(`${h!.app.url}/api/runs/${id}/export`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="togetherness-.*\.zip"$/);
    return unzip(Buffer.from(await response.arrayBuffer()));
  };

  it('holds everything that was said and done, and loads nothing', async () => {
    h = await harness({ brain: script({ Ada: [
      { text: 'A thought nobody sees.', toolCalls: [call('write_file', { path: 'src/ünï.txt', content: 'one\n' }), call('post_message', { body: '**Bold** <script>alert(1)</script> ![x](https://evil.example/a.png) [link](https://evil.example/b)' })] },
      { toolCalls: [finish('wait')] },
    ] }) });
    const id = await start(['Ada']);
    await runEnded(h, id);
    const files = await download(id);
    const report = files.get('report.html')!;
    expect(report).toContain('<strong>Bold</strong>');
    expect(report).toContain('A thought nobody sees.');
    expect(report).not.toContain('<script>alert');
    expect(report).not.toMatch(/(?:src|href)="/);
    expect(files.get('files/src/ünï.txt')).toBe('one\n');
    expect(files.get('board.md')).toContain('**Bold**');
    expect(files.get('transcripts/01-ada.md')).toMatch(/Standing instructions[\s\S]*Briefing[\s\S]*A thought nobody sees\.[\s\S]*Tool call: write_file[\s\S]*Result: write_file/);
    expect([...files.keys()].filter((name) => name.startsWith('changes/'))).toHaveLength(1);
    expect(JSON.parse(files.get('run.json')!)).toMatchObject({ format: 'togetherness-run', version: 1 });
  });

  it('says so when a run has no transcripts', async () => {
    h = await harness({ brain: script({ Ada: [{ toolCalls: [finish('wait')] }] }) });
    const id = await start(['Ada']);
    await runEnded(h, id);
    const db = new DatabaseSync(path.join(h.dataDir, fs.readdirSync(h.dataDir).find((name) => /\.(db|sqlite)$/.test(name))!));
    db.exec('DELETE FROM transcript');
    db.close();
    const files = await download(id);
    expect(files.get('report.html')).toContain('before the app kept transcripts');
    expect(files.get('transcripts/01-ada.md')).toContain('No transcript was recorded');
  });
});

describe('older data', () => {
  it('opens a database made before asks, responses and transcripts existed', async () => {
    const dataDir = tempDir('data');
    h = await harness({ dataDir, brain: script({ Ada: [{ toolCalls: [call('post_message', { body: 'Hello.', files: ['a.txt'] }), finish('wait')] }] }) });
    const id = await start(['Ada']);
    await runEnded(h, id);
    await h.close();
    h = undefined;
    const db = new DatabaseSync(path.join(dataDir, fs.readdirSync(dataDir).find((name) => /\.(db|sqlite)$/.test(name))!));
    db.exec("DROP TABLE responses; DROP TABLE transcript; ALTER TABLE posts DROP COLUMN ask; ALTER TABLE posts DROP COLUMN handoff_id; ALTER TABLE notifications DROP COLUMN response_id; UPDATE posts SET file_refs = '[\"a.txt\"]'");
    db.close();
    h = await harness({ dataDir });
    const old = await state(id);
    expect(old.posts[0]).toMatchObject({ body: 'Hello.', ask: null, responses: [], files: [{ path: 'a.txt', start: null }] });
  });
});
