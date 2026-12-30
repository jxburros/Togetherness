import type { AIError, ChatMessage, ToolSchema, Usage } from '@jxburros/ai-nugget';
import { parseJson, type Db } from '../db.js';
import type { EventHub } from '../events.js';
import { meteredFetch } from '../meter.js';
import type { ModelSettings } from '../model-settings.js';
import type { Spending } from '../free.js';
import { InputError, type Providers } from '../providers.js';
import { cappedCost, estimateRequestTokens, type Ledger, type RequestRow } from '../usage.js';
import { RETRY_BASE_MS, type ProviderGate } from './gate.js';

/**
 * Report cards: once a run is over, each agent is asked, on its own and with
 * its whole conversation still in front of it, where it got stuck and what it
 * made of its teammates' work. The answers are for the user. They never reach
 * the board, a teammate, or the team if it is brought back.
 */

/** An agent as the run left it. */
export interface Conversation {
  agentId: string;
  name: string;
  connectionId: string;
  model: string;
  toolMode: 'native' | 'promptJson';
  /** As the last request sent it, system message first. Empty if the agent never got a turn. */
  messages: ChatMessage[];
  tools: ToolSchema[];
  askReasoning: boolean;
  settings: ModelSettings;
  teammates: string[];
  /** Why asking is pointless, if it is. */
  unable: string | null;
}

export interface Answers {
  stuck: string | null;
  unclear: string | null;
  missing: string | null;
  change: string | null;
  unsure: string | null;
  teammates: Array<{ name: string; assessment: string }>;
}

/** What the app itself recorded about the agent, to hold the answers against. */
export interface Facts {
  turns: number;
  calls: number;
  refused: Array<{ tool: string; count: number }>;
  cutOff: number;
  returnedHandoffs: number;
  cost: number;
  currency: string;
}

/** `unread`: it answered, but not with a card. `unable`: it could not be asked, or its provider failed. */
type CardStatus = 'asking' | 'answered' | 'unread' | 'unable';

interface CardRow {
  id: number;
  agent_id: string;
  agent_name: string;
  asked_at: number;
  status: CardStatus;
  detail: string | null;
  answers: string | null;
  facts: string;
}

/** What is asked: its key in the reply, its title for the user, and the question. */
export const QUESTIONS: Array<[Exclude<keyof Answers, 'teammates'>, string, string]> = [
  ['stuck', 'Lost time or redid work', 'Where did you lose the most time, or have to do something again?'],
  ['unclear', 'Unclear or unexpected', 'Which instruction, tool or message was unclear, or did not do what you expected?'],
  ['missing', 'Missing or late information', 'What did you need to know and did not, or learned too late?'],
  ['change', 'One change that would have helped', 'What one change to the setup, the tools or the way the team worked would have helped you most?'],
  ['unsure', 'Least sure about', 'What in the final work are you least sure about?'],
];

const ATTEMPTS = 2;
const MAX_ANSWER_CHARS = 4000;
/** Conversations are held in memory, pictures included, for this many finished runs. */
const RUNS_HELD = 5;
const timeoutMs = () => Number(process.env.TOGETHERNESS_CARD_TIMEOUT_MS ?? 10 * 60_000);

export function cardRequest(teammates: string[], ending: string): string {
  const shape = [
    ...QUESTIONS.map(([key]) => `  "${key}": "..." or null`),
    ...(teammates.length ? ['  "teammates": [{"name": "...", "assessment": "..."}] or []'] : []),
  ].join(',\n');
  return [
    `The run has ended. ${ending} Nothing you do now changes the files, the board or the outcome.`,
    '',
    'Jeffrey would like to know how it went for you, to improve how runs are set up. Only Jeffrey sees your answers; your teammates do not, and they are answering on their own. Nobody is graded.',
    '',
    ...QUESTIONS.map(([key, , question]) => `- ${key}: ${question}`),
    ...(teammates.length ? [`- teammates: Your assessment of your teammates (${teammates.join(', ')}) or their work, if you have one: what helped, what caused problems, what you would check. Judge only what you saw on the board, in the files and in reviews. Leave out anyone you have nothing to say about.`] : []),
    '',
    'Answer from what happened in this conversation, in a few sentences each. Name the post, file, tool or message you mean. If there is nothing to report, use null: that is a useful answer, so do not look for something to say.',
    '',
    'This once, your reply itself is read. Do not call a tool. Reply with only this JSON object:',
    `{\n${shape}\n}`,
  ].join('\n');
}

