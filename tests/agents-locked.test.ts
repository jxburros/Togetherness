import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { storedProfile } from '../server/agents.js';
import { Db } from '../server/db.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';
import { busy, call, does, everythingSent, finish, resultsOf, script, sentTo } from './script.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const start = (agentIds: string[], extra: Record<string, unknown> = {}) => h!.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h!.folder, ...extra });
const agent = (id: string) => h!.api('GET', `/agents/${id}`);

describe('a locked agent', () => {
  it('cannot be changed by the normal edit once it has made a call, and an unlocked change is in its timeline', async () => {
    h = await harness({ brain: script({}) });
    const conn = await h.addConnection('Fake');
    await h.api('PUT', `/connections/${conn}/models`, { model: 'fake-two', inputRate: 1, outputRate: 2 });
    const ada = await h.addAgent('Ada', conn, 'Be plain.');
    const bo = await h.addAgent('Bo', conn);
    const same = { name: 'Ada', connectionId: conn, model: 'fake-team', instructions: 'Be plain.' };

    // Before its first call anything can be changed, and nothing is marked.
    await h.api('PATCH', `/agents/${ada}`, { ...same, instructions: 'Be plain' });
    await h.api('PATCH', `/agents/${ada}`, same);
    expect(await agent(ada)).toMatchObject({ locked: false, version: 1, marks: [] });

    // Standing by without being called does not lock an agent.
    await runEnded(h, (await start([ada], { standbyIds: [bo] })).id);
    expect(await agent(ada)).toMatchObject({ locked: true, version: 1 });
    expect(await agent(bo)).toMatchObject({ locked: false });

    for (const change of [{ name: 'Adele' }, { instructions: 'Be brief.' }, { model: 'fake-two' }, { capabilitiesByHand: { vision: true } }]) {
      await expect(h.api('PATCH', `/agents/${ada}`, { ...same, ...change })).rejects.toThrow(/Ada is locked: it has been on 1 run/);
    }
    expect(await agent(ada)).toMatchObject({ name: 'Ada', model: 'fake-team', instructions: 'Be plain.', capabilitiesByHand: {}, marks: [] });
    // What no model is ever sent can still be changed, without a mark.
    await h.api('PATCH', `/agents/${ada}`, { ...same, tags: ['editors'], mayMove: false });
    expect(await agent(ada)).toMatchObject({ tags: ['editors'], mayMove: false, marks: [] });

    await h.api('PATCH', `/agents/${ada}`, { ...same, instructions: 'Be plain!', unlock: { kind: 'correction', reason: 'A typo.' } });
    await h.api('PATCH', `/agents/${ada}`, { ...same, instructions: 'Be plain!', model: 'fake-two', unlock: { kind: 'change', reason: 'Trying the other model.' } });
    const now = await agent(ada);
    expect(now).toMatchObject({ locked: true, version: 3, model: 'fake-two' });
    expect(now.marks.map((mark: any) => [mark.kind, mark.heavy, mark.reason, mark.version, mark.what])).toEqual([
      ['change', true, 'Trying the other model.', 3, [{ field: 'model', before: 'fake-team on Fake', after: 'fake-two on Fake' }]],
      ['correction', true, 'A typo.', 2, [{ field: 'instructions', before: 'Be plain.', after: 'Be plain!' }]],
    ]);
    // Saving locks it again.
    await expect(h.api('PATCH', `/agents/${ada}`, { ...same, model: 'fake-two', instructions: 'Other.' })).rejects.toThrow(/locked/);

    // Each run shows the version of the agent it used.
    await runEnded(h, (await start([ada])).id);
    expect((await agent(ada)).history.map((stint: any) => stint.agentVersion)).toEqual([3, 1]);
    // A mark by hand, for what the app cannot see.
    await h.api('POST', `/agents/${ada}/marks`, { text: 'Seems different since the provider changed something.' });
    const [note, ...rest] = (await agent(ada)).marks;
    expect(note).toMatchObject({ kind: 'note', heavy: false, reason: 'Seems different since the provider changed something.' });
    await expect(h.api('DELETE', `/agent-marks/${rest[0].id}`)).rejects.toThrow(/Only a mark you made by hand/);
    await h.api('DELETE', `/agent-marks/${note.id}`);
    expect((await agent(ada)).marks).toHaveLength(2);
  });

  it('marks a run in which it went on with another model, also after the team was brought back', async () => {
    let n = 0;
    h = await harness({ brain: () => { n += 1; return does(busy, finish(n < 4 ? 'continue' : 'wait')); } });
    const conn = await h.addConnection('Cloud');
    const local = await h.addConnection('Mine', { kind: 'local' });
    await h.api('POST', `/connections/${conn}/allowances`, { name: 'Free', models: ['fake-team'], period: 'day', requests: 2 });
    const ada = await h.addAgent('Ada', conn);
    const { id } = await start([ada], { fallback: { connectionId: local, model: 'fake-team' } });
    await runEnded(h, id);
    expect((await agent(ada)).marks).toMatchObject([{ kind: 'moved', heavy: true, runId: id, what: [{ field: 'model', before: 'fake-team on Cloud', after: 'fake-team on Mine' }] }]);
    // Bringing the team back clears the run's own note of it. The mark stays.
    await h.api('PATCH', `/allowances/${(await h.api<any[]>('GET', '/connections'))[0].allowances[0].id}`, { requests: 50 });
    await h.api('POST', `/runs/${id}/reassemble`, { body: 'Once more.' });
    const again = await runEnded(h, id);
    expect(again.agents[0].movedTo).toBeNull();
    expect((await agent(ada)).marks).toHaveLength(1);

    // An agent that is set never to move stops instead.
    await h.api('PATCH', `/allowances/${(await h.api<any[]>('GET', '/connections'))[0].allowances[0].id}`, { requests: 2 });
    const bo = (await h.api('POST', '/agents', { name: 'Bo', connectionId: conn, model: 'fake-team', mayMove: false })).id;
    n = 0;
    const second = await start([bo], { fallback: { connectionId: local, model: 'fake-team' } });
    const paused = await h.waitFor(async () => { const state = await h!.api('GET', `/runs/${second.id}`); return state.run.status === 'paused' ? state : null; }, 'the pause');
    expect(paused.agents[0]).toMatchObject({ movedTo: null, state: 'blocked', mayMove: false });
    expect((await agent(bo)).marks).toEqual([]);
  });
});

