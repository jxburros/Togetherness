#!/usr/bin/env node
/**
 * Runs commands for Togetherness on a computer of its own: a virtual machine or
 * a PC next to the one Togetherness is on. This one file is all that has to be
 * there, with Node.js 22 or newer.
 *
 *   node togetherness-runner.mjs                 start, and show the pairing code
 *   node togetherness-runner.mjs --port 47400    listen on another port
 *   node togetherness-runner.mjs --listen 10.0.0.2   only on this address
 *   node togetherness-runner.mjs --dir ~/runner  keep its files somewhere else
 *   node togetherness-runner.mjs --new-code      make a new pairing code
 *
 *   node togetherness-runner.mjs --python-profile python.json
 *   node togetherness-runner.mjs --import-bundle togetherness-go.tgpack
 *
 * It only ever answers. It starts no connection, needs no internet and knows no
 * API key. Everything between the two computers is encrypted with the pairing
 * code, and whoever does not have the code gets no further than the handshake.
 *
 * Each agent works in a folder of its own in here, a copy that Togetherness
 * brings up to date before a command. What a command leaves behind, such as
 * build caches, stays for the next one.
 */
import { execFile, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

export const PROTOCOL = 1;
export const VERSION = '1.2.0';
export const DEFAULT_PORT = 47400;
const CIPHERS = 'ECDHE-PSK-CHACHA20-POLY1305:ECDHE-PSK-AES256-CBC-SHA384';
const IDENTITY = 'togetherness';
const MAX_HEADER = 16 * 1024 * 1024;
const MAX_BODY = 64 * 1024 * 1024;
const MAX_LISTED = 5000;
/** Made by builds and package managers. Looked into by nobody, and never sent back. */
const SKIPPED = new Set(['.git', 'node_modules', 'target', '.venv', 'venv', '__pycache__', '.pytest_cache', '.mypy_cache', '.gradle', '.next', '.cache']);
const WINDOWS = process.platform === 'win32';
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

// ---- the pairing code ----

/** 25 characters of 32 kinds: 125 bits, so it cannot be guessed. */
export const newCode = () => [...crypto.randomBytes(25)].map((byte, index) => `${index && index % 5 === 0 ? '-' : ''}${ALPHABET[byte % 32]}`).join('');
/** As it was typed, in small letters or without the dashes. Null when it cannot be one. */
export function readCode(text) {
  const plain = String(text ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return plain.length === 25 && [...plain].every((letter) => ALPHABET.includes(letter)) ? plain : null;
}
export const keyOf = (code) => crypto.scryptSync(readCode(code) ?? '', 'togetherness-runner-v1', 32);
/** Both ends of the connection. A key both know takes the place of certificates, so there is nothing to click away. */
export const tlsOptions = (key) => ({ ciphers: CIPHERS, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', key });
export const clientOptions = (code) => { const psk = keyOf(code); return { ciphers: CIPHERS, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', pskCallback: () => ({ psk, identity: IDENTITY }), checkServerIdentity: () => undefined }; };

// ---- messages: the length of a header, the header as JSON, and as many bytes as it says ----

export function send(socket, header, body = null) {
  const head = Buffer.from(JSON.stringify(body ? { ...header, bytes: body.length } : header));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(head.length);
  return new Promise((resolve, reject) => { socket.write(body ? Buffer.concat([size, head, body]) : Buffer.concat([size, head]), (error) => (error ? reject(error) : resolve())); });
}

export async function* receive(socket, { maxHeader = MAX_HEADER, maxBody = MAX_BODY } = {}) {
  let chunks = [];
  let have = 0;
  const source = socket[Symbol.asyncIterator]();
  const take = async (count) => {
    while (have < count) {
      const { value, done } = await source.next();
      if (done) return null;
      chunks.push(value);
      have += value.length;
    }
    const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
    chunks = [all.subarray(count)];
    have -= count;
    return all.subarray(0, count);
  };
  for (;;) {
    const size = await take(4);
    if (!size) return;
    const length = size.readUInt32BE();
    if (length > maxHeader) throw new Error('A message is too long.');
    const head = await take(length);
    if (!head) return;
    const header = JSON.parse(head.toString('utf8'));
    let body = null;
    if (header.bytes !== undefined) {
      if (!Number.isInteger(header.bytes) || header.bytes < 0 || header.bytes > maxBody) throw new Error('A file is too large.');
      body = header.bytes ? await take(header.bytes) : Buffer.alloc(0);
      if (!body) return;
    }
    yield { header, body };
  }
}

export const hashOf = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** Only the home network, the cable and this computer itself. */
export function isNear(address) {
  const plain = String(address ?? '').replace(/^::ffff:/, '').replace(/%.*$/, '');
  if (net.isIPv4(plain)) {
    const [a, b] = plain.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  return plain === '::1' || /^f[cd]/i.test(plain) || /^fe[89ab]/i.test(plain);
}

// ---- the machine ----

/** The first line a program prints about its version. Null where it is missing, fails or takes too long. */
const inspect = (command, args, env) => new Promise((resolve) => {
  execFile(command, args, { env, encoding: 'utf8', timeout: 10_000, windowsHide: true }, (error, stdout, stderr) => resolve(error ? null : `${stdout}${stderr}`.trim().split('\n')[0].trim()));
}).catch(() => null);
const TOOLS = [['node', ['--version']], ['npm', ['--version']], [WINDOWS ? 'python' : 'python3', ['--version']], ['go', ['version']], ['cargo', ['--version']], ['rustc', ['--version']], ['git', ['--version']], ['gcc', ['--version']], ['make', ['--version']], ['java', ['-version']], ['dotnet', ['--version']]];

// Each entry is [name, interface, location, executable or import, offline setup].
export const catalog = [
  ["Vixl","MCP server","Workspace","vixl","Use offline fonts and a run-local design folder"],
  ["Writers Room","MCP server","Workspace","writers-room","Sync the project journal between agent copies"],
  ["ByAuthorX","MCP server","Workspace","byax-mcp","Start headless and allow .byax outputs"],
  ["Puppeteer","MCP server","Workspace","puppet","Use a run-local show database with one writer and JSON exports"],
  ["Song Stencil","CLI","Workspace","songstencil","Include score validation and conversion reports"],
  ["CardSpoke","CLI","Workspace","cardspoke","Use a fresh notebook per run, never the personal profile"],
  ["Web search","Search API","Host","brave","Reuse a configured search provider or connect one"],
  ["OpenAlex","Research API","Host","openalex","Use the OpenAlex endpoint and reuse a saved key or prompt once if needed"],
  ["Package manager","Offline CLI","Workspace","npm","Detect package formats from project files and use staged caches only"],
  ["Calc MCP","MCP server","Workspace","calc-mcp","Check exact arithmetic"],
  ["GNU Units MCP","MCP server","Workspace","gnu-units-mcp","Bundle the units database"],
  ["Time MCP","MCP server","Workspace","mcp-server-time","Use the host’s time zone as the default"],
  ["Pint","Python library","Workspace","pint","Include unit definitions"],
  ["NetworkX","Python library","Workspace","networkx","Check a sample shortest path"],
  ["qsv","CLI","Workspace","qsv","Enable local CSV operations"],
  ["DuckDB","Database CLI","Workspace","duckdb","Include approved extensions offline"],
  ["SQLite","Database CLI","Workspace","sqlite3","Use a run-local database"],
  ["NumPy","Python library","Workspace","numpy","Check array operations"],
  ["SciPy","Python library","Workspace","scipy","Resolve compatible NumPy binaries"],
  ["Pandas","Python library","Workspace","pandas","Use the managed Python environment"],
  ["Polars","Python library","Workspace","polars","Match the machine’s CPU features"],
  ["Matplotlib","Python library","Workspace","matplotlib","Use a headless PNG renderer"],
  ["MCP Visual Chart","MCP server","Workspace","mcp-visual-chart","Disable viewer launch and constrain chart output paths"],
  ["SimPy","Python library","Workspace","simpy","Run a sample event"],
  ["PyBullet","Python library","Workspace","pybullet","Use headless physics mode"],
  ["OpenSpiel","Python library","Workspace","pyspiel","Load a bundled sample game"],
  ["Graphviz","CLI","Workspace","dot","Include the dot renderer and fonts"],
  ["Mermaid MCP","MCP server","Workspace","mermaid-mcp","Check syntax using bundled references"],
  ["Mermaid CLI","CLI","Workspace","mmdc","Reuse workspace Chromium for rendering"],
  ["OpenCV","Python library","Workspace","cv2","Use the headless build"],
  ["Blender","Application / CLI","Workspace","blender","Use background rendering with CPU fallback"],
  ["OpenSCAD","Application / CLI","Workspace","openscad","Test a headless mesh export"],
  ["FreeCAD","Application / CLI","Workspace","FreeCADCmd","Detect the console executable and test a model export"],
  ["Godot","Game engine","Workspace","godot","Match offline export templates to the engine version"],
  ["FFmpeg","CLI","Workspace","ffmpeg","Include ffprobe and report available codecs"],
  ["SoX","CLI","Workspace","sox","Check local audio formats"],
  ["FluidSynth","Synthesizer CLI","Workspace","fluidsynth","Locate a licensed SoundFont or ask for one file"],
  ["Microsoft MarkItDown","MCP server","Workspace","markitdown-mcp","Accept workspace files only and disable URL retrieval"],
  ["Vale","CLI","Workspace","vale","Bundle a default local style"],
  ["LanguageTool","Local service","Workspace","languagetool","Use a private workspace process and bundled language data"],
  ["Hunspell","CLI","Workspace","hunspell","Select a dictionary from the project language"],
  ["WordNet","Lexical database","Workspace","wn","Bundle corpus data and a local lookup adapter"],
  ["Pandoc","CLI","Workspace","pandoc","Enable local format conversion"],
  ["PyMuPDF","Python library","Workspace","pymupdf","Check text extraction on a sample PDF"],
  ["Tesseract","OCR CLI","Workspace","tesseract","Preload language data for the default language"],
  ["LaTeX","Typesetting CLI","Workspace","pdflatex","Use an offline TeX distribution with automatic downloads disabled"],
  ["Typst","Typesetting CLI","Workspace","typst","Cache fonts and approved packages"],
  ["Calibre","CLI","Workspace","ebook-convert","Detect ebook-convert and use a temporary profile"],
  ["Apache Tika","Java CLI","Workspace","tika","Include a compatible Java runtime and local parsers"],
  ["Bash","Shell","Workspace","bash","Detect Bash inside the runner environment"],
  ["PowerShell","Shell","Workspace","pwsh","Detect pwsh and launch without profiles"],
  ["Python","Runtime","Workspace","python3","Create an isolated environment from offline wheels"],
  ["Node.js","Runtime","Workspace","node","Separate project execution from the runner’s own Node installation"],
  ["Rust","Toolchain","Workspace","cargo","Include rustc, Cargo and the offline crate cache"],
  ["Go","Toolchain","Workspace","go","Use the staged module cache with network lookups disabled"],
  [".NET","SDK / runtime","Workspace","dotnet","Match project SDK requirements and use a local NuGet feed"],
  ["GCC","Compiler","Workspace","gcc","Include matching headers and linker"],
  ["Clang","Compiler","Workspace","clang","Include compatible system libraries and linker"],
  ["Git","Version control CLI","Workspace","git","Initialize disposable local history without host remotes or credentials"],
  ["Playwright","Browser automation","Workspace","playwright","Match browser binaries to the installed Playwright release"],
  ["Chromium","Browser","Workspace","chromium","Launch headless with a fresh profile and browser sandbox enabled"],
  ["pytest","Python test runner","Workspace","pytest","Install into the project environment"],
  ["Vitest","Node test runner","Workspace","vitest","Use the project’s locked version if available"],
  ["Tree-sitter","Parser library","Workspace","tree_sitter","Bundle grammars for detected project languages"],
  ["Ruff","CLI","Workspace","ruff","Check and format Python files"],
  ["Biome","CLI","Workspace","biome","Detect the workspace platform binary"],
  ["Prettier","CLI","Workspace","prettier","Use local formatters and staged plugins"],
  ["ShellCheck","CLI","Workspace","shellcheck","Check a sample shell script"],
  ["JSON Schema validator","Validator library","Workspace","ajv","Use Ajv with local schema references"],
  ["axe-core","Browser library","Workspace","axe-core","Inject into a workspace test page through Playwright"],
  ["Lighthouse","CLI","Workspace","lighthouse","Audit a workspace-local page using Chromium"],
].map(([name,kind,location,program,setup])=>({
  id: name.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_|_$/g,''),
  revision:1, name,kind,location,program,setup, platforms:['win32','linux','darwin'],
}));

const samples = {
  pint: "assert pint.UnitRegistry()('1 m').to('cm').magnitude==100",
  networkx: "assert networkx.shortest_path(networkx.path_graph(3),0,2)==[0,1,2]",
  numpy: "assert numpy.arange(4).sum()==6",
  scipy: "from scipy.linalg import det; assert det([[1.,0.],[0.,1.]])==1.",
  pandas: "assert pandas.Series([1,2]).sum()==3",
  polars: "assert polars.Series([1,2]).sum()==3",
  matplotlib: "matplotlib.use('Agg'); import matplotlib.pyplot as p; p.plot([0,1]); p.savefig('check.png')",
  simpy: "e=simpy.Environment(); e.run(until=e.timeout(1)); assert e.now==1",
  pybullet: "pybullet.connect(pybullet.DIRECT); pybullet.stepSimulation(); pybullet.disconnect()",
  pyspiel: "assert pyspiel.load_game('tic_tac_toe').num_players()==2",
  cv2: "import numpy; assert cv2.imencode('.png',numpy.zeros((2,2),dtype='uint8'))[0]",
  pymupdf: "d=pymupdf.open(); p=d.new_page(); p.insert_text((72,72),'ok'); assert 'ok' in p.get_text()",
  tree_sitter: "tree_sitter.Parser()",
};
const probes = {
  node:['-e',"if(require('node:fs').readFileSync('test.md','utf8')!=='# Test') process.exit(1); console.log(process.version)"],
  python3:['-I','-c',"import json,platform; assert json.load(open('test.json'))['value']==42; print(platform.python_version())"],
  qsv:['count','test.csv'],prettier:['--check','test.js'],biome:['check','test.js'],ruff:['check','test.py'],
  'ebook-convert':['source.html','test.epub'], FreeCADCmd:['model.py'],
  cargo:['--offline','check','--quiet'], go:['tool','compile','-o','test-go','test.go'],
  dotnet:['--list-sdks'],tika:['--text','source.html'],dot:['-Tsvg','test.dot','-o','graph.svg'],
  songstencil:['--help'], ffmpeg:['-hide_banner','-codecs'], sox:['--help'], tesseract:['--list-langs'],
  duckdb:[':memory:', 'select 2+2'], sqlite3:[':memory:', 'select 2+2'], hunspell:['-D'],
  bash:['--noprofile','--norc','-c','echo "$BASH_VERSION"'], pwsh:['-NoProfile','-Command','$PSVersionTable.PSVersion.ToString()'],
  git:['init','--quiet'], godot:['--headless','--version'], blender:['--background','--factory-startup','--python-exit-code','1','--python-expr',"import bpy,os; bpy.ops.mesh.primitive_cube_add(); bpy.ops.wm.save_as_mainfile(filepath=os.path.abspath('check.blend'))"],
  chromium:['--headless','--disable-background-networking','--user-data-dir=profile','--dump-dom','about:blank'],
  shellcheck:['check.sh'], openscad:['-o','test.stl','test.scad'], pdflatex:['-no-shell-escape','-interaction=batchmode','test.tex'],
  typst:['compile','test.typ'], pandoc:['test.md','-o','test.html'], mmdc:['-i','test.mmd','-o','test.svg'],
  gcc:['-fsyntax-only','test.c'],clang:['-fsyntax-only','test.c'],wn:['dog','-synsn'],
  playwright:['-e',"const p=require('playwright');(async()=>{const b=await p.chromium.launch({chromiumSandbox:true});await b.close()})()"],
  ajv:['-e',"if(!new (require('ajv'))().validate({type:'integer'},2))process.exit(1)"],
  'axe-core':['-e',"const p=require('playwright');(async()=>{const b=await p.chromium.launch({chromiumSandbox:true});const t=await b.newPage();await t.addScriptTag({content:require('axe-core').source});await t.evaluate(()=>axe.run());await b.close()})()"],
};
const prefixes = {
  vixl:['mcp','--workspace','.', '--offline'], 'writers-room':['mcp','--folder','.'], puppet:['mcp','--db','.cache/catalog/show.db'],
  blender:['--background','--factory-startup'], godot:['--headless'], pwsh:['-NoProfile','-NonInteractive'],
  bash:['--noprofile','--norc'], chromium:['--headless','--disable-background-networking','--user-data-dir=.browser-profile'],
  pdflatex:['-no-shell-escape'], cargo:['--offline'], dotnet:[], pytest:['-m','pytest'],
};
function executable(names, env) {
  for (const name of names) for (const folder of (env.PATH ?? env.Path ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(folder) || (WINDOWS && /[\\/]WindowsApps[\\/]?$/i.test(folder))) continue;
    for (const suffix of WINDOWS ? ['.exe','.com'] : ['']) {
      const file=path.join(folder,name+suffix);
      try { if (fs.statSync(file).isFile()) { fs.accessSync(file,fs.constants.X_OK); return file; } } catch {}
    }
  }
}

function preset(entry, env, folder) {
  const p=entry.program;
  const python=Object.hasOwn(samples,p) || p==='pytest' || p==='python3';
  const node=['ajv','axe-core','playwright'].includes(p);
  const names=python ? (WINDOWS ? ['python','python3']:['python3','python']) : node?['node']:
    p==='chromium'?['chromium','chromium-browser','google-chrome']:p==='FreeCADCmd'?['FreeCADCmd','freecadcmd']:[p];
  let file=python && env.TOGETHERNESS_PYTHON ? env.TOGETHERNESS_PYTHON : executable(names,env);
  // Node installs .cmd shims on Windows. Resolve the installed script without a shell.
  let script;
  if (!file && WINDOWS && ['writers-room','puppet','npm','prettier','vitest','mmdc','lighthouse','biome'].includes(p)) {
    const packageName={mmdc:'@mermaid-js/mermaid-cli',biome:'@biomejs/biome',puppet:'puppeteer-studio'}[p]??p;
    for(const folder of (env.Path??env.PATH??'').split(path.delimiter).filter(d=>path.isAbsolute(d))){
      const base=path.join(folder,'node_modules',packageName);
      try {
        const {bin}=JSON.parse(fs.readFileSync(path.join(base,'package.json'),'utf8'));
        const target=path.resolve(base,typeof bin==='string'?bin:bin[p]);
        if(target.startsWith(base+path.sep)&&fs.statSync(target).isFile()){
          script=target;
          file=executable(['node'],env);
          break;
        }
      }catch{}
    }
  }
  if (!file) throw Error('Install '+names.join(' or ')+' on this machine and check again.');
  let prefix=[...(prefixes[p]??[])];
  let check=probes[p]??['--version'];
  if(p==='sqlite3' || p==='duckdb') prefix=['.cache/catalog/work.db'];
  if (Object.hasOwn(samples,p)) {
    check=['-I','-c','import '+p+'; '+samples[p]+'; print(getattr('+p+',"__version__","available"))'];
    prefix=['-I'];
  } else if (p==='pytest') check=['-m','pytest','--version'];
  if (p==='ffmpeg' && !executable(['ffprobe'],env)) throw Error('Install ffprobe alongside FFmpeg.');
  if (p==='cargo' && !executable(['rustc'],env)) throw Error('Install rustc alongside Cargo.');
  if (p==='fluidsynth') {
    const sf=process.env.TOGETHERNESS_SOUNDFONT;
    if(!sf || !fs.existsSync(sf)) throw Error('Set TOGETHERNESS_SOUNDFONT to a licensed .sf2 file on this machine.');
    prefix=['-ni','-a','file',sf];
  }
  if (p==='mcp-server-time') prefix=['--local-timezone='+env.TZ];
  if (p==='npm') {
    if (fs.existsSync(path.join(folder,'Cargo.toml'))) return preset(catalog.find(x=>x.program==='cargo'),env,folder);
    if (fs.existsSync(path.join(folder,'go.mod'))) return preset(catalog.find(x=>x.program==='go'),env,folder);
    prefix=['--offline','--ignore-scripts'];
  }
  if(script) { prefix.unshift(script); check=[script,...check]; }
  return {file, prefix, check, script, identity:script??file};
}

// A new stdio session cannot retain access to a file hidden since the last call.
async function mcp(runner, launch, cwd, env, request, signal) {
  signal.throwIfAborted();
  const [program,args]=runner.shut([launch.file,...launch.prefix]);
  const child=spawn(program,args,{cwd,env,windowsHide:true,detached:!WINDOWS});
  const exited = new Promise(resolve => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  const stop=()=>runner.kill(child);
  const timer=setTimeout(stop,60000);
  signal.addEventListener('abort',stop,{once:true});
  child.stderr.resume();
  child.stdin.on('error',()=>{});
  const send=(id,method,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
  try {
    return await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',()=>reject(Error('MCP server closed before replying. Check its offline setup.')));
      let buffer='',bytes=0,version='';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',chunk=>{
        bytes+=chunk.length;
        if(bytes>4000000) return reject(Error('MCP response too large.'));
        buffer+=chunk;
        while(buffer.includes('\n')){
          const n=buffer.indexOf('\n'),line=buffer.slice(0,n);buffer=buffer.slice(n+1);
          let msg;
          try { msg=JSON.parse(line); } catch { continue; }
          if(msg.error) return reject(Error(String(msg.error.message).slice(0,500)));
          if(msg.id===1) {
            version=String(msg.result?.serverInfo?.version??'MCP');
            send(undefined,'notifications/initialized',{});
            send(2,request?'tools/call':'tools/list',request??{});
          } else if(msg.id===2) resolve({version,result:msg.result});
        }
      });
      send(1,'initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'Togetherness',version:VERSION}});
    });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort',stop);
    // Let a stdio server finish flushing its database before handing the next writer the lock.
    child.stdin.end();
    const force = setTimeout(stop, 500);
    await exited;
    clearTimeout(force);
  }
}

export class Runner {
  constructor(dir) {
    this.dir = path.resolve(dir);
    this.private = path.join(this.dir, 'private');
    this.spaces = path.join(this.dir, 'spaces');
    this.state = path.join(this.dir, 'state');
    this.home = path.join(this.dir, 'home');
    this.packs = path.join(this.dir, 'packs');
    for (const one of [this.dir, this.private, this.state]) fs.mkdirSync(one, { recursive: true, mode: 0o700 });
    for (const one of [this.spaces, this.home, this.packs]) fs.mkdirSync(one, { recursive: true });
    this.walls = this.findWalls();
    /** Commands under way, by space: one at a time in each. */
    this.running = new Map();
    this.writers = new Map();
    this.sent = new Map();
  }

  code(renew = false) {
    const file = path.join(this.private, 'code');
    const kept = !renew && fs.existsSync(file) ? readCode(fs.readFileSync(file, 'utf8')) : null;
    if (kept) return kept.replace(/(.{5})(?=.)/g, '$1-');
    const code = newCode();
    fs.writeFileSync(file, code, { mode: 0o600 });
    return code;
  }

  /**
   * How a command is shut in, on Linux: without any network but its own
   * localhost, unable to see or stop other programs, and unable to read the
   * pairing code. Null where the system does not let that be arranged.
   */
  findWalls() {
    if (process.platform !== 'linux') return null;
    const prelude = 'ip link set lo up 2>/dev/null || true; mount -t tmpfs none "$TOGETHERNESS_PRIVATE" || exit 97; unset TOGETHERNESS_PRIVATE; exec "$@"';
    const walls = ['unshare', '--user', '--map-root-user', '--net', '--pid', '--fork', '--kill-child', '--mount-proc', '--', 'sh', '-c', prelude, 'sh'];
    const ran = spawnSync(walls[0], [...walls.slice(1), 'true'], { timeout: 10_000, env: { PATH: process.env.PATH, TOGETHERNESS_PRIVATE: this.private } });
    return ran.status === 0 ? walls : null;
  }

  async about() {
    const env = this.environment();
    // Side by side: on a machine that has just started, each can take seconds, and the app waits 30 for the whole answer.
    const found = await Promise.all(TOOLS.map(async ([name, args]) => [name, await inspect(name, args, env)]));
    let disk = null;
    try { const stat = fs.statfsSync(this.dir); disk = { free: Number(stat.bavail) * Number(stat.bsize), size: Number(stat.blocks) * Number(stat.bsize) }; } catch { /* not known */ }
    return {
      protocol: PROTOCOL, version: VERSION, platform: process.platform, release: os.release(), arch: os.arch(), hostname: os.hostname(), cpus: os.cpus().length, memory: os.totalmem(), disk,
      tools: Object.fromEntries(found.filter(([, version]) => version)),
      shutIn: this.walls !== null, admin: !WINDOWS && process.getuid?.() === 0,
    };
  }

  /** Whether a command could get out to the internet. Tried the way a command would, so it says what holds for them. */
  async reachesInternet() {
    const probe = "const s=require('net').connect(443,'1.1.1.1');const end=(c)=>process.exit(c);s.on('connect',()=>end(0));s.on('error',()=>end(1));setTimeout(()=>end(1),3000)";
    const [command, args] = this.shut([process.execPath, '-e', probe]);
    return await new Promise((resolve) => { const child = spawn(command, args, { stdio: 'ignore', env: this.environment(), windowsHide: true }); child.on('error', () => resolve(false)); child.on('exit', (status) => resolve(status === 0)); });
  }

  shut(command) {
    return this.walls ? [this.walls[0], [...this.walls.slice(1), ...command]] : [command[0], command.slice(1)];
  }

  // ---- files ----

  space(id) {
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(id))) throw new Error('That is not the name of a space.');
    return path.join(this.spaces, id);
  }

  /** Where a file of a space is. Refuses what would lead out of it, by its name or through a link. */
  place(root, name) {
    const parts = String(name).split('/');
    if (!name || name.length > 1000 || parts.some((part) => !part || part === '.' || part === '..' || /[\\\0]/.test(part) || (WINDOWS && /[:*?"<>|]/.test(part)))) throw new Error(`Not a file name: ${String(name).slice(0, 100)}`);
    let at = root;
    for (const part of parts.slice(0, -1)) {
      at = path.join(at, part);
      const stat = fs.lstatSync(at, { throwIfNoEntry: false });
      if (stat && !stat.isDirectory()) { fs.rmSync(at, { force: true }); }
      if (!stat?.isDirectory()) fs.mkdirSync(at, { recursive: true });
    }
    return path.join(at, parts.at(-1));
  }

  /** What was sent to a space, by name. Kept in memory while files come in, and written before anything happens to them. */
  manifest(id) {
    if (this.sent.has(id)) return this.sent.get(id);
    const manifest = this.stored(id);
    this.sent.set(id, manifest);
    return manifest;
  }

  stored(id) {
    try { return new Map(Object.entries(JSON.parse(fs.readFileSync(path.join(this.state, `${id}.json`), 'utf8')))); } catch { return new Map(); }
  }

  keep(id) {
    if (this.sent.has(id)) fs.writeFileSync(path.join(this.state, `${id}.json`), JSON.stringify(Object.fromEntries(this.sent.get(id))));
  }

  /** Take away what is no longer in the working folder, and say which files have to be sent. */
  need(id, files) {
    const root = this.space(id);
    fs.mkdirSync(root, { recursive: true });
    const before = this.manifest(id);
    const wanted = new Map(files.map(([name, hash]) => [name, hash]));
    for (const name of before.keys()) if (!wanted.has(name)) { fs.rmSync(this.place(root, name), { force: true, recursive: true }); before.delete(name); }
    const missing = [];
    for (const [name, hash] of wanted) {
      const file = this.place(root, name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      // A command may have changed it since, so what is there is what counts.
      if (stat?.isFile() && hashOf(fs.readFileSync(file)) === hash) { before.set(name, hash); continue; }
      if (stat) fs.rmSync(file, { recursive: true, force: true });
      before.delete(name);
      missing.push(name);
    }
    this.keep(id);
    return missing;
  }

  put(id, name, data) {
    const root = this.space(id);
    const file = this.place(root, name);
    fs.rmSync(file, { recursive: true, force: true });
    fs.writeFileSync(file, data);
    // Scripts can be started as they are.
    if (!WINDOWS && data.subarray(0, 2).toString() === '#!') fs.chmodSync(file, 0o755);
  }

  renderPart({space, path: name, fileBytes: bytes, offset, length, stamp}) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > 512*1024*1024 ||
        !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) ||
        length < 1 || length > 2*1024*1024 || offset+length > bytes) throw Error('Invalid render range.');
    let file = this.space(space);
    if (!fs.lstatSync(file).isDirectory()) throw Error('Invalid working folder.');
    for (const part of name.split('/')) {
      if (!part || part.startsWith('.') || SKIPPED.has(part) || /[:\\\0]/.test(part)) throw Error('Invalid render path.');
      file = path.join(file,part);
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked paths cannot be exported.');
    }
    const before = fs.lstatSync(file);
    if (!before.isFile() || before.nlink !== 1 || before.size !== bytes) throw Error('Invalid render.');
    const fd = fs.openSync(file,'r');
    try {
      const check = () => {
        const stat = fs.fstatSync(fd,{bigint:true});
        const identity = [stat.dev,stat.ino,stat.mtimeNs,stat.ctimeNs].join('-');
        if (!stat.isFile() || stat.nlink !== 1n || Number(stat.size)!==bytes ||
            (offset > 0 && stamp !== identity)) throw Error('The render changed during export.');
        return identity;
      };
      const identity = check();
      const data = Buffer.alloc(length);
      if (fs.readSync(fd,data,0,length,offset)!==length || check()!==identity) throw Error('Incomplete render.');
      return {data,stamp:identity};
    } finally { fs.closeSync(fd); }
  }

  get(id, name) {
    const file = this.place(this.space(id), name);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new Error(`There is no file ${name}.`);
    if (stat.size > MAX_BODY) throw new Error(`${name} is too large.`);
    return fs.readFileSync(file);
  }

  /** What is different from what was sent. Files that builds make in folders of their own are not looked at. */
  changes(id) {
    const root = this.space(id);
    const sent = this.manifest(id);
    const changed = [];
    const made = [];
    let more = 0;
    const walk = (dir, prefix) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const name = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) walk(full, name); continue; }
        if (!entry.isFile() || sent.has(name)) continue;
        if (made.length >= MAX_LISTED) { more += 1; continue; }
        made.push({ path: name, bytes: fs.statSync(full).size });
      }
    };
    walk(root, '');
    const gone = [];
    for (const [name, hash] of sent) {
      const file = path.join(root, ...name.split('/'));
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile()) gone.push(name);
      else if (stat.size > MAX_BODY || hashOf(fs.readFileSync(file)) !== hash) changed.push({ path: name, bytes: stat.size });
    }
    return { changed, made, gone, more };
  }

  wipe(id) {
    if (id === null) {
      this.sent.clear();
      for (const child of this.running.values()) this.kill(child);
      for (const one of [this.spaces, this.state, this.home]) { fs.rmSync(one, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); fs.mkdirSync(one, { recursive: true }); }
      return;
    }
    const root = this.space(id);
    this.sent.delete(id);
    if (this.running.has(id)) this.kill(this.running.get(id));
    // Go makes what it downloads unwritable, which would stop it from being deleted.
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    fs.rmSync(path.join(this.state, `${id}.json`), { force: true });
  }

  // ---- library packs: files that commands can read, by the place their package manager looks for them ----

  packFile(name) {
    return this.place(this.packs, name);
  }

  packsMissing(files) {
    return files.filter(([name, bytes, hash]) => { const stat = fs.lstatSync(this.packFile(name), { throwIfNoEntry: false }); return !stat?.isFile() || stat.size !== bytes || (hash && hashOf(fs.readFileSync(this.packFile(name)))!==hash); }).map(([name]) => name);
  }

  // ---- commands ----

  environment() {
    const kept = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PROGRAMFILES', 'PROGRAMDATA', 'GOROOT', 'RUSTUP_HOME', 'JAVA_HOME', 'DOTNET_ROOT'];
    const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => kept.includes(name.toUpperCase())));
    const temp = path.join(this.home, 'tmp');
    fs.mkdirSync(temp, { recursive: true });
    // rustup keeps its compilers in the user's own home, which commands do not get.
    const rustup = process.env.RUSTUP_HOME ?? path.join(os.homedir(), '.rustup');
    const cargo = path.join(this.home, 'cargo');
    fs.mkdirSync(cargo, { recursive: true });
    const crates = path.join(this.packs, 'cargo');
    const offline = `[net]\noffline = true\n${fs.existsSync(path.join(crates, 'index')) ? `[source.crates-io]\nreplace-with = "togetherness"\n[source.togetherness]\nlocal-registry = ${JSON.stringify(crates)}\n` : ''}`;
    fs.writeFileSync(path.join(cargo, 'config.toml'), offline);
    const modules = path.join(this.packs, 'go');
    return {
      ...own, HOME: this.home, USERPROFILE: this.home, TMPDIR: temp, TEMP: temp, TMP: temp, CI: '1', NO_COLOR: '1', TERM: 'dumb',
      GOFLAGS: '-mod=mod', GOPROXY: fs.existsSync(modules) ? `file://${modules.split(path.sep).join('/')}` : 'off', GONOSUMDB: '*', GONOSUMCHECK: '1', GOSUMDB: 'off', GOTOOLCHAIN: 'local', GOPATH: path.join(this.home, 'go'), GOCACHE: path.join(this.home, 'go-build'), GOTELEMETRY: 'off',
      CARGO_HOME: cargo, ...(fs.existsSync(rustup) ? { RUSTUP_HOME: rustup } : {}), CARGO_TERM_COLOR: 'never',
      npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false', PIP_NO_INDEX: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1',
      ...(this.walls ? { TOGETHERNESS_PRIVATE: this.private } : {}),
    };
  }

  kill(child) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    if (WINDOWS) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      .on('error', () => child.kill())
      .on('exit', code => { if(code && child.exitCode===null && child.signalCode===null) child.kill(); });
    else try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }


  // Agents keep independent working folders. Only the show database is shared for this run.
  async withShow(id, signal, work) {
    if (!/^show-[0-9a-f-]{36}$/.test(id)) throw Error('Missing run-local show identity.');
    const previous = this.writers.get(id);
    let release;
    const turn = new Promise(resolve => { release = resolve; });
    this.writers.set(id, turn);
    try {
      await previous;
      signal.throwIfAborted();
      const folder = this.space(id);
      fs.mkdirSync(folder, {recursive:true});
      if (!fs.lstatSync(folder).isDirectory()) throw Error('Invalid show folder.');
      const db = path.join(folder, 'show.db');
      const old = fs.lstatSync(db, {throwIfNoEntry:false});
      if (old && (!old.isFile() || old.nlink !== 1)) throw Error('Invalid show database.');
      return await work(db);
    } finally {
      release();
      if (this.writers.get(id) === turn) this.writers.delete(id);
    }
  }

  catalogEnv(root, timezone) {
    const profile=path.join(root,'.cache','catalog');
    fs.mkdirSync(profile,{recursive:true});
    let python;
    const marker=path.join(this.state,'python-active');
    if(fs.existsSync(marker)){
      const id=fs.readFileSync(marker,'utf8');
      if(/^[0-9a-f]{64}$/.test(id)) python=path.join(this.packs,'envs',id,WINDOWS?'Scripts/python.exe':'bin/python');
    }
    return {...this.environment(),...(python?{TOGETHERNESS_PYTHON:python}:{}),HOME:profile,USERPROFILE:profile,TMPDIR:profile,TEMP:profile,TMP:profile,
      TZ:timezone??'UTC',MPLBACKEND:'Agg',VIXL_OFFLINE:'1',QT_QPA_PLATFORM:'offscreen',GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',
      CALIBRE_CONFIG_DIRECTORY:profile, DOTNET_CLI_TELEMETRY_OPTOUT:'1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE:'1',
      MIKTEX_AUTOINSTALL:'0',NUGET_PACKAGES:path.join(this.packs,'nuget'),PIP_NO_INDEX:'1'};
  }

  python(args, executablePath) {
    const env = this.environment();
    const python = executablePath ?? executable(WINDOWS ? ['python','python3'] : ['python3','python'],env);
    if(!python) throw Error('Install Python with venv and pip on the machine.');
    const [command,argv]=this.shut([python,'-I',...args]);
    const result=spawnSync(command,argv,{cwd:this.home,env,encoding:'utf8',timeout:90000,windowsHide:true});
    if(result.status!==0) throw Error('Python setup failed. '+String(result.stderr??result.error??'').slice(-450));
    return result.stdout;
  }

  pythonTags() {
    return this.python(['-c','from pip._vendor.packaging.tags import sys_tags; print("\\n".join(map(str,sys_tags())))']).trim().split(/\r?\n/);
  }

  /** Read an offline cache from a trusted host. Verify the entire bundle before touching live files. */
  async importBundle(filename) {
    const scratch = fs.mkdtempSync(path.join(this.packs,'incoming-'));
    const pending = [];
    const names = new Set();
    try {
      const fd = fs.openSync(filename,'r');
      const hash = crypto.createHash('sha256');
      const take = (n, covered=true) => {
        const bytes = Buffer.alloc(n);
        let at = 0;
        while (at<n) {
          const size = fs.readSync(fd,bytes,at,n-at,null);
          if (!size) throw Error('Incomplete bundle.');
          at+=size;
        }
        if (covered) hash.update(bytes);
        return bytes;
      };
      try {
        if (!fs.fstatSync(fd).isFile() || take(8).toString() !== 'TGPACK1\n') throw Error('Unknown bundle format.');
        for (;;) {
          const length = take(4).readUInt32BE();
          if (!length) break;
          if (length>4096 || pending.length>=15000) throw Error('Invalid bundle manifest.');
          const [name,size,digest] = JSON.parse(take(length).toString());
          if (typeof name !== 'string' || !/^(go|cargo|wheels)\//.test(name) ||
              name.split('/').some(part=>!/^[-a-zA-Z0-9_@!+~][a-zA-Z0-9_@!+~.-]*$/.test(part) || part.endsWith('.') ||
                /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)) ||
              (name.startsWith('wheels/') && !/^wheels\/[a-z0-9_.+-]+\.whl$/i.test(name)) ||
              names.has(name.toLowerCase()) || !Number.isSafeInteger(size) || size<0 || size>120*1024*1024)
            throw Error('Invalid bundle member.');
          names.add(name.toLowerCase());
          const bytes = take(size);
          if (hashOf(bytes)!==digest) throw Error('Checksum mismatch for '+name);
          const staged = path.join(scratch,String(pending.length));
          fs.writeFileSync(staged,bytes,{flag:'wx'});
          pending.push({name,digest,staged});
        }
        if (!pending.length || !hash.digest().equals(take(32,false)) || fs.readSync(fd,Buffer.alloc(1),0,1,null))
          throw Error('Invalid bundle checksum or trailing data.');
      } finally { fs.closeSync(fd); }
      const wheels = pending.filter(p=>p.name.startsWith('wheels/')).map(p=>[p.name,p.digest]);
      if (wheels.length && (wheels.length!==pending.length || wheels.length>64)) throw Error('Invalid wheel bundle.');
      for (const {name,staged} of pending) {
        let dir = this.packs;
        for (const part of name.split('/').slice(0,-1)) {
          dir = path.join(dir,part);
          if (!fs.lstatSync(dir,{throwIfNoEntry:false})) fs.mkdirSync(dir);
          if (!fs.lstatSync(dir).isDirectory()) throw Error('Invalid cache folder.');
        }
        const dest = path.join(dir,path.basename(name));
        const old = fs.lstatSync(dest,{throwIfNoEntry:false});
        if (old && (!old.isFile() || old.nlink!==1)) throw Error('Invalid cache file.');
        fs.renameSync(staged,dest);
      }
      if (wheels.length) await this.installWheels(wheels);
      return pending.length;
    } finally { fs.rmSync(scratch,{recursive:true,force:true}); }
  }

  async installWheels(files) {
    if(!this.walls && await this.reachesInternet()) throw Error('Disconnect this machine from the internet before installing.');
    if(!Array.isArray(files)||!files.length||files.length>64) throw Error('Invalid wheel list.');
    const paths=files.map(([name,hash])=>{
      if(!/^wheels\/[a-z0-9_.+-]+\.whl$/i.test(name)) throw Error('Only staged wheel files are supported.');
      const file=this.packFile(name);
      if(!fs.lstatSync(file).isFile()||hashOf(fs.readFileSync(file))!==hash) throw Error('Wheel checksum mismatch for '+name);
      return file;
    });
    const id=hashOf(Buffer.from(JSON.stringify(files)));
    const dest=path.join(this.packs,'envs',id);
    const python=path.join(dest,WINDOWS?'Scripts/python.exe':'bin/python');
    if(!fs.existsSync(path.join(dest,'ready'))){
      this.python(['-m','venv','--clear',dest]);
      this.python(['-m','pip','--isolated','install','--no-index','--only-binary=:all:','--disable-pip-version-check',...paths],python);
      this.python(['-m','pip','check'],python);
      fs.writeFileSync(path.join(dest,'ready'),JSON.stringify(files));
    }
    fs.writeFileSync(path.join(this.state,'python-active'),id);
  }

  /** Only data reaches stdin. Nothing from the project is loaded. */
  fixed(key,file,input) {
    if (!input || Array.isArray(input) || typeof input !== 'object' || JSON.stringify(input).length>64000)
      throw Error('Expected a small object.');
    const exact = (...keys) => Object.keys(input).length===keys.length && keys.every(k=>Object.hasOwn(input,k));
    const node = value => typeof value==='string' && value.length>0 && value.length<=120;
    let operation;
    if (key==='numpy' && exact('values') && Array.isArray(input.values) && input.values.length &&
        input.values.length<=4096 && input.values.every(n=>Number.isFinite(n) && Math.abs(n)<1e300)) {
      operation = "import numpy as np; a=np.asarray(data['values'],dtype=float); print(json.dumps(dict(count=len(a),minimum=float(a.min()),maximum=float(a.max()),mean=float(a.mean()),median=float(np.median(a))),allow_nan=False))";
    } else if (key==='networkx' && exact('edges','source','target') && node(input.source) && node(input.target) &&
        Array.isArray(input.edges) && input.edges.length<=2048 && input.edges.every(e=>Array.isArray(e)&&e.length===2&&e.every(node))) {
      operation = "import networkx as nx; g=nx.Graph(); g.add_edges_from(data['edges']); print(json.dumps(nx.shortest_path(g,data['source'],data['target'])))";
    } else if (key==='pint' && exact('value','from','to') && Number.isFinite(input.value) &&
        [input.from,input.to].every(unit=>typeof unit==='string' && /^[a-zA-Z_]{1,50}$/.test(unit))) {
      operation = "import pint; u=pint.UnitRegistry(); print(json.dumps(float(u.Quantity(data['value'],data['from']).to(data['to']).magnitude),allow_nan=False))";
    } else throw Error('Invalid operation or unexpected parameters.');
    const root=fs.mkdtempSync(path.join(this.spaces,'fixed-'));
    try {
      const env=this.catalogEnv(root,'UTC');
      const choice=preset(catalog.find(e=>e.id===key),env,root);
      if (choice.file!==file) throw Error('This installation changed. Check again before a new run.');
      const code='import sys,json; data=json.load(sys.stdin.buffer); '+operation;
      const [exe,args]=this.shut([choice.file,'-I','-c',code]);
      const result=spawnSync(exe,args,{input:JSON.stringify(input),encoding:'utf8',cwd:root,env,windowsHide:true,timeout:10000,maxBuffer:128000});
      if (result.status!==0) throw Error('Check the input, installed library and available path or units.');
      return JSON.parse(result.stdout);
    } finally { fs.rmSync(root,{recursive:true,force:true,maxRetries:3}); }
  }

  async inspectEntry(key,timezone,signal) {
    const entry=catalog.find(e=>e.id===key && e.location==='Workspace');
    if(!entry || !entry.platforms.includes(process.platform)) return {status:'Unsupported',action:'Choose a supported workspace machine.'};
    const root=fs.mkdtempSync(path.join(this.spaces,'check-'));
    try {
      const env=this.catalogEnv(root,timezone);
      const launch=preset(entry,env,root);
      const meta={file:launch.identity,platform:process.platform,arch:process.arch};
      if(entry.kind==='MCP server'){
        const {version,result}=await mcp(this,launch,root,env,null,signal);
        if(!result?.tools?.length) throw Error('This MCP server offered no tools.');
        return {...meta,status:'Ready',version,tools:result.tools.slice(0,60)};
      }
      const examples={'check.sh':'#!/bin/sh\necho OK\n','test.c':'int main(void){return 0;}','test.scad':'cube(1);','test.tex':'\\documentclass{article}\\begin{document}OK\\end{document}','test.md':'# Test','test.typ':'= Test','test.mmd':'graph TD\nA-->B'};
      Object.assign(examples, {
        'test.json':'{"value":42}', 'test.csv':'a,b\n1,2\n3,4\n', 'test.js':'export const answer = 42;\n',
        'test.py':'answer = 42\n', 'source.html':'<html><head><title>Test</title></head><body>Sample</body></html>',
        'model.py':"import Part,os; Part.makeBox(1,1,1).exportBrep(os.path.abspath('model.brep'))\n",
        'test.go':'package main\nfunc main() {}\n', 'test.dot':'digraph G { a -> b }',
        'Cargo.toml':'[package]\nname="runner_check"\nversion="0.1.0"\nedition="2021"\n[[bin]]\nname="check"\npath="test.rs"\n',
        'test.rs':'fn main() {}\n',
      });
      for(const [name,text] of Object.entries(examples)) fs.writeFileSync(path.join(root,name),text);
      const [exe,args]=this.shut([launch.file,...launch.check]);
      const result=spawnSync(exe,args,{cwd:root,env,encoding:'utf8',timeout:15000,maxBuffer:2000000,windowsHide:true});
      if(result.status!==0) throw Error('Check '+entry.program+' and its data files. '+String(result.error?.message??result.stderr??'').slice(-280));
      const output=(result.stdout+result.stderr).trim();
      const generated={dot:'graph.svg',mmdc:'test.svg',openscad:'test.stl',pdflatex:'test.pdf',typst:'test.pdf',pandoc:'test.html',
        'ebook-convert':'test.epub',FreeCADCmd:'model.brep',blender:'check.blend',go:'test-go',matplotlib:'check.png'}[entry.program];
      if (generated && !fs.statSync(path.join(root,generated),{throwIfNoEntry:false})?.size)
        throw Error('The test did not produce '+generated+'. Check the installation and required data.');
      if (entry.program==='dotnet' && !output) throw Error('Install a .NET SDK on this machine.');
      if (entry.program==='qsv' && result.stdout.trim()!=='2') throw Error('Check local CSV support.');
      if (entry.program==='tesseract' && !/\n\S+/.test(output)) throw Error('Install Tesseract language data.');
      const versionArgs = {go:['version'],dot:['-V'],ffmpeg:['-version'],tika:['--version']}[entry.program] ?? ['--version'];
      let version=output.split('\n')[0]?.trim();
      if (probes[entry.program] && !['node','python3','playwright','ajv','axe-core','pwsh','bash'].includes(entry.program)) {
        const [vexe,vargs]=this.shut([launch.file,...(launch.script?[launch.script]:[]),...versionArgs]);
        const info=spawnSync(vexe,vargs,{cwd:root,env,encoding:'utf8',timeout:4000,windowsHide:true});
        if (info.status===0) version=(info.stdout+info.stderr).trim().split('\n')[0]?.trim();
      }
      return {...meta,status:'Ready',version:version?.slice(0,160)||'checked'};
    } catch(error) {
      return {status:'Needs setup',action:error.message};
    } finally {fs.rmSync(root,{force:true,recursive:true,maxRetries:3});}
  }

  /** Run one command. `onOutput` gets what it prints as it comes; what is over the limit is counted and dropped. */
  async exec({ space, command, seconds, maxOutput, selection }, onOutput, stopped) {
    const root = this.space(space);
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
    if (typeof command !== 'string' || !command.trim() || command.length > 20_000) throw new Error('There is no command to run.');
    if (this.running.has(space)) throw new Error('A command is still running here.');
    const shell = WINDOWS ? [process.env.COMSPEC ?? 'cmd.exe', '/d', '/s', '/c', `"${command}"`] : [fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', '-c', command];
    let env=this.environment();
    let launch=shell;
    if (selection) {
      const entry=catalog.find(e=>e.id===selection.id && e.location==='Workspace' && e.revision===selection.revision);
      if (!entry) throw Error('Unknown workspace tool. Check the runner version.');
      env=this.catalogEnv(root,selection.timezone);
      const choice=preset(entry,env,root);
      if(choice.identity!==selection.file && selection.file && (Object.hasOwn(samples,entry.program)||['python3','pytest'].includes(entry.program))) {
        const old=path.relative(path.join(this.packs,'envs'),selection.file).split(path.sep).join('/');
        if(/^[0-9a-f]{64}\/(Scripts\/python\.exe|bin\/python)$/.test(old)) choice.file=choice.identity=selection.file;
      }
      if (entry.program!=='npm' && choice.identity!==selection.file) throw Error('The installation changed. Check it again before a new run.');
      if(entry.kind==='MCP server') {
        if (entry.program==='markitdown-mcp' && /https?:|ftp:|data:|file:|\\\\/i.test(JSON.stringify(selection.input))) throw Error('Only workspace paths can be converted.');
        const began=Date.now();
        const invoke = () => mcp(this,choice,root,env,{name:selection.action,arguments:selection.input},stopped);
        const reply = entry.program === 'puppet'
          ? await this.withShow(selection.showSpace, stopped, db => {
              choice.prefix[choice.prefix.length - 1] = db;
              return invoke();
            })
          : await invoke();
        onOutput(Buffer.from(JSON.stringify(reply.result).slice(0,maxOutput)));
        return {code:reply.result?.isError?1:0,ms:Date.now()-began,...this.changes(space)};
      }
      const argv=selection.input.args??[];
      if(!Array.isArray(argv)||argv.some(arg=>typeof arg!=='string'||arg.includes('\0'))) throw Error('Expected a list of arguments.');
      launch=[choice.file,...choice.prefix,...argv];
    }
    const [program, args] = this.shut(launch);
    const began = Date.now();
    const child = spawn(program, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: !WINDOWS, windowsHide: true, windowsVerbatimArguments: WINDOWS && !selection });
    this.running.set(space, child);
    let left = Math.min(Math.max(Number(maxOutput) || 0, 1000), 4_000_000);
    let dropped = 0;
    const hear = (data) => {
      const part = data.subarray(0, left);
      left -= part.length;
      dropped += data.length - part.length;
      if (part.length) onOutput(part);
    };
    child.stdout.on('data', hear);
    child.stderr.on('data', hear);
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; this.kill(child); }, Math.min(Math.max(Number(seconds) || 0, 1), 3600) * 1000);
    const stop = () => this.kill(child);
    stopped.addEventListener('abort', stop, { once: true });
    try {
      const { code, signal } = await new Promise((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', (exit, by) => {
          // Something it left in the background may hold its output open.
          const done = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); resolve({ code: exit, signal: by }); }, 1500);
          child.on('close', () => { clearTimeout(done); resolve({ code: exit, signal: by }); });
        });
      });
      // One that was stopped has no result of its own. Windows gives it that of whatever stopped it.
      return { code: timedOut ? null : code, signal, timedOut, dropped, ms: Date.now() - began, ...this.changes(space) };
    } finally {
      clearTimeout(timer);
      stopped.removeEventListener('abort', stop);
      this.kill(child);
      if (!WINDOWS) try { process.kill(-child.pid, 'SIGKILL'); } catch { /* nothing is left of it */ }
      this.running.delete(space);
    }
  }

  // ---- answering ----

  async answer(socket) {
    const gone = new AbortController();
    socket.on('close', () => gone.abort());
    socket.on('error', () => gone.abort());
    for await (const { header, body } of receive(socket)) {
      try {
        switch (header.do) {
          case 'python_tags': {
            const tags=this.pythonTags();
            await send(socket,{ok:true,tags});
            break;
          }
          case 'python_install': await this.installWheels(header.files); await send(socket,{ok:true}); break;
          case 'fixed': await send(socket,{ok:true,result:this.fixed(header.key,header.file,header.input)}); break;
          case 'inspect': await send(socket,{ok:true,entry:await this.inspectEntry(header.key,header.timezone,gone.signal)}); break;
          case 'hello': {
            const [about, internet] = await Promise.all([this.about(), this.reachesInternet()]);
            await send(socket, { ok: true, ...about, internet });
            break;
          }
          case 'need': await send(socket, { ok: true, missing: this.need(header.space, header.files) }); break;
          case 'put': {
            this.put(header.space, header.path, body ?? Buffer.alloc(0));
            this.manifest(header.space).set(header.path, hashOf(body ?? Buffer.alloc(0)));
            await send(socket, { ok: true });
            break;
          }
          case 'catalog_exec':
          case 'exec': {
            this.space(header.space);
            this.keep(header.space);
            const result = await this.exec(header, (data) => { void send(socket, { out: true }, data).catch(() => undefined); }, gone.signal);
            await send(socket, { ok: true, done: true, ...result });
            break;
          }
          case 'render_part': {
            const part = this.renderPart(header);
            await send(socket, {ok:true, stamp:part.stamp}, part.data);
            break;
          }
          case 'get': await send(socket, { ok: true }, this.get(header.space, header.path)); break;
          case 'wipe':
            if (header.space == null) await Promise.all(this.writers.values());
            else await this.writers.get(header.space);
            this.wipe(header.space ?? null);
            await send(socket, { ok: true });
            break;
          case 'packs': await send(socket, { ok: true, missing: this.packsMissing(header.files) }); break;
          case 'pack': if(header.hash && hashOf(body ?? Buffer.alloc(0))!==header.hash) throw Error('Pack checksum mismatch.'); fs.writeFileSync(this.packFile(header.path), body ?? Buffer.alloc(0)); await send(socket, { ok: true }); break;
          default: await send(socket, { ok: false, error: `This runner does not know "${String(header.do).slice(0, 40)}". Use the one that came with your version of Togetherness.` });
        }
      } catch (error) {
        if (gone.signal.aborted) return;
        await send(socket, { ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  listen(port, address, code) {
    const psk = keyOf(code);
    const server = tls.createServer({ ciphers: CIPHERS, minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2', handshakeTimeout: 10_000, pskCallback: (_socket, identity) => (identity === IDENTITY ? psk : null) }, (socket) => {
      socket.setNoDelay(true);
      this.answer(socket).catch(() => undefined).finally(() => socket.destroy());
    });
    // Whoever is not near is not even given a handshake.
    server.on('connection', (socket) => { if (!isNear(socket.remoteAddress)) socket.destroy(); });
    server.on('tlsClientError', () => undefined);
    return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, address, () => resolve(server)); });
  }
}

// ---- starting it by hand ----

async function main(args) {
  const option = (name) => { const at = args.indexOf(`--${name}`); return at < 0 ? undefined : args[at + 1]; };
  if (args.includes('--help')) { console.log(fs.readFileSync(import.meta.filename, 'utf8').split('*/')[0].replace(/^#!.*\n\/\*\*\n/, '').replace(/^ \* ?/gm, '')); return; }
  const dir = option('dir') ?? path.join(os.homedir(), 'togetherness-runner');
  const port = Number(option('port') ?? DEFAULT_PORT);
  const runner = new Runner(dir);
  if (args.includes('--python-profile')) {
    const tags = runner.pythonTags();
    fs.writeFileSync(option('python-profile'),JSON.stringify({platform:process.platform,arch:process.arch,tags}),{flag:'wx'});
    console.log('Saved Python compatibility profile.');
    return;
  }
  if (args.includes('--import-bundle')) {
    const total = await runner.importBundle(option('import-bundle'));
    console.log('Verified and staged '+total+' files. Start the runner normally to connect.');
    return;
  }
  const code = runner.code(args.includes('--new-code'));
  const address = option('listen');
  await runner.listen(port, address, code);
  const addresses = address ? [address] : Object.values(os.networkInterfaces()).flat().filter((one) => one && one.family === 'IPv4' && !one.internal && isNear(one.address)).map((one) => one.address);
  console.log(`Togetherness runner ${VERSION}, ready for commands.\n\n  Address:       ${addresses.join(' or ') || '127.0.0.1'}${port === DEFAULT_PORT ? '' : `, port ${port}`}\n  Pairing code:  ${code}\n\nIn Togetherness, open Settings, Workspaces, Add a machine, and enter both.`);
  if (await runner.reachesInternet()) console.log('\nCommands on this machine can reach the internet. For a machine that is meant for risky code, take its internet away.');
  if (!runner.walls) console.log('\nThis system does not let commands be shut in, so they can do whatever this user can, also read the pairing code. Use a machine that holds nothing else.');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) main(process.argv.slice(2)).catch((error) => { console.error(error.code === 'EADDRINUSE' ? 'Something already listens on that port. Is the runner running already?' : error.message); process.exit(1); });
