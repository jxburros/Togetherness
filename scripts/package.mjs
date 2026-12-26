// Builds release/Togetherness-<version>.zip from an existing `npm run build`.
// The runtime dependencies are plain JavaScript, so one package serves every platform.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { zip } from '../dist/server/zip.js';

const root = path.dirname(import.meta.dirname);
const at = (...parts) => path.join(root, ...parts);
const { version } = JSON.parse(fs.readFileSync(at('package.json'), 'utf8'));
const stage = at('release', 'Togetherness');
const app = path.join(stage, 'versions', version);

fs.rmSync(at('release'), { recursive: true, force: true });
fs.mkdirSync(app, { recursive: true });
for (const name of ['package.json', 'package-lock.json', 'README.md', 'LICENSE', 'catalog', 'runner', 'dist']) fs.cpSync(at(name), path.join(app, name), { recursive: true });
execFileSync('npm', ['ci', '--omit=dev', '--omit=optional', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: app, stdio: 'inherit', shell: process.platform === 'win32' });
for (const name of ['launcher.mjs', 'Togetherness.cmd', 'Togetherness-Server.cmd']) fs.copyFileSync(at('packaging', name), path.join(stage, name));
fs.writeFileSync(path.join(stage, 'current.json'), `${JSON.stringify({ version })}\n`);

// pdf.js ships several builds and a viewer; the app opens PDFs with only these.
const pdfjs = path.join(app, 'node_modules', 'pdfjs-dist');
for (const name of fs.readdirSync(pdfjs)) if (!['build', 'cmaps', 'iccs', 'standard_fonts', 'wasm', 'package.json', 'LICENSE'].includes(name)) fs.rmSync(path.join(pdfjs, name), { recursive: true });
for (const name of fs.readdirSync(path.join(pdfjs, 'build'))) if (!name.endsWith('.min.mjs')) fs.rmSync(path.join(pdfjs, 'build', name));

// The compiler that checks and translates agents' code: only itself and its descriptions of the language.
const compiler = path.join(app, 'node_modules', 'typescript-js');
for (const name of fs.readdirSync(compiler)) if (!['lib', 'package.json', 'LICENSE.txt', 'ThirdPartyNoticeText.txt'].includes(name)) fs.rmSync(path.join(compiler, name), { recursive: true });
for (const name of fs.readdirSync(path.join(compiler, 'lib'))) if (name !== 'typescript.js' && !/^lib\..*\.d\.ts$|^lib\.d\.ts$/.test(name)) fs.rmSync(path.join(compiler, 'lib', name), { recursive: true });

const entries = [];
(function walk(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) {
      if (item.name !== '.bin') walk(file);
      continue;
    }
    if (!item.isFile()) throw new Error(`Not a regular file: ${file}`);
    if (item.name.endsWith('.node')) throw new Error(`A native module would tie the package to one platform: ${file}`);
    if (/\.(map|d\.[cm]?ts)$/.test(item.name) && path.dirname(file) !== path.join(compiler, 'lib')) continue;
    entries.push({ name: path.relative(path.dirname(stage), file).split(path.sep).join('/'), data: fs.readFileSync(file) });
  }
})(stage);
const output = at('release', `Togetherness-${version}.zip`);
fs.writeFileSync(output, zip(entries));
fs.rmSync(stage, { recursive: true, force: true });
console.log(`${path.relative(root, output)}: ${entries.length} files, ${(fs.statSync(output).size / 1e6).toFixed(1)} MB`);
