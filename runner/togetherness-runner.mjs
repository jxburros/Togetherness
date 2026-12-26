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
 * It only ever answers. It starts no connection, needs no internet and knows no
 * API key. Everything between the two computers is encrypted with the pairing
 * code, and whoever does not have the code gets no further than the handshake.
 *
 * Each agent works in a folder of its own in here, a copy that Togetherness
 * brings up to date before a command. What a command leaves behind, such as
 * build caches, stays for the next one.
 */
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';

export const PROTOCOL = 1;
export const VERSION = '1.0.0';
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

const inspect = (command, args, env) => { const ran = spawnSync(command, args, { env, encoding: 'utf8', timeout: 5000, windowsHide: true, shell: false }); return ran.status === 0 ? `${ran.stdout}${ran.stderr}`.trim().split('\n')[0].trim() : null; };
const TOOLS = [['node', ['--version']], ['npm', ['--version']], ['python3', ['--version']], ['go', ['version']], ['cargo', ['--version']], ['rustc', ['--version']], ['git', ['--version']], ['gcc', ['--version']], ['make', ['--version']], ['java', ['-version']], ['dotnet', ['--version']]];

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

  about() {
    const env = this.environment();
    let disk = null;
    try { const stat = fs.statfsSync(this.dir); disk = { free: Number(stat.bavail) * Number(stat.bsize), size: Number(stat.blocks) * Number(stat.bsize) }; } catch { /* not known */ }
    return {
      protocol: PROTOCOL, version: VERSION, platform: process.platform, release: os.release(), arch: os.arch(), hostname: os.hostname(), cpus: os.cpus().length, memory: os.totalmem(), disk,
      tools: Object.fromEntries(TOOLS.map(([name, args]) => [name, inspect(name, args, env)]).filter(([, version]) => version)),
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
    return files.filter(([name, bytes]) => { const stat = fs.lstatSync(this.packFile(name), { throwIfNoEntry: false }); return !stat?.isFile() || stat.size !== bytes; }).map(([name]) => name);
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
    if (WINDOWS) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => child.kill());
    else try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  }

  /** Run one command. `onOutput` gets what it prints as it comes; what is over the limit is counted and dropped. */
  async exec({ space, command, seconds, maxOutput }, onOutput, stopped) {
    const root = this.space(space);
    if (!fs.existsSync(root)) fs.mkdirSync(root, { recursive: true });
    if (typeof command !== 'string' || !command.trim() || command.length > 20_000) throw new Error('There is no command to run.');
    if (this.running.has(space)) throw new Error('A command is still running here.');
    const shell = WINDOWS ? [process.env.COMSPEC ?? 'cmd.exe', '/d', '/s', '/c', `"${command}"`] : [fs.existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh', '-c', command];
    const [program, args] = this.shut(shell);
    const began = Date.now();
    const child = spawn(program, args, { cwd: root, env: this.environment(), stdio: ['ignore', 'pipe', 'pipe'], detached: !WINDOWS, windowsHide: true, windowsVerbatimArguments: WINDOWS });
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
          case 'hello': await send(socket, { ok: true, ...this.about(), internet: await this.reachesInternet() }); break;
          case 'need': await send(socket, { ok: true, missing: this.need(header.space, header.files) }); break;
          case 'put': {
            this.put(header.space, header.path, body ?? Buffer.alloc(0));
            this.manifest(header.space).set(header.path, hashOf(body ?? Buffer.alloc(0)));
            await send(socket, { ok: true });
            break;
          }
          case 'exec': {
            this.space(header.space);
            this.keep(header.space);
            const result = await this.exec(header, (data) => { void send(socket, { out: true }, data).catch(() => undefined); }, gone.signal);
            await send(socket, { ok: true, done: true, ...result });
            break;
          }
          case 'get': await send(socket, { ok: true }, this.get(header.space, header.path)); break;
          case 'wipe': this.wipe(header.space ?? null); await send(socket, { ok: true }); break;
          case 'packs': await send(socket, { ok: true, missing: this.packsMissing(header.files) }); break;
          case 'pack': fs.writeFileSync(this.packFile(header.path), body ?? Buffer.alloc(0)); await send(socket, { ok: true }); break;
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
  const code = runner.code(args.includes('--new-code'));
  const address = option('listen');
  await runner.listen(port, address, code);
  const addresses = address ? [address] : Object.values(os.networkInterfaces()).flat().filter((one) => one && one.family === 'IPv4' && !one.internal && isNear(one.address)).map((one) => one.address);
  console.log(`Togetherness runner ${VERSION}, ready for commands.\n\n  Address:       ${addresses.join(' or ') || '127.0.0.1'}${port === DEFAULT_PORT ? '' : `, port ${port}`}\n  Pairing code:  ${code}\n\nIn Togetherness, open Settings, Workspaces, Add a machine, and enter both.`);
  if (await runner.reachesInternet()) console.log('\nCommands on this machine can reach the internet. For a machine that is meant for risky code, take its internet away.');
  if (!runner.walls) console.log('\nThis system does not let commands be shut in, so they can do whatever this user can, also read the pairing code. Use a machine that holds nothing else.');
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === import.meta.filename) main(process.argv.slice(2)).catch((error) => { console.error(error.code === 'EADDRINUSE' ? 'Something already listens on that port. Is the runner running already?' : error.message); process.exit(1); });
