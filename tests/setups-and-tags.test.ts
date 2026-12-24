import { afterEach, describe, expect, it } from 'vitest';
import { cleanForm } from '../server/setups.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

async function agents(...names: string[]) {
  const conn = await h!.addConnection('Fake');
  const ids: Record<string, string> = {};
  for (const name of names) ids[name] = await h!.addAgent(name, conn);
  return ids;
}
const setups = () => h!.api<any[]>('GET', '/setups');
const tags = async () => Object.fromEntries((await h!.api<any[]>('GET', '/agents')).map((agent) => [agent.name, agent.tags]));

describe('saved setups', () => {
  it('start a run like the one they were saved from, without its secrets', async () => {
    h = await harness();
    const { Ada, Bo } = await agents('Ada', 'Bo');
    const run = { directive: 'Build a page.', agentIds: [Ada, Bo], folder: h.folder, postingOrder: [Bo, Ada], secrets: { [Ada!]: 'XYZZY' }, diary: true, maxCalls: 77, digestSeconds: 5, postsAs: 'alerts', web: { level: 'sites', sites: ['example.org'] } };
    const { id } = await h.api('POST', '/runs', run);
    await runEnded(h, id);
    const again = await h.api('GET', `/runs/${id}/setup`);
    expect(again.form).toMatchObject({ agentIds: [Bo, Ada], ordering: 'chosen', place: 'other', folder: h.folder, diary: true, runCode: false, postsAs: 'alerts', webLevel: 'sites', webSites: 'example.org', directive: 'Build a page.', limits: { maxCalls: '77', digestSeconds: '5' } });
    expect(again.notes).toEqual(['Secrets are not carried over.']);

    await h.api('POST', '/setups', { name: 'Pages', runId: id, directive: false });
    await h.api('POST', '/setups', { name: 'By hand', form: { ...again.form, secrets: { [Ada!]: 'XYZZY' }, secret: 'XYZZY' } });
    const text = JSON.stringify(await setups());
    expect(text).not.toContain('XYZZY');
    expect(JSON.stringify(h.app.db.all('SELECT * FROM setups'))).not.toContain('XYZZY');
    const saved = (await setups()).find((setup) => setup.name === 'Pages');
    expect(saved.form).toEqual({ ...again.form, directive: '' });
  });

  it('can be renamed, updated, copied and deleted, and need a name of their own', async () => {
    h = await harness();
    const { Ada } = await agents('Ada');
    const { id } = await h.api('POST', '/setups', { name: ' Two  words ', form: { agentIds: [Ada] } });
    await expect(h.api('POST', '/setups', { name: 'two words', form: {} })).rejects.toThrow(/already a setup/);
    await expect(h.api('POST', '/setups', { name: ' ', form: {} })).rejects.toThrow(/a name/);
    await h.api('PATCH', `/setups/${id}`, { name: 'Renamed' });
    await h.api('PATCH', `/setups/${id}`, { form: { agentIds: [Ada], diary: true, directive: 'x' }, directive: false });
    await h.api('POST', `/setups/${id}/copy`);
    await h.api('PATCH', `/setups/${id}`, { used: true });
    const list = await setups();
    expect(list.map((setup) => setup.name).sort()).toEqual(['Renamed', 'Renamed copy']);
    expect(list.every((setup) => setup.form.diary && setup.form.directive === '')).toBe(true);
    await h.api('DELETE', `/setups/${id}`);
    expect(await setups()).toHaveLength(1);
  });

  it('still open when something in them is gone, and say what', async () => {
    h = await harness();
    const { Ada, Bo } = await agents('Ada', 'Bo');
    const { id: board } = await h.api('POST', '/global-boards', { name: 'Old' });
    await h.api('POST', '/setups', { name: 'Team', form: { agentIds: [Ada, Bo], place: 'folder_gone', board } });
    await h.api('DELETE', `/agents/${Bo}`);
    await h.api('PATCH', `/global-boards/${board}`, { archived: true });
    const [setup] = await setups();
    expect(setup.form).toMatchObject({ agentIds: [Ada], place: 'new', board: '' });
    expect(setup.notes.join(' ')).toMatch(/Bo was deleted.*folder.*archived/);
  });

  it('keep only what belongs in the form', () => {
    expect(cleanForm({ limits: { maxCalls: 5, nonsense: 1, digestSeconds: ' ' }, agentIds: ['a', 'a'], webLevel: 'all', extra: true })).toMatchObject({ limits: { maxCalls: '5' }, agentIds: ['a'], webLevel: 'off', postsAs: 'alerts' });
    expect(cleanForm(null)).toMatchObject({ place: 'new', agentIds: [] });
  });
});

describe('tags', () => {
  it('group agents, whatever the capitals, and can be renamed, joined and deleted', async () => {
    h = await harness();
    const { Ada, Bo, Cy } = await agents('Ada', 'Bo', 'Cy');
    await h.api('POST', '/tags', { agentIds: [Ada, Bo], tag: 'Writers' });
    await h.api('POST', '/tags', { agentIds: [Cy], tag: 'writers' });
    await h.api('POST', '/tags', { agentIds: [Cy], tag: 'cheap' });
    expect(await tags()).toEqual({ Ada: ['Writers'], Bo: ['Writers'], Cy: ['cheap', 'Writers'] });
    await h.api('POST', '/tags', { agentIds: [Bo], tag: 'WRITERS', on: false });
    await h.api('POST', '/tags/rename', { from: 'cheap', to: 'writers' });
    expect(await tags()).toEqual({ Ada: ['Writers'], Bo: [], Cy: ['Writers'] });
    await h.api('POST', '/tags/rename', { from: 'writers', to: 'WRITERS' });
    expect(await tags()).toMatchObject({ Ada: ['WRITERS'] });
    await h.api('POST', '/tags/delete', { tag: 'writers' });
    expect(await tags()).toEqual({ Ada: [], Bo: [], Cy: [] });
    await expect(h.api('POST', '/tags', { agentIds: [Ada], tag: 'a, b' })).rejects.toThrow(/commas/);
  });

  it('are kept with the agent and never reach a provider', async () => {
    h = await harness();
    const { Ada } = await agents('Ada');
    const agent = (await h.api<any[]>('GET', '/agents'))[0];
    const fields = { name: agent.name, connectionId: agent.connectionId, model: agent.model, instructions: '' };
    await h.api('PATCH', `/agents/${Ada}`, { ...fields, tags: ['ZEBRATAG'] });
    // An edit that says nothing about tags leaves them alone.
    await h.api('PATCH', `/agents/${Ada}`, fields);
    expect(await tags()).toEqual({ Ada: ['ZEBRATAG'] });
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [Ada], folder: h.folder });
    await runEnded(h, id);
    expect(h.fake.rawBodies.join('\n')).not.toContain('ZEBRATAG');
  });
});
