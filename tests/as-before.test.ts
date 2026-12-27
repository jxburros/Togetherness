import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { briefing, midTurnUpdate, systemPrompt } from '../server/runner/prompt.js';
import { offered } from '../server/runner/features.js';
import { toolsFor } from '../server/runner/tools.js';
import { BRIEFING, DIRECTIVE, MATES, PROMPTS, TOOL_SETS } from './fixtures/as-before-sample.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/**
 * What the app sends agents, made from the samples in
 * fixtures/as-before-sample.ts. It was 0.21.1's until 0.24.0 rewrote every text;
 * `npx tsx tests/fixtures/make-as-before.ts` writes it again after a change like that. Locked agents, profiles, standby
 * agents, takeovers and decision models are all off unless a run chooses them,
 * so a run that chooses none of them has to send exactly this.
 */
const before = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'as-before.json'), 'utf8')) as { tools: Record<string, unknown[]>; prompts: string[]; briefing: string; update: string };

describe('a run with none of this chosen', () => {
  it('gives agents the same tools as before', () => {
    for (const [name, set] of Object.entries(TOOL_SETS)) expect(toolsFor(set as any), name).toEqual(before.tools[name]);
  });

  it('sends the same standing prompts, briefings and updates as before', () => {
    const prompts = PROMPTS.map((sample) => systemPrompt(sample.agent as any, { directive: DIRECTIVE, teamSize: 2, toolMode: sample.mode, tools: offered(toolsFor(TOOL_SETS[sample.tools] as any)), capabilityView: sample.view as any, teammates: MATES as any }));
    expect(prompts).toEqual(before.prompts);
    expect(briefing(BRIEFING as any)).toBe(before.briefing);
    expect(midTurnUpdate([], null, 'A note.', [], ['Cy may be slow.'])).toBe(before.update);
  });

  it('sends nothing new to a provider in a whole run, though its agents have profiles and others stand ready', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const model = await h.addDecisionModel(conn);
    const ids: string[] = [];
    for (const name of ['Ada', 'Bo', 'Cy']) ids.push((await h.api('POST', '/agents', { name, connectionId: conn, model: 'fake-team', description: `PROFILE-OF-${name}`, skills: [{ name: 'Editing', level: 'strong', remark: '' }] })).id);
    await h.addAgent('Ed', conn);
    void model;
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: h.folder });
    const state = await runEnded(h, id);
    expect(state.run.outcome).toBe('handoff');
    const names = new Set(h.fake.rawBodies.flatMap((raw) => JSON.parse(raw).tools.map((tool: any) => tool.function.name)));
    expect([...names].sort()).toEqual(offered(before.tools.plain as any).map((tool) => tool.name).sort());
    // The tools are word for word the ones of before.
    expect(JSON.parse(h.fake.rawBodies[0]!).tools.map((tool: any) => tool.function)).toEqual(offered(before.tools.plain as any));
    const sent = h.fake.rawBodies.join('\n');
    expect(sent).not.toMatch(/PROFILE-OF|standby|activate|pass_work|teammate_profile|ask_decision|decision model|About you|Skills:/i);
    expect(h.fake.decisions).toEqual([]);
    expect(state).toMatchObject({ takeovers: [], decisions: [], labels: [], run: { profiles: { own: { description: false, skills: false } }, takeover: { mode: 'wait' }, reserved: { activate: false, handoff: false, rules: false } } });
  });
});