/** Reads a reply as a card, or returns null if it is not one. */
export function readCard(text: string, self: string, teammates: string[]): Answers | null {
  const parsed = parseJson<unknown>(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1), null);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (!QUESTIONS.some(([key]) => key in record)) return null;
  const answer = (value: unknown): string | null => {
    const said = (Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('\n') : typeof value === 'string' ? value : value ? JSON.stringify(value) : '').trim();
    return !said || /^(null|none|n\/?a|nothing( to report)?)\.?$/i.test(said) ? null : said.slice(0, MAX_ANSWER_CHARS);
  };
  // Some models write {"Bo": "..."} instead of a list.
  const listed = Array.isArray(record.teammates) ? record.teammates
    : record.teammates && typeof record.teammates === 'object' ? Object.entries(record.teammates).map(([name, assessment]) => ({ name, assessment })) : [];
  const assessments: Answers['teammates'] = [];
  for (const entry of listed as Array<{ name?: unknown; assessment?: unknown } | null>) {
    const given = String(entry?.name ?? '').trim();
    const assessment = answer(entry?.assessment);
    if (!given || !assessment || given.toLowerCase() === self.toLowerCase()) continue;
    assessments.push({ name: teammates.find((name) => name.toLowerCase() === given.toLowerCase()) ?? given.slice(0, 80), assessment });
  }
  return { stuck: answer(record.stuck), unclear: answer(record.unclear), missing: answer(record.missing), change: answer(record.change), unsure: answer(record.unsure), teammates: assessments };
}

export class ReportCards {
  private held = new Map<string, Conversation[]>();
  private asking = new Map<string, Promise<void>>();
  private closing = new AbortController();

  constructor(private db: Db, private hub: EventHub, private providers: Providers, private ledger: Ledger, private gate: ProviderGate) {
    this.db.run("UPDATE report_cards SET status = 'unable', detail = 'The app closed before the answer came.' WHERE status = 'asking'");
  }

  /** Keep a finished run's conversations so its agents can still be asked. */
  hold(runId: string, conversations: Conversation[]): void {
    if (this.closing.signal.aborted) return;
    const before = this.held.get(runId) ?? [];
    this.held.delete(runId);
    // An agent that sat out a later round still remembers the earlier one.
    this.held.set(runId, conversations.map((now) => (now.messages.length ? now : before.find((earlier) => earlier.agentId === now.agentId && earlier.messages.length) ?? now)));
    while (this.held.size > RUNS_HELD) this.held.delete(this.held.keys().next().value!);
    this.hub.emit(`run:${runId}`);
    this.hub.emit('history');
  }

  /** The run was deleted. */
  forget(runId: string): void {
    if (this.asking.has(runId)) throw new InputError('Its agents are still being asked for report cards. Try again when they are done.');
    this.held.delete(runId);
  }

  canAsk(runId: string): boolean {
    return this.held.has(runId) && !this.asking.has(runId);
  }

  busy(): boolean {
    return this.asking.size > 0;
  }

  count(runId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM report_cards WHERE run_id = ?', runId)!.n;
  }

  /** Ask everyone at once. Returns straight away; the cards fill in as answers arrive. */
  ask(runId: string, ending: string): void {
    if (this.asking.has(runId)) throw new InputError('The agents are already being asked.');
    const conversations = this.held.get(runId);
    if (!conversations) throw new InputError('The app no longer has this team\'s conversations, so it cannot ask for report cards.');
    const askedAt = Date.now();
    const cards = conversations.map((conversation) => ({
      conversation,
      id: this.db.run("INSERT INTO report_cards (run_id, agent_id, agent_name, asked_at, status, facts) VALUES (?, ?, ?, ?, 'asking', ?)",
        runId, conversation.agentId, conversation.name, askedAt, JSON.stringify(this.facts(runId, conversation))).lastInsertRowid,
    }));
    // Stands for this round at the gate, as a run does.
    const round = {};
    const waiting = new Set<() => void>();
    this.gate.join(round, new Set(conversations.map((entry) => entry.connectionId)), () => { for (const wake of [...waiting]) wake(); });
    const work = Promise.all(cards.map(async ({ conversation, id }) => {
      let result: { status: CardStatus; detail: string | null; answers: Answers | null };
      try {
        result = await this.askOne(runId, conversation, ending, round, waiting);
      } catch (error) {
        console.error(`[cards] failed for ${conversation.name}`, error);
        result = { status: 'unable', detail: 'An internal error stopped this card.', answers: null };
      }
      this.db.run('UPDATE report_cards SET status = ?, detail = ?, answers = ? WHERE id = ?', result.status, result.detail, result.answers && JSON.stringify(result.answers), id);
      this.hub.emit(`run:${runId}`);
      this.hub.emit('history');
    })).then(() => undefined).finally(() => {
      this.gate.leave(round);
      this.asking.delete(runId);
      this.hub.emit(`run:${runId}`);
      this.hub.emit('history');
    });
    this.asking.set(runId, work);
    this.hub.emit(`run:${runId}`);
    this.hub.emit('history');
  }

