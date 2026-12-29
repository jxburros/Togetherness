import http from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { codeAt, deviceName, placeOf, readNetwork, type Arrival } from '../server/access.js';
import { startApp, type RunningApp } from '../server/app.js';
import { whoAnswers } from '../server/instance.js';
import { skipDiskFlushes, tempDir } from './helpers.js';

const HOME = [{ address: '192.168.1.5', netmask: '255.255.255.0' }];
const AWAY = 'https://server.example.ts.net';

let app: RunningApp | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

interface Answer { status: number; body: any; cookie: string; headers: http.IncomingHttpHeaders }
interface Extra { cookie?: string; headers?: Record<string, string>; away?: boolean; from?: string }

/** A request as a device sends it: `away` ones the way an HTTPS proxy on the server passes them on. */
function send(method: string, route: string, body?: unknown, extra: Extra = {}): Promise<Answer> {
  const payload = method === 'GET' ? '' : JSON.stringify(body ?? {});
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port: app!.port, method, path: route,
      headers: {
        ...(method === 'GET' ? {} : { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) }),
        ...(extra.away ? { Host: new URL(AWAY).host, 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': extra.from ?? '100.100.1.1' } : {}),
        ...(extra.cookie ? { Cookie: extra.cookie } : {}),
        ...extra.headers,
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (part) => { text += part; }).on('end', () => {
        let parsed: any = text;
        try { parsed = JSON.parse(text); } catch { /* not JSON */ }
        resolve({ status: res.statusCode!, body: parsed, cookie: (res.headers['set-cookie']?.[0] ?? '').split(';')[0]!, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

const PASSWORD = 'correct horse battery';
async function start(dataDir = tempDir('data'), resetSignIn = false) {
  app = skipDiskFlushes(await startApp({ dataDir, port: 0, webDir: null, browser: null, server: { networks: () => HOME, resetSignIn } }));
  return dataDir;
}
async function setUp(): Promise<string> {
  await start();
  const answer = await send('POST', '/api/session/setup', { code: app!.access!.setupCode, password: PASSWORD });
  expect(answer.status).toBe(200);
  return answer.cookie;
}
const step = () => Math.floor(Date.now() / 30_000);
async function setUpAway(cookie: string): Promise<string> {
  const { body } = await send('POST', '/api/access/away/start', { password: PASSWORD }, { cookie });
  const done = await send('POST', '/api/access/away/confirm', { address: AWAY, code: codeAt(body.secret, step() - 1) }, { cookie });
  expect(done.status).toBe(200);
  return body.secret;
}

describe('where a request comes from', () => {
  const at = (arrival: Partial<Arrival>, away: string | null = AWAY) => {
    const place = placeOf({ peer: '192.168.1.20', host: '192.168.1.5:47317', forwarded: false, https: false, ...arrival }, HOME, away);
    return typeof place === 'string' ? place : 'refused';
  };

  it('is home only on the same network, straight to one of the server\'s own addresses', () => {
    expect(at({})).toBe('home');
    expect(at({ peer: '::ffff:192.168.1.20' })).toBe('home');
    expect(at({ peer: '127.0.0.1', host: 'localhost:47317' })).toBe('home');
    expect(at({ peer: '192.168.2.20' })).toBe('refused');
    // The internet through an opened router port, and Tailscale without its HTTPS address.
    expect(at({ peer: '203.0.113.9' })).toBe('refused');
    expect(at({ peer: '100.100.1.1' })).toBe('refused');
    expect(at({ peer: '2001:db8::1' })).toBe('refused');
    // DNS rebinding, and a proxy nobody set up.
    expect(at({ host: 'evil.example' })).toBe('refused');
    expect(at({ peer: '127.0.0.1', host: 'localhost', forwarded: true })).toBe('refused');
  });

  it('is home on another network only when that was added', () => {
    const from = (peer: string, host = '192.168.1.5:47317') => placeOf({ peer, host, forwarded: false, https: false }, HOME, null, [readNetwork('192.168.2.20')!]);
    expect(from('192.168.2.77')).toBe('home');
    expect(from('192.168.3.77')).toMatchObject({ refused: expect.stringContaining('192.168.3.77') });
    expect(from('100.100.1.1')).toMatchObject({ refused: expect.stringContaining('VPN') });
    // It is not an address of the server.
    expect(from('192.168.2.77', '192.168.2.20')).toHaveProperty('refused');
  });

  it('takes only private networks as home', () => {
    expect(readNetwork('192.168.2.20')).toEqual({ address: '192.168.2.0', netmask: '255.255.255.0' });
    expect(readNetwork('10.0.0.0/8')).toEqual({ address: '10.0.0.0', netmask: '255.0.0.0' });
    expect(readNetwork('172.16.5.4/32')).toEqual({ address: '172.16.5.4', netmask: '255.255.255.255' });
    for (const text of ['', '0.0.0.0/0', '10.0.0.0/7', '172.16.0.0/11', '192.168.0.0/15', '8.8.8.8', '100.100.1.1', '192.168.2.0/33', '192.168.2.0/', '192.168.2.0/24/1', 'fd00::1']) expect(readNetwork(text), text).toBeNull();
  });

  it('is home on no public network, even the server\'s own', () => {
    const place = placeOf({ peer: '203.0.113.9', host: '203.0.113.5', forwarded: false, https: false }, [{ address: '203.0.113.5', netmask: '255.255.255.0' }], null);
    expect(place).toHaveProperty('refused');
  });

  it('is away at the address that was set up, over HTTPS, whoever is asking', () => {
    const host = 'server.example.ts.net';
    expect(at({ peer: '127.0.0.1', host, forwarded: true, https: true })).toBe('away');
    expect(at({ peer: '192.168.1.20', host, forwarded: true, https: true })).toBe('away');
    expect(at({ peer: '127.0.0.1', host, forwarded: true })).toBe('refused');
    expect(at({ peer: '127.0.0.1', host, forwarded: true, https: true }, null)).toBe('refused');
    expect(at({ peer: '127.0.0.1', host: `${host}:8443`, forwarded: true, https: true })).toBe('refused');
  });
});

it('makes the codes authenticator apps make', () => {
  // From RFC 6238, appendix B; the secret is "12345678901234567890".
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  expect(codeAt(secret, Math.floor(59 / 30))).toBe('287082');
  expect(codeAt(secret, Math.floor(1_111_111_109 / 30))).toBe('081804');
  expect(codeAt(secret, Math.floor(20_000_000_000 / 30))).toBe('353130');
});

it('names devices', () => {
  expect(deviceName('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36')).toBe('Chrome on Android');
  expect(deviceName('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605 (KHTML, like Gecko) Version/19.0 Mobile Safari/604.1')).toBe('Safari on iPhone');
  expect(deviceName('')).toBe('Browser on another system');
});

describe('a server', () => {
  it('tells nothing to anyone who has not signed in, this computer included', async () => {
    const dataDir = await start();
    for (const route of ['/api/meta', '/api/connections', '/api/runs', '/api/fs', '/api/events', '/api/access', '/API/meta', '/api//meta', '/api/nothing']) {
      expect((await send('GET', route)).status, route).toBe(401);
    }
    for (const route of ['/api/connections', '/api/quit', '/api/fs/mkdir', '/api/access/away/off']) expect((await send('POST', route)).status, route).toBe(401);
    expect((await send('GET', '/api/session')).body).toEqual({ server: true, place: 'home', signedIn: false, needsSetup: true });
    expect(await whoAnswers(app!.port, dataDir)).toEqual({ server: true });
    expect((await send('GET', '/api/session', undefined, { headers: { Host: 'evil.example' } })).status).toBe(403);
  });

  it('is set up only with the code shown where it was started', async () => {
    await start();
    expect((await send('POST', '/api/session/setup', { code: 'WRONG', password: PASSWORD })).status).toBe(400);
    expect((await send('POST', '/api/session/setup', { code: app!.access!.setupCode, password: 'short' })).body.error).toMatch(/at least 10/);
    const done = await send('POST', '/api/session/setup', { code: app!.access!.setupCode.toLowerCase(), password: PASSWORD });
    expect(done.status).toBe(200);
    expect(done.headers['set-cookie']![0]).toMatch(/HttpOnly; SameSite=Strict$/);
    expect((await send('GET', '/api/meta', undefined, { cookie: done.cookie })).status).toBe(200);
    // Once only.
    expect((await send('POST', '/api/session/setup', { code: app!.access!.setupCode, password: 'another password' })).status).toBe(400);
  });

  it('takes the password alone at home, and keeps neither it nor a token readable', async () => {
    await setUp();
    expect((await send('POST', '/api/session', { password: 'not the password' })).status).toBe(400);
    const { status, cookie } = await send('POST', '/api/session', { password: PASSWORD });
    expect(status).toBe(200);
    expect((await send('GET', '/api/connections', undefined, { cookie })).status).toBe(200);
    const stored = JSON.stringify([app!.db.all('SELECT * FROM settings'), app!.db.all('SELECT * FROM devices')]);
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain(cookie.split('=')[1]);
  });

  it('takes the password and a code away, over HTTPS, and no sign-in from home', async () => {
    const home = await setUp();
    expect((await send('GET', '/api/session', undefined, { away: true })).status).toBe(403);
    const secret = await setUpAway(home);
    const code = codeAt(secret, step());
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect((await send('POST', '/api/session', { password: PASSWORD }, { away: true })).status).toBe(400);
    expect((await send('POST', '/api/session', { password: 'not the password', code }, { away: true })).status).toBe(400);
    expect((await send('GET', '/api/meta', undefined, { away: true, cookie: home })).status).toBe(401);
    expect((await send('GET', '/api/meta', undefined, { away: true, cookie: home.replace('togetherness', '__Host-togetherness') })).status).toBe(401);
    const { status, cookie, headers } = await send('POST', '/api/session', { password: PASSWORD, code }, { away: true });
    expect(status).toBe(200);
    expect(headers['set-cookie']![0]).toMatch(/^__Host-.*Max-Age=43200; HttpOnly; SameSite=Strict; Secure$/);
    expect((await send('GET', '/api/meta', undefined, { away: true, cookie })).status).toBe(200);
    // Someone who watched the code being typed cannot use it again.
    expect((await send('POST', '/api/session', { password: PASSWORD, code }, { away: true })).status).toBe(400);

    // The locks can only be changed at home.
    expect((await send('POST', '/api/access/password', { password: PASSWORD, next: 'another password' }, { away: true, cookie })).status).toBe(403);
    expect((await send('POST', '/api/access/away/start', { password: PASSWORD }, { away: true, cookie })).status).toBe(403);

    // Used or not, it ends after 12 hours.
    app!.db.run("UPDATE devices SET created_at = created_at - 43200001 WHERE place = 'away'");
    expect((await send('GET', '/api/meta', undefined, { away: true, cookie })).status).toBe(401);
    expect((await send('POST', '/api/access/away/off', {}, { cookie: home })).status).toBe(200);
    expect((await send('GET', '/api/session', undefined, { away: true })).status).toBe(403);
  });

  it('asks for the password again before adding an authenticator', async () => {
    const cookie = await setUp();
    expect((await send('POST', '/api/access/away/start', { password: 'not the password' }, { cookie })).status).toBe(400);
    expect((await send('POST', '/api/access/away/confirm', { address: AWAY, code: '000000' }, { cookie })).status).toBe(400);
    const { body } = await send('POST', '/api/access/away/start', { password: PASSWORD }, { cookie });
    for (const address of ['http://server.example', 'https://192.168.1.5', 'https://server.example/path', '']) {
      expect((await send('POST', '/api/access/away/confirm', { address, code: codeAt(body.secret, step()) }, { cookie })).status, address).toBe(400);
    }
  });

  it('keeps other home networks, for whoever knows the password', async () => {
    const cookie = await setUp();
    const save = (networks: string, password = PASSWORD) => send('POST', '/api/access/networks', { networks, password }, { cookie });
    expect((await save('192.168.2.0/24', 'not the password')).status).toBe(400);
    expect((await save('8.8.8.0/24')).status).toBe(400);
    expect((await save('192.168.2.20\n10.1.0.0/16')).status).toBe(200);
    expect((await send('GET', '/api/access', undefined, { cookie })).body.otherNetworks).toEqual(['192.168.2.0/24', '10.1.0.0/16']);
    expect((await save('')).status).toBe(200);
    expect((await send('GET', '/api/access', undefined, { cookie })).body.otherNetworks).toEqual([]);
  });

  it('slows down guessing, per address, without locking out anyone else', async () => {
    const secret = await setUpAway(await setUp());
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const guess = (from: string) => send('POST', '/api/session', { password: 'a guess', code: '000000' }, { away: true, from });
    // All at once, which must not get more tries in.
    const answers = await Promise.all(Array.from({ length: 12 }, () => guess('198.51.100.7')));
    expect(answers.filter((answer) => answer.status === 400)).toHaveLength(5);
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(7);
    // A made-up earlier address does not help.
    expect((await guess('1.2.3.4, 198.51.100.7')).status).toBe(429);
    expect((await send('POST', '/api/session', { password: PASSWORD, code: codeAt(secret, step()) }, { away: true, from: '198.51.100.8' })).status).toBe(200);
  });

  it('stops guessing from many addresses, and still lets devices at home in', async () => {
    await setUpAway(await setUp());
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const answers = await Promise.all(Array.from({ length: 60 }, (_, i) => send('POST', '/api/session', { password: 'a guess', code: '000000' }, { away: true, from: `198.51.100.${i}` })));
    expect(answers.filter((answer) => answer.status === 400)).toHaveLength(50);
    expect((await send('POST', '/api/session', { password: PASSWORD })).status).toBe(200);
  });

  it('signs a lost device out, and its live connection with it', async () => {
    const mine = await setUp();
    const lost = (await send('POST', '/api/session', { password: PASSWORD })).cookie;
    const stream = send('GET', '/api/events', undefined, { cookie: lost });
    await vi.waitFor(() => expect((app!.hub as unknown as { clients: Set<unknown> }).clients.size).toBe(1));
    const { devices } = (await send('GET', '/api/access', undefined, { cookie: mine })).body;
    expect(devices).toHaveLength(2);
    const out = await send('DELETE', `/api/access/devices/${devices.find((device: { here: boolean }) => !device.here).id}`, {}, { cookie: mine });
    expect(out.status).toBe(200);
    expect((await stream).status).toBe(200);
    expect((await send('GET', '/api/meta', undefined, { cookie: lost })).status).toBe(401);
    expect((await send('GET', '/api/meta', undefined, { cookie: mine })).status).toBe(200);
  });

  it('signs the others out when the password changes, and everyone when it is forgotten', async () => {
    const mine = await setUp();
    const other = (await send('POST', '/api/session', { password: PASSWORD })).cookie;
    expect((await send('POST', '/api/access/password', { password: PASSWORD, next: 'another password' }, { cookie: mine })).status).toBe(200);
    expect((await send('GET', '/api/meta', undefined, { cookie: other })).status).toBe(401);
    expect((await send('GET', '/api/meta', undefined, { cookie: mine })).status).toBe(200);
    expect((await send('POST', '/api/session', { password: PASSWORD })).status).toBe(400);
    const dataDir = app!.db.raw.location()!.replace(/[\\/][^\\/]+$/, '');
    await app!.close();
    await start(dataDir);
    expect((await send('GET', '/api/meta', undefined, { cookie: mine })).status).toBe(200);
    await app!.close();
    await start(dataDir, true);
    expect((await send('GET', '/api/session', undefined, { cookie: mine })).body).toMatchObject({ signedIn: false, needsSetup: true });
  });

  it('refuses other sites, and answers what it cannot read without details', async () => {
    const cookie = await setUp();
    const post = (headers: Record<string, string>) => send('POST', '/api/global-boards', { name: 'x' }, { cookie, headers });
    expect((await post({ Origin: 'https://evil.example' })).status).toBe(403);
    // Another program on the same computer is another site.
    expect((await post({ Origin: 'http://127.0.0.1:8080' })).status).toBe(403);
    expect((await post({ Origin: `http://127.0.0.1:${app!.port}` })).status).toBe(200);
    expect((await post({ 'Content-Type': 'text/plain' })).status).toBe(415);
    const broken = await new Promise<string>((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: app!.port, method: 'POST', path: '/api/session', headers: { 'Content-Type': 'application/json' } }, (res) => {
        let text = '';
        res.on('data', (part) => { text += part; }).on('end', () => resolve(text));
      });
      req.end('{');
    });
    expect(JSON.parse(broken)).toEqual({ error: 'The request could not be read.' });
  });
});

it('without being a server, answers this computer only and asks for nothing', async () => {
  app = skipDiskFlushes(await startApp({ dataDir: tempDir('data'), port: 0, webDir: null, browser: null }));
  expect((await send('GET', '/api/session')).body).toMatchObject({ server: false, signedIn: true });
  expect((await send('GET', '/api/meta')).status).toBe(200);
  expect((await send('GET', '/api/access')).status).toBe(404);
  expect((await send('GET', '/api/meta', undefined, { away: true })).status).toBe(403);
});
