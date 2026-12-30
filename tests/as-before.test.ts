import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { briefing, midTurnUpdate, systemPrompt } from '../server/runner/prompt.js';
import { toolsFor } from '../server/runner/tools.js';
import { BRIEFING, DIRECTIVE, MATES, PROMPTS, TOOL_SETS } from './fixtures/as-before-sample.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

/**
 * What the app sent agents in 0.21.1, made by that version's own code from the
 * samples in fixtures/as-before-sample.ts. Locked agents, profiles, standby
 * agents, takeovers and decision models are all off unless a run chooses them,
 * so a run that chooses none of them has to send exactly this, but for what was
 * changed on purpose since, which is listed here.
 */
const SINCE = {
  // 0.24.0: a change to a file that has nothing to do with the handoff leaves approvals as they were.
  prompt: [['If a file changes during the review, agents who had already approved are asked again.', 'If a file that belongs to it changes during the review, agents who had already approved are asked about the change.']],
};
const before = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'as-before-0.21.1.json'), 'utf8')) as { tools: Record<string, unknown[]>; prompts: string[]; briefing: string; update: string };

// The read_file contract changed with ranged reads and repeated text handling.
// Keep the original fixture and compare every other field, including prompt JSON.
const rangedRead = {
  name: 'read_file',
  description: 'Read a text file from the working folder. Returns whole lines and the revision of the entire file. A long result can continue at the line given.',
  parameters: {type:'object', properties:{
    path:{type:'string',description:'Path relative to the working folder, e.g. "src/app.js".'},
    again:{type:'boolean',description:'Return the text even when it is already in your conversation.'},
    from_line:{type:'integer',description:'First line to return, starting at 1.'},
    to_line:{type:'integer',description:'Last line to return, inclusive.'},
  },required:['path']},
};
for (const tools of Object.values(before.tools)) {
  const i = tools.findIndex((t:any)=>t.name==='read_file');
  if (i<0) continue;
  const printed=(t:any)=>'- '+t.name+': '+t.description+'\n  parameters: '+JSON.stringify(t.parameters);
  before.prompts = before.prompts.map(p=>p.replace(printed(tools[i]),printed(rangedRead)));
  tools[i]=rangedRead;
}

describe('a run with none of this chosen', () => {
  it('gives agents the same tools as before', () => {
    for (const [name, set] of Object.entries(TOOL_SETS)) {
      const now = structuredClone(toolsFor(set as any)) as any[];
      // 0.24.0: sealed entries can be anonymous.
      const space = now.find((tool) => tool.name === 'shared_workspace');
      if (space) delete space.parameters.properties.steps.items.properties.anonymous;
      expect(now, name).toEqual(before.tools[name]);
    }
  });

  it('sends the same standing prompts, briefings and updates as before', () => {
    const prompts = PROMPTS.map((sample) => systemPrompt(sample.agent as any, { directive: DIRECTIVE, teamSize: 2, toolMode: sample.mode, tools: toolsFor(TOOL_SETS[sample.tools] as any), capabilityView: sample.view as any, teammates: MATES as any }));
    expect(prompts).toEqual(before.prompts.map((text) => SINCE.prompt.reduce((now, [was, is]) => now.replace(was!, is!), text)));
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
    expect([...names].sort()).toEqual((before.tools.plain as Array<{ name: string }>).map((tool) => tool.name).sort());
    // The tools are word for word the ones of before.
    expect(JSON.parse(h.fake.rawBodies[0]!).tools.map((tool: any) => tool.function)).toEqual(before.tools.plain);
    const sent = h.fake.rawBodies.join('\n');
    expect(sent).not.toMatch(/PROFILE-OF|standby|activate|pass_work|teammate_profile|ask_decision|decision model|About you|Skills:/i);
    expect(h.fake.decisions).toEqual([]);
    expect(state).toMatchObject({ takeovers: [], decisions: [], labels: [], run: { profiles: { own: { description: false, skills: false } }, takeover: { mode: 'wait' }, reserved: { activate: false, handoff: false, rules: false } } });
  });
});
