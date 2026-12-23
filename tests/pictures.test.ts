import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { MAX_PICTURE_BYTES } from '../server/pictures.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness;
afterEach(async () => { await h.close(); });

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const dataUrl = (data: Buffer, mime = 'image/png') => `data:${mime};base64,${data.toString('base64')}`;
const other = Buffer.concat([PNG, Buffer.from('another picture')]);

async function team() {
  h = await harness();
  const connectionId = await h.addConnection('One');
  const fields = (name: string) => ({ name, connectionId, model: 'fake-team', instructions: '' });
  const agent = async (id: string) => (await h.api<any[]>('GET', '/agents')).find((candidate) => candidate.id === id);
  const stored = () => h.app.db.all('SELECT id FROM pictures').length;
  return { connectionId, fields, agent, stored };
}

describe('agent pictures', () => {
  it('uses a default block until a picture is uploaded, and goes back to it when the picture is removed', async () => {
    const { fields, agent, stored } = await team();
    const { id } = await h.api('POST', '/agents', fields('Ada'));
    expect(await agent(id)).toMatchObject({ look: 0, picture: null });

    await h.api('PATCH', `/agents/${id}`, { ...fields('Ada'), picture: dataUrl(PNG) });
    const picture = (await agent(id)).picture;
    const response = await fetch(`${h.app.url}/api/pictures/${picture}`);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(Buffer.from(await response.arrayBuffer()).equals(PNG)).toBe(true);

    // An edit that does not mention the picture leaves it alone.
    await h.api('PATCH', `/agents/${id}`, fields('Ada Two'));
    expect((await agent(id)).picture).toBe(picture);

    await h.api('PATCH', `/agents/${id}`, { ...fields('Ada'), picture: null });
    expect(await agent(id)).toMatchObject({ look: 0, picture: null });
    expect(stored()).toBe(0);
    expect((await fetch(`${h.app.url}/api/pictures/${picture}`)).status).toBe(404);
  });

  it('refuses anything that is not a small bitmap, and saves nothing', async () => {
    const { fields, stored } = await team();
    const attempt = (picture: string) => h.api('POST', '/agents', { ...fields('Ada'), picture });
    await expect(attempt(dataUrl(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image/svg+xml'))).rejects.toThrow('PNG, JPEG or WebP');
    await expect(attempt('https://example.com/a.png')).rejects.toThrow('PNG, JPEG or WebP');
    await expect(attempt(dataUrl(Buffer.from('<script>alert(1)</script>')))).rejects.toThrow('not the kind of image');
    await expect(attempt(dataUrl(Buffer.concat([PNG, Buffer.alloc(MAX_PICTURE_BYTES)])))).rejects.toThrow('at most 512 KB');
    expect(await h.api('GET', '/agents')).toEqual([]);
    expect(stored()).toBe(0);
  });

  it('gives each agent its own block and reuses one only after its agent is deleted', async () => {
    const { connectionId, agent } = await team();
    const ids = [await h.addAgent('A', connectionId), await h.addAgent('B', connectionId), await h.addAgent('C', connectionId)];
    expect(await Promise.all(ids.map(async (id) => (await agent(id)).look))).toEqual([0, 1, 2]);
    await h.api('DELETE', `/agents/${ids[1]}`);
    expect((await agent(await h.addAgent('D', connectionId))).look).toBe(1);
    expect((await agent(ids[2]!)).look).toBe(2);
  });

  it('keeps the picture a run started with, and records one quilt patch per call', async () => {
    const { connectionId, fields, agent, stored } = await team();
    const ada = (await h.api('POST', '/agents', { ...fields('Ada'), picture: dataUrl(PNG) })).id;
    const ids = [ada, await h.addAgent('Ben', connectionId), await h.addAgent('Cy', connectionId)];
    const first = (await agent(ada)).picture;
    const { id: runId } = await h.api('POST', '/runs', { directive: 'Build it', agentIds: ids, folder: h.folder });
    const done = await runEnded(h, runId);

    await h.api('PATCH', `/agents/${ada}`, { ...fields('Ada'), picture: dataUrl(other) });
    await h.api('DELETE', `/agents/${ada}`);
    const state = await h.api('GET', `/runs/${runId}`);
    expect(state.agents.map((entry: any) => [entry.look, entry.picture])).toEqual([[0, first], [1, null], [2, null]]);
    expect(stored()).toBe(1);

    expect(done.quilt).toMatchObject({ unit: 1, size: 500 });
    expect(done.quilt.patches).toHaveLength(done.run.callsUsed);
    for (const entry of done.agents) {
      expect(done.quilt.patches.filter((patch: any) => patch.agentId === entry.id)).toHaveLength(entry.calls);
    }
    expect(done.quilt.patches.some((patch: any) => patch.live)).toBe(false);
  });

  it('samples the quilt when the call limit is very high', async () => {
    const { connectionId } = await team();
    const ids = [await h.addAgent('Ada', connectionId), await h.addAgent('Ben', connectionId), await h.addAgent('Cy', connectionId)];
    const { id } = await h.api('POST', '/runs', { directive: 'Build it', agentIds: ids, folder: h.folder, maxCalls: 960 });
    const done = await runEnded(h, id);
    expect(done.quilt).toMatchObject({ unit: 2, size: 480 });
    expect(done.quilt.patches).toHaveLength(Math.ceil(done.run.callsUsed / 2));
  });

  it('gives agents from an earlier build a block each', async () => {
    const { connectionId } = await team();
    for (const name of ['A', 'B']) await h.addAgent(name, connectionId);
    const file = path.join(h.dataDir, 'togetherness.sqlite');
    for (const table of ['agents', 'run_agents']) for (const column of ['look', 'picture']) h.app.db.raw.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
    const reopened = new Db(file);
    expect(reopened.all('SELECT name, look, picture FROM agents ORDER BY name')).toEqual([
      { name: 'A', look: 0, picture: null }, { name: 'B', look: 1, picture: null },
    ]);
    reopened.close();
  });
});
