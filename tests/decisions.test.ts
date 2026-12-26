import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DecisionError } from '../server/decisions.js';
import { agentName, type Brain, type DecisionBrain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { directiveParts, sectionsOf } from '../server/runner/run.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { call, does, finish, resultsOf, script, sentTo, textOf, when, type Step } from './script.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.unstubAllEnvs(); });

/** Quite sure of the first option, unless a question is about something the test names. */
const sure = (first = 0.9) => (options: string[]) => Object.fromEntries(options.map((option, index) => [option, index === 0 ? first : (1 - first) / (options.length - 1)]));
const answers = (pick: (text: string, options: string[], all: string) => Record<string, number> | null): DecisionBrain => (request) => request.questions.map((question) => pick(question.text, question.options, request.text));

async function setup(options: { brain?: Brain; decide?: DecisionBrain; form?: 'openai' | 'gemini' | 'systemone'; team?: string[] } = {}) {
  h = await harness({ brain: options.brain, decide: options.decide });
  const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
  const model = await h.addDecisionModel(conn, options.form);
  const ids: Record<string, string> = {};
  for (const name of options.team ?? ['Ada', 'Bo']) ids[name] = await h.addAgent(name, conn);
  fs.writeFileSync(path.join(h.folder, 'plan.md'), 'The parser comes first.\n');
  return { conn, model, ids };
}
const start = (agentIds: string[], extra: Record<string, unknown> = {}) => h!.api('POST', '/runs', { directive: 'Build a parser. Write tests for it.', agentIds, folder: h!.folder, ...extra });
const board = (view: any) => view.posts.map((post: any) => post.body).join('\n');

describe('the three forms of request', () => {
  const questions = [
    { text: 'Is it about a parser?', options: ['yes', 'no'] },
    { text: 'What kind of text is it?', options: ['plan', 'poem', 'letter'] },
    { text: 'How finished is it?', options: ['not at all', 'partly', 'fully'], ordered: true },
  ];

  it.each(['openai', 'gemini', 'systemone'] as const)('asks in the %s form and reads what comes back', async (form) => {
    const { model } = await setup({ form, decide: answers((text, options) => (/kind of text/.test(text) ? { plan: 0.7, poem: 0.2, letter: 0.1 } : /finished/.test(text) ? { 'not at all': 0.1, partly: 0.8, fully: 0.1 } : sure(0.95)(options))) });
    const asked = await h!.app.runs.decider.ask({ ref: model, runId: null, text: 'The parser comes first.', questions });
    expect(asked.answers).toEqual([
      { choice: 'yes', certainty: 0.95, probabilities: { yes: 0.95, no: expect.closeTo(0.05) } },
      { choice: 'plan', certainty: 0.7, probabilities: { plan: 0.7, poem: 0.2, letter: 0.1 } },
      { choice: 'partly', certainty: 0.8, probabilities: { 'not at all': 0.1, partly: 0.8, fully: 0.1 } },
    ]);
    // The stand-in read the same thing whichever form it came in: one text, and the questions about it.
    expect(h!.fake.decisions).toEqual([{ form, model: 'fake-decision', text: 'The parser comes first.', questions: questions.map(({ text, options }) => ({ text, options })) }]);
    const body = JSON.parse(h!.fake.decisionBodies[0]!);
    if (form === 'openai') expect(body.questions.map((question: any) => question.type)).toEqual(['predicate', 'choice', 'score']);
    else expect(Object.values(body.questions).map((question: any) => question.type)).toEqual(['noul', 'choice', 'score']);
    expect('state' in body).toBe(form === 'systemone');
    // It is paid for like any call, and counted apart from the agents' own.
    expect(asked.cost).toBeGreaterThan(0);
    expect(h!.app.db.all<{ purpose: string; status: string; prov_input: number }>("SELECT purpose, status, prov_input FROM requests")).toMatchObject([{ purpose: 'decision', status: 'done', prov_input: expect.any(Number) }]);
  });

  it('sends a text once for as many questions as fit, says what is too large instead of cutting it, and what it cannot ask', async () => {
    const { model, conn } = await setup({ form: 'systemone', decide: answers((_text, options) => (options.length === 3 ? null : sure()(options))) });
    const { decider } = h!.app.runs;
    const many = Array.from({ length: 150 }, (_unused, index) => ({ text: `Question ${index}?`, options: ['yes', 'no'] }));
    expect((await decider.ask({ ref: model, runId: null, text: 'Short.', questions: many })).answers).toHaveLength(150);
    expect(h!.fake.decisions.map((request) => request.questions.length)).toEqual([64, 64, 22]);
    // A question it declines has no answer; the rest do.
    expect((await decider.ask({ ref: model, runId: null, text: 'Short.', questions: [{ text: 'Which?', options: ['a', 'b', 'c'] }, { text: 'Is it?', options: ['yes', 'no'] }] })).answers.map((answer) => answer.choice)).toEqual([null, 'yes']);
    const before = h!.fake.decisions.length;
    await expect(decider.ask({ ref: model, runId: null, text: 'x'.repeat(200_000), questions: many.slice(0, 1) })).rejects.toThrow(/too large for fake-decision: about [\d,]+ tokens.*Nothing was cut, and nothing was asked/);
    await expect(decider.ask({ ref: model, runId: null, text: 'Short.', questions: [{ text: 'Which?', options: Array.from({ length: 30 }, (_unused, index) => `o${index}`) }] })).rejects.toThrow(/26 options at most/);
    expect(h!.fake.decisions).toHaveLength(before);
    // A connection has to be told which form its decision models take, and a model has to be marked as one.
    await h!.api('PATCH', `/connections/${conn}`, { decisionForm: '' });
    expect(decider.problem(model)).toMatch(/has not been told which form of request/);
    expect(decider.problem({ connectionId: conn, model: 'fake-team' })).toMatch(/not marked as a decision model/);
    await expect(h!.api('PATCH', `/connections/${conn}`, { decisionForm: 'smoke' })).rejects.toThrow(/openai, gemini, systemone/);
    expect((await h!.api<any[]>('GET', '/connections'))[0]).toMatchObject({ decisionForm: null, models: [{ model: 'fake-decision', decision: true }, { model: 'fake-team', decision: false }] });
  });

  it('gives up when the model does not answer, with the reason', async () => {
    vi.stubEnv('TOGETHERNESS_DECISION_TIMEOUT_MS', '300');
    let slow = false;
    const { model } = await setup({ decide: () => (slow ? { status: 500, delayMs: 2000 } : { status: 503 }) });
    const ask = () => h!.app.runs.decider.ask({ ref: model, runId: null, text: 'x', questions: [{ text: 'Is it?', options: ['yes', 'no'] }] });
    await expect(ask()).rejects.toThrow(/Fake answered 503/);
    slow = true;
    await expect(ask()).rejects.toThrow(DecisionError);
    await expect(ask()).rejects.toThrow(/did not answer in time/);
  });
});