  private async askOne(runId: string, who: Conversation, ending: string, round: object, waiting: Set<() => void>): Promise<{ status: CardStatus; detail: string | null; answers: Answers | null }> {
    const unable = (detail: string) => ({ status: 'unable' as const, detail, answers: null });
    if (who.unable) return unable(who.unable);
    if (!who.messages.length) return unable('It never got a turn, so it has nothing to report on.');
    const request = cardRequest(who.teammates, ending);
    let ask = request;
    let last = unable('It did not answer.') as { status: CardStatus; detail: string | null; answers: Answers | null };
    for (let attempt = 1; attempt <= ATTEMPTS; attempt += 1) {
      const blocked = await this.place(runId, who, round, waiting);
      if (blocked) return unable(blocked);
      const reply = await this.send(runId, who, ask, attempt);
      if (this.closing.signal.aborted) return unable('The app closed before the answer came.');
      if ('failed' in reply) {
        last = unable(reply.failed);
        if (!reply.again) return last;
        await this.pause(reply.waitMs);
        continue;
      }
      const answers = readCard(reply.text, who.name, who.teammates);
      if (answers) return { status: 'answered', detail: null, answers };
      last = { status: 'unread', detail: reply.text.trim().slice(0, MAX_ANSWER_CHARS) || null, answers: null };
      ask = `${request}\n\nYou were asked this once already and your reply was not that JSON object. Reply with the JSON object and nothing else, and call no tool.`;
    }
    return last;
  }

  /** Cards are part of what a run costs. */
  private atCostLimit(runId: string): boolean {
    const row = this.db.get<{ options: string | null }>('SELECT options FROM runs WHERE id = ?', runId);
    const { costSoft = 0, costHard = 0 } = parseJson<{ costSoft?: number; costHard?: number }>(row?.options ?? null, {});
    return this.ledger.spentOn(runId).some(({ cost }) => (costSoft > 0 && cost >= costSoft) || (costHard > 0 && cost >= costHard));
  }

  private spending(runId: string): Spending {
    return this.db.get<{ spending: Spending | null }>('SELECT spending FROM runs WHERE id = ?', runId)?.spending ?? 'as_set';
  }

  /** Wait for a place on the connection. Returns why there will not be one, or null once it is taken. */
  private async place(runId: string, who: Conversation, round: object, waiting: Set<() => void>): Promise<string | null> {
    for (;;) {
      if (this.closing.signal.aborted) return 'The app closed before the answer came.';
      const row = this.providers.row(who.connectionId);
      if (!row) return 'Its provider connection no longer exists.';
      if (!this.ledger.ratesFor(who.connectionId, who.model, who.settings.fast)) return `${who.model} has no rate on ${row.name}.`;
      if (this.ledger.capState(who.connectionId).noMore) return `${row.name} is at its spending cap.`;
      const verdict = this.ledger.free.next(who.connectionId, who.model, this.spending(runId), estimateRequestTokens(who.messages, who.toolMode === 'native' ? who.tools : null));
      if ('blocked' in verdict) return verdict.blocked;
      if (this.atCostLimit(runId)) return 'The run is at its cost limit.';
      const down = this.gate.down(who.connectionId, who);
      if (down) return down;
      if (this.gate.take(round, who.connectionId, row.max_concurrent)) return null;
      await new Promise<void>((resolve) => {
        const wake = () => {
          waiting.delete(wake);
          this.closing.signal.removeEventListener('abort', wake);
          resolve();
        };
        waiting.add(wake);
        this.closing.signal.addEventListener('abort', wake);
      });
    }
  }

