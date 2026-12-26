import { parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { storedFacts } from './facts.js';
import { InputError, type ConnectionRow, type Providers } from './providers.js';
import type { Ledger } from './usage.js';

/**
 * Decision models read a text and answer questions about it from fixed
 * options. They return a probability for each option and write nothing, which
 * makes them quick and cheap enough for hundreds of small questions.
 *
 * Providers take such requests in forms that differ a little, so the app has
 * one of its own and an adapter for each. The three here were written against
 * the providers' own client libraries as published in December 2026: OpenAI's
 * (POST /decisions), Google's for Gemini (POST /v1beta/decisions) and Ollama's
 * (POST /v1/systemone), which is the form TypeSafe's Jev is reported to take
 * as well.
 *
 * Every question asked is recorded with what was read, what came back, what it
 * cost and what followed, so that it can be judged before it is trusted.
 */

export type DecisionForm = 'openai' | 'gemini' | 'systemone';
export const DECISION_FORMS: readonly DecisionForm[] = ['openai', 'gemini', 'systemone'];
export const FORM_WORDS: Record<DecisionForm, string> = { openai: "OpenAI's Decisions API", gemini: "Google's Decisions API for Gemini", systemone: 'System One, as Ollama and Jev take it' };

/** How much one request can hold. Where a provider publishes nothing, a number that is surely within it. */
const LIMITS: Record<DecisionForm, { questions: number; options: number; tokens: number }> = {
  openai: { questions: 400, options: 255, tokens: 200_000 },
  gemini: { questions: 1000, options: 255, tokens: 200_000 },
  systemone: { questions: 64, options: 26, tokens: 30_000 },
};
/** Models that take less text than their listing says. */
const TOKENS_OF: Array<[RegExp, number]> = [[/^nimble(?=$|[-:])/i, 8192]];
/** Those Ollama offers whose names do not say that they only decide. */
const OLLAMA_DECIDERS = /^(?:nimble|tev1|laya|kev|clef|d1|d3|strands-decider|pplx-decider|autotrust-jev)(?=$|[-.:])/i;

/** The form a provider's own endpoint takes. Any other connection has to be told. */
export const FORM_OF_PROVIDER: Record<string, DecisionForm> = { openai: 'openai', google: 'gemini', ollama: 'systemone', typesafe: 'systemone' };
/** Services that take more than others with the same form. TypeSafe has no limit on questions; one with its text can have 32,000 tokens. */
const MORE_OPTIONS: Record<string, number> = { typesafe: 255 };

/** Whether a model looks like a decision model by its name. The user has the last word, on the connection. */
export function looksLikeDecision(model: string, provider = ''): boolean {
  // TypeSafe has nothing else.
  return provider === 'typesafe' || /(^|[-_/:.])(decision|decisions|decider|systemone|jev|clef)([-_/:.\d]|$)/i.test(model) || alsoWrites(model) || (provider === 'ollama' && OLLAMA_DECIDERS.test(model.replace(/^.*\//, '')));
}

/** The model OpenAI's Decisions API takes is an ordinary one as well: an agent of it can do either. */
export function alsoWrites(model: string): boolean {
  return /^gpt-6-luna(?:-\d{4}-\d{2}-\d{2})?$/i.test(model);
}

export interface DecisionRef { connectionId: string; model: string }

export interface Question {
  /** What is asked about the text. */
  text: string;
  /** 2 or more answers to choose from. */
  options: string[];
  /** The options are levels from lowest to highest, and the answer is a rating. */
  ordered?: boolean;
}

export interface Answer {
  /** The most likely option. Null when the model declined to answer. */
  choice: string | null;
  /** By option, adding up to 1. Empty when it declined. */
  probabilities: Record<string, number>;
  /** The probability of `choice`. */
  certainty: number;
}

export class DecisionError extends Error {}

const timeoutMs = () => Number(process.env.TOGETHERNESS_DECISION_TIMEOUT_MS ?? 30_000);
const tokensOf = (text: string) => Math.ceil(text.length / 4);
const isYesNo = (options: string[]) => options.length === 2 && options[0]!.toLowerCase() === 'yes' && options[1]!.toLowerCase() === 'no';

interface Wire { url: string; headers: Record<string, string>; body: unknown; read: (reply: any) => { answers: Answer[]; input: number | null; output: number | null; cached: number | null } }

const normal = (probabilities: Record<string, number>): Answer => {
  const entries = Object.entries(probabilities).filter(([, value]) => Number.isFinite(value));
  if (!entries.length) return { choice: null, probabilities: {}, certainty: 0 };
  const [choice, certainty] = entries.reduce((best, entry) => (entry[1] > best[1] ? entry : best));
  return { choice, probabilities: Object.fromEntries(entries), certainty };
};
const yesNo = (question: Question, pTrue: unknown): Answer => {
  const p = Math.min(1, Math.max(0, Number(pTrue)));
  return Number.isFinite(p) ? normal({ [question.options[0]!]: p, [question.options[1]!]: 1 - p }) : normal({});
};

/** OpenAI: questions in a list, answers in the same order. */
function openaiWire(base: string, key: string | null, model: string, text: string, questions: Question[]): Wire {
  return {
    url: `${base}/decisions`,
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    body: {
      model, input: text,
      questions: questions.map((question, index) => (isYesNo(question.options) ? { type: 'predicate', name: `q${index}`, instructions: question.text }
        : question.ordered && question.options.length <= 10 ? { type: 'score', name: `q${index}`, instructions: question.text, levels: question.options.map((label) => ({ label })) }
          : { type: 'choice', name: `q${index}`, instructions: question.text, choices: question.options.map((value) => ({ value })) })),
    },
    read: (reply) => ({
      answers: questions.map((question, index) => {
        const answer = (Array.isArray(reply?.answers) ? reply.answers : [])[index];
        if (answer?.type === 'predicate') return yesNo(question, answer.probability);
        if (answer?.type === 'choice') return normal(Object.fromEntries((answer.probabilities ?? []).map((entry: { value: unknown; probability: number }) => [String(entry.value), entry.probability])));
        if (answer?.type === 'score') return normal(Object.fromEntries((answer.probabilities ?? []).map((entry: { label: string; probability: number }) => [entry.label, entry.probability])));
        return normal({});
      }),
      input: reply?.usage?.input_tokens ?? null, output: reply?.usage?.output_tokens ?? null, cached: reply?.usage?.input_tokens_details?.cached_tokens ?? null,
    }),
  };
}

/** Questions by an id of the caller's own, as Gemini and System One take them. `noul` is a yes or no; a score goes by the index of its level, and Jev takes ten levels at most. */
function keyed(questions: Question[], trueFalse: (yes: string, no: string) => unknown, describe: (option: string) => string | null) {
  return Object.fromEntries(questions.map((question, index) => [`q${index}`, isYesNo(question.options) ? { type: 'noul', instructions: question.text, criteria: trueFalse(question.options[0]!, question.options[1]!) }
    : question.ordered && question.options.length <= 10 ? { type: 'score', instructions: question.text, criteria: question.options }
      : { type: 'choice', instructions: question.text, criteria: Object.fromEntries(question.options.map((option) => [option, describe(option)])) }]));
}

function readKeyed(questions: Question[], reply: any): Answer[] {
  return questions.map((question, index) => {
    const answer = reply?.answers?.[`q${index}`];
    if (answer?.type === 'noul') return yesNo(question, answer.noul);
    if (answer?.type === 'choice') return normal(answer.probabilities ?? {});
    if (answer?.type === 'score') return normal(Object.fromEntries(Object.entries((answer.probabilities ?? {}) as Record<string, number>).map(([level, probability]) => [question.options[Number(level)] ?? level, probability])));
    return normal({});
  });
}

function geminiWire(base: string, key: string | null, model: string, text: string, questions: Question[]): Wire {
  return {
    url: /\/v1(beta)?$/.test(base) ? `${base}/decisions` : `${base}/v1beta/decisions`,
    headers: key ? { 'x-goog-api-key': key } : {},
    body: { model, input: text, questions: keyed(questions, () => undefined, (option) => option) },
    read: (reply) => {
      const blocked = reply?.prompt_feedback?.block_reason ?? reply?.prompt_feedback?.blockReason;
      if (blocked && !reply?.answers) throw new DecisionError(`Google's input filter turned the request away (${String(blocked)}).`);
      return { answers: readKeyed(questions, reply), input: reply?.usage?.total_input_tokens ?? null, output: reply?.usage?.total_output_tokens ?? null, cached: reply?.usage?.total_cached_tokens ?? null };
    },
  };
}

function systemoneWire(base: string, key: string | null, model: string, text: string, questions: Question[]): Wire {
  return {
    url: /\/v1$/.test(base) ? `${base}/systemone` : `${base}/v1/systemone`,
    headers: key ? { Authorization: `Bearer ${key}` } : {},
    body: { model, state: text, questions: keyed(questions, () => undefined, () => null) },
    read: (reply) => ({ answers: readKeyed(questions, reply), input: reply?.usage?.input_tokens ?? null, output: reply?.usage?.output_tokens ?? null, cached: null }),
  };
}

const WIRES: Record<DecisionForm, typeof openaiWire> = { openai: openaiWire, gemini: geminiWire, systemone: systemoneWire };

export interface Asked { answers: Answer[]; cost: number; currency: string; requestId: string | null; model: string; connectionId: string }

/** Puts questions to decision models and pays for them through the same ledger as every other call. */
export class Decider {
  private closing = new AbortController();

  constructor(private db: Db, private providers: Providers, private ledger: Ledger, private fetcher: typeof fetch = fetch) {}

  /** The form of request a connection's decision models take, or null when nobody has said. */
  formOf(row: Pick<ConnectionRow, 'provider' | 'decision_form'>): DecisionForm | null {
    return DECISION_FORMS.find((form) => form === row.decision_form) ?? FORM_OF_PROVIDER[row.provider] ?? null;
  }

  /** Why this model cannot be asked now, or null when it can. */
  problem(ref: DecisionRef | null): string | null {
    if (!ref) return 'No decision model is chosen.';
    const row = this.providers.row(ref.connectionId);
    if (!row) return 'The connection of the decision model no longer exists.';
    const model = this.providers.models(row.id).find((candidate) => candidate.model === ref.model);
    if (!model || !model.enabled) return `${ref.model} is not enabled on ${row.name}.`;
    if (!model.decision) return `${ref.model} on ${row.name} is not marked as a decision model.`;
    if (!this.formOf(row)) return `${row.name} has not been told which form of request its decision models take. Choose one on the connection.`;
    if (!this.ledger.ratesFor(row.id, ref.model)) return `${ref.model} on ${row.name} needs a rate before it can be used.`;
    if (this.ledger.capState(row.id).noMore) return `${row.name} is at its spending cap.`;
    return null;
  }

  /** How many questions fit in one request to this model, and how many options in one question. */
  limits(ref: DecisionRef): { questions: number; options: number; tokens: number } {
    const row = this.providers.row(ref.connectionId);
    const form = row ? this.formOf(row) : null;
    const known = storedFacts(this.providers.models(ref.connectionId).find((candidate) => candidate.model === ref.model)?.facts).context;
    const limits = LIMITS[form ?? 'systemone'];
    const less = TOKENS_OF.find(([name]) => name.test(ref.model))?.[1];
    return { ...limits, options: MORE_OPTIONS[row?.provider ?? ''] ?? limits.options, tokens: Math.min(known ?? limits.tokens, less ?? Infinity) };
  }

  /**
   * Ask questions about one text. The text is sent once for as many questions
   * as fit in a request. Throws a DecisionError that says why when the model
   * cannot be asked, does not answer, or the text is too large: nothing is ever
   * cut to make it fit.
   */
  async ask(input: { ref: DecisionRef; runId: string | null; agent?: { id: string; name: string } | null; text: string; questions: Question[]; signal?: AbortSignal }): Promise<Asked> {
    const { ref, text, questions } = input;
    const problem = this.problem(ref);
    if (problem) throw new DecisionError(problem);
    const row = this.providers.row(ref.connectionId)!;
    const form = this.formOf(row)!;
    const limits = this.limits(ref);
    if (!questions.length) throw new DecisionError('There is nothing to ask.');
    for (const question of questions) {
      if (question.options.length < 2) throw new DecisionError('A question needs at least two options.');
      if (question.options.length > limits.options) throw new DecisionError(`A question can have ${limits.options} options at most on ${row.name}; this one has ${question.options.length}.`);
      if (new Set(question.options.map((option) => option.toLowerCase())).size !== question.options.length) throw new DecisionError('The options of a question must all be different.');
    }
    const batches: Question[][] = [];
    for (let at = 0; at < questions.length; at += limits.questions) batches.push(questions.slice(at, at + limits.questions));
    const largest = Math.max(...batches.map((batch) => tokensOf(text) + batch.reduce((sum, question) => sum + tokensOf(question.text) + question.options.reduce((chars, option) => chars + tokensOf(option) + 2, 4), 0)));
    if (largest > limits.tokens) throw new DecisionError(`That is too large for ${ref.model}: about ${largest.toLocaleString('en-US')} tokens, and it takes about ${limits.tokens.toLocaleString('en-US')}. Nothing was cut, and nothing was asked. Ask about less at a time.`);
    const base = (row.base_url ?? this.providers.view(row).effectiveBaseUrl ?? '').replace(/\/+$/, '');
    if (!base) throw new DecisionError(`${row.name} has no address to send requests to.`);
    const key = this.providers.apiKey(row.id);
    const answers: Answer[] = [];
    let cost = 0;
    let requestId: string | null = null;
    for (const batch of batches) {
      const wire = WIRES[form](base, key, ref.model, text, batch);
      const body = JSON.stringify(wire.body);
      const verdict = this.ledger.free.next(row.id, ref.model, 'as_set', tokensOf(body));
      if ('blocked' in verdict) throw new DecisionError(verdict.blocked);
      requestId = this.ledger.begin({ connectionId: row.id, ...(input.runId ? { runId: input.runId } : {}), ...(input.agent ? { agentId: input.agent.id, agentName: input.agent.name } : {}), model: ref.model, purpose: 'decision', inputTokens: tokensOf(body), free: verdict.pay ? null : verdict.allowance });
      const controller = new AbortController();
      const stop = () => controller.abort();
      const timer = setTimeout(stop, timeoutMs());
      input.signal?.addEventListener('abort', stop, { once: true });
      this.closing.signal.addEventListener('abort', stop, { once: true });
      let failure: string | null = null;
      let refused = false;
      try {
        const response = await this.fetcher(wire.url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...wire.headers }, body, signal: controller.signal });
        const reply = await response.json().catch(() => null) as any;
        if (!response.ok) {
          refused = response.status >= 400 && response.status < 500;
          const said = reply?.error?.message ?? reply?.error ?? reply?.message ?? reply?.detail?.message ?? reply?.detail;
          throw new DecisionError(`${row.name} answered ${response.status}${said ? `: ${String(typeof said === 'string' ? said : JSON.stringify(said)).slice(0, 500)}` : ''}.`);
        }
        const read = wire.read(reply);
        if (read.input !== null || read.output !== null) this.ledger.reconcile(requestId, { inputTokens: read.input ?? 0, outputTokens: read.output ?? 0, cachedInputTokens: read.cached ?? 0, estimated: false });
        answers.push(...read.answers);
      } catch (error) {
        failure = error instanceof DecisionError ? error.message : controller.signal.aborted ? `${ref.model} on ${row.name} did not answer in time.` : `${row.name} could not be reached: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', stop);
        this.closing.signal.removeEventListener('abort', stop);
        this.ledger.finish(requestId, failure ? 'error' : 'done', failure ?? undefined, refused);
      }
      cost += this.ledger.costOf(requestId).cost;
      if (failure) throw new DecisionError(failure);
    }
    return { answers, cost, currency: row.currency, requestId, model: ref.model, connectionId: row.id };
  }

  close(): void { this.closing.abort(); }
}

// ---- the record ----

export type Use = 'ask' | 'vote' | 'routing' | 'circles' | 'help' | 'opinion' | 'label' | 'lead';
export const USE_WORDS: Record<Use, string> = { ask: 'Asked by an agent', vote: 'A voting teammate', routing: 'Who a post matters to', circles: 'Going in circles', help: 'Who could help', opinion: 'A second opinion on the handoff', label: 'Labels', lead: 'Leading an agent' };

export interface Recorded {
  runId: string; use: Use; agent?: { id: string; name: string } | null; subject?: string; question: string; options: string[];
  answer: Answer | null; threshold: number; ref: DecisionRef; versions?: Record<string, unknown>; cost?: number; currency?: string; requestId?: string | null;
  recordOnly?: boolean; followed?: string; error?: string | null;
}

/** Write one decision down. Below its threshold the answer counts as unclear, and is kept as no answer. Returns its id and the answer that counts. */
export function recordDecision(db: Db, hub: EventHub, row: Recorded): { id: number; choice: string | null } {
  const sure = row.answer && row.answer.choice !== null && row.answer.certainty >= row.threshold ? row.answer.choice : null;
  const id = db.run(
    'INSERT INTO decisions (run_id, ts, use, agent_id, agent_name, subject, question, options, probabilities, answer, certainty, threshold, connection_id, model, versions, cost, currency, request_id, record_only, followed, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    row.runId, Date.now(), row.use, row.agent?.id ?? null, row.agent?.name ?? null, row.subject ?? '', row.question, JSON.stringify(row.options), row.answer ? JSON.stringify(row.answer.probabilities) : null, sure, row.answer?.certainty ?? null, row.threshold,
    row.ref.connectionId, row.ref.model, JSON.stringify(row.versions ?? {}), row.cost ?? 0, row.currency ?? 'USD', row.requestId ?? null, row.recordOnly ? 1 : 0, row.followed ?? '', row.error ?? null,
  ).lastInsertRowid;
  hub.emit(`run:${row.runId}`);
  return { id, choice: sure };
}

export function noteFollowed(db: Db, id: number, followed: string): void {
  db.run('UPDATE decisions SET followed = ? WHERE id = ?', followed, id);
}

interface DecisionRow {
  id: number; run_id: string; ts: number; use: Use; agent_name: string | null; subject: string; question: string; options: string; probabilities: string | null; answer: string | null; certainty: number | null; threshold: number;
  model: string; versions: string; cost: number; currency: string; record_only: number; followed: string; error: string | null; mark: string | null; mark_note: string | null;
}

const view = (row: DecisionRow) => ({
  id: row.id, at: row.ts, use: row.use, agent: row.agent_name, subject: row.subject, question: row.question, options: parseJson<string[]>(row.options, []), probabilities: parseJson<Record<string, number> | null>(row.probabilities, null),
  answer: row.answer, certainty: row.certainty, threshold: row.threshold, model: row.model, versions: parseJson<Record<string, unknown>>(row.versions, {}), cost: row.cost, currency: row.currency, recordOnly: row.record_only === 1,
  followed: row.followed, error: row.error, mark: row.mark === 'right' || row.mark === 'wrong' ? row.mark : null, markNote: row.mark_note,
});

/** Everything a run put to a decision model, newest first. Labels are many, so they are left out unless asked for. */
export function decisionsOf(db: Db, runId: string, labels = false) {
  return db.all<DecisionRow>(`SELECT * FROM decisions WHERE run_id = ? ${labels ? '' : "AND use != 'label'"} ORDER BY id DESC`, runId).map(view);
}

/** How much of a run went to decision models. */
export function decisionTotals(db: Db, runId: string): { asked: number; cost: number; marked: { right: number; wrong: number } } {
  const row = db.get<{ asked: number; cost: number | null; right: number | null; wrong: number | null }>("SELECT COUNT(*) AS asked, SUM(cost) AS cost, SUM(mark = 'right') AS right, SUM(mark = 'wrong') AS wrong FROM decisions WHERE run_id = ?", runId)!;
  return { asked: row.asked, cost: row.cost ?? 0, marked: { right: row.right ?? 0, wrong: row.wrong ?? 0 } };
}

/** The user says whether a decision was right or wrong, or takes that back. */
export function markDecision(db: Db, hub: EventHub, id: number, input: { mark?: unknown; note?: unknown }): void {
  const mark = input.mark === 'right' || input.mark === 'wrong' ? input.mark : null;
  const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : null;
  const row = db.get<{ run_id: string }>('SELECT run_id FROM decisions WHERE id = ?', id);
  if (!row) throw new InputError('That decision is no longer there.');
  db.run('UPDATE decisions SET mark = ?, mark_note = ? WHERE id = ?', mark, note || null, id);
  hub.emit(`run:${row.run_id}`);
  hub.emit('labels');
}

// ---- what a run uses them for ----

/** `record`: note what would have happened, and do nothing. */
export type UseMode = 'off' | 'record' | 'act';
const MODES: readonly UseMode[] = ['off', 'record', 'act'];
export const THRESHOLD_USES = ['ask', 'vote', 'routing', 'circles', 'help', 'opinion', 'lead'] as const;
export type ThresholdUse = (typeof THRESHOLD_USES)[number];
export const DEFAULT_CERTAINTY = 0.7;
export const DEFAULT_DECISION_CALLS = 200;

export interface DecisionSetup {
  /** The model the app itself asks, and agents through ask_decision. Voting teammates and led agents bring their own. */
  model: DecisionRef | null;
  /** Most requests to decision models in the run. They have a limit of their own, so that hundreds of small ones do not use up the agents' calls. */
  maxCalls: number;
  /** Agents get ask_decision. */
  ask: boolean;
  /** A post that mentions nobody goes straight to those it concerns. */
  routing: UseMode;
  /** Notice an agent that repeats itself. */
  circles: UseMode;
  circlesTell: 'agent' | 'team' | 'jeffrey';
  /** Suggest who fits work that needs taking over. */
  help: UseMode;
  /** Score how well a handoff meets each part of the directive. */
  opinion: UseMode;
  opinionFor: 'reviewers' | 'jeffrey';
  /** What the answers of a voting teammate count for. */
  voter: 'posts' | 'votes' | 'both';
  /** How sure an answer has to be to count, by use. Below it the answer is unclear and nothing is done. */
  certainty: Record<ThresholdUse, number>;
}

export const NO_DECISIONS: DecisionSetup = {
  model: null, maxCalls: DEFAULT_DECISION_CALLS, ask: false, routing: 'off', circles: 'off', circlesTell: 'jeffrey', help: 'off', opinion: 'off', opinionFor: 'jeffrey', voter: 'posts',
  certainty: Object.fromEntries(THRESHOLD_USES.map((use) => [use, DEFAULT_CERTAINTY])) as Record<ThresholdUse, number>,
};

export function readDecisions(input: unknown): DecisionSetup {
  const from = (typeof input === 'object' && input !== null ? input : {}) as Record<string, any>;
  const mode = (key: string): UseMode => {
    if (from[key] === undefined || from[key] === null || from[key] === '') return 'off';
    const found = MODES.find((one) => one === from[key]);
    // Said aloud: a use that was meant to be on and is silently off would be found out late.
    if (!found) throw new InputError(`What a decision model is used for is one of: ${MODES.join(', ')}.`);
    return found;
  };
  const model = from.model && typeof from.model === 'object' && from.model.model ? { connectionId: String(from.model.connectionId ?? ''), model: String(from.model.model) } : null;
  const maxCalls = from.maxCalls === undefined || from.maxCalls === null || from.maxCalls === '' ? DEFAULT_DECISION_CALLS : Number(from.maxCalls);
  if (!Number.isInteger(maxCalls) || maxCalls < 0 || maxCalls > 1_000_000) throw new InputError('The most requests to decision models is a whole number of 0 or more.');
  const certainty = { ...NO_DECISIONS.certainty };
  for (const use of THRESHOLD_USES) {
    const given = from.certainty?.[use];
    if (given === undefined || given === null || given === '') continue;
    const value = Number(given);
    if (!Number.isFinite(value) || value < 0 || value > 1) throw new InputError('How sure an answer has to be goes from 0 to 1.');
    certainty[use] = value;
  }
  return {
    model, maxCalls, ask: from.ask === true, routing: mode('routing'), circles: mode('circles'), circlesTell: from.circlesTell === 'agent' || from.circlesTell === 'team' ? from.circlesTell : 'jeffrey',
    help: mode('help'), opinion: mode('opinion'), opinionFor: from.opinionFor === 'reviewers' ? 'reviewers' : 'jeffrey', voter: from.voter === 'votes' || from.voter === 'both' ? from.voter : 'posts', certainty,
  };
}

export const storedDecisions = (text: unknown): DecisionSetup => { try { return readDecisions(parseJson<unknown>(text, null)); } catch { return NO_DECISIONS; } };
/** Whether the app itself asks a decision model on this run, for agents or by itself. */
export const usesDecisions = (setup: DecisionSetup): boolean => setup.model !== null && (setup.ask || [setup.routing, setup.circles, setup.help, setup.opinion].some((mode) => mode !== 'off'));

// ---- labels on finished runs ----

export interface Label { name: string; question: string }

/** What every run can be labelled with. The user adds what else to ask about. */
export const LABELS: Label[] = [
  { name: 'Disagreement', question: 'Does this post disagree with a teammate, or push back on what one said or did?' },
  { name: 'Delegation', question: 'Does this post ask or tell a teammate to do something?' },
  { name: 'Claimed work', question: 'Does the author of this post say that it will do, is doing or has taken on a piece of the work?' },
  { name: 'Praise', question: 'Does this post praise or thank a teammate?' },
];

const MAX_LABELS = 20;

export function readLabels(input: unknown): Label[] {
  const given = Array.isArray(input) ? input as Array<Record<string, unknown> | null> : [];
  const labels: Label[] = [];
  for (const entry of given) {
    const name = String(entry?.name ?? '').replace(/\s+/g, ' ').trim();
    const question = String(entry?.question ?? '').replace(/\s+/g, ' ').trim();
    if (!name && !question) continue;
    if (!name || !question) throw new InputError('A label needs a name and a question that can be answered with yes or no.');
    if (name.length > 40 || question.length > 300) throw new InputError('A label has a name of up to 40 characters and a question of up to 300.');
    if ([...LABELS, ...labels].some((other) => other.name.toLowerCase() === name.toLowerCase())) throw new InputError(`There is a label called ${name} already.`);
    labels.push({ name, question });
  }
  if (labels.length > MAX_LABELS) throw new InputError(`You can add ${MAX_LABELS} labels of your own at most.`);
  return labels;
}

/** Labels of one run: for each, how many of what was labelled got it, and from whom. */
export function labelsOf(db: Db, runId: string) {
  const rows = db.all<{ question: string; agent_name: string | null; answer: string | null; subject: string; certainty: number | null; id: number; mark: string | null }>("SELECT id, question, agent_name, answer, subject, certainty, mark FROM decisions WHERE run_id = ? AND use = 'label' ORDER BY id", runId);
  const labels = new Map<string, { name: string; asked: number; yes: number; unclear: number; by: Record<string, number>; items: Array<{ id: number; subject: string; agent: string | null; certainty: number | null; mark: string | null }> }>();
  for (const row of rows) {
    const name = row.question.split(': ')[0]!;
    const label = labels.get(name) ?? { name, asked: 0, yes: 0, unclear: 0, by: {}, items: [] };
    label.asked += 1;
    if (row.answer === null) label.unclear += 1;
    if (row.answer === 'yes') {
      label.yes += 1;
      if (row.agent_name) label.by[row.agent_name] = (label.by[row.agent_name] ?? 0) + 1;
      label.items.push({ id: row.id, subject: row.subject, agent: row.agent_name, certainty: row.certainty, mark: row.mark });
    }
    labels.set(name, label);
  }
  return [...labels.values()];
}

/** Every run that has labels, for comparing them. */
export function labelTable(db: Db) {
  const runs = db.all<{ id: string; number: number; title: string | null; started_at: number; outcome: string | null }>("SELECT id, number, title, started_at, outcome FROM runs WHERE deleted_at IS NULL AND id IN (SELECT DISTINCT run_id FROM decisions WHERE use = 'label') ORDER BY started_at DESC");
  return runs.map((run) => {
    const posts = db.get<{ n: number }>("SELECT COUNT(DISTINCT subject) AS n FROM decisions WHERE run_id = ? AND use = 'label'", run.id)!.n;
    return { id: run.id, number: run.number, title: run.title, startedAt: run.started_at, outcome: run.outcome, labelled: posts, labels: labelsOf(db, run.id).map(({ name, yes, asked }) => ({ name, yes, asked })) };
  });
}