describe('Jev', () => {
  it('needs only a key: its address, form, price and limits are known', async () => {
    const seen: Array<{ url: string; key: string | undefined; body: any }> = [];
    const server = http.createServer((req, res) => {
      let text = '';
      req.on('data', (part) => { text += part; });
      req.on('end', () => {
        seen.push({ url: `${req.method} ${req.url}`, key: req.headers.authorization, body: text ? JSON.parse(text) : null });
        res.setHeader('content-type', 'application/json');
        if (req.url === '/v1/models') return res.end(JSON.stringify({ models: [{ name: 'jev-latest', description: 'General-purpose system one model.', release_date: '2026-09-15' }] }));
        if (seen.at(-1)!.body.state === 'bad') { res.statusCode = 400; return res.end(JSON.stringify({ detail: { error_type: 'authentication_error', message: 'Must supply an API key!' } })); }
        return res.end(JSON.stringify({ model: 'jev-latest', answers: { q0: { type: 'noul', noul: 0.98 }, q1: { type: 'choice', choice: 'o1', confidence: 0.7, probabilities: { o0: 0.2, o1: 0.8 } } }, usage: { input_tokens: 1000, output_tokens: 12 } }));
      });
    });
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    try {
      h = await harness();
      const preset = (await h.api('GET', '/meta')).presets.find((candidate: any) => candidate.provider === 'typesafe');
      expect(preset).toMatchObject({ defaultBaseUrl: 'https://api.typesafe.ai/v1', needsBaseUrl: false, needsKey: true, local: false });
      // Only the address differs from what a user enters, so that the test stays on this computer.
      const { id } = await h.api('POST', '/connections', { name: 'Jev', provider: 'typesafe', baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, apiKey: 'secret', capNoMore: 5, capStop: 6 });
      expect((await h.api('GET', `/connections/${id}/available-models`)).models).toMatchObject([{ model: 'jev-latest', kinds: ['decision'], price: { input: 0.042, output: 0 } }]);
      await h.api('PUT', `/connections/${id}/models`, { model: 'jev-latest' });
      const { decider } = h.app.runs;
      const ref = { connectionId: id, model: 'jev-latest' };
      expect(decider.problem(ref)).toBeNull();
      const options = Array.from({ length: 200 }, (_unused, index) => `o${index}`);
      const asked = await decider.ask({ ref, runId: null, text: 'Text.', questions: [{ text: 'Is it?', options: ['yes', 'no'] }, { text: 'Which?', options }] });
      expect(asked.answers).toMatchObject([{ choice: 'yes', certainty: 0.98 }, { choice: 'o1', certainty: 0.8 }]);
      expect(asked.cost).toBeCloseTo(0.000042, 9);
      expect(seen.at(-1)).toMatchObject({ url: 'POST /v1/systemone', key: 'Bearer secret', body: { model: 'jev-latest', state: 'Text.', questions: { q0: { type: 'noul' }, q1: { type: 'choice', criteria: { o0: null } } } } });
      await expect(decider.ask({ ref, runId: null, text: 'bad', questions: [{ text: 'Is it?', options: ['yes', 'no'] }] })).rejects.toThrow('Jev answered 400: Must supply an API key!.');
    } finally { server.close(); }
  });
});

