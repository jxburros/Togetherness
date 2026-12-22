// Builds release/Togetherness-Setup-<version>.exe from the zip that `npm run package`
// made, plus Node.js for Windows. Needs NSIS (makensis) on the PATH; works on Linux too.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unzipTo } from '../dist/server/zip.js';

// The Node.js that ships in the installer. In-app updates do not replace it.
// The checksum is from https://nodejs.org/dist/v<version>/SHASUMS256.txt; change both together.
const NODE = { version: '22.24.0', sha256: '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366' };

const root = path.dirname(import.meta.dirname);
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const output = path.join(root, 'release', `Togetherness-Setup-${version}.exe`);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'togetherness-installer-'));
try {
  unzipTo(fs.readFileSync(path.join(root, 'release', `Togetherness-${version}.zip`)), temp);
  const stage = path.join(temp, 'Togetherness');

  const name = `node-v${NODE.version}-win-x64`;
  const response = await fetch(`https://nodejs.org/dist/v${NODE.version}/${name}.zip`);
  if (!response.ok) throw new Error(`nodejs.org answered ${response.status} for ${name}.zip`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (crypto.createHash('sha256').update(archive).digest('hex') !== NODE.sha256) throw new Error(`${name}.zip does not match its checksum`);
  unzipTo(archive, path.join(temp, 'node'), `${name}/`);
  fs.mkdirSync(path.join(stage, 'runtime'));
  for (const file of ['node.exe', 'LICENSE']) fs.copyFileSync(path.join(temp, 'node', file), path.join(stage, 'runtime', file));

  fs.rmSync(output, { force: true });
  const defines = { VERSION: version, STAGE: stage, ICON: path.join(root, 'packaging', 'windows', 'icon.ico'), OUTPUT: output };
  execFileSync('makensis', ['-V2', '-WX', ...Object.entries(defines).map(([key, value]) => `-D${key}=${value}`), path.join(root, 'packaging', 'windows', 'installer.nsi')], { stdio: 'inherit' });
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log(`${path.relative(root, output)}: ${(fs.statSync(output).size / 1e6).toFixed(1)} MB`);
