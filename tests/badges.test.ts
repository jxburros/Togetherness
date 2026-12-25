import { afterEach, describe, expect, it } from 'vitest';
import { BADGES } from '../server/badges.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('badges', () => {
  it('can be given for a run, several times over, and stay on the agent when the run is gone', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const [Ada, Bo] = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id: run } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [Ada], folder: h.folder });
    const give = (agentId: string, badge: string, note = '') => h!.api('POST', `/runs/${run}/badges`, { agentId, badge, note });
    // While it is still going, too.
    await give(Ada, 'wow', 'ZEBRANOTE');
    await runEnded(h, run);
    await give(Ada, 'wow');
    const { id: wrong } = await give(Ada, 'forced-data');
    await expect(give(Bo, 'wow')).rejects.toThrow(/was not on this run/);
    await expect(give(Ada, 'nonsense')).rejects.toThrow(/from the list/);
    await expect(give(Ada, 'wow', 'x'.repeat(501))).rejects.toThrow(/500/);
    expect((await h.api('GET', `/awards?run=${run}`)).map((award: any) => award.badge)).toEqual(['forced-data', 'wow', 'wow']);
    await h.api('PATCH', `/awards/${wrong}`, { note: 'The totals' });
    expect((await h.api('GET', '/awards'))[0]).toMatchObject({ note: 'The totals', agent: { name: 'Ada' }, run: { id: run, number: 1 } });
    await h.api('DELETE', `/awards/${wrong}`);

    // Agents never hear of it, not even a team that is brought back.
    await h.api('POST', `/runs/${run}/reassemble`, { body: 'Hello again.' });
    await runEnded(h, run);
    expect(h.fake.rawBodies.join('\n')).not.toMatch(/ZEBRANOTE|badge/i);
    const exported = async (parts: string) => (await fetch(`${h!.app.url}/api/agents/${Ada}/export?parts=${parts}`)).text();
    expect(await exported('data,setup')).not.toContain('ZEBRANOTE');
    expect(await exported('notes')).toContain('**Wow moment**, run 1');

    await h.api('DELETE', `/runs/${run}`);
    const agent = await h.api('GET', `/agents/${Ada}`);
    expect(agent.badges).toEqual([{ badge: 'wow', count: 2 }]);
    expect(agent.awards).toMatchObject([{ badge: 'wow', run: { id: null, number: 1 } }, { note: 'ZEBRANOTE' }]);
    await h.api('DELETE', `/agents/${Ada}`);
    expect((await h.api('GET', '/agents/deleted')).map((one: any) => one.name)).toEqual(['Ada']);
  });

  it('each have a key of their own', () => {
    expect(new Set(BADGES.map((badge) => badge.key)).size).toBe(BADGES.length);
  });
});