  /**
   * One request. It repeats the agent's last one with the questions added at
   * the end, tools included, so the provider can serve the rest from its cache.
   */
  private async send(runId: string, who: Conversation, ask: string, attempt: number): Promise<{ text: string } | { failed: string; again: boolean; waitMs: number }> {
    const row = this.providers.row(who.connectionId)!;
    const native = who.toolMode === 'native';
    const messages: ChatMessage[] = [...who.messages, { role: 'user', content: ask }];
    const model = this.providers.models(who.connectionId).find((candidate) => candidate.model === who.model);
    const sentAt = Date.now();
    const controller = new AbortController();
    let why: string | null = null;
    const abort = (reason: string) => { why ??= reason; controller.abort(); };
    const onClose = () => abort('The app closed before the answer came.');
    const timer = setTimeout(() => abort('It took too long to answer.'), timeoutMs());
    this.closing.signal.addEventListener('abort', onClose, { once: true });
    const verdict = this.ledger.free.next(who.connectionId, who.model, this.spending(runId));
    const requestId = this.ledger.begin({
      fast: who.settings.fast,
      free: 'pay' in verdict && !verdict.pay ? verdict.allowance : null,
      connectionId: who.connectionId, runId, agentId: who.agentId, agentName: who.name, model: who.model, attempt, purpose: 'card',
      inputTokens: estimateRequestTokens(messages, native ? who.tools : null),
      forecast: this.providers.responsesApi(row) ? { maxOutput: model?.max_output_tokens ?? null } : undefined,
    });
    const checkCap = () => { if (this.ledger.capState(who.connectionId).stop) abort(`${row.name} reached its hard cap.`); };
    const unsubscribe = this.ledger.onUpdate((connectionId) => { if (connectionId === who.connectionId) checkCap(); });
    checkCap();
    const options = this.providers.callOptions(row, who.model, who.settings, who.askReasoning);
    let text = '';
    let failure: AIError | null = null;
    let explanation: string | null = null;
    let tapped = false;
    let cutOff: Usage | null = null;
    try {
      const stream = this.providers.handler.stream(this.providers.connection(row, meteredFetch({
        onArguments: (fragment) => { tapped = true; this.ledger.addOutput(requestId, fragment); },
        onAccepted: () => this.ledger.accepted(requestId),
        onIncomplete: (usage) => { cutOff = usage; },
        onQuotaExhausted: () => undefined,
        onErrorMessage: (full) => { explanation = full; },
      })), {
        model: who.model,
        messages: this.providers.sendable(row, messages),
        tools: native ? who.tools : undefined,
        maxTokens: model?.max_output_tokens ?? undefined,
        ...options,
        providerOptions: { ...(native ? this.providers.toolOptions(row, who.tools) : undefined), ...options.providerOptions },
        promptCache: { key: `${runId}:${who.agentId}` },
        signal: controller.signal,
      });
      for await (const event of stream) {
        if (event.type === 'delta') {
          text += event.text;
          this.ledger.addOutput(requestId, event.text);
        } else if (event.type === 'reasoning') {
          this.ledger.addOutput(requestId, event.text);
        } else if (event.type === 'tool_call') {
          if (!tapped) this.ledger.addOutput(requestId, event.call.name + (event.call.raw ?? JSON.stringify(event.call.arguments ?? {})));
        } else if (event.type === 'error') {
          failure = event.error;
        } else if (event.type === 'done') {
          // Complete, so a stop cap crossed by its own final usage does not take it back.
          unsubscribe();
          text = event.result.text;
          this.ledger.reconcile(requestId, event.result.usage, event.result.requestId);
        }
      }
    } catch (error) {
      failure = error && typeof error === 'object' ? error as AIError : { kind: 'network', message: String(error), retryable: false } as AIError;
    } finally {
      clearTimeout(timer);
      unsubscribe();
      this.closing.signal.removeEventListener('abort', onClose);
      if (cutOff) this.ledger.reconcile(requestId, cutOff);
    }
    const message = failure ? String(explanation ?? failure.message ?? failure.kind) : '';
    const throttled = failure?.kind === 'rate_limit' || failure?.status === 529;
    const refused = throttled || (failure?.status !== undefined && failure.status >= 400 && failure.status < 500);
    this.ledger.finish(requestId, failure ? (why ? 'canceled' : 'error') : 'done', failure ? (why ?? message).slice(0, 1000) : undefined, refused);
    // The gate hears about a rate limit before the place is free, so nobody runs into it again.
    if (!failure) this.gate.succeeded(who.connectionId, sentAt);
    const holding = throttled && this.gate.hold(who.connectionId, sentAt, failure?.retryAfterMs) !== null;
    this.gate.release(who.connectionId);
    if (!failure) return { text };
    if (why) return { failed: why, again: false, waitMs: 0 };
    return { failed: `${row.name} failed: ${message.slice(0, 1000)}`, again: holding || (!throttled && failure.retryable), waitMs: throttled ? 0 : Math.min(30_000, failure.retryAfterMs ?? RETRY_BASE_MS) };
  }

