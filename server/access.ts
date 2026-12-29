import crypto from 'node:crypto';
import os from 'node:os';
import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { newId, type Db } from './db.js';
import type { EventHub } from './events.js';
import { isMove } from './move.js';

/**
 * Who may use the app when it runs as a server for the user's other devices.
 *
 * Every device signs in. At home (a device on the same network as the server,
 * or on another one the user counts as home, using one of the server's own addresses) that takes the password, once.
 * Away, it takes HTTPS, the password and a code from an authenticator app, and
 * does not last. Anything that is plainly neither is refused, so a mistake in a
 * proxy or router leads to a refusal, not to an open door.
 */

export type Place = 'home' | 'away';

/** An IPv4 network this computer is on. */
export interface Network { address: string; netmask: string }

export class AccessError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

const HOUR = 3_600_000;
/** Since the device was last used. */
const HOME_IDLE = 90 * 24 * HOUR;
/** Since it signed in, used or not. */
const AWAY_LIFE = 12 * HOUR;
/** Browsers keep a cookie for at most this long. The server decides when a sign-in really ends. */
const COOKIE_SECONDS = 400 * 24 * 3600;
const COOKIES = { home: 'togetherness', away: '__Host-togetherness' };
const MIN_PASSWORD = 10;
const MAX_PASSWORD = 200;

// ---- which network a request comes from ----

const toNumber = (address: string): number | null => {
  const parts = address.split('.');
  if (parts.length !== 4 || !parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) < 256)) return null;
  return parts.reduce((sum, part) => sum * 256 + Number(part), 0);
};
const toAddress = (value: number) => [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.');
const inNetwork = (address: number, base: number, mask: number) => ((address & mask) >>> 0) === ((base & mask) >>> 0);
const range = (base: string, bits: number): [number, number] => [toNumber(base)!, (0xffffffff << (32 - bits)) >>> 0];
/** What home routers hand out. 100.64.0.0/10, which Tailscale uses, is not among them. */
const PRIVATE = [range('10.0.0.0', 8), range('172.16.0.0', 12), range('192.168.0.0', 16)];
const isPrivate = (address: number) => PRIVATE.some(([base, mask]) => inNetwork(address, base, mask));
const plainAddress = (peer: string) => peer.replace(/^::ffff:/i, '');
export const isLoopback = (peer: string) => peer === '::1' || plainAddress(peer).startsWith('127.');

/** Networks that exist only inside this computer. */
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|cni|podman)|\((WSL|Default Switch)/i;

export function homeNetworks(): Network[] {
  return Object.entries(os.networkInterfaces()).flatMap(([name, addresses]) => VIRTUAL.test(name) ? [] : (addresses ?? [])
    .filter((one) => one.family === 'IPv4' && !one.internal && isPrivate(toNumber(one.address)!))
    .map(({ address, netmask }) => ({ address, netmask })));
}

/**
 * Another network in the house, such as "192.168.2.0/24". A single address stands
 * for the 256 around it. Null for anything that is not wholly a private network.
 */
export function readNetwork(text: string): Network | null {
  const [address = '', size = '24', ...rest] = text.trim().split('/');
  const base = toNumber(address);
  const bits = /^\d{1,2}$/.test(size) ? Number(size) : 0;
  if (rest.length || base === null || bits > 32) return null;
  // At least as narrow as the private range it is in, so that it cannot reach outside it.
  if (!PRIVATE.some(([start, mask]) => inNetwork(base, start, mask) && bits >= 32 - Math.log2(2 ** 32 - mask))) return null;
  const mask = (0xffffffff << (32 - bits)) >>> 0;
  return { address: toAddress((base & mask) >>> 0), netmask: toAddress(mask) };
}
const nameOf = ({ address, netmask }: Network) => `${address}/${32 - Math.log2(2 ** 32 - toNumber(netmask)!)}`;

function hostName(host: string): string {
  return (host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0] ?? '').toLowerCase();
}

