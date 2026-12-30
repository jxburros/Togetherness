import { agentName, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import type { Harness } from './helpers.js';

/** Scripted agents for tests: each plays its steps in turn and then waits. */

export const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
export const finish = (action: string, extra: Record<string, unknown> = {}) => call('finish_turn', { action, ...extra });
/** For a turn that goes on: one that does nothing twice in a row ends as "wait". */
export const busy = call('search_files', { query: 'more' });
export const does = (...toolCalls: Array<ReturnType<typeof call>>): FakeReply => ({ toolCalls });
export const textOf = (request: FakeRequest) => request.messages.map((message) => String(message.content)).join('\n');

/** A step that answers null has not had its cue yet: the agent waits and is asked again next time. */
export type Step = FakeReply | ((request: FakeRequest) => FakeReply | null);

/** When an agent is shown a handoff to review it plays the next of `reviews` instead, or approves. */
export function script(parts: Record<string, Step[]>, reviews: Record<string, FakeReply[]> = {}): Brain {
  const at: Record<string, number> = {};
  const left = structuredClone(reviews);
  return (request) => {
    const name = agentName(request);
    if (request.messages.slice(-1).some((message) => /HANDOFF REVIEW/.test(String(message.content)))) return left[name]?.shift() ?? does(finish('approve_handoff'));
    const step = parts[name]?.[at[name] ?? 0] ?? does(finish('wait'));
    const reply = typeof step === 'function' ? step(request) : step;
    if (reply) at[name] = (at[name] ?? 0) + 1;
    return reply ?? does(finish('wait'));
  };
}

/** Plays `reply` once the agent has been told something that matches. */
export const when = (what: RegExp, reply: FakeReply): Step => (request) => (what.test(textOf(request)) ? reply : null);

export const sentTo = (h: Harness, name: string) => h.fake.requests.filter((request) => agentName(request) === name);

/** Every tool result an agent was given in a run, from its transcript. */
export async function resultsOf(h: Harness, runId: string, name: string): Promise<any[]> {
  const agent = (await h.api('GET', `/runs/${runId}`)).agents.find((one: any) => one.name === name).id;
  return h.app.db.all<{ content: string }>("SELECT content FROM transcript WHERE run_id = ? AND agent_id = ? AND kind = 'results' ORDER BY id", runId, agent).flatMap((row) => JSON.parse(row.content).map((one: any) => JSON.parse(one.result)));
}

/** Everything that went to a provider as an agent's conversation, as one text. */
export const everythingSent = (h: Harness) => [...h.fake.rawBodies, ...h.fake.decisionBodies].join('\n');
