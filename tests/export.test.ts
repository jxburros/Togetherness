import { replay, prompt, study } from '../scripts/study.js';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { teamBrain, type Brain } from '../server/fake-provider.js';
import { unzipTo } from '../server/zip.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const brain: Brain = (request) => {
  const reply = teamBrain(request);
  if (reply.toolCalls?.some((call) => call.name === 'write_file')) reply.toolCalls.unshift({ name: 'diary', arguments: { entry: 'DIARY-WORDS' } });
  return reply;
};

async function run(ids: string[], extra: Record<string, unknown> = {}) {
  const { id } = await h!.api<{ id: string }>('POST', '/runs', { directive: 'Build a page.', agentIds: ids, folder: tempDir('work'), diary: true, ...extra });
  return runEnded(h!, id);
}

async function team() {
  h = await harness({ brain });
  const connection = await h.addConnection('Fake');
  return [await h.addAgent('Ada', connection, 'ADA-INSTRUCTIONS'), await h.addAgent('Bo', connection)] as const;
}

const get = (route: string) => fetch(`${h!.app.url}/api${route}`);

/** The files of a zipped export, by their path inside its folder. */
async function files(route: string): Promise<Map<string, string>> {
  const response = await get(route);
  expect(response.headers.get('content-type')).toBe('application/zip');
  const out = tempDir('export');
  unzipTo(Buffer.from(await response.arrayBuffer()), out);
  const top = path.join(out, fs.readdirSync(out)[0]!);
  return new Map((fs.readdirSync(top, { recursive: true }) as string[]).filter((name) => fs.statSync(path.join(top, name)).isFile())
    .map((name) => [name.replaceAll('\\', '/'), fs.readFileSync(path.join(top, name), 'utf8')]));
}
const text = (all: Map<string, string>) => [...all.values()].join('\n');