  private pause(ms: number): Promise<void> {
    if (!ms || this.closing.signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.closing.signal.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.closing.signal.addEventListener('abort', done);
    });
  }

  private facts(runId: string, who: Conversation): Facts {
    const agent = this.db.get<{ turns: number; calls: number }>('SELECT turns, calls FROM run_agents WHERE run_id = ? AND agent_id = ?', runId, who.agentId);
    const refused = new Map<string, number>();
    let cutOff = 0;
    for (const row of this.db.all<{ kind: string; content: string }>("SELECT kind, content FROM transcript WHERE run_id = ? AND agent_id = ? AND kind IN ('reply', 'results')", runId, who.agentId)) {
      if (row.kind === 'reply') {
        if (parseJson<{ truncated?: boolean }>(row.content, {}).truncated) cutOff += 1;
        continue;
      }
      for (const { name, result } of parseJson<Array<{ name: string; result: string }>>(row.content, [])) {
        const entry = parseJson<{ ok?: boolean; tool?: string }>(result, {});
        const actual = name === 'use_tool' && entry.tool ? entry.tool : name;
        if (entry.ok === false) refused.set(actual, (refused.get(actual) ?? 0) + 1);
      }
    }
    const returned = this.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM handoffs WHERE run_id = ? AND proposer_id = ? AND status = 'objected'", runId, who.agentId)!.n;
    const requests = this.db.all<RequestRow>('SELECT * FROM requests WHERE run_id = ? AND agent_id = ? AND purpose IS NULL', runId, who.agentId);
    return {
      turns: agent?.turns ?? 0,
      calls: agent?.calls ?? 0,
      refused: [...refused].map(([tool, count]) => ({ tool, count })).sort((a, b) => b.count - a.count),
      cutOff,
      returnedHandoffs: returned,
      cost: requests.reduce((sum, row) => sum + cappedCost(row), 0),
      currency: this.providers.row(who.connectionId)?.currency ?? 'USD',
    };
  }

  /** Every card of a run, the latest round first. */
  list(runId: string) {
    return this.db.all<CardRow>('SELECT * FROM report_cards WHERE run_id = ? ORDER BY asked_at DESC, id', runId).map((row) => {
      const answers = parseJson<Answers | null>(row.answers, null);
      const facts = parseJson<Facts>(row.facts, { turns: 0, calls: 0, refused: [], cutOff: 0, returnedHandoffs: 0, cost: 0, currency: 'USD' });
      return {
        id: row.id,
        agentId: row.agent_id,
        agent: row.agent_name,
        askedAt: row.asked_at,
        status: row.status,
        detail: row.detail,
        answers: answers && QUESTIONS.map(([key, title]) => ({ key, title, text: answers[key] })),
        teammates: answers?.teammates ?? [],
        facts,
        record: describeFacts(facts),
      };
    });
  }

  async close(): Promise<void> {
    this.closing.abort();
    await Promise.all(this.asking.values());
  }
}

/** The app's own record in one line. */
function describeFacts(facts: Facts): string {
  const refusals = facts.refused.reduce((sum, entry) => sum + entry.count, 0);
  const times = (count: number, what: string) => `${count} ${what}${count === 1 ? '' : 's'}`;
  return [
    times(facts.turns, 'turn'),
    times(facts.calls, 'call'),
    refusals ? `${times(refusals, 'tool call')} refused (${facts.refused.map((entry) => `${entry.tool} ${entry.count}`).join(', ')})` : 'no tool calls refused',
    ...(facts.cutOff ? [`${facts.cutOff} ${facts.cutOff === 1 ? 'reply' : 'replies'} cut off`] : []),
    ...(facts.returnedHandoffs ? [`${times(facts.returnedHandoffs, 'handoff')} returned with objections`] : []),
  ].join(' · ');
}