describe('profiles', () => {
  const careful = { description: 'Careful editor, DESCRIPTION-OF-ADA.', skills: [{ name: 'Editing', score: 4, remark: 'REMARK-OF-ADA' }, { name: 'CSS', score: null, remark: 'UNRATED-REMARK' }] };

  async function team() {
    h = await harness({ brain: script({ Bo: [does(call('teammate_profile'), finish('wait'))] }) });
    const conn = await h.addConnection('Fake');
    const ada = (await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'fake-team', tags: ['TAG-OF-ADA'], ...careful })).id;
    const bo = await h.addAgent('Bo', conn);
    await h.api('POST', `/agents/${ada}/notes`, { body: 'NOTE-OF-ADA' });
    return { conn, ada, bo };
  }

  it('are sent to nobody unless the run shows them, and neither are notes, badges or tags', async () => {
    const { ada, bo } = await team();
    const first = await runEnded(h!, (await start([ada, bo])).id);
    await h!.api('POST', `/runs/${first.run.id}/badges`, { agentId: ada, badge: (await h!.api<any[]>('GET', '/badges'))[0].key, note: 'BADGE-NOTE-OF-ADA' });
    await runEnded(h!, (await start([ada, bo], { capabilityView: 'own', diary: true, privateMessages: true, leaders: true })).id);
    expect(h!.fake.rawBodies.length).toBeGreaterThan(3);
    expect(everythingSent(h!)).not.toMatch(/OF-ADA|UNRATED-REMARK|teammate_profile/);
    expect(first.agents[0]).toMatchObject({ sawOwn: false, profile: { description: careful.description, skills: [{ name: 'Editing', score: 4 }] } });
  });

  it('show an agent its own description or skills only on a run that allows it, and its timeline then says so', async () => {
    const { ada, bo } = await team();
    const { id } = await start([ada, bo], { profiles: { own: { description: true } } });
    const state = await runEnded(h!, id);
    const [adaPrompt, boPrompt] = ['Ada', 'Bo'].map((name) => String(sentTo(h!, name)[0]!.messages[0]!.content));
    expect(adaPrompt).toContain('## About you\nDescription: Careful editor, DESCRIPTION-OF-ADA.');
    expect(adaPrompt).not.toMatch(/Skills:|REMARK/);
    // No source is given, and nobody else is shown it.
    expect(adaPrompt).not.toMatch(/Jeffrey (wrote|says|thinks)/);
    expect(boPrompt).not.toMatch(/About you|OF-ADA/);
    expect(state.agents.map((one: any) => one.sawOwn)).toEqual([true, false]);
    expect((await agent(ada)).history[0]).toMatchObject({ sawOwn: true });

    // From then on a change to it reaches the agent itself, so the mark is a heavy one. Before that it would have been light.
    await h!.api('PUT', `/agents/${ada}/profile`, { description: 'Careful and quick.', skills: careful.skills });
    await h!.api('PUT', `/agents/${bo}/profile`, { description: 'New here.', skills: [] });
    expect((await agent(ada)).marks).toMatchObject([{ kind: 'profile', heavy: true, what: [{ field: 'description', after: 'Careful and quick.' }] }]);
    expect((await agent(bo)).marks).toMatchObject([{ kind: 'profile', heavy: false }]);
  });

  it('open with a small tool for teammates, which holds what the run shows and no skill without a score', async () => {
    const { ada, bo } = await team();
    const { id } = await start([ada, bo], { profiles: { mates: { skills: true } } });
    await runEnded(h!, id);
    const [looked] = (await resultsOf(h!, id, 'Bo')).filter((result) => result.teammates);
    expect(looked.teammates).toEqual([{ name: 'Ada', skills: ['Editing: 4/5 (REMARK-OF-ADA)'] }]);
    expect(everythingSent(h!)).not.toMatch(/DESCRIPTION-OF-ADA|UNRATED-REMARK|NOTE-OF-ADA|TAG-OF-ADA/);
    expect(String(sentTo(h!, 'Ada')[0]!.messages[0]!.content)).not.toContain('About you');
    // The log shows who looks before asking.
    expect((await h!.api('GET', `/runs/${id}`)).activity.map((entry: any) => entry.summary)).toContain('Bo looked up its teammates.');
  });
});

