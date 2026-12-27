import { agentName, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import type { Harness } from './helpers.js';

/** Scripted agents for tests: each plays its steps in turn and then waits. */

export const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
export const finish = (action: string, extra: Record<string, unknown> = {}) => call('finish_turn', { action, ...extra });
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

/** The tools an agent had in the latest run it was in: those it was sent, and those behind `features`. */
export function toolsOf(h: Harness, name = 'Ada'): Array<{ name: string; description: string }> {
  const agent = h.app.db.get<{ run_id: string; agent_id: string }>('SELECT run_id, agent_id FROM run_agents AS a WHERE name = ? AND EXISTS (SELECT 1 FROM transcript t WHERE t.run_id = a.run_id AND t.agent_id = a.agent_id AND t.kind = \'tools\') ORDER BY a.rowid DESC LIMIT 1', name)!;
  const kept = (kind: string) => h.app.db.all<{ content: string }>('SELECT content FROM transcript WHERE run_id = ? AND agent_id = ? AND kind = ? ORDER BY id LIMIT 1', agent.run_id, agent.agent_id, kind).flatMap((row) => JSON.parse(row.content));
  return [...kept('tools'), ...kept('features').flatMap((feature: any) => feature.tools)];
}
export const namesOf = (h: Harness, name = 'Ada') => toolsOf(h, name).map((tool) => tool.name);
