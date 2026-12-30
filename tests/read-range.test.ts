import { expect, it } from 'vitest';
import { readRange } from '../server/runner/read-range.js';

it('returns exact ranges and stops only at whole lines', () => {
  const file = 'one\r\ntwo\r\nthree';
  expect(readRange(file, {from_line:2,to_line:2}, 0)).toMatchObject({lines:'2-2 of 3',content:'two\r\n'});
  expect(readRange(file, {}, 1)).toMatchObject({content:'one\r\n',note:'Pass from_line 2 for more.'});
  expect(readRange(file, {from_line:3}, 1)).toMatchObject({content:'three'});
  expect(readRange(file, {to_line:2}, 10)).toMatchObject({content:'one\r\ntwo\r\n'});
  expect(readRange(file, {to_line:4}, 1)).toHaveProperty('error');
  expect(readRange(file, {from_line:0}, 1)).toHaveProperty('error');
  expect(readRange('', {}, 1)).toMatchObject({content:''});
  expect(readRange('x'.repeat(50000),{},10)).toMatchObject({content:'x'.repeat(50000)});
});
