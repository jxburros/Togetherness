import { afterEach, expect, it } from 'vitest';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function team() {
  h = await harness({ brain: () => ({ toolCalls: [{ name: 'finish_turn', arguments: { action: 'wait' } }] }) });
  const conn = await h.addConnection('Fake');
  const [ada, bo] = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)] as const;
  const start = (secrets?: unknown) => h!.api<{ id: string }>('POST', '/runs', { directive: 'Play.', agentIds: [ada, bo], folder: h!.folder, capabilityView: 'all', ...(secrets === undefined ? {} : { secrets }) });
  const sentTo = (name: string) => h!.fake.requests.map((request) => JSON.stringify(request.messages)).filter((text) => text.includes(`You are ${name},`));
  return { ada, bo, start, sentTo };
}

it('gives a secret to its owner alone, also when the team is brought back', async () => {
  const { ada, bo, start, sentTo } = await team();
  const { id } = await start({ [ada]: '  the fox is blue ', [bo]: '  ' });
  const state = await runEnded(h!, id);
  expect(sentTo('Ada')[0]).toContain('Your secret is: the fox is blue');
  expect(sentTo('Bo').length).toBeGreaterThan(0);
  for (const text of sentTo('Bo')) expect(text).not.toMatch(/secret|the fox/i);
  expect(state.agents.map((agent: any) => agent.secret)).toEqual(['the fox is blue', null]);

  h!.fake.requests.length = 0;
  await h!.api('POST', `/runs/${id}/reassemble`, { body: 'Once more.' });
  await h!.waitFor(() => sentTo('Ada').length && sentTo('Bo').length, 'the team to be back');
  await runEnded(h!, id);
  expect(sentTo('Ada')[0]).toContain('Your secret is: the fox is blue');
  for (const text of sentTo('Bo')) expect(text).not.toMatch(/secret|the fox/i);
});

it('says nothing about secrets when there are none, and refuses what it cannot use', async () => {
  const { ada, start, sentTo } = await team();
  await expect(start({ nobody: 'x' })).rejects.toThrow(/not on this run/);
  await expect(start({ [ada]: 'x'.repeat(2001) })).rejects.toThrow(/2,000/);
  await expect(start({ [ada]: 7 })).rejects.toThrow(/text/);
  await runEnded(h!, (await start()).id);
  for (const text of [...sentTo('Ada'), ...sentTo('Bo')]) expect(text).not.toMatch(/secret/i);
});