describe('exporting parts of a run', () => {
  it('replays trims, dropped turns, cut-off replies and a team brought back', async () => {
    const read={name:'read_file',arguments:{path:'big.txt'}};
    const finish=(action:string)=>({name:'finish_turn',arguments:{action}});
    const context={status:400,error:{code:'context_length_exceeded',message:'maximum context length exceeded'}};
    const replies=[
      {toolCalls:[read,finish('continue')]},
      context, context,
      {truncated:true,text:'part...',toolCalls:[read]},
      {toolCalls:[read,finish('wait')]},
      {toolCalls:[finish('wait')]},
    ];
    h=await harness({brain:()=>replies.shift()??{toolCalls:[finish('wait')]}});
    fs.writeFileSync(path.join(h.folder,'big.txt'),'Long file.\n'.repeat(500));
    const ada=await h.addAgent('Ada',await h.addConnection('Fake'));
    const {id}=await h.api('POST','/runs',{directive:'Read.',agentIds:[ada],folder:h.folder});
    await runEnded(h,id);
    await h.api('POST','/runs/'+id+'/reassemble',{body:'Read again.'});
    await runEnded(h,id);
    const data=JSON.parse((await files('/runs/'+id+'/export')).get('run.json')!);
    const calls=[...replay(data,data.agents[0],0)];
    expect(data.transcript.filter((r:any)=>r.kind==='change').map((r:any)=>r.content.action)).toEqual(['trim','drop turns','restart']);
    expect(calls.some(c=>c.reply?.content.truncated)).toBe(true);
    expect(calls.map(c=>prompt(c).messages)).toEqual(h.fake.requests.map(r=>r.messages));
  });

  it('replays actual provider requests and makes identical studies', async () => {
    const ids = await team();
    const {run:{id}}=await run([...ids]);
    const exported=await files('/runs/'+id+'/export');
    const data=JSON.parse(exported.get('run.json')!);
    expect(data.run.appVersion).toMatch(/^\d+\./);
    for(const [i,agent] of data.agents.entries()){
      const calls=[...replay(data, agent, i)];
      const actual=h!.fake.requests.filter(r=>String(r.messages[0]?.content).includes('You are '+agent.name));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.map(c=>prompt(c).messages)).toEqual(actual.map(r=>r.messages));
    }
    const a=tempDir('study'),b=tempDir('study');
    await study(data,a);
    await study(data,b);
    for(const name of ['study.md','corpus.jsonl','analysis.json']) expect(fs.readFileSync(path.join(a,name))).toEqual(fs.readFileSync(path.join(b,name)));
  });
  it('holds only what was chosen, inside the report and the data too', async () => {
    const { run: { id } } = await run([...await team()]);
    const offered = await h!.api('GET', `/runs/${id}/export/parts`);
    expect(offered.map((part: any) => part.key)).toEqual(['report', 'data', 'handoffs', 'board', 'diary', 'changes', 'files', 'transcripts', 'log']);

    const everything = await files(`/runs/${id}/export`);
    expect(everything.get('report.html')).toContain('DIARY-WORDS');
    expect([...everything.keys()]).toEqual(expect.arrayContaining(['README.txt', 'run.json', 'handoffs.md', 'board.md', 'diary.md', 'log.md', 'transcripts/01-ada.md']));

    const some = await files(`/runs/${id}/export?parts=report,data,board`);
    expect([...some.keys()].sort()).toEqual(['README.txt', 'board.md', 'report.html', 'run.json']);
    expect(text(some)).not.toContain('DIARY-WORDS');
    expect(some.get('README.txt')).not.toContain('diary.md');
    const data = JSON.parse(some.get('run.json')!);
    expect(data.parts).toEqual(['report', 'data', 'board']);
    expect(data.posts.length).toBeGreaterThan(0);
    for (const key of ['diary', 'handoffs', 'transcript', 'changes', 'activity', 'requests']) expect(data).not.toHaveProperty(key);
    expect(data.agents[0]).not.toHaveProperty('secret');
    expect(some.get('report.html')).not.toContain('<h2>Handoff</h2>');
  });

  it('sends one document as it is, and refuses what it does not know', async () => {
    const { run: { id } } = await run([...await team()]);
    const diary = await get(`/runs/${id}/export?parts=diary`);
    expect(diary.headers.get('content-type')).toMatch(/^text\/markdown/);
    expect(diary.headers.get('content-disposition')).toMatch(/^attachment; filename="togetherness-[\d-]+-diary\.md"$/);
    expect(await diary.text()).toContain('DIARY-WORDS');
    expect((await get(`/runs/${id}/export?parts=`)).status).toBe(400);
    expect((await get(`/runs/${id}/export?parts=diary,secrets`)).status).toBe(400);
    expect((await get(`/runs/${id}/export?parts=cards`)).status).toBe(400);
  });
});