describe('ask_decision', () => {
  const docs = () => {
    fs.writeFileSync(path.join(h!.folder, 'A.md'), '# Refunds\nMoney back within 30 days.\n\n# Shipping\nTwo days.\n\n# Contact\nBy mail.\n');
    fs.writeFileSync(path.join(h!.folder, 'B.md'), '# Returns policy\nMoney back within 14 days.\n\n# Delivery times\nA week.\n');
    fs.writeFileSync(path.join(h!.folder, 'secret.md'), 'SECRET-TEXT\n');
  };

  it('puts the files in for an agent that has not read them, and ranks pairs of sections', async () => {
    const { ids, model } = await setup({
      brain: script({ Ada: [does(
        call('ask_decision', { question: 'Is this a plan?', options: ['yes', 'no', 'unclear'], files: ['plan.md'], posts: [] }),
        call('ask_decision', { question: 'Do these conflict?', options: ['yes', 'no', 'unclear'], files: ['A.md', 'B.md'], compare: 'sections' }),
        call('ask_decision', { question: 'Is this a plan?', options: ['yes', 'no'], files: ['plan.md'] }),
        call('ask_decision', { question: 'Is this a plan?', options: ['yes'], files: ['plan.md'] }),
        finish('wait'),
      )] }),
      decide: answers((text, options) => (/"Refunds".*"Returns policy"/.test(text) ? { yes: 0.91, no: 0.05, unclear: 0.04 } : /"Shipping".*"Delivery times"/.test(text) ? { yes: 0.74, no: 0.2, unclear: 0.06 }
        : options.length === 2 ? { yes: 0.55, no: 0.45 } : /conflict/.test(text) ? { yes: 0.05, no: 0.9, unclear: 0.05 } : sure()(options))),
    });
    docs();
    const { id } = await start([ids.Ada!, ids.Bo!], { decisions: { model, ask: true } });
    const view = await runEnded(h!, id);
    const [one, pairs, unsure, wrong] = (await resultsOf(h!, id, 'Ada'));
    expect(one).toMatchObject({ ok: true, answer: 'yes', probabilities: { yes: 0.9, no: 0.05, unclear: 0.05 }, asked_about: { 'plan.md': expect.any(String) } });
    // The app put the file in. Ada never read it.
    expect(h!.fake.decisions[0]).toMatchObject({ text: 'File plan.md:\nThe parser comes first.\n', questions: [{ text: 'Is this a plan?', options: ['yes', 'no', 'unclear'] }] });
    expect(JSON.stringify(sentTo(h!, 'Ada').flatMap((request) => request.messages.flatMap((message) => message.tool_calls ?? [])))).not.toContain('read_file');
    // Both files once, one question for each pair of sections, and the pairs most likely to conflict first.
    expect(h!.fake.decisions[1]!.questions).toHaveLength(6);
    expect(h!.fake.decisions[1]!.text).toContain('File A, A.md:\n[Section "Refunds"]\nMoney back within 30 days.');
    expect(pairs).toMatchObject({ ok: true, pairs_asked: 6, most_likely_yes: [{ a: 'Refunds', b: 'Returns policy', probability: 0.91 }, { a: 'Shipping', b: 'Delivery times', probability: 0.74 }, { probability: 0.05 }, { probability: 0.05 }, { probability: 0.05 }, { probability: 0.05 }] });
    // Below the certainty set for it, the answer is unclear.
    expect(unsure).toMatchObject({ ok: true, answer: 'unclear', probabilities: { yes: 0.55, no: 0.45 }, note: 'No option reached 70%, so this counts as unclear.' });
    expect(wrong).toMatchObject({ ok: false, error: expect.stringMatching(/2 to 20 different options/) });

    // Everything is on record, and Jeffrey can say what was right.
    expect(view.decisions).toHaveLength(8);
    expect(view.decisions.at(-1)).toMatchObject({ use: 'ask', agent: 'Ada', subject: 'plan.md', question: 'Is this a plan?', options: ['yes', 'no', 'unclear'], answer: 'yes', certainty: 0.9, threshold: 0.7, model: 'fake-decision', followed: 'Given to Ada.', recordOnly: false, mark: null });
    expect(view.decisions.at(-1).versions.files['plan.md']).toEqual(one.asked_about['plan.md']);
    expect(view.decisions.at(-1).cost).toBeGreaterThan(0);
    expect(view.decisions[0]).toMatchObject({ answer: null, certainty: 0.55 });
    await h!.api('PATCH', `/decisions/${view.decisions.at(-1).id}`, { mark: 'right' });
    await h!.api('PATCH', `/decisions/${view.decisions[0].id}`, { mark: 'wrong', note: 'It is a plan.' });
    const marked = await h!.api('GET', `/runs/${id}`);
    expect(marked.decisionTotals).toMatchObject({ asked: 8, marked: { right: 1, wrong: 1 } });
    expect(marked.decisions[0]).toMatchObject({ mark: 'wrong', markNote: 'It is a plan.' });
    // The decision model's requests do not use up the agents' calls, but they are part of what the run cost.
    expect(view.run.callsUsed).toBe(sentTo(h!, 'Ada').length + sentTo(h!, 'Bo').length);
    expect(view.costs.some((entry: any) => entry.model === 'fake-decision' && entry.cost > 0)).toBe(true);
  });

  it('is refused about a file the asker may not read, says when a file changed meanwhile, and what is too large', async () => {
    const ask = (files: string[], extra: Record<string, unknown> = {}) => call('ask_decision', { question: 'Is it secret?', options: ['yes', 'no'], files, ...extra });
    const { ids, model } = await setup({
      team: ['Lea', 'Ada'],
      brain: script({
        Lea: [does(call('team_leader', { do: 'propose_leader', agent: 'Lea', powers: ['reading'] }), finish('wait')), when(/now leads/, does(call('team_leader', { do: 'restrict', what: 'read', path: 'secret.md', agents: ['Ada'] }), call('post_message', { body: 'Go.', mentions: ['Ada'] }), finish('wait')))],
        Ada: [when(/asks for a vote/, does(call('team_leader', { do: 'vote', vote: 'yes' }), finish('wait'))), when(/Go\./, does(ask(['secret.md']), ask(['plan.md', 'secret.md']), ask(['plan.md']), ask(['big-a.md', 'big-b.md'], { compare: 'sections' }), ask(['plan.md'], { posts: [99] }), finish('wait')))],
      }),
      // While it is being answered, somebody changes the file.
      decide: (request) => { fs.writeFileSync(path.join(h!.folder, 'plan.md'), 'The lexer comes first.\n'); return request.questions.map((question) => sure()(question.options)); },
    });
    docs();
    for (const name of ['big-a.md', 'big-b.md']) fs.writeFileSync(path.join(h!.folder, name), Array.from({ length: 50 }, (_unused, index) => `# Part ${index}\nText ${index}.\n`).join('\n'));
    const { id } = await start([ids.Lea!, ids.Ada!], { leaders: true, decisions: { model, ask: true } });
    const view = await runEnded(h!, id);
    const results = (await resultsOf(h!, id, 'Ada')).filter((result) => 'answer' in result || /asked|answered|no post/i.test(String(result.error)));
    expect(results.map((result) => (result.ok ? result.answer : result.error))).toEqual([
      'Not asked. Lea leads the team and has blocked you from reading secret.md.',
      'Not asked. Lea leads the team and has blocked you from reading secret.md.',
      'yes',
      expect.stringMatching(/Too large, so nothing was asked: big-a\.md has 50 sections and big-b\.md has 50, which makes 2,500 pairs\. The most is 2,000\./),
      'There is no post #99.',
    ]);
    // The answer is about the version that was read, and says so when there is a newer one.
    expect(results[2].changed_since).toEqual([expect.stringMatching(/plan\.md changed while this was being answered\. The answer is about revision /)]);
    // Nothing of the blocked file ever went to the decision model, and only one question was put to it at all.
    expect(h!.fake.decisionBodies.join('')).not.toContain('SECRET-TEXT');
    expect(h!.fake.decisions).toHaveLength(1);
    expect(view.activity.map((entry: any) => entry.summary)).toContain('Ada was refused a decision about secret.md: Lea leads the team and has blocked you from reading secret.md.');
  });

  it('splits a text by its headings, or else by paragraphs, and a directive into the parts it can be held against', () => {
    expect(sectionsOf('Intro.\n\n# One\nFirst.\n\n```\n# not a heading\n```\n## Two\nSecond.\n').map((section) => section.title)).toEqual(['(start)', 'One', 'Two']);
    expect(sectionsOf('First paragraph here.\n\nSecond one.').map((section) => section.title)).toEqual(['1: First paragraph here.', '2: Second one.']);
    expect(directiveParts('Build a parser. Write tests for it.\n- It must handle tabs\n- ok')).toEqual(['Build a parser.', 'Write tests for it.', 'It must handle tabs']);
  });
});