/** Whether `name` is this computer at home: one of its addresses, or its name with an ending that only home networks use. */
function isOwnName(name: string, networks: Network[]): boolean {
  if (['127.0.0.1', 'localhost', '[::1]'].includes(name) || networks.some((network) => network.address === name)) return true;
  const own = os.hostname().toLowerCase().split('.')[0]!;
  return name === own || ['.local', '.lan', '.home', '.home.arpa', '.localdomain'].some((ending) => name === own + ending);
}

export interface Arrival {
  peer: string;
  host: string;
  /** It came through a proxy. */
  forwarded: boolean;
  https: boolean;
}

/** Where a request comes from, or why it is refused. `alsoHome` are networks the server is not on itself. */
export function placeOf(arrival: Arrival, networks: Network[], awayAddress: string | null, alsoHome: Network[] = []): Place | { refused: string } {
  if (awayAddress && arrival.host.toLowerCase() === new URL(awayAddress).host) {
    return arrival.https ? 'away' : { refused: `Use ${awayAddress}. This address only works over HTTPS.` };
  }
  // A proxy hides who is asking, so what comes through one is never "home".
  if (arrival.forwarded) return { refused: 'This address is not set up for use away from home. Add it in Settings, under Your devices, from a device at home.' };
  if (!isOwnName(hostName(arrival.host), networks)) return { refused: 'Togetherness does not answer at this address.' };
  if (isLoopback(arrival.peer)) return 'home';
  const peer = toNumber(plainAddress(arrival.peer));
  const near = peer !== null && isPrivate(peer) && [...networks, ...alsoHome].some((network) => inNetwork(peer, toNumber(network.address)!, toNumber(network.netmask)!));
  return near ? 'home' : {
    refused: `This device is not on the home network: it comes from ${plainAddress(arrival.peer)}. ${peer !== null && isPrivate(peer)
      ? 'If that is another network in your home, open Togetherness on the server itself and add it in Settings, under Your devices, Other home networks.'
      : 'If it uses a VPN, turn that off.'} Away from home, use the HTTPS address, if one is set up.`,
  };
}

const FORWARDED = ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'cf-connecting-ip', 'via'];

// ---- passwords and codes ----

const SCRYPT = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const scrypt = (password: string, salt: Buffer) => new Promise<Buffer>((resolve, reject) => {
  crypto.scrypt(password.normalize('NFKC'), salt, 32, SCRYPT, (error, key) => { if (error) reject(error); else resolve(key); });
});

interface StoredPassword { salt: string; hash: string }

async function hashPassword(password: string): Promise<StoredPassword> {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('base64'), hash: (await scrypt(password, salt)).toString('base64') };
}