describe('skills and languages', () => {
  it('can be given to any agent once one has them, each with its own whole score', async () => {
    h = await harness({ brain: script({ Bo: [does(call('teammate_profile'), finish('wait'))] }) });
    const conn = await h.addConnection('Fake');
    const ada = await h.addAgent('Ada', conn);
    const bo = await h.addAgent('Bo', conn);
    const save = (id: string, skills: unknown[]) => h!.api('PUT', `/agents/${id}/profile`, { description: '', skills });
    await save(ada, [{ name: 'Editing', score: 5 }, { kind: 'language', name: 'Spanish', score: 2, remark: 'Reads it better' }, { kind: 'language', name: 'UNSCORED', score: null }]);
    expect(await h.api('GET', '/skills')).toEqual([{ kind: 'skill', name: 'Editing' }, { kind: 'language', name: 'Spanish' }, { kind: 'language', name: 'UNSCORED' }]);
    await save(bo, [{ name: 'Editing', score: 1 }]);
    expect([(await agent(ada)).skills[0].score, (await agent(bo)).skills[0].score]).toEqual([5, 1]);
    expect((await h.api<any[]>('GET', '/agents')).map((one) => one.skills)).toEqual([2, 1]);

    for (const score of [0, 6, 3.5, '4', 'strong']) await expect(save(bo, [{ name: 'Editing', score }])).rejects.toThrow(/whole number from 1 to 5/);
    expect((await agent(bo)).skills).toMatchObject([{ score: 1 }]);

    const { id } = await start([ada, bo], { profiles: { own: { skills: true }, mates: { skills: true } } });
    await runEnded(h, id);
    expect(String(sentTo(h, 'Ada')[0]!.messages[0]!.content)).toContain('## About you\nSkills: Editing: 5/5.\nLanguages: Spanish: 2/5 (Reads it better).');
    const [looked] = (await resultsOf(h, id, 'Bo')).filter((result) => result.teammates);
    expect(looked.teammates).toEqual([{ name: 'Ada', skills: ['Editing: 5/5'], languages: ['Spanish: 2/5 (Reads it better)'] }]);
    expect(everythingSent(h)).not.toContain('UNSCORED');
  });

  it('can be changed in the form of a locked agent, which leaves its description and what was not touched as they were', async () => {
    h = await harness({ brain: script({}) });
    const conn = await h.addConnection('Fake');
    await h.api('PUT', `/connections/${conn}/models`, { model: 'fake-two', inputRate: 1, outputRate: 2 });
    const ada = (await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'fake-team', description: 'Careful.', skills: [{ name: 'Editing', score: 4 }, { name: 'CSS', score: 2 }] })).id;
    const { id } = await h.api('POST', `/agents/${ada}/successor`, { connectionId: conn, model: 'fake-two' });
    await runEnded(h, (await start([id])).id);
    const form = { name: 'Ada II', connectionId: conn, model: 'fake-two', instructions: '' };
    // Without skills in it, the form says nothing about them.
    await h.api('PATCH', `/agents/${id}`, form);
    expect((await agent(id)).skills).toHaveLength(2);
    const [editing, css] = (await agent(id)).skills;
    await h.api('PATCH', `/agents/${id}`, { ...form, skills: [{ ...editing, score: 5 }, css] });
    const now = await agent(id);
    expect(now).toMatchObject({ version: 1, description: 'Careful.', descriptionInherited: true, skills: [{ name: 'Editing', score: 5, inherited: false }, { name: 'CSS', score: 2, inherited: true }] });
    expect(now.marks).toMatchObject([{ kind: 'profile', heavy: false, what: [{ field: 'skill: Editing', before: '4/5', after: '5/5' }] }]);
  });

  it('keep what was said in words before there were scores', () => {
    const file = path.join(tempDir('words'), 'old.sqlite');
    const before = new Db(file);
    before.raw.exec('ALTER TABLE agent_skills DROP COLUMN score; ALTER TABLE agent_skills DROP COLUMN kind; ALTER TABLE agent_skills ADD COLUMN level TEXT');
    for (const level of ['weak', 'capable', 'strong', 'excellent', null]) before.run('INSERT INTO agent_skills (agent_id, name, level) VALUES (?, ?, ?)', 'a', `is ${level}`, level);
    before.close();
    for (let opened = 0; opened < 2; opened += 1) {
      const db = new Db(file);
      expect(db.all<any>('SELECT kind, name, score FROM agent_skills ORDER BY id').map((row) => [row.kind, row.name, row.score])).toEqual([['skill', 'is weak', 1], ['skill', 'is capable', 3], ['skill', 'is strong', 4], ['skill', 'is excellent', 5], ['skill', 'is null', null]]);
      db.close();
    }
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
    // A run keeps the profile it started with, also one from then.
    expect(storedProfile(JSON.stringify({ description: 'Careful.', skills: [{ name: 'Editing', level: 'strong', remark: 'Fast' }, { name: 'CSS', level: null, remark: '' }] })))
      .toEqual({ description: 'Careful.', skills: [{ kind: 'skill', name: 'Editing', score: 4, remark: 'Fast' }] });
  });
});