describe('what the app decides for itself', () => {
  const posting: Record<string, Step[]> = {
    // Everyone has had an opening turn and is waiting by the time Ada posts.
    Ada: [does(finish('continue')), does(call('post_message', { body: 'The parser needs a new token type.' }), finish('wait'))],
    Bo: [when(/token type/, does(call('write_file', { path: 'bo.md', content: 'x' }), finish('wait')))],
    Cy: [when(/token type/, does(call('write_file', { path: 'cy.md', content: 'x' }), finish('wait')))],
  };
  const forBo = answers((text, options) => (/concern what Bo is doing/.test(text) ? { yes: 0.9, no: 0.1 } : /concern what/.test(text) ? { yes: 0.1, no: 0.9 } : sure()(options)));
  const heading = (name: string) => sentTo(h!, name).map(textOf).join('\n').match(/(You were mentioned|Unaddressed post):\n#1 Ada/)?.[1];

  it('hands a post that mentions nobody straight to those it concerns, and leaves it to wait for everyone else', async () => {
    const { ids, model } = await setup({ team: ['Ada', 'Bo', 'Cy'], brain: script(posting), decide: forBo });
    const { id } = await start([ids.Ada!, ids.Bo!, ids.Cy!], { postsAs: 'full', decisions: { model, routing: 'act' } });
    const view = await runEnded(h!, id);
    expect([heading('Bo'), heading('Cy')]).toEqual(['You were mentioned', 'Unaddressed post']);
    expect(view.decisions.map((entry: any) => [entry.use, entry.subject, entry.answer, entry.followed, entry.recordOnly]).reverse()).toEqual([
      ['routing', '#1 for Bo', 'yes', 'Handed to Bo at once.', false], ['routing', '#1 for Cy', 'no', 'It waits for its reader as usual.', false],
    ]);
    // One request, with what each teammate has been doing and one question for each.
    expect(h!.fake.decisions).toHaveLength(1);
    expect(h!.fake.decisions[0]!.text).toMatch(/What each teammate has been doing:\n- Bo: no post yet\n- Cy: no post yet\n\nA new post, #1 by Ada, which mentions nobody:\nThe parser needs a new token type\./);
    // What the app decides for itself is not announced to agents.
    expect(sentTo(h!, 'Bo').map(textOf).join('\n')).not.toMatch(/decision model|concern/i);
  });

  it('changes nothing in the run when it is set to record only', async () => {
    const outcome = async (decisions: Record<string, unknown> | undefined) => {
      const { ids, model } = await setup({ team: ['Ada', 'Bo', 'Cy'], brain: script(posting), decide: forBo });
      const { id } = await start([ids.Ada!, ids.Bo!, ids.Cy!], { postsAs: 'full', ...(decisions ? { decisions: { model, ...decisions } } : {}) });
      const view = await runEnded(h!, id);
      // What every agent was sent, without the times in it.
      const sent = h!.fake.requests.map((request) => `${agentName(request)}: ${textOf(request).replace(/It is .*? \(UTC\)\..*\n/g, '').replace(/"revision":"[^"]+"/g, '')}`);
      const result = { sent, tools: JSON.parse(h!.fake.rawBodies[0]!).tools, posts: view.posts.map((post: any) => post.body), turns: view.agents.map((agent: any) => agent.turns), headings: [heading('Bo'), heading('Cy')], decisions: view.decisions };
      await h!.close();
      h = undefined;
      return result;
    };
    const plain = await outcome(undefined);
    const recorded = await outcome({ routing: 'record', circles: 'record', help: 'record', opinion: 'record' });
    expect(recorded.headings).toEqual(['Unaddressed post', 'Unaddressed post']);
    expect({ ...recorded, decisions: null }).toEqual({ ...plain, decisions: null });
    // It was asked all the same, and what would have happened is written down.
    expect(recorded.decisions.map((entry: any) => [entry.subject, entry.answer, entry.followed, entry.recordOnly]).reverse()).toEqual([
      ['#1 for Bo', 'yes', 'Would have been handed to Bo at once.', true], ['#1 for Cy', 'no', 'It waits for its reader as usual.', true],
    ]);
    expect(plain.decisions).toEqual([]);
  });

  it('lets the run go on as it would without one when the decision model does not answer', async () => {
    vi.stubEnv('TOGETHERNESS_DECISION_TIMEOUT_MS', '400');
    let mode: 'refuse' | 'silent' = 'refuse';
    const parts: Record<string, Step[]> = {
      Ada: [does(call('post_message', { body: 'The parser needs a new token type.' }), call('ask_decision', { question: 'Is this a plan?', options: ['yes', 'no'], files: ['plan.md'] }), finish('wait')), when(/Bo is done/, does(finish('propose_handoff', { handoff: 'Done.' })))],
      Bo: [when(/token type/, does(call('post_message', { body: 'Bo is done.', mentions: ['Ada'] }), finish('wait')))],
    };
    for (const how of ['refuse', 'silent'] as const) {
      mode = how;
      const { ids, model } = await setup({ brain: script(parts), decide: () => (mode === 'refuse' ? { status: 500 } : { status: 500, delayMs: 3000 }) });
      const { id } = await start([ids.Ada!, ids.Bo!], { postsAs: 'full', decisions: { model, ask: true, routing: 'act', opinion: 'act', opinionFor: 'reviewers', circles: 'act' } });
      const view = await runEnded(h!, id);
      expect(view.run.outcome).toBe('handoff');
      expect(view.handoffs[0]).toMatchObject({ status: 'accepted', reviews: [{ name: 'Bo', verdict: 'approve' }] });
      expect((await resultsOf(h!, id, 'Ada'))[1]).toMatchObject({ ok: false, error: expect.stringMatching(how === 'refuse' ? /Not answered: Fake answered 500/ : /Not answered: .*did not answer in time/) });
      // Each time it was asked and gave nothing is on record, with what followed: nothing.
      expect(view.decisions.length).toBeGreaterThanOrEqual(3);
      expect(view.decisions.every((entry: any) => entry.answer === null && entry.error && entry.followed === 'Nothing: the run went on without an answer.')).toBe(true);
      expect(sentTo(h!, 'Bo').map(textOf).join('\n')).not.toMatch(/A decision model rated/);
      await h!.close();
      h = undefined;
    }
  });

  it('gives reviewers a second opinion on the handoff, part by part of the directive, or keeps it for Jeffrey', async () => {
    const parts: Record<string, Step[]> = { Ada: [does(call('write_file', { path: 'parser.js', content: 'PARSER-SOURCE' }), finish('propose_handoff', { handoff: 'The parser is written. No tests yet.' }))] };
    const decide = answers((text) => (/Write tests/.test(text) ? { 'not at all': 0.8, partly: 0.1, mostly: 0.05, fully: 0.05 } : { 'not at all': 0.02, partly: 0.03, mostly: 0.15, fully: 0.8 }));
    for (const opinionFor of ['reviewers', 'jeffrey'] as const) {
      const { ids, model } = await setup({ brain: script(parts), decide });
      const view = await runEnded(h!, (await start([ids.Ada!, ids.Bo!], { decisions: { model, opinion: 'act', opinionFor } })).id);
      const review = sentTo(h!, 'Bo').map(textOf).join('\n');
      if (opinionFor === 'reviewers') expect(review).toMatch(/A decision model rated how well the handoff meets each part of the directive\. It read the handoff and the files, gives no reasons and can be wrong:\n- "Build a parser\.": fully \(80% for "fully"\)\n- "Write tests for it\.": not at all \(80% for "not at all"\)/);
      else expect(review).not.toMatch(/decision model/);
      expect(view.decisions.map((entry: any) => [entry.use, entry.answer, entry.followed]).reverse()).toEqual([['opinion', 'fully', opinionFor === 'reviewers' ? 'Shown to the reviewers.' : 'Kept for Jeffrey.'], ['opinion', 'not at all', expect.any(String)]]);
      // It read the handoff and the files the run changed.
      expect(h!.fake.decisions[0]!.text).toMatch(/The handoff Ada proposes:\nThe parser is written\. No tests yet\.\n\nFile parser\.js:\nPARSER-SOURCE/);
      expect(view.run.outcome).toBe('handoff');
      await h!.close();
      h = undefined;
    }
  });

  it('notices an agent that repeats itself and tells whoever the run says, and suggests who could help from the profiles', async () => {
    let turns = 0;
    const brain: Brain = (request: FakeRequest): FakeReply => {
      if (agentName(request) !== 'Ada') return does(finish('wait'));
      turns += 1;
      return turns <= 4 ? does(call('read_file', { path: 'plan.md' }), call('post_message', { body: 'Still looking at the plan.' }), finish('continue')) : does(finish('wait'));
    };
    const { ids, model, conn } = await setup({ team: ['Ada', 'Bo', 'Cy'], brain, decide: answers((text, options) => (/Who fits/.test(text) ? { Bo: 0.1, Cy: 0.85, Ed: 0.05 } : sure()(options))) });
    const ed = (await h!.api('POST', '/agents', { name: 'Ed', connectionId: conn, model: 'fake-team', description: 'Unsticks things.' })).id;
    await h!.api('PUT', `/agents/${ids.Cy}/profile`, { description: 'Good at plans.', skills: [{ name: 'Planning', level: 'excellent', remark: '' }] });
    const { id } = await start([ids.Ada!, ids.Bo!, ids.Cy!], { standbyIds: [ed], decisions: { model, circles: 'act', circlesTell: 'agent', help: 'act' } });
    const view = await runEnded(h!, id);
    expect(sentTo(h!, 'Ada').map(textOf).join('\n')).toContain('The app compared your last 3 turns and found the same actions or the same messages again.');
    const circles = view.decisions.find((entry: any) => entry.use === 'circles');
    expect(circles).toMatchObject({ agent: 'Ada', answer: 'yes', followed: 'Told Ada.' });
    expect(h!.fake.decisions[0]!.text).toMatch(/What Ada did in its last 3 turns, in order:\nTurn 1: read_file plan\.md\nTurn 1: post_message: "Still looking at the plan\."\nTurn 1: finish_turn continue/);
    // Who fits best goes by what is on record about each, standby agents included, though agents on this run are shown none of it.
    const help = view.decisions.find((entry: any) => entry.use === 'help');
    expect(help).toMatchObject({ options: ['Bo', 'Cy', 'Ed'], answer: 'Cy', followed: 'Suggested Cy on the board.' });
    expect(h!.fake.decisions.find((request) => /Who fits/.test(request.questions[0]!.text))!.text).toMatch(/- Cy: Good at plans\.\. Planning: Excellent\. .*\n- Ed \(on standby\): Unsticks things\./);
    expect(board(view)).toContain('Going by what is on record about each agent, Cy fits this best.');
    expect(sentTo(h!, 'Bo').map(textOf).join('\n')).not.toMatch(/Good at plans|Unsticks/);
  });

  it('has a limit of its own', async () => {
    const { ids, model } = await setup({ brain: script({ Ada: [does(...Array.from({ length: 4 }, () => call('ask_decision', { question: 'Is this a plan?', options: ['yes', 'no', 'unclear'], files: ['plan.md'] })), finish('wait'))] }) });
    const { id } = await start([ids.Ada!, ids.Bo!], { decisions: { model, ask: true, maxCalls: 2 } });
    const view = await runEnded(h!, id);
    expect((await resultsOf(h!, id, 'Ada')).slice(0, 4).map((result) => (result.ok ? 'ok' : result.error))).toEqual(['ok', 'ok', 'Not answered: The run has used all 2 of its requests to decision models.', 'Not answered: The run has used all 2 of its requests to decision models.']);
    expect(h!.fake.decisions).toHaveLength(2);
    expect(view.run.decisionSetup).toMatchObject({ maxCalls: 2, ask: true, routing: 'off' });
    await expect(start([ids.Ada!], { decisions: { ask: true } })).rejects.toThrow(/Choose the decision model that this run asks/);
    await expect(start([ids.Ada!], { decisions: { model: { connectionId: model.connectionId, model: 'fake-team' }, ask: true } })).rejects.toThrow(/not marked as a decision model/);
  });
});

describe('a decision model as a teammate', () => {
  const asking: Step[] = [
    does(
      call('activate', { agent: 'Vera', task: 'Answer our questions.' }),
      call('post_message', { body: 'Vera, is the plan about a parser?', mentions: ['Vera'], ask: 'yes_no' }),
      call('post_message', { body: 'Vera, tabs or spaces?', mentions: ['Vera'], ask: 'choice', choices: ['tabs', 'spaces', 'both'], files: ['plan.md'] }),
      call('post_message', { body: 'Vera, please note this.', mentions: ['Vera'], ask: 'acknowledge' }),
      call('post_message', { body: 'Vera, what do you think?', mentions: ['Vera'] }),
      call('teammate_profile'),
      call('team_leader', { do: 'propose_leader', agent: 'Vera', powers: ['files'] }),
      call('team_leader', { do: 'propose_leader', agent: 'Ada', powers: ['files'] }),
      finish('wait'),
    ),
  ];
  const decide = answers((text, options) => (/tabs or spaces/.test(text) ? { tabs: 0.4, spaces: 0.35, both: 0.25 } : sure(0.88)(options)));

  async function withVera(voter: string) {
    const { conn, ids, model } = await setup({ brain: script({ Ada: asking }), decide });
    const vera = (await h!.api('POST', '/agents', { name: 'Vera', connectionId: conn, model: model.model, instructions: 'Prefer what is simple.' })).id;
    const { id } = await start([ids.Ada!, ids.Bo!], { standbyIds: [vera], leaders: true, capabilityView: 'all', decisions: { voter } });
    return { id, vera, view: await runEnded(h!, id) };
  }

  it('answers what posts ask, with how sure it is, abstains below its certainty, and cannot write or lead', async () => {
    const { id, vera, view } = await withVera('posts');
    const [yesNo, choice, noted] = view.posts.filter((post: any) => post.author === 'Ada');
    expect(yesNo.responses).toMatchObject([{ author: 'Vera', choice: 'Yes', note: '88% sure' }]);
    // Below the certainty set for it, it abstains, and nobody waits for it.
    expect(choice.responses).toMatchObject([{ author: 'Vera', choice: null, note: 'Abstains: 40% for "tabs" is not sure enough.' }]);
    expect(choice.ask.waitingOn).toEqual([]);
    expect(noted.responses).toMatchObject([{ author: 'Vera', choice: null, note: null }]);
    // It is given the directive, its instructions, the board and the files a post points at.
    const asked = h!.fake.decisions.find((request) => /tabs or spaces/.test(request.questions[0]!.text))!;
    expect(asked.text).toMatch(/^The directive of the team:\nBuild a parser\. Write tests for it\.\n\nInstructions for Vera, who answers:\nPrefer what is simple\.\n\nThe message board:\n#1 Runner[^]*#2 Ada/);
    expect(asked.text).toContain('File plan.md:\nThe parser comes first.');
    // It makes no call of the kind agents make, and acknowledging takes none at all.
    expect(sentTo(h!, 'Vera')).toHaveLength(0);
    expect(h!.fake.decisions).toHaveLength(2);
    const results = await resultsOf(h!, id, 'Ada');
    // Teammates are told that it answers and cannot write.
    expect(results[4]).toMatchObject({ ok: true, answers_only_what_a_post_asks: ['Vera'] });
    expect(results[5].teammates.find((mate: any) => mate.name === 'Vera')).toMatchObject({ note: 'It answers posts that ask it to acknowledge, say yes or no or pick a choice. It cannot write.' });
    expect(results[6]).toMatchObject({ ok: false, error: 'Vera only answers what posts ask and cannot write, so it cannot lead.' });
    expect(textOf(sentTo(h!, 'Bo')[0]!)).toContain('- Vera: answers posts that ask it to acknowledge, say yes or no or pick a choice, and cannot write');
    // Its answers do not count as votes on this run: Ada and Bo are the team that votes.
    expect(view.leadership.vote).toMatchObject({ yes: ['Ada'], no: [] });
    expect(view.agents.find((agent: any) => agent.name === 'Vera')).toMatchObject({ voter: true, calls: 2, turns: 0 });
    // It is an agent like any other to Jeffrey: with a timeline, and locked once it has been asked.
    expect(await h!.api('GET', `/agents/${vera}`)).toMatchObject({ decider: true, locked: true, history: [{ voter: true, decisions: 2 }] });
    // It takes no part in reviews and makes no first post, but a run needs somebody who can write.
    await expect(start([vera])).rejects.toThrow(/Vera does one thing only, so it stands by/);
  });

  it('votes about leaders and rules when the run counts its answers as votes', async () => {
    const { view } = await withVera('both');
    // Two of three: Ada, who proposed, and Vera.
    expect(board(view)).toMatch(/Ada now leads the team \(2 for, 0 against\), with these powers: files\./);
    expect(view.decisions.find((entry: any) => entry.subject === 'A vote of the team')).toMatchObject({ use: 'vote', agent: 'Vera', answer: 'yes', followed: 'It voted yes.' });
    expect(view.activity.map((entry: any) => entry.summary)).toContain('Vera voted yes.');
  });
});

describe('an agent led by a decision model', () => {
  it('takes each step the decision model picks, and writes what the step needs', async () => {
    const steps = ['post_message', 'finish_turn'];
    const { conn, model, ids } = await setup({
      brain: (request) => {
        if (agentName(request) !== 'Lena') return does(finish('wait'));
        const calls = sentTo(h!, 'Lena').length;
        // The first time it tries something else than its step.
        return calls === 1 ? does(call('list_files')) : calls === 2 ? does(call('post_message', { body: 'Lena here.' })) : does(finish('wait'));
      },
      decide: (request) => request.questions.map((question) => { const step = /Which tool/.test(question.text) ? steps[Math.min(steps.length - 1, Math.max(0, h!.fake.decisions.length - 2))]! : question.options[0]!; return Object.fromEntries(question.options.map((option) => [option, option === step ? 0.9 : 0.1 / question.options.length])); }),
    });
    const lena = (await h!.api('POST', '/agents', { name: 'Lena', connectionId: conn, model: 'fake-team', lead: model })).id;
    await expect(h!.api('POST', '/agents', { name: 'Nope', connectionId: conn, model: 'fake-team', lead: { connectionId: conn, model: 'fake-team' } })).rejects.toThrow(/Only a decision model can lead an agent/);
    const view = await runEnded(h!, (await start([lena, ids.Bo!])).id);
    const bodies = h!.fake.rawBodies.map((raw) => JSON.parse(raw)).filter((body) => /^You are Lena/.test(body.messages[0].content));
    // The model that writes is held to the tool that was picked.
    expect(bodies.map((body) => body.tool_choice?.function?.name ?? body.tool_choice)).toEqual(['post_message', 'post_message', 'finish_turn']);
    expect((await resultsOf(h!, view.run.id, 'Lena'))[0]).toEqual({ ok: false, error: 'Not done. This step is post_message.' });
    expect(view.posts.map((post: any) => post.body)).toContain('Lena here.');
    expect(view.decisions.filter((entry: any) => entry.use === 'lead').map((entry: any) => [entry.agent, entry.answer, entry.followed]).reverse()).toEqual([
      ['Lena', 'post_message', 'Lena was given post_message as its step.'], ['Lena', 'post_message', 'Lena was given post_message as its step.'], ['Lena', 'finish_turn', 'Lena was given finish_turn as its step.'],
    ]);
    // The two together are one agent, and are locked together.
    expect(await h!.api('GET', `/agents/${lena}`)).toMatchObject({ locked: true, lead: model, history: [{ lead: { model: 'fake-decision' }, decisions: 3 }] });
    await expect(h!.api('PATCH', `/agents/${lena}`, { name: 'Lena', connectionId: conn, model: 'fake-team', instructions: '', lead: null })).rejects.toThrow(/Lena is locked.*the decision model that leads it/);
  });
});

describe('labels on finished runs', () => {
  it('mark what was written, so that runs can be compared, and leave private things out unless they are chosen', async () => {
    const { ids, model } = await setup({
      brain: script({
        Ada: [does(call('post_message', { body: 'Bo, please write the tests.', mentions: ['Bo'] }), call('send_private_message', { to: ['Bo'], body: 'PRIVATE-WORDS' }), call('diary', { entry: 'DIARY-WORDS' }), finish('wait'))],
        Bo: [when(/please write/, does(call('post_message', { body: 'I disagree: the parser comes first.' }), finish('wait')))],
      }),
      decide: answers((text) => ({ yes: (/Delegation/.test(text) || /ask or tell a teammate/.test(text)) && /post #1:/.test(text) ? 0.95 : /disagree with a teammate/.test(text) && /post #2:/.test(text) ? 0.9 : /funny/.test(text) ? 0.6 : 0.05, no: 0 })),
    });
    const { id } = await start([ids.Ada!, ids.Bo!], { privateMessages: true, diary: true });
    await expect(h!.api('POST', `/runs/${id}/labels`, { model })).rejects.toThrow(/Labels are for runs that have ended/);
    await runEnded(h!, id);
    await h!.api('PUT', '/labels', { labels: [{ name: 'Humour', question: 'Is this post funny?' }] });
    await expect(h!.api('PUT', '/labels', { labels: [{ name: 'Praise', question: 'Again?' }] })).rejects.toThrow(/already/);
    expect(await h!.api('POST', `/runs/${id}/labels`, { model })).toMatchObject({ asked: 10 });
    // The board once, with a question for each post and label.
    expect(h!.fake.decisions).toHaveLength(1);
    expect(h!.fake.decisions[0]!.questions).toHaveLength(10);
    expect(h!.fake.decisionBodies.join('')).not.toMatch(/PRIVATE-WORDS|DIARY-WORDS/);
    const view = await h!.api('GET', `/runs/${id}`);
    expect(view.labels.map((label: any) => [label.name, label.yes, label.asked, label.unclear, label.by])).toEqual([
      ['Disagreement', 1, 2, 0, { Bo: 1 }], ['Delegation', 1, 2, 0, { Ada: 1 }], ['Claimed work', 0, 2, 0, {}], ['Praise', 0, 2, 0, {}], ['Humour', 0, 2, 2, {}],
    ]);
    // Labels are many, so the run's page keeps them apart from its other decisions.
    expect(view.decisions).toEqual([]);
    expect(await h!.api('GET', `/runs/${id}/decisions`)).toHaveLength(10);
    expect((await h!.api('GET', '/labels')).runs).toMatchObject([{ id, labelled: 2, labels: [{ name: 'Disagreement', yes: 1, asked: 2 }, { name: 'Delegation', yes: 1 }, { name: 'Claimed work' }, { name: 'Praise' }, { name: 'Humour' }] }]);
    // Asked again, with what is private chosen: the earlier labels are replaced.
    expect(await h!.api('POST', `/runs/${id}/labels`, { model, privateMessages: true, diaries: true })).toMatchObject({ asked: 20 });
    expect(h!.fake.decisionBodies.at(-1)).toMatch(/PRIVATE-WORDS[\s\S]*DIARY-WORDS/);
    expect(await h!.api('GET', `/runs/${id}/decisions`)).toHaveLength(20);
  });
});
