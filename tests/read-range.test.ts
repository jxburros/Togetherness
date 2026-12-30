import fs from 'node:fs';
import path from 'node:path';
import { harness, runEnded } from './helpers.js';
import { call, does, script, resultsOf } from './script.js';
import { expect, it } from 'vitest';
import { readRange } from '../server/runner/read-range.js';

it('returns exact ranges and stops only at whole lines', () => {
  const file = 'one\r\ntwo\r\nthree';
  expect(readRange(file, {from_line:2,to_line:2}, 0)).toMatchObject({lines:'2-2 of 3',content:'two\r\n'});

it('tracks repeated text by holder, range and revision, including calls in the same response', async () => {
  const content = 'a'.repeat(4100)+'\n'+'b'.repeat(4100);
  const read = (args = {}) => call('read_file',{path:'a.txt',...args});
  const h = await harness({brain:script({Ada:[
    does(read({to_line:1}),read({to_line:1}),read(),read({from_line:2}),read({again:true})),
    req => does(call('edit_file',{path:'a.txt',base_revision:JSON.parse(String(req.messages.at(-1)?.content)).revision,edits:[{old_text:'bbb',new_text:'cc',replace_all:true}]}),read()),
    does(call('write_file',{path:'b.txt',content}),call('read_file',{path:'b.txt'})),
  ]})});
  try {
    fs.writeFileSync(path.join(h.folder,'a.txt'),content);
    const ada=await h.addAgent('Ada',await h.addConnection('Fake'));
    const {id}=await h.api('POST','/runs',{agentIds:[ada],directive:'Read',folder:h.folder});
    await runEnded(h,id);
    const r=await resultsOf(h,id,'Ada');
    expect(r[0].lines).toBe('1-1 of 2');
    expect(r[1].unchanged).toBe(true);
    expect(r[2].content).toBe(content);
    expect(r[3].unchanged).toBe(true);
    expect(r[4].content).toBe(content);
    expect(r[5].ok).toBe(true);
    expect(r[6].content).toContain('cc');
    expect(r[8].unchanged).toBe(true);
  } finally { await h.close(); }
});
  expect(readRange(file, {}, 1)).toMatchObject({content:'one\r\n',note:'Pass from_line 2 for more.'});
  expect(readRange(file, {from_line:3}, 1)).toMatchObject({content:'three'});
  expect(readRange(file, {to_line:2}, 10)).toMatchObject({content:'one\r\ntwo\r\n'});
  expect(readRange(file, {to_line:4}, 1)).toHaveProperty('error');
  expect(readRange(file, {from_line:0}, 1)).toHaveProperty('error');
  expect(readRange('', {}, 1)).toMatchObject({content:''});
  expect(readRange('x'.repeat(50000),{},10)).toMatchObject({content:'x'.repeat(50000)});
});
