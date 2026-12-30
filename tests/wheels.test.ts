import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { compatibleWheel, prepareWheels } from '../server/wheels.js';

it('selects a compatible prebuilt wheel, checks its hash and shares dependencies', async () => {
  const tags = ['cp312-cp312-win_amd64', 'py3-none-any'];
  expect(compatibleWheel('sample-1-py2.py3-none-any.whl',new Set(tags))).toBe(true);
  expect(compatibleWheel('sample-1-cp312-cp312-win_arm64.whl',new Set(tags))).toBe(false);
  const bytes = 'fixture-wheel';
  let digest = createHash('sha256').update(bytes).digest('hex');
  const get = async (url: unknown) => {
    if (String(url).startsWith('https://files.pythonhosted.org/')) return new Response(bytes);
    const name = String(url).split('/').at(-2);
    const filename = name+'-1.0-cp312-cp312-win_amd64.whl';
    const wheel = {filename,url:'https://files.pythonhosted.org/'+filename,size:bytes.length,digests:{sha256:digest},upload_time_iso_8601:'2020-01-01',packagetype:'bdist_wheel'};
    return Response.json({releases:{'1.0':[wheel],'2.0':[{...wheel,yanked:true}]}});
  };
  const files=await prepareWheels(['numpy','scipy'],tags,get as typeof fetch);
  expect(files.map(f=>f.path)).toEqual(['wheels/numpy-1.0-cp312-cp312-win_amd64.whl','wheels/scipy-1.0-cp312-cp312-win_amd64.whl']);
  digest='wrong';
  await expect(prepareWheels(['numpy'],tags,get as typeof fetch)).rejects.toThrow(/Checksum/);
  await expect(prepareWheels(['unlisted'],tags,get as typeof fetch)).rejects.toThrow(/No automatic/);
});
