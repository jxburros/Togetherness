import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { agentName, callsMade, lastToolResult, turnStart, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { argumentFragments, createSseTap } from '../server/meter.js';
import { offlinePolicy, reachesInternet } from '../server/providers.js';
import { bundledCatalog } from '../server/rates.js';
import { TOOL_SCHEMAS } from '../server/runner/tools.js';
import { ConflictError, FileError, Workspace } from '../server/workspace.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';
import { busy } from './script.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const briefingOf = (request: FakeRequest) => request.messages[turnStart(request)]?.content ?? '';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const state = (runId: string) => h!.api('GET', `/runs/${runId}`);
const post = (body: string, extra: Record<string, unknown> = {}) => ({ name: 'post_message', arguments: { body, ...extra } });
const finish = (action: string, extra: Record<string, unknown> = {}) => ({ name: 'finish_turn', arguments: { action, ...extra } });
const requestsBy = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);

describe('delete_file', () => {
  const ada = { id: 'a', name: 'Ada' };

  it('needs a current revision, records the deletion, and can be restored', () => {
    const root = tempDir('root');
    fs.writeFileSync(path.join(root, 'old.txt'), 'kept before the run');
    const ws = new Workspace(new Db(':memory:'), 'run_1', root);
    expect(() => ws.delete(ada, 'old.txt', undefined)).toThrow(FileError);
    expect(() => ws.delete(ada, 'old.txt', 'stale-revision')).toThrow(ConflictError);
    expect(fs.existsSync(path.join(root, 'old.txt'))).toBe(true);
    ws.delete(ada, 'old.txt', ws.read('old.txt').revision);
    expect(fs.existsSync(path.join(root, 'old.txt'))).toBe(false);
    expect(ws.changedFiles()[0]).toMatchObject({ path: 'old.txt', deleted: true, created: false, disk: 'as_written', original: 'kept before the run' });
    expect(ws.restore(null, false)[0]?.status).toBe('restored');
    expect(fs.readFileSync(path.join(root, 'old.txt'), 'utf8')).toBe('kept before the run');
  });

  it('treats a file the run created and then deleted as already restored, and notices outside changes', () => {
    const root = tempDir('root');
    const ws = new Workspace(new Db(':memory:'), 'run_1', root);
    const made = ws.write(ada, 'scratch.txt', 'temporary', undefined);
    ws.delete(ada, 'scratch.txt', made.revision);
    expect(ws.restore(null, false)[0]?.status).toBe('already');
    fs.writeFileSync(path.join(root, 'gone.txt'), 'original');
    ws.delete(ada, 'gone.txt', ws.read('gone.txt').revision);
    fs.writeFileSync(path.join(root, 'gone.txt'), 'recreated by hand');
    expect(ws.changedFiles().find((file) => file.path === 'gone.txt')?.disk).toBe('changed_outside');
    expect(ws.restore(['gone.txt'], false)[0]?.status).toBe('conflict');
    expect(() => ws.delete(ada, '../outside.txt', 'x')).toThrow(/\.\./);
  });

  it('is available to agents and shows up in the run', async () => {
    const brain: Brain = (request) => {
      const ever = callsMade(request);
      if (ever.length === 0) return { toolCalls: [{ name: 'write_file', arguments: { path: 'draft.txt', content: 'throwaway' } }, { name: 'write_file', arguments: { path: 'keep.txt', content: 'keep me' } }] };
      if (!ever.includes('delete_file')) {
        const listing = lastToolResult(request, 'list_files') as { files: Array<{ path: string; revision: string }> } | null;
        if (!listing) return { toolCalls: [{ name: 'list_files', arguments: {} }] };
        const draft = listing.files.find((file) => file.path === 'draft.txt')!;
        return { toolCalls: [{ name: 'delete_file', arguments: { path: 'draft.txt', base_revision: draft.revision } }, finish('wait')] };
      }
      return { toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Tidy up.', agentIds: [await h.addAgent('Ada', conn)], folder: h.folder });
    const ended = await runEnded(h, id);
    expect(fs.readdirSync(h.folder)).toEqual(['keep.txt']);
    expect(ended.files.find((file: any) => file.path === 'draft.txt')).toMatchObject({ deleted: true, created: true });
    expect(ended.activity.some((entry: any) => entry.summary === 'Ada deleted draft.txt.')).toBe(true);
  });
});

describe('unaddressed posts', () => {
  it('do not wake waiting agents one post at a time; the backlog arrives in a single turn', async () => {
    let adaSecondDone = false;
    let boRequestsWhileAdaWorked = -1;
    const brain: Brain = async (request) => {
      const me = agentName(request);
      if (me !== 'Ada') return { toolCalls: [finish('wait')] };
      const ever = callsMade(request);
      if (ever.length === 0) return { toolCalls: [post('update one'), post('update two'), post('update three'), finish('continue')] };
      if (!adaSecondDone) {
        await sleep(500);
        boRequestsWhileAdaWorked = requestsBy('Bo').length;
        adaSecondDone = true;
      }
      return { toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)], folder: h.folder });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('idle');
    // While Ada kept working, three new posts cost Bo no calls at all.
    expect(boRequestsWhileAdaWorked).toBe(1);
    // Once the run would have gone idle, Bo and Cy each read all three in one turn.
    for (const name of ['Bo', 'Cy']) {
      const turns = requestsBy(name).map(briefingOf);
      expect(turns, name).toHaveLength(2);
      expect(turns[1]).toContain('Notifications (3)');
      for (const text of ['update one', 'update two', 'update three']) expect(turns[1]).toContain(text);
      expect(turns[1]).toContain('Unaddressed post');
    }
    expect(ended.activity.some((entry: any) => /Unaddressed posts handed to Bo, Cy/.test(entry.summary))).toBe(true);
    expect(ended.run.callsUsed).toBe(6);
  });

  it('still wake an agent at once when a post mentions it', async () => {
    const order: string[] = [];
    const brain: Brain = async (request) => {
      const me = agentName(request);
      const ever = callsMade(request);
      if (me === 'Ada' && ever.length === 0) return { toolCalls: [post('general note'), post('Bo, please check the general note above', { mentions: ['Bo'] }), finish('continue')] };
      if (me === 'Ada') {
        await sleep(500);
        order.push('ada-finished-slow-call');
        return { toolCalls: [finish('wait')] };
      }
      if (briefingOf(request).includes('You were mentioned')) order.push(`${me}-woken-by-mention`);
      return { toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)], folder: h.folder });
    await runEnded(h, id);
    expect(order[0]).toBe('Bo-woken-by-mention');
    // The mention carried the earlier unaddressed post along in the same briefing.
    const woken = requestsBy('Bo').map(briefingOf).find((text) => text.includes('You were mentioned'))!;
    expect(woken).toContain('general note');
    // Cy was not mentioned and only read both posts once the run was about to go idle.
    expect(requestsBy('Cy')).toHaveLength(2);
  });

  it('are handed over after the digest interval even while the run stays busy', async () => {
    let adaCalls = 0;
    const brain: Brain = async (request) => {
      const me = agentName(request);
      if (me !== 'Ada') return { toolCalls: [finish('wait')] };
      adaCalls += 1;
      if (adaCalls === 1) return { toolCalls: [post('status update'), finish('continue')] };
      await sleep(300);
      return { toolCalls: [busy, finish(adaCalls < 12 ? 'continue' : 'wait')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)], folder: h.folder, digestSeconds: 0.5 });
    await h.waitFor(() => requestsBy('Bo').length === 2, 'Bo to be handed the digest');
    expect(adaCalls).toBeLessThan(12);
    expect((await state(id)).run.status).toBe('running');
    await h.api('POST', `/runs/${id}/stop`);
  });
});

