import http from 'node:http';

/**
 * A stand-in model provider that speaks the OpenAI chat-completions protocol.
 * It exists so the whole app (scheduling, tools, board, ledger, caps) can be
 * exercised without a real account: the automated tests script it, and
 * `npm run fake-provider` runs a small scripted "team" you can point a
 * connection at to watch a run end to end. It is not a model.
 */

export interface FakeMessage {
  role: string;
  content: string | null;
  tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

export interface FakeRequest {
  model: string;
  messages: FakeMessage[];
  tools?: unknown[];
}

export interface FakeReply {
  truncated?: boolean;
  text?: string;
  toolCalls?: Array<{ name: string; arguments: Record<string, unknown> }>;
  /** Respond with this HTTP status instead of a completion. */
  status?: number;
  /** With `status`: extra response headers and fields for the error object. */
  headers?: Record<string, string>;
  error?: Record<string, unknown>;
  /** Wait this long before the first byte. */
  delayMs?: number;
  /** Pause between streamed chunks. */
  chunkDelayMs?: number;
  usage?: { prompt_tokens: number; completion_tokens: number };
  /** Leave usage out of the response, as some endpoints do. */
  omitUsage?: boolean;
}

export type Brain = (request: FakeRequest) => FakeReply | Promise<FakeReply>;

/** A request to a decision model, whichever of the three forms it came in. */
export interface FakeDecisionRequest {
  form: 'openai' | 'gemini' | 'systemone';
  model: string;
  /** The text all the questions are about. */
  text: string;
  questions: Array<{ text: string; options: string[] }>;
}

/** For each question the probability of each option, or null to decline it; or a status to fail with, after a wait if wanted. */
export type DecisionBrain = (request: FakeDecisionRequest) => Array<Record<string, number> | null> | { status: number; delayMs?: number } | Promise<Array<Record<string, number> | null> | { status: number; delayMs?: number }>;

/** Left to itself the stand-in is quite sure of the first option. */
const firstOption: DecisionBrain = (request) => request.questions.map((question) => Object.fromEntries(question.options.map((option, index) => [option, index === 0 ? 0.9 : 0.1 / (question.options.length - 1)])));

export interface FakeProvider {
  port: number;
  baseUrl: string;
  requests: FakeRequest[];
  /** Request bodies exactly as they arrived, for checking what the app puts on the wire. */
  rawBodies: string[];
  /** What was put to decision models, and exactly how. */
  decisions: FakeDecisionRequest[];
  decisionBodies: string[];
  close(): Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function chunks(text: string, size: number): string[] {
  const parts: string[] = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

export async function startFakeProvider(options: { port?: number; brain?: Brain; chunkDelayMs?: number; decide?: DecisionBrain } = {}): Promise<FakeProvider> {
  const brain = options.brain ?? teamBrain;
  const decide = options.decide ?? firstOption;
  const requests: FakeRequest[] = [];
  const rawBodies: string[] = [];
  const decisions: FakeDecisionRequest[] = [];
  const decisionBodies: string[] = [];
  let counter = 0;

  const server = http.createServer(async (req, res) => {
    const url = req.url ?? '';
    if (req.method === 'GET' && url.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'fake-team', object: 'model' }] }));
      return;
    }
    if (req.method === 'POST' && (url.endsWith('/decisions') || url.endsWith('/systemone'))) {
      let raw = '';
      for await (const piece of req) raw += piece;
      decisionBodies.push(raw);
      const reply = await answerDecision(raw, decide, decisions);
      res.writeHead(reply.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(reply.body));
      return;
    }
    if (req.method !== 'POST' || !url.endsWith('/chat/completions')) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'not found' } }));
      return;
    }
    let raw = '';
    for await (const piece of req) raw += piece;
    rawBodies.push(raw);
    let request: FakeRequest;
    try {
      request = JSON.parse(raw) as FakeRequest;
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'bad json' } }));
      return;
    }
    // A request without tools is the prompt-JSON protocol used for local models:
    // rebuild the tool-call view of the history so one brain serves both.
    const promptJson = !Array.isArray(request.tools) || request.tools.length === 0;
    if (promptJson) request = fromPromptJson(request);
    requests.push(request);
    let aborted = false;
    res.on('close', () => { aborted = true; });
    let reply = await brain(request);
    if (promptJson && reply.toolCalls?.length) {
      reply = { ...reply, text: JSON.stringify({ tools: reply.toolCalls.map((call) => ({ tool: call.name, input: call.arguments })) }), toolCalls: [] };
    }
    if (reply.delayMs) await wait(reply.delayMs);
    if (aborted) return;
    if (reply.status && reply.status >= 400) {
      res.writeHead(reply.status, { 'Content-Type': 'application/json', ...reply.headers });
      res.end(JSON.stringify({ error: { message: `fake provider error ${reply.status}`, type: 'server_error', ...reply.error } }));
      return;
    }

    const id = `chatcmpl-fake-${counter += 1}`;
    const delay = reply.chunkDelayMs ?? options.chunkDelayMs ?? 0;
    const send = (payload: unknown) => { if (!aborted) res.write(`data: ${JSON.stringify(payload)}\n\n`); };
    const frame = (delta: unknown, finish: string | null = null) => ({ id, object: 'chat.completion.chunk', model: request.model, choices: [{ index: 0, delta, finish_reason: finish }] });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    send(frame({ role: 'assistant', content: '' }));
    let outputChars = 0;
    for (const part of chunks(reply.text ?? '', 24)) {
      if (aborted) return;
      outputChars += part.length;
      send(frame({ content: part }));
      if (delay) await wait(delay);
    }
    for (const [index, call] of (reply.toolCalls ?? []).entries()) {
      const args = JSON.stringify(call.arguments);
      outputChars += args.length + call.name.length;
      send(frame({ tool_calls: [{ index, id: `call_${counter}_${index}`, type: 'function', function: { name: call.name, arguments: '' } }] }));
      for (const part of chunks(args, 48)) {
        if (aborted) return;
        send(frame({ tool_calls: [{ index, function: { arguments: part } }] }));
        if (delay) await wait(delay);
      }
    }
    send(frame({}, reply.truncated ? 'length' : reply.toolCalls?.length ? 'tool_calls' : 'stop'));
    if (!reply.omitUsage) {
      const usage = reply.usage ?? { prompt_tokens: Math.ceil(raw.length / 4), completion_tokens: Math.ceil(outputChars / 4) };
      send({ id, object: 'chat.completion.chunk', model: request.model, choices: [], usage: { ...usage, total_tokens: usage.prompt_tokens + usage.completion_tokens } });
    }
    if (!aborted) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  return {
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    requests,
    rawBodies,
    decisions,
    decisionBodies,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Answer a request to a decision model in the form it was asked in: OpenAI's
 * (a list of questions), Gemini's (questions by id, with `input`) or System
 * One's (questions by id, with `state`).
 */
async function answerDecision(raw: string, decide: DecisionBrain, seen: FakeDecisionRequest[]): Promise<{ status: number; body: unknown }> {
  let body: any;
  try { body = JSON.parse(raw); } catch { return { status: 400, body: { error: { message: 'bad json' } } }; }
  const form: FakeDecisionRequest['form'] = Array.isArray(body.questions) ? 'openai' : 'state' in body ? 'systemone' : 'gemini';
  const entries: Array<[string, any]> = form === 'openai' ? body.questions.map((question: any, index: number) => [String(index), question]) : Object.entries(body.questions ?? {});
  const optionsOf = (question: any): string[] => (question.type === 'predicate' || question.type === 'noul' ? ['yes', 'no']
    : form === 'openai' ? (question.choices ?? question.levels).map((entry: any) => String(entry.value ?? entry.label)) : Array.isArray(question.criteria) ? question.criteria : Object.keys(question.criteria));
  const request: FakeDecisionRequest = { form, model: String(body.model), text: String(body.input ?? body.state ?? ''), questions: entries.map(([, question]) => ({ text: String(question.instructions), options: optionsOf(question) })) };
  seen.push(request);
  const decided = await decide(request);
  if (!Array.isArray(decided)) {
    if (decided.delayMs) await wait(decided.delayMs);
    return { status: decided.status, body: { error: { message: `fake provider error ${decided.status}` } } };
  }
  const usage = { input: Math.ceil(raw.length / 4), output: 0 };
  const top = (probabilities: Record<string, number>) => Object.entries(probabilities).reduce((best, entry) => (entry[1] > best[1] ? entry : best));
  const answers = entries.map(([id, question], index) => {
    const probabilities = decided[index];
    const { type } = question;
    if (!probabilities) return [id, form === 'openai' ? { type: 'refusal', name: question.name ?? null } : undefined];
    const options = request.questions[index]!.options;
    const [choice, confidence] = top(probabilities);
    if (type === 'predicate') return [id, { type, name: question.name ?? null, probability: probabilities.yes ?? 0 }];
    if (type === 'noul') return [id, { type, noul: probabilities.yes ?? 0, confidence }];
    if (form === 'openai' && type === 'choice') return [id, { type, name: question.name ?? null, choice, confidence, probabilities: options.map((value) => ({ value, probability: probabilities[value] ?? 0 })) }];
    if (form === 'openai') return [id, { type, name: question.name ?? null, score: options.indexOf(choice), confidence, probabilities: options.map((label, value) => ({ label, value, probability: probabilities[label] ?? 0 })) }];
    if (type === 'choice') return [id, { type, choice, confidence, probabilities }];
    return [id, { type, score: options.indexOf(choice), confidence, legend: Object.fromEntries(options.map((label, level) => [String(level), label])), probabilities: Object.fromEntries(options.map((label, level) => [String(level), probabilities[label] ?? 0])) }];
  });
  if (form === 'openai') return { status: 200, body: { model: body.model, answers: answers.map(([, answer]) => answer), usage: { input_tokens: usage.input, output_tokens: 0, total_tokens: usage.input, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } };
  const keyed = Object.fromEntries(answers.filter(([, answer]) => answer !== undefined));
  if (form === 'gemini') return { status: 200, body: { answers: keyed, usage: { total_input_tokens: usage.input, total_output_tokens: 0, total_tokens: usage.input } } };
  return { status: 200, body: { model: body.model, answers: keyed, usage: { input_tokens: usage.input, output_tokens: 0 } } };
}

/** Turn a prompt-JSON conversation (directives as text, results as user messages) back into tool-call form. */
function fromPromptJson(request: FakeRequest): FakeRequest {
  let counter = 0;
  const pending: Array<{ id: string; name: string }> = [];
  const messages: FakeMessage[] = [];
  for (const message of request.messages) {
    if (message.role === 'assistant' && typeof message.content === 'string') {
      let parsed: unknown;
      try { parsed = JSON.parse(message.content); } catch { parsed = null; }
      const record = parsed as { tools?: Array<{ tool: string; input: unknown }>; tool?: string; input?: unknown } | null;
      const list = record?.tools ?? (record?.tool ? [{ tool: record.tool, input: record.input }] : []);
      if (list.length) {
        const calls = list.map((entry) => ({ id: `pj_${counter += 1}`, function: { name: entry.tool, arguments: JSON.stringify(entry.input ?? {}) } }));
        pending.push(...calls.map((call) => ({ id: call.id, name: call.function.name })));
        messages.push({ role: 'assistant', content: '', tool_calls: calls });
        continue;
      }
    }
    const returned = message.role === 'user' && typeof message.content === 'string' ? /^Tool (\S+) returned: ([\s\S]*)$/.exec(message.content) : null;
    if (returned) {
      const index = pending.findIndex((call) => call.name === returned[1]);
      const call = index >= 0 ? pending.splice(index, 1)[0]! : { id: `pj_${counter += 1}`, name: returned[1]! };
      messages.push({ role: 'tool', content: returned[2] ?? '', tool_call_id: call.id });
      continue;
    }
    messages.push(message);
  }
  return { ...request, messages };
}

// ---- helpers for scripting brains -------------------------------------------

export function agentName(request: FakeRequest): string {
  const system = request.messages[0]?.content ?? '';
  return /^You are ([^,]+),/.exec(system)?.[1]?.trim() ?? 'agent';
}

/** Everyone on the team, once a post to "all" has told this agent who they are. */
export function roster(request: FakeRequest): string[] {
  const names = new Set([agentName(request)]);
  for (const message of request.messages) {
    if (message.role !== 'tool') continue;
    try { for (const name of (JSON.parse(message.content ?? '') as { notified?: string[] }).notified ?? []) names.add(name); } catch { /* not a result this needs */ }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/** Index of the briefing that opened the current turn. */
export function turnStart(request: FakeRequest): number {
  for (let i = request.messages.length - 1; i > 0; i -= 1) {
    const message = request.messages[i]!;
    if (message.role === 'user' && typeof message.content === 'string' && /^Turn \d+\./.test(message.content)) return i;
  }
  return 0;
}

export function callsMade(request: FakeRequest, from = 0): string[] {
  return request.messages.slice(from).flatMap((message) => (message.tool_calls ?? []).map((call) => call.function.name));
}

export function lastToolResult(request: FakeRequest, name: string): Record<string, unknown> | null {
  const ids = new Map<string, string>();
  for (const message of request.messages) for (const call of message.tool_calls ?? []) ids.set(call.id, call.function.name);
  for (let i = request.messages.length - 1; i >= 0; i -= 1) {
    const message = request.messages[i]!;
    if (message.role === 'tool' && message.tool_call_id && ids.get(message.tool_call_id) === name) {
      try { return JSON.parse(message.content ?? '') as Record<string, unknown>; } catch { return null; }
    }
  }
  return null;
}

const DEMO_FILES: Array<[string, string]> = [
  ['index.html', '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>Answer comparison</title>\n  <link rel="stylesheet" href="styles.css">\n</head>\n<body>\n  <h1>Answer comparison</h1>\n  <textarea id="prompt" placeholder="Prompt"></textarea>\n  <div id="answers"></div>\n  <textarea id="notes" placeholder="Notes"></textarea>\n  <script src="app.js"></script>\n</body>\n</html>\n'],
  ['styles.css', 'body { font-family: system-ui, sans-serif; margin: 2rem; }\n#answers { display: grid; grid-template-columns: repeat(3, 1fr); gap: 1rem; }\ntextarea { width: 100%; min-height: 5rem; }\n'],
  ['app.js', "const sample = { prompt: 'Explain recursion.', answers: [{ model: 'Model A', text: 'A function that calls itself.' }, { model: 'Model B', text: 'See: recursion.' }], notes: 'A is clearer.' };\nconst answers = document.getElementById('answers');\ndocument.getElementById('prompt').value = sample.prompt;\ndocument.getElementById('notes').value = sample.notes;\nfor (const answer of sample.answers) {\n  const box = document.createElement('section');\n  box.innerHTML = '<input value=\"' + answer.model + '\"><textarea>' + answer.text + '</textarea>';\n  answers.appendChild(box);\n}\n"],
  ['README.md', '# Answer comparison\n\nOpen `index.html` in a browser. No build step.\n'],
];

/**
 * A scripted three-way division of labour: each agent claims files on the
 * board, writes them, the first agent (alphabetically) proposes a handoff
 * once every file exists, and the others approve. Deterministic.
 */
export const teamBrain: Brain = (request) => {
  const me = agentName(request);
  if (/^The run has ended\./.test(request.messages.at(-1)?.content ?? '')) {
    return { text: JSON.stringify({ stuck: null, unclear: null, missing: 'Who else was on the team, until the first post to everyone.', change: null, unsure: 'The page was never opened in a browser.', teammates: roster(request).filter((name) => name !== me).map((name) => ({ name, assessment: 'Wrote the files it claimed, without overlapping mine.' })) }) };
  }
  const team = roster(request);
  const index = Math.max(0, team.indexOf(me));
  const mine = DEMO_FILES.filter((_file, i) => i % team.length === index);
  const start = turnStart(request);
  const briefing = request.messages[start]?.content ?? '';
  const thisTurn = callsMade(request, start);
  const ever = callsMade(request);

  if (briefing.includes('HANDOFF REVIEW')) {
    if (thisTurn.length === 0) return { toolCalls: [{ name: 'list_files', arguments: {} }, { name: 'read_file', arguments: { path: 'index.html' } }] };
    return { toolCalls: [{ name: 'finish_turn', arguments: { action: 'approve_handoff', note: 'Files are present and match the handoff.' } }] };
  }
  if (ever.length === 0) {
    return {
      text: 'Looking at the folder first.',
      toolCalls: [
        { name: 'list_files', arguments: {} },
        { name: 'post_message', arguments: { body: `${me} here. I will take my share of the files, going by our names in alphabetical order.`, mentions: ['all'] } },
      ],
    };
  }
  if (!ever.includes('write_file') && mine.length > 0) {
    return {
      toolCalls: [
        ...mine.map(([path, content]) => ({ name: 'write_file', arguments: { path, content } })),
        { name: 'post_message', arguments: { body: `Wrote ${mine.map(([path]) => path).join(', ')}.`, files: mine.map(([path]) => path) } },
        { name: 'finish_turn', arguments: { action: index === 0 ? 'continue' : 'wait', note: 'My files are written.' } },
      ],
    };
  }
  const proposed = request.messages.some((message) => (message.tool_calls ?? []).some((call) => call.function.name === 'finish_turn' && call.function.arguments.includes('propose_handoff')));
  if (index === 0 && !proposed) {
    if (!thisTurn.includes('list_files')) return { toolCalls: [{ name: 'list_files', arguments: {} }] };
    const listing = lastToolResult(request, 'list_files');
    const present = new Set(((listing?.files as Array<{ path: string }> | undefined) ?? []).map((file) => file.path));
    if (DEMO_FILES.every(([path]) => present.has(path))) {
      return {
        toolCalls: [{
          name: 'finish_turn',
          arguments: {
            action: 'propose_handoff',
            handoff: 'Built a static answer-comparison page: index.html, styles.css, app.js and a README. Open index.html to use it. Checks performed: every file exists and was read back; nothing was run in a browser.',
            outstanding: ['Not opened in a real browser.'],
          },
        }],
      };
    }
  }
  return { toolCalls: [{ name: 'finish_turn', arguments: { action: 'wait', note: 'Waiting for teammates.' } }] };
};