describe('sunset agents and successors', () => {
  it('keep the earlier agent whole, link its history instead of copying it, and hold inherited skills back until they are confirmed', async () => {
    h = await harness({ brain: script({}) });
    const conn = await h.addConnection('Fake');
    await h.api('PUT', `/connections/${conn}/models`, { model: 'fake-two', inputRate: 1, outputRate: 2 });
    const annie = (await h.api('POST', '/agents', { name: 'Annie', connectionId: conn, model: 'fake-team', instructions: 'Edit.', tags: ['editors'], description: 'Slow to start.', skills: [{ name: 'Editing', score: 4, remark: '' }] })).id;
    const bo = await h.addAgent('Bo', conn);
    const first = await runEnded(h, (await start([annie, bo])).id);

    await expect(h.api('POST', `/agents/${annie}/successor`, { connectionId: conn, model: 'fake-team' })).rejects.toThrow(/another one/);
    const { id: second } = await h.api('POST', `/agents/${annie}/successor`, { connectionId: conn, model: 'fake-two' });
    const next = await agent(second);
    expect(next).toMatchObject({ name: 'Annie II', model: 'fake-two', instructions: 'Edit.', tags: ['editors'], locked: false, succeeds: annie, description: 'Slow to start.', descriptionInherited: true, skills: [{ name: 'Editing', score: 4, inherited: true }] });
    expect(next.history).toEqual([]);
    expect(next.inherited).toMatchObject([{ agent: { id: annie, name: 'Annie' }, history: [{ runId: first.run.id }] }]);
    expect((await h.api<any[]>('GET', '/agents')).map((one) => [one.name, one.runs])).toEqual([['Annie', 1], ['Bo', 1], ['Annie II', 0]]);
    expect((await agent(annie)).successors).toMatchObject([{ id: second, name: 'Annie II' }]);

    // What was observed on another model is not shown to teammates until it is confirmed.
    const shown = async () => (await runEnded(h!, (await start([second, bo], { profiles: { mates: { description: true, skills: true } } })).id)).agents[0].profile;
    expect(await shown()).toEqual({ description: '', skills: [] });
    await h.api('POST', `/agents/${second}/profile/confirm`);
    expect(await shown()).toEqual({ description: 'Slow to start.', skills: [{ kind: 'skill', name: 'Editing', score: 4, remark: '' }] });

    // A sunset agent joins no new run, and its page stays complete.
    await h.api('POST', `/agents/${annie}/sunset`);
    await expect(start([annie, bo])).rejects.toThrow(/Annie is sunset and joins no new run/);
    await expect(start([bo], { standbyIds: [annie] })).rejects.toThrow(/sunset/);
    const old = await agent(annie);
    expect(old.sunsetAt).toBeGreaterThan(0);
    expect(old.history).toHaveLength(1);
    expect(old.marks.map((mark: any) => mark.kind)).toEqual(['sunset', 'successor']);
    expect((await h.api('POST', `/agents/${second}/successor`, { connectionId: conn, model: 'fake-team' }).then((made) => agent(made.id))).name).toBe('Annie III');
  });
});
