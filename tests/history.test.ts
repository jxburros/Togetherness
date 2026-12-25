import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { teamBrain, type Brain } from '../server/fake-provider.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const writer: Brain = (request) => {
  const reply = teamBrain(request);
  if (reply.toolCalls?.some((call) => call.name === 'write_file')) reply.toolCalls.unshift({ name: 'diary', arguments: { entry: 'Wrote my share.' } });
  return reply;
};

async function run(ids: string[], extra: Record<string, unknown> = {}) {
  const { id } = await h!.api<{ id: string }>('POST', '/runs', { directive: 'Build a page.', agentIds: ids, folder: tempDir('work'), diary: true, ...extra });
  return runEnded(h!, id);
}

describe('run numbers and titles', () => {
  it('numbers runs in order and lets the user name one and take the name away', async () => {
    h = await harness({ brain: teamBrain });
    const ids = [await h.addAgent('Ada', await h.addConnection('Fake'))];
    const first = await run(ids);
    const second = await run(ids);
    expect([first.run.number, second.run.number]).toEqual([1, 2]);
    expect(first.run.title).toBeNull();
    await h.api('PATCH', `/runs/${first.run.id}`, { title: '  Answer \n page ' });
    expect((await h.api('GET', `/runs/${first.run.id}`)).run.title).toBe('Answer page');
    expect((await h.api('GET', '/runs')).runs.map((entry: any) => [entry.number, entry.title])).toEqual([[2, null], [1, 'Answer page']]);
    await expect(h.api('PATCH', `/runs/${first.run.id}`, { title: 'x'.repeat(81) })).rejects.toThrow(/80 characters/);
    await h.api('PATCH', `/runs/${first.run.id}`, { title: '' });
    expect((await h.api('GET', `/runs/${first.run.id}`)).run.title).toBeNull();
    expect(JSON.stringify(h.fake.requests)).not.toContain('Answer page');
  });

  it('lists the newest hundred, more on request, and always a run that is going', async () => {
    h = await harness({ brain: teamBrain });
    for (let n = 1; n <= 130; n += 1) h.app.db.run("INSERT INTO runs (id, directive, folder, status, max_calls, max_minutes, turn_steps, started_at, number) VALUES (?, 'x', '/x', ?, 1, 1, 1, ?, ?)", `r${n}`, n === 5 ? 'paused' : 'ended', n, n);
    const numbers = async (query = '') => { const { runs, total } = await h!.api('GET', `/runs${query}`); return { total, numbers: runs.map((entry: any) => entry.number) }; };
    const newest = await numbers();
    expect(newest.total).toBe(130);
    expect(newest.numbers).toEqual([...Array.from({ length: 100 }, (_, index) => 130 - index), 5]);
    expect((await numbers('?limit=200')).numbers).toHaveLength(130);
    expect((await numbers('?limit=x')).numbers).toHaveLength(101);
  });

  it('drops the old call defaults from saved ones, once, and keeps the rest', () => {
    const file = path.join(tempDir('data'), 'old.db');
    const old = new Db(file);
    old.setSetting('runDefaults', { callsPerAgent: 40, turnSteps: 8, minutes: 90 });
    old.raw.exec('PRAGMA user_version = 1');
    old.close();
    const store = new Db(file);
    expect(store.getSetting('runDefaults', null)).toEqual({ minutes: 90 });
    store.setSetting('runDefaults', { turnSteps: 8 });
    store.close();
    const again = new Db(file);
    expect(again.getSetting('runDefaults', null)).toEqual({ turnSteps: 8 });
    again.close();
  });

  it('numbers the runs of an earlier build by when they started', () => {
    const file = path.join(tempDir('data'), 'old.db');
    const old = new Db(file);
    for (const [id, at] of [['late', 20], ['early', 10]] as const) old.run("INSERT INTO runs (id, directive, folder, status, max_calls, max_minutes, turn_steps, started_at) VALUES (?, 'x', '/x', 'ended', 1, 1, 1, ?)", id, at);
    old.raw.exec('ALTER TABLE runs DROP COLUMN number; ALTER TABLE runs DROP COLUMN title');
    old.close();
    const store = new Db(file);
    expect(store.all('SELECT id, number, title FROM runs ORDER BY number').map((row) => ({ ...row }))).toEqual([{ id: 'early', number: 1, title: null }, { id: 'late', number: 2, title: null }]);
    store.close();
  });
});

describe('an agent\'s history', () => {
  it('gathers its runs, diary, cards and what teammates said, and outlives the agent', async () => {
    h = await harness({ brain: writer });
    const connection = await h.addConnection('Fake');
    const [ada, bo] = [await h.addAgent('Ada', connection, 'Be plain.'), await h.addAgent('Bo', connection)];
    const first = await run([ada, bo], { reportCards: true });
    await h.waitFor(async () => (await h!.api('GET', `/runs/${first.run.id}`)).cards.filter((card: any) => card.status === 'answered').length === 2, 'cards');
    // It has been on a run, so what makes it who it is only changes with a deliberate step, which its timeline keeps.
    await expect(h.api('PATCH', `/agents/${ada}`, { name: 'Adele', connectionId: connection, model: 'fake-team', instructions: 'Be brief.' })).rejects.toThrow(/Ada is locked: it has been on 1 run/);
    await h.api('PATCH', `/agents/${ada}`, { name: 'Adele', connectionId: connection, model: 'fake-team', instructions: 'Be brief.', unlock: { kind: 'change', reason: 'Shorter answers.' } });
    const second = await run([ada]);

    const profile = await h.api('GET', `/agents/${ada}`);
    expect(profile).toMatchObject({ name: 'Adele', instructions: 'Be brief.', connectionName: 'Fake', deletedAt: null });
    expect(profile.history.map((stint: any) => [stint.runId, stint.name, stint.instructions])).toEqual([[second.run.id, 'Adele', 'Be brief.'], [first.run.id, 'Ada', 'Be plain.']]);
    const stint = profile.history[1];
    expect(stint).toMatchObject({ number: 1, outcome: 'handoff', handoffAccepted: true, handoffsProposed: 1, teammates: [{ id: bo, name: 'Bo' }] });
    expect(stint.filesChanged).toBeGreaterThan(0);
    expect(stint.cost).toBeGreaterThan(0);
    expect(stint.diary.map((entry: any) => entry.body)).toEqual(['Wrote my share.']);
    expect(stint.cards.map((card: any) => card.agentId)).toEqual([ada]);
    expect(stint.said).toMatchObject([{ by: 'Bo', byId: bo }]);
    expect(profile.history[0].said).toEqual([]);

    expect((await h.api('GET', '/agents')).map((agent: any) => [agent.name, agent.runs, agent.diaryEntries])).toEqual([['Adele', 2, 2], ['Bo', 1, 1]]);
    await h.api('DELETE', `/agents/${ada}`);
    expect(await h.api('GET', '/agents/deleted')).toMatchObject([{ id: ada, name: 'Adele', runs: 2, diaryEntries: 2 }]);
    expect((await h.api('GET', `/agents/${ada}`)).history).toHaveLength(2);
    await expect(h.api('GET', '/agents/nobody')).rejects.toThrow(/Unknown agent/);
  });
});