describe('adjustable limits', () => {
  it('takes every limit at start, lets any of them change mid-run, and remembers new defaults', async () => {
    const brain: Brain = (request) => {
      const error = request.messages.filter((message) => message.role === 'tool').map((message) => message.content ?? '').find((text) => text.includes('at most'));
      if (error) return { toolCalls: [finish('wait', { note: 'post was too long' })] };
      if (callsMade(request).length === 0) return { delayMs: 150, toolCalls: [post('x'.repeat(300)), finish('continue')] };
      return { delayMs: 150, toolCalls: [finish('continue')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const agent = await h.addAgent('Ada', conn);
    const { id } = await h.api('POST', '/runs', {
      directive: 'Work.', agentIds: [agent], folder: h.folder,
      maxCalls: 50, maxMinutes: 7, costSoft: 1.5, costHard: 2, turnSteps: 3, retries: 0, boardWindow: 4, digestSeconds: 5, openingSeconds: 60, secondChanceSeconds: 30, maxFileKb: 64, maxReadChars: 1200, maxPostChars: 200, maxListEntries: 25, maxWebPages: 9,
    });
    const started = await state(id);
    expect(started.run.limits).toEqual({ maxCalls: 50, maxMinutes: 7, costSoft: 1.5, costHard: 2, turnSteps: 3, retries: 0, boardWindow: 4, digestSeconds: 5, openingSeconds: 60, secondChanceSeconds: 30, maxFileKb: 64, maxReadChars: 1200, maxPostChars: 200, maxListEntries: 25, maxWebPages: 9 });
    // The 300-character post is over this run's 200-character limit.
    const ended = await runEnded(h, id);
    expect(ended.posts).toHaveLength(0);
    expect(ended.agents[0].detail).toBe('post was too long');

    const slow: Brain = () => ({ delayMs: 100, toolCalls: [finish('continue')] });
    await h.close();
    h = await harness({ brain: slow });
    const conn2 = await h.addConnection('Fake');
    const { id: second } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn2)], folder: h.folder });
    // No overrides: 40 calls per agent and the other factory defaults.
    expect((await state(second)).run.limits).toMatchObject({ maxCalls: 500, maxMinutes: 45, turnSteps: 20, retries: 2, digestSeconds: 90 });
    await h.api('POST', `/runs/${second}/limits`, { turnSteps: 30, retries: 5, maxFileKb: 2048, maxReadChars: 0, digestSeconds: 0, maxCalls: 400 });
    expect((await state(second)).run.limits).toMatchObject({ maxCalls: 400, turnSteps: 30, retries: 5, maxFileKb: 2048, maxReadChars: 0, digestSeconds: 0, maxMinutes: 45 });
    await expect(h.api('POST', `/runs/${second}/limits`, { maxCalls: 0 })).rejects.toThrow(/Model calls/);
    await h.api('POST', `/runs/${second}/stop`);

    await h.api('PUT', '/settings', { runDefaults: { calls: 10, minutes: 3, digestSeconds: 30 } });
    expect((await h.api('GET', '/meta')).defaults).toMatchObject({ calls: 10, minutes: 3, digestSeconds: 30, turnSteps: 20 });
    const { id: third } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Bo', conn2), await h.addAgent('Cy', conn2)], folder: h.folder });
    expect((await state(third)).run.limits).toMatchObject({ maxCalls: 10, maxMinutes: 3, digestSeconds: 30 });
    await h.api('POST', `/runs/${third}/stop`);
  });

  it('allows up to 25 requests at once on a connection', async () => {
    h = await harness();
    const id = await h.addConnection('Wide', { maxConcurrent: 25 });
    expect((await h.api<any[]>('GET', '/connections')).find((connection) => connection.id === id).maxConcurrent).toBe(25);
    await expect(h.api('PATCH', `/connections/${id}`, { maxConcurrent: 26 })).rejects.toThrow(/1 to 25/);
  });
});