describe('exporting an agent', () => {
  it('gathers what it did across runs, or on one, in the parts chosen', async () => {
    const [ada, bo] = await team();
    const first = await run([ada, bo], { reportCards: true });
    await h!.waitFor(async () => (await h!.api('GET', `/runs/${first.run.id}`)).cards.filter((card: any) => card.status === 'answered').length === 2, 'cards');
    const second = await run([ada, bo]);

    const parts = await h!.api('GET', `/agents/${bo}/export/parts`);
    const count = (key: string) => parts.find((part: any) => part.key === key)?.count;
    expect(count('diary')).toBe(2);
    expect(count('reviews')).toBeGreaterThanOrEqual(2);
    expect(count('notes')).toBeUndefined();

    const all = await files(`/agents/${bo}/export`);
    expect(all.get('diary.md')).toMatch(/## Run 1[\s\S]*DIARY-WORDS[\s\S]*## Run 2[\s\S]*DIARY-WORDS/);
    expect(all.get('reviews-given.md')).toMatch(/Handoff #\d+ by Ada[\s\S]*\*\*approve\*\*[\s\S]*On Ada, in its report card/);
    expect(all.get('posts.md')).toContain('Bo');
    expect([...all.keys()]).toEqual(expect.arrayContaining(['agent.json', 'setup.md', 'transcripts/run-001.md', 'transcripts/run-002.md']));
    // Another agent's instructions are not part of this one's history.
    expect(text(all)).not.toContain('ADA-INSTRUCTIONS');
    const data = JSON.parse(all.get('agent.json')!);
    expect(data).toMatchObject({ format: 'togetherness-agent', version: 1, agent: { name: 'Bo' } });
    expect(data.runs.map((entry: any) => entry.number)).toEqual([1, 2]);
    expect(data.runs[0].posts.every((post: any) => post.authorId === bo)).toBe(true);
    expect((await files(`/agents/${ada}/export?parts=said,data`)).get('reviews-received.md')).toMatch(/Bo on its handoff[\s\S]*Bo, in a report card/);

    const one = await (await get(`/agents/${bo}/export?parts=diary&run=${second.run.id}`)).text();
    expect(one).toContain('## Run 2');
    expect(one).not.toContain('## Run 1');
    expect((await get(`/agents/${bo}/export?run=nope`)).status).toBe(400);

    const [entry] = second.diary.filter((item: any) => item.agentId === bo);
    await h!.api('PATCH', `/diary/${entry.id}`, { hidden: true });
    expect(await (await get(`/agents/${bo}/export?parts=diary`)).text()).not.toContain('## Run 2');
  });
});

describe('exporting an agent whose run is not the first', () => {
  it('uses the numbers of that run for posts, handoffs and pictures, and has all a post answers, marks and prompts', async () => {
    const [ada, bo] = await team();
    const first = await run([ada, bo]);
    const { run: { id }, posts, handoffs } = await run([ada, bo]);
    expect(handoffs[0].uid).not.toBe(handoffs[0].id);
    const db = h!.app.db;
    for (const [runId, image] of [[first.run.id, 'WRONG-PICTURE'], [id, 'RIGHT-PICTURE']]) db.run("INSERT INTO looks (run_id, agent_id, agent_name, path, screen, steps, notes, image, ts, number) VALUES (?, ?, 'Ada', 'index.html', 'phone', '[]', '[]', ?, 1, 1)", runId, ada, Buffer.from(image));
    const [mine, theirs] = [posts.find((one: any) => one.authorId === ada), posts.filter((one: any) => one.authorId === bo)];
    db.run('UPDATE posts SET reply_to = ?, replies_to = ? WHERE id = ?', theirs[0].uid, JSON.stringify(theirs.map((one: any) => one.uid)), mine.uid);
    db.run("INSERT INTO marks (run_id, post_id, author_id, author_name, kind, at, ended_at, ended_why) VALUES (?, ?, ?, 'Ada', 'on_it', 1, 2, 'done')", id, theirs[0].uid, ada);

    const all = await files(`/agents/${ada}/export?run=${id}`);
    expect(theirs.length).toBeGreaterThan(1);
    for (const one of theirs) expect(all.get('posts.md')).toContain(`Answering #${one.id} by Bo`);
    expect(all.get('posts.md')).toContain(`Took on and finished #${theirs[0].id} by Bo`);
    expect(all.get('handoffs.md')).toContain(`### #${handoffs[0].id} (accepted)`);
    expect([...all].filter(([name]) => name.startsWith('looks/')).map(([, data]) => data)).toEqual(['RIGHT-PICTURE']);
    const [data] = JSON.parse(all.get('agent.json')!).runs;
    expect(data.calls.length).toBeGreaterThan(0);
    expect(data.inPrompt.every((item: any) => item.agentId === ada)).toBe(true);

    // What was in the prompts goes with the transcripts, in a run's export too.
    expect(JSON.parse((await files(`/runs/${id}/export`)).get('run.json')!).calls.length).toBeGreaterThan(data.calls.length);
    expect(await (await get(`/runs/${id}/export?parts=data`)).json()).not.toHaveProperty('inPrompt');
  });
});

describe('notes about an agent', () => {
  it('are kept, changed and deleted, and reach no agent and no export that did not ask', async () => {
    const [ada] = await team();
    const { id } = await h!.api('POST', `/agents/${ada}/notes`, { body: '  NOTE-ONE ' });
    await h!.api('POST', `/agents/${ada}/notes`, { body: 'NOTE-TWO' });
    await h!.api('PATCH', `/agent-notes/${id}`, { body: 'NOTE-CHANGED' });
    h!.app.db.run("INSERT INTO agent_tags (agent_id, tag) VALUES (?, 'NOTE-TAG')", ada);
    expect((await h!.api('GET', `/agents/${ada}`)).notes).toMatchObject([{ body: 'NOTE-TWO', changedAt: null }, { body: 'NOTE-CHANGED', changedAt: expect.any(Number) }]);
    await expect(h!.api('POST', `/agents/${ada}/notes`, { body: ' ' })).rejects.toThrow(/Write something/);
    await expect(h!.api('POST', '/agents/nobody/notes', { body: 'x' })).rejects.toThrow(/Unknown agent/);

    const { run: { id: runId } } = await run([ada], { reportCards: true });
    expect(JSON.stringify(h!.fake.requests)).not.toContain('NOTE-');
    expect(text(await files(`/runs/${runId}/export`))).not.toContain('NOTE-');
    expect(text(await files(`/agents/${ada}/export`))).not.toContain('NOTE-');
    expect((await h!.api('GET', `/agents/${ada}/export/parts`)).at(-1)).toMatchObject({ key: 'notes', count: 3, off: true });
    expect(await (await get(`/agents/${ada}/export?parts=notes`)).text()).toMatch(/Tags: NOTE-TAG[\s\S]*NOTE-CHANGED[\s\S]*NOTE-TWO/);

    await h!.api('DELETE', `/agent-notes/${id}`);
    await expect(h!.api('DELETE', `/agent-notes/${id}`)).rejects.toThrow(/no longer exists/);
    expect((await h!.api('GET', `/agents/${ada}`)).notes).toHaveLength(1);
  });

  it('keep a deleted agent findable even if it was never on a run', async () => {
    const [ada, bo] = await team();
    await h!.api('POST', `/agents/${ada}/notes`, { body: 'Too chatty.' });
    for (const id of [ada, bo]) await h!.api('DELETE', `/agents/${id}`);
    expect(await h!.api('GET', '/agents/deleted')).toMatchObject([{ id: ada, runs: 0 }]);
  });
});

describe('exporting every transcript', () => {
  it('has a folder per run, archived ones too, with one file per agent and an index', async () => {
    const [ada, bo] = await team();
    const first = await run([ada, bo]);
    const second = await run([ada]);
    await h!.api('POST', `/runs/${first.run.id}/archive`, { archived: true });

    const response = await get('/transcripts/export');
    expect(response.headers.get('content-disposition')).toMatch(/togetherness-transcripts-\d{4}-\d{2}-\d{2}\.zip/);
    const all = await files('/transcripts/export');
    const one = String(first.run.number).padStart(4, '0');
    const two = String(second.run.number).padStart(4, '0');
    expect([...all.keys()].sort()).toEqual(['README.txt', 'index.md', `runs/${one}/01-ada.md`, `runs/${one}/02-bo.md`, `runs/${two}/01-ada.md`].sort());
    expect(all.get(`runs/${one}/01-ada.md`)).toContain('ADA-INSTRUCTIONS');
    expect(all.get(`runs/${one}/02-bo.md`)).toMatch(/^# Bo \(/);
    const index = all.get('index.md')!;
    expect(index).toContain('3 transcripts from 2 runs');
    expect(index).toContain('Asked: Build a page.');
    expect(index.indexOf(`runs/${one}/`)).toBeLessThan(index.indexOf(`runs/${two}/`));
  });

  it('gives the index alone when no run has a transcript', async () => {
    h = await harness({ brain });
    const response = await get('/transcripts/export');
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('0 transcripts from 0 runs');
  });
});