async function passwordMatches(password: string, stored: StoredPassword): Promise<boolean> {
  return crypto.timingSafeEqual(await scrypt(password, Buffer.from(stored.salt, 'base64')), Buffer.from(stored.hash, 'base64'));
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const randomLetters = (length: number) => Array.from({ length }, () => BASE32[crypto.randomInt(32)]).join('');

function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => BASE32.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

/** The code an authenticator app shows in 30-second step `step` (RFC 6238). */
export function codeAt(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = crypto.createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const offset = digest[19]! & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The step `code` belongs to, or null. Clocks may be one step apart. A step that was used, or an older one, does not count. */
function stepOf(secret: string, code: string, usedStep: number): number | null {
  const now = Math.floor(Date.now() / 30_000);
  return [now, now - 1, now + 1].find((step) => step > usedStep && codeAt(secret, step) === code) ?? null;
}

// ---- guessing ----

/** Slows down guessing: per address after five misses, and per place when many addresses take turns. */
class Guard {
  private misses = new Map<string, { count: number; until: number; at: number }>();
  private recent: Record<Place, number[]> = { home: [], away: [] };

  /** Counts the try as a miss before it is checked, so that many at once gain nothing. Call the result when it was right. */
  attempt(place: Place, source: string): () => void {
    const now = Date.now();
    const recent = this.recent[place] = this.recent[place].filter((at) => now - at < HOUR);
    for (const [key, miss] of this.misses) if (now - miss.at > 24 * HOUR) this.misses.delete(key);
    const key = `${place} ${source}`;
    const entry = this.misses.get(key) ?? { count: 0, until: 0, at: now };
    const wait = Math.max(entry.until - now, recent.length >= 50 ? recent[0]! + HOUR - now : 0);
    if (wait > 0) {
      const minutes = Math.ceil(wait / 60_000);
      throw new AccessError(`Too many wrong tries. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`, 429);
    }
    entry.count += 1;
    entry.at = now;
    if (entry.count >= 5) entry.until = now + Math.min(HOUR, 60_000 * 2 ** (entry.count - 5));
    this.misses.set(key, entry);
    recent.push(now);
    return () => {
      this.misses.delete(key);
      const index = this.recent[place].indexOf(now);
      if (index >= 0) this.recent[place].splice(index, 1);
    };
  }
}

// ---- the whole ----

interface Device { id: string; token_hash: string; place: Place; name: string; created_at: number; last_seen: number }
interface AwaySetup { address: string; secret: string; usedStep: number }

const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');

/** Such as "Chrome on Android". Only a label, to tell devices apart. */
export function deviceName(agent: string): string {
  const pick = (choices: Array<[RegExp, string]>) => choices.find(([pattern]) => pattern.test(agent))?.[1];
  const browser = pick([[/Edg/, 'Edge'], [/OPR\//, 'Opera'], [/SamsungBrowser/, 'Samsung Internet'], [/Firefox|FxiOS/, 'Firefox'], [/Chrome|CriOS/, 'Chrome'], [/Safari/, 'Safari']]);
  const system = pick([[/iPhone/, 'iPhone'], [/iPad/, 'iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'Mac'], [/CrOS/, 'ChromeOS'], [/Linux/, 'Linux']]);
  return `${browser ?? 'Browser'} on ${system ?? 'another system'}`;
}

export class Access {
  /** Shown where the server was started. Without it, the first person on the network to open the page could take the server over. */
  readonly setupCode = randomLetters(8);
  private guard = new Guard();
  private streams = new Map<Response, string>();
  /** An authenticator that was offered and not confirmed yet. */
  private offered: string | null = null;

  constructor(private db: Db, private hub: EventHub, private port: () => number, private networks: () => Network[] = homeNetworks) {}

  get needsSetup(): boolean { return this.password() === null; }
  private password() { return this.db.getSetting<StoredPassword | null>('access.password', null); }
  private away() { return this.db.getSetting<AwaySetup | null>('access.away', null); }

  private alsoHome() { return this.db.getSetting<Network[]>('access.networks', []); }

  /** Forget the password and sign every device out, for a forgotten password. */
  reset(): void {
    this.db.tx(() => {
      this.db.setSetting('access.password', null);
      this.db.setSetting('access.away', null);
      this.db.run('DELETE FROM devices');
    });
  }

  homeAddresses(): string[] {
    return this.networks().map((network) => `http://${network.address}:${this.port()}`);
  }

  private arrival(req: Request): Arrival {
    return {
      peer: req.socket.remoteAddress ?? '',
      host: req.headers.host ?? '',
      forwarded: FORWARDED.some((name) => req.headers[name] !== undefined),
      // Only a browser that lies about itself could be fooled by a false one.
      https: String(req.headers['x-forwarded-proto'] ?? '').split(',').at(-1)!.trim() === 'https',
    };
  }

  /** The first thing every request passes. */
  door = (req: Request, res: Response, next: NextFunction): void => {
    res.set({ 'X-Frame-Options': 'DENY', 'Content-Security-Policy': "frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin' });
    const refuse = (status: number, error: string) => {
      if (req.path.startsWith('/api')) res.status(status).json({ error });
      else res.status(status).type('text/plain').send(error);
    };
    const host = req.headers.host ?? '';
    const away = this.away()?.address ?? null;
    const place = placeOf(this.arrival(req), this.networks(), away, this.alsoHome());
    if (typeof place !== 'string') return refuse(403, place.refused);
    if (req.path.startsWith('/api')) res.set('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin && origin !== (place === 'away' ? away : `http://${host}`)) return refuse(403, 'Cross-site requests are not accepted.');
      if (!req.is('application/json') && !isMove(req)) return refuse(415, 'Send JSON.');
    }
    res.locals.place = place;
    next();
  };

  /** Asks for a sign-in. Mount after `signIn()`. */
  signedIn = (req: Request, res: Response, next: NextFunction): void => {
    const device = this.device(req, res.locals.place as Place);
    if (!device) {
      res.status(401).json({ error: 'Sign in first.' });
      return;
    }
    if (Date.now() - device.last_seen > 60_000) this.db.run('UPDATE devices SET last_seen = ? WHERE id = ?', Date.now(), device.id);
    res.locals.device = device;
    next();
  };

  /** The device a request came from, once `signedIn` has let it pass. */
  deviceOf(res: Response): string {
    return (res.locals.device as Device).id;
  }

  isSignedIn(id: string | null): boolean {
    const device = id ? this.db.get<Device>('SELECT * FROM devices WHERE id = ?', id) : undefined;
    return !!device && this.endOf(device) > Date.now();
  }

  private device(req: Request, place: Place): Device | null {
    const wanted = `${COOKIES[place]}=`;
    const token = (req.headers.cookie ?? '').split(';').map((part) => part.trim()).find((part) => part.startsWith(wanted))?.slice(wanted.length);
    // The place is part of the question: a sign-in from home is worth nothing away.
    const device = token ? this.db.get<Device>('SELECT * FROM devices WHERE token_hash = ? AND place = ?', sha256(token), place) : undefined;
    return device && this.endOf(device) > Date.now() ? device : null;
  }

  private endOf(device: Device): number {
    return device.place === 'away' ? device.created_at + AWAY_LIFE : device.last_seen + HOME_IDLE;
  }

  private admit(req: Request, res: Response): void {
    const place = res.locals.place as Place;
    const now = Date.now();
    const token = crypto.randomBytes(32).toString('base64url');
    for (const device of this.db.all<Device>('SELECT * FROM devices')) if (this.endOf(device) <= now) this.remove(device.id);
    // Signing in again on the same browser replaces its old sign-in.
    const before = this.device(req, place);
    if (before) this.remove(before.id);
    this.db.run('INSERT INTO devices (id, token_hash, place, name, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)',
      newId('device'), sha256(token), place, deviceName(req.headers['user-agent'] ?? ''), now, now);
    this.cookie(res, place, token, place === 'away' ? AWAY_LIFE / 1000 : COOKIE_SECONDS);
    this.hub.emit('access');
  }

  private cookie(res: Response, place: Place, value: string, seconds: number): void {
    res.append('Set-Cookie', `${COOKIES[place]}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${place === 'away' ? '; Secure' : ''}`);
  }

  private remove(id: string): void {
    this.db.run('DELETE FROM devices WHERE id = ?', id);
    for (const [stream, device] of this.streams) if (device === id) stream.end();
    this.hub.emit('access');
  }

  /** End the live connection `res` when its device is signed out. */
  follow(res: Response): void {
    const device = res.locals.device as Device;
    this.streams.set(res, device.id);
    const timer = device.place === 'away' ? setTimeout(() => res.end(), Math.max(0, this.endOf(device) - Date.now())) : undefined;
    timer?.unref();
    res.on('close', () => { clearTimeout(timer); this.streams.delete(res); });
  }

  /** Whom to count wrong tries against. Behind a proxy that is the last address it added; earlier ones can be made up. */
  private source(req: Request, place: Place): string {
    const added = place === 'away' ? String(req.headers['x-forwarded-for'] ?? '').split(',').at(-1)!.trim() : '';
    return added || plainAddress(req.socket.remoteAddress ?? '');
  }

  private attempt(req: Request, res: Response): () => void {
    return this.guard.attempt(res.locals.place as Place, this.source(req, res.locals.place as Place));
  }

  private newPassword(value: unknown): string {
    const password = typeof value === 'string' ? value : '';
    if (password.length < MIN_PASSWORD) throw new AccessError(`Choose a password of at least ${MIN_PASSWORD} characters.`);
    if (password.length > MAX_PASSWORD) throw new AccessError(`Choose a password of at most ${MAX_PASSWORD} characters.`);
    return password;
  }

  private onlyAtHome(res: Response): void {
    if (res.locals.place !== 'home') throw new AccessError('This can only be changed from a device at home.', 403);
  }

  private handle(handler: (req: Request, res: Response) => unknown) {
    return async (req: Request, res: Response): Promise<void> => {
      try {
        res.json(await handler(req, res) ?? { ok: true });
      } catch (error) {
        if (!(error instanceof AccessError)) console.error('[access]', req.method, req.path, error);
        res.status(error instanceof AccessError ? error.status : 500).json({ error: error instanceof AccessError ? error.message : 'Something went wrong.' });
      }
    };
  }

  /** What works without being signed in. */
  signIn(): Router {
    const router = express.Router();
    router.use('/session', express.json({ limit: '10kb' }));
    router.get('/session', this.handle((req, res) => ({
      server: true, place: res.locals.place, signedIn: this.device(req, res.locals.place) !== null, needsSetup: this.needsSetup,
    })));
    router.post('/session/setup', this.handle(async (req, res) => {
      this.onlyAtHome(res);
      if (!this.needsSetup) throw new AccessError('A password is already set.');
      const password = this.newPassword(req.body?.password);
      const right = this.attempt(req, res);
      const given = String(req.body?.code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!crypto.timingSafeEqual(Buffer.from(sha256(given)), Buffer.from(sha256(this.setupCode)))) throw new AccessError('That is not the setup code. It is shown where the server was started.');
      right();
      const stored = await hashPassword(password);
      if (!this.needsSetup) throw new AccessError('A password is already set.');
      this.db.setSetting('access.password', stored);
      this.admit(req, res);
    }));
    router.post('/session', this.handle(async (req, res) => {
      const stored = this.password();
      if (!stored) throw new AccessError('Set a password first, from a device at home.');
      const place = res.locals.place as Place;
      const right = this.attempt(req, res);
      const known = await passwordMatches(String(req.body?.password ?? '').slice(0, MAX_PASSWORD), stored);
      const setup = this.away();
      const step = place === 'away' && setup ? stepOf(setup.secret, String(req.body?.code ?? '').replace(/\s/g, ''), setup.usedStep) : null;
      if (!known || (place === 'away' && step === null)) {
        console.warn(`[access] ${new Date().toISOString()} Refused a sign-in from ${this.source(req, place)} (${place}).`);
        // Which of the two was wrong would help someone who is guessing.
        throw new AccessError(place === 'away' ? 'The password or the code is not right. A code works only once.' : 'That is not the password.');
      }
      // A code is good for one sign-in.
      if (setup && step !== null) this.db.setSetting('access.away', { ...setup, usedStep: step });
      right();
      this.admit(req, res);
    }));
    router.delete('/session', this.handle((req, res) => {
      const place = res.locals.place as Place;
      const device = this.device(req, place);
      if (device) this.remove(device.id);
      this.cookie(res, place, '', 0);
    }));
    return router;
  }

  /** The settings, for devices that are signed in. */
  settings(): Router {
    const router = express.Router();
    const mustKnowPassword = async (req: Request, res: Response) => {
      const right = this.attempt(req, res);
      if (!await passwordMatches(String(req.body?.password ?? '').slice(0, MAX_PASSWORD), this.password()!)) throw new AccessError('That is not the password.');
      right();
    };
    router.get('/', this.handle((_req, res) => ({
      place: res.locals.place,
      homeAddresses: this.homeAddresses(),
      awayAddress: this.away()?.address ?? null,
      otherNetworks: this.alsoHome().map(nameOf),
      port: this.port(),
      devices: this.db.all<Device>('SELECT * FROM devices ORDER BY last_seen DESC').filter((device) => this.endOf(device) > Date.now())
        .map((device) => ({ id: device.id, name: device.name, place: device.place, signedInAt: device.created_at, lastSeen: device.last_seen, here: device.id === (res.locals.device as Device).id })),
    })));
    router.delete('/devices/:id', this.handle((req) => this.remove(String(req.params.id))));
    router.post('/password', this.handle(async (req, res) => {
      this.onlyAtHome(res);
      const next = this.newPassword(req.body?.next);
      await mustKnowPassword(req, res);
      this.db.setSetting('access.password', await hashPassword(next));
      const here = (res.locals.device as Device).id;
      for (const device of this.db.all<Device>('SELECT * FROM devices WHERE id <> ?', here)) this.remove(device.id);
    }));
    router.post('/networks', this.handle(async (req, res) => {
      this.onlyAtHome(res);
      const given = String(req.body?.networks ?? '').split(/[\s,]+/).filter(Boolean);
      if (given.length > 20) throw new AccessError('Enter at most 20 networks.');
      const networks = given.map((text) => {
        const network = readNetwork(text);
        if (!network) throw new AccessError(`"${text.slice(0, 50)}" is not a home network. Enter one such as 192.168.2.0/24.`);
        return network;
      });
      if (placeOf(this.arrival(req), this.networks(), null, networks) !== 'home') throw new AccessError('This device is on a network you are taking off the list. Do that from the server itself.');
      await mustKnowPassword(req, res);
      this.db.setSetting('access.networks', networks);
      // Browsers connect again by themselves, and then have to pass the door.
      for (const stream of this.streams.keys()) stream.end();
      this.hub.emit('access');
    }));
    router.post('/away/start', this.handle(async (req, res) => {
      this.onlyAtHome(res);
      // The password again: a device left open must not be enough to add someone else's authenticator.
      await mustKnowPassword(req, res);
      this.offered = randomLetters(32);
      const label = encodeURIComponent(`Togetherness:${os.hostname()}`);
      return { secret: this.offered, link: `otpauth://totp/${label}?secret=${this.offered}&issuer=Togetherness` };
    }));
    router.post('/away/confirm', this.handle((req, res) => {
      this.onlyAtHome(res);
      if (!this.offered) throw new AccessError('Start again: the authenticator was not set up yet.');
      const address = this.awayAddress(req.body?.address);
      const step = stepOf(this.offered, String(req.body?.code ?? '').replace(/\s/g, ''), 0);
      if (step === null) throw new AccessError('That code is not right. Check that the clocks of the phone and the server are correct.');
      this.signOutAway();
      this.db.setSetting('access.away', { address, secret: this.offered, usedStep: step } satisfies AwaySetup);
      this.offered = null;
      this.hub.emit('access');
    }));
    router.post('/away/off', this.handle((_req, res) => {
      this.onlyAtHome(res);
      this.db.setSetting('access.away', null);
      this.signOutAway();
      this.hub.emit('access');
    }));
    return router;
  }

  private signOutAway(): void {
    for (const device of this.db.all<Device>("SELECT * FROM devices WHERE place = 'away'")) this.remove(device.id);
  }

  private awayAddress(value: unknown): string {
    const text = String(value ?? '').trim();
    let url: URL;
    try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { throw new AccessError('Enter the address, such as https://server.example.ts.net'); }
    if (url.protocol !== 'https:') throw new AccessError('The address must start with https://');
    if (url.pathname !== '/' || url.search || url.hash || url.username) throw new AccessError('Enter only the address, with nothing after the name.');
    if (isOwnName(hostName(url.host), this.networks())) throw new AccessError('That is the home address. Enter the one that works away from home.');
    return url.origin;
  }
}