describe('live output count', () => {
  it('moves while a tool call is still streaming its arguments', async () => {
    const content = 'line of file content\n'.repeat(300); // 6,300 characters, all inside a write_file call
    const brain: Brain = (request) => (callsMade(request).length === 0
      ? { chunkDelayMs: 12, toolCalls: [{ name: 'write_file', arguments: { path: 'big.txt', content } }, finish('wait')] }
      : { toolCalls: [finish('wait')] });
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Write.', agentIds: [await h.addAgent('Ada', conn)], folder: h.folder });
    const during = await h.waitFor(async () => {
      const current = await state(id);
      const usage = current.usage[0]?.usage;
      return usage && usage.inFlight === 1 && usage.app.output > 300 ? current : null;
    }, 'tool-call arguments to be counted mid-stream');
    // Counted while the response was still arriving: nothing had been written yet.
    expect(fs.existsSync(path.join(h.folder, 'big.txt'))).toBe(false);
    expect(during.usage[0].usage.provider.requestsReported).toBe(0);
    const ended = await runEnded(h, id);
    expect(fs.readFileSync(path.join(h.folder, 'big.txt'), 'utf8')).toBe(content);
    // Counted once, not once from the wire and again when the call completed.
    const expected = JSON.stringify({ path: 'big.txt', content }).length / 4;
    expect(ended.usage[0].usage.app.output).toBeGreaterThan(expected * 0.9);
    expect(ended.usage[0].usage.app.output).toBeLessThan(expected * 1.15);
  });

  it('reads argument fragments from each wire format, across chunk boundaries', () => {
    expect(argumentFragments({ choices: [{ delta: { tool_calls: [{ index: 0, function: { name: 'write_file', arguments: '{"pa' } }] } }] })).toEqual(['write_file', '{"pa']);
    expect(argumentFragments({ type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"path":' } })).toEqual(['{"path":']);
    expect(argumentFragments({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'hello' } })).toEqual([]);
    expect(argumentFragments({ type: 'response.function_call_arguments.delta', delta: 'abc' })).toEqual(['abc']);
    expect(argumentFragments({ choices: [{ delta: { content: 'plain text' } }] })).toEqual([]);

    const seen: string[] = [];
    const tap = createSseTap((text) => seen.push(text));
    const wire = 'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"héllo"}}\n\ndata: not json\n\ndata: [DONE]\n\n';
    const bytes = new TextEncoder().encode(wire);
    for (let i = 0; i < bytes.length; i += 7) tap.push(bytes.slice(i, i + 7));
    expect(seen).toEqual(['héllo']);
  });
});

describe('no internet access for agents', () => {
  it('sends providers nothing but the app\'s own function tools', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)], folder: h.folder });
    await runEnded(h, id);
    const allowedKeys = new Set(['model', 'messages', 'stream', 'stream_options', 'tools', 'tool_choice', 'max_tokens', 'max_completion_tokens', 'prompt_cache_key']);
    const ours = TOOL_SCHEMAS.map((tool) => tool.name).sort();
    expect(ours).toEqual(['check_clock', 'compare_versions', 'delete_file', 'edit_file', 'finish_turn', 'list_files', 'move_file', 'post_message', 'read_file', 'read_media', 'respond_to_post', 'search_files', 'write_file']);
    expect(h.fake.rawBodies.length).toBeGreaterThan(5);
    for (const raw of h.fake.rawBodies) {
      const body = JSON.parse(raw) as Record<string, any>;
      expect(Object.keys(body).filter((key) => !allowedKeys.has(key)), 'unexpected request fields').toEqual([]);
      expect(body.tools.every((tool: any) => tool.type === 'function')).toBe(true);
      expect(body.tools.map((tool: any) => tool.function.name).sort()).toEqual(ours);
      expect(JSON.stringify(body.tools)).not.toMatch(/web_search|web_fetch|browser|code_interpreter|mcp/);
    }
  });

  it('refuses any tool that is not on the list, including ones that would reach out', async () => {
    const brain: Brain = (request) => {
      if (callsMade(request).length === 0) {
        return { toolCalls: [
          { name: 'web_search', arguments: { query: 'latest news' } },
          { name: 'fetch_url', arguments: { url: 'https://example.com' } },
          { name: 'run_command', arguments: { command: 'curl https://example.com' } },
          { name: 'read_file', arguments: { path: 'https://example.com/index.html' } },
        ] };
      }
      return { toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Try.', agentIds: [await h.addAgent('Ada', conn)], folder: h.folder });
    const ended = await runEnded(h, id);
    const results = h.fake.requests[1]!.messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(message.content ?? '{}'));
    expect(results).toHaveLength(4);
    expect(results.every((result) => result.ok === false)).toBe(true);
    expect(results[0].error).toMatch(/Unknown tool: web_search/);
    expect(results[3].error).toMatch(/not allowed|relative/);
    expect(ended.files).toHaveLength(0);
    expect(fs.readdirSync(h.folder)).toEqual([]);
  });

  it('refuses models and endpoints that browse the web by themselves', async () => {
    for (const model of ['gpt-4o-search-preview', 'sonar-pro', 'vendor/model:online', 'o4-mini-deep-research', 'some-web-model']) {
      expect(reachesInternet('openai', model), model).not.toBeNull();
      expect(offlinePolicy.checkModel('openai', model).allowed, model).toBe(false);
    }
    expect(reachesInternet('custom', 'anything', 'https://api.perplexity.ai')).not.toBeNull();
    // Nothing in the bundled catalog is refused.
    for (const entry of bundledCatalog().entries) expect(reachesInternet(entry.provider, entry.model), entry.model).toBeNull();
    expect(offlinePolicy.checkMcpServer!('anthropic', { name: 'x', url: 'https://example.com/mcp' }).allowed).toBe(false);

    h = await harness();
    const conn = await h.addConnection('Fake');
    await expect(h.api('PUT', `/connections/${conn}/models`, { model: 'gpt-4o-search-preview' })).rejects.toThrow(/may not reach the internet/);
  });
});
