import { it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { bundle } from '../server/offline-bundle.js';
import { tempDir } from './helpers.js';
// @ts-expect-error Standalone Node runner.
import { Runner } from '../runner/togetherness-runner.mjs';

const source = (name: string, text: string) => ({path:name, bytes:Buffer.byteLength(text), read:()=>Buffer.from(text)});
it('verifies manual transfers completely before staging any cache entries', async () => {
  const root = tempDir('bundle');
  const runner = new Runner(root);
  const name = 'go/example.com/!cache/@v/v1.0.0.mod';
  const file = path.join(root, 'modules.tgpack');
  const data = Buffer.concat([...bundle([source(name,'module example'),source('go/example.com/!cache/@v/list','v1.0.0')])]);
  fs.writeFileSync(file,data.subarray(0,-1));
  await expect(runner.importBundle(file)).rejects.toThrow(/Incomplete/);
  expect(fs.existsSync(path.join(runner.packs,name))).toBe(false);
  fs.writeFileSync(file,data);
  expect(await runner.importBundle(file)).toBe(2);
  expect(fs.readFileSync(path.join(runner.packs,name),'utf8')).toEqual('module example');
  const corrupt = Buffer.concat([...bundle([source(name,'tampered')])]);
  corrupt[corrupt.length-1] ^= 1;
  fs.writeFileSync(file,corrupt);
  await expect(runner.importBundle(file)).rejects.toThrow(/checksum/);
  expect(fs.readFileSync(path.join(runner.packs,name),'utf8')).toEqual('module example');
  for (const bad of ['go/../escape','cargo/a\\b','wheels/setup.py','envs/python.exe']) {
    fs.writeFileSync(file, Buffer.concat([...bundle([source(bad,'bad')])]));
    await expect(runner.importBundle(file)).rejects.toThrow(/Invalid bundle member/);
  }
});

it('passes only verified offline wheel files to the installer', async () => {
  const root = tempDir('manual-wheels');
  const runner = new Runner(root);
  const file = path.join(root, 'python.tgpack');
  const name = 'wheels/sample-1.0-py3-none-any.whl';
  fs.writeFileSync(file, Buffer.concat([...bundle([source(name,'wheel fixture')])]));
  let received;
  runner.installWheels = async (files: unknown) => { received = files; };
  await runner.importBundle(file);
  expect(received).toEqual([[name,expect.stringMatching(/^[a-f0-9]{64}$/)]]);
});
