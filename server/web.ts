import dns from 'node:dns';
import https from 'node:https';
import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pipeline, type Readable } from 'node:stream';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';
import { USER_ID } from './board.js';
import { parseJson, type Db } from './db.js';
import { InputError } from './providers.js';
import type { PageText, PageTextTask } from './web-text-worker.js';

/**
 * Reading pages on the internet for agents. This is the only way out they have:
 * they name an address, and the app decides, asks the site and hands back text.
 *
 * An address is not harmless because it is only read. Whoever runs the site
 * sees all of it, so an agent that may choose any address can send out what it
 * knows. That is why every address needs the user's permission, for the page or
 * for the site, before anything is sent, a look-up of the name included.
 */

/** 'ask': the user decides about each address. 'sites': the listed sites are open, and the user decides about others. */
export type WebLevel = 'ask' | 'sites';
export interface WebAccess { level: WebLevel; sites: string[] }

/** Something about the address or the site, in words for the agent. */
export class WebError extends Error {}
/** The page is somewhere else, where the agent may not go yet. */
export class WebElsewhere extends WebError {
  constructor(readonly to: string) { super(`This page leads to ${to}, which you have no permission for yet.`); }
}

const MAX_ADDRESS_CHARS = 2000;
const MAX_SITES = 50;
const MAX_REDIRECTS = 5;
const MAX_PAGE_BYTES = 3 * 1024 * 1024;
const FETCH_MS = 20_000;
const TEXT_MS = 10_000;
/** Characters of a page in one answer. */
export const PAGE_CHARS = 20_000;
/** Requests that may wait for the user at once, so that one agent cannot bury the board. */
export const MAX_OPEN_REQUESTS = 5;

// ---- addresses ----

/** Names that mean something only on a home or company network. */
const LOCAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|arpa|test|invalid|onion)$/;

function siteName(host: string): string {
  if (net.isIP(host.replace(/^\[|\]$/g, ''))) throw new WebError('Use the name of a site, not a number address.');
  if (!/^[a-z0-9_-]+(\.[a-z0-9_-]+)+$/.test(host) || LOCAL_NAME.test(host)) throw new WebError(`${host || 'That'} is not the name of a site on the internet.`);
  return host;
}

/** An address the way it is compared, shown and asked for: always https, without the part after #. */
export function webAddress(input: unknown): URL {
  const text = String(input ?? '').trim();
  if (text.length > MAX_ADDRESS_CHARS) throw new WebError(`An address may be at most ${MAX_ADDRESS_CHARS} characters.`);
  let url: URL;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`); } catch { throw new WebError('That is not a web address. Give it in full, such as https://example.com/page.'); }
  if (url.protocol === 'http:') url.protocol = 'https:';
  if (url.protocol !== 'https:') throw new WebError('Only https addresses can be read.');
  if (url.username || url.password) throw new WebError('An address may not hold a user name or password.');
  if (url.port) throw new WebError('An address may not name a port.');
  siteName(url.hostname);
  url.hash = '';
  // The one mark that could end the code the address is shown in on the board.
  if (url.search.includes('`')) url.search = url.search.replaceAll('`', '%60');
  // Encoding can make it longer.
  if (url.href.length > MAX_ADDRESS_CHARS) throw new WebError(`An address may be at most ${MAX_ADDRESS_CHARS} characters.`);
  return url;
}

/** What the user chose on New run. Null for no internet. */
export function readWebAccess(input: unknown): WebAccess | null {
  if (input === undefined || input === null || input === false) return null;
  const { level, sites } = (typeof input === 'object' ? input : {}) as { level?: unknown; sites?: unknown };
  if (level === 'off') return null;
  if (level === 'ask') return { level, sites: [] };
  if (level !== 'sites') throw new InputError('Choose what agents may read on the internet: off, ask or sites.');
  const given = (Array.isArray(sites) ? sites.map(String) : typeof sites === 'string' ? sites.split(/[\s,]+/) : []).map((site) => site.trim()).filter(Boolean);
  const names = new Set<string>();
  for (const site of given) {
    try { names.add(webAddress(site).hostname); } catch (error) { throw new InputError(`"${site.slice(0, 100)}" cannot be an approved site. ${(error as Error).message}`); }
  }
  if (!names.size) throw new InputError('Enter at least one site that agents may read.');
  if (names.size > MAX_SITES) throw new InputError(`At most ${MAX_SITES} sites can be approved for a run.`);
  return { level, sites: [...names].sort() };
}

// ---- permission ----

export const WEB_CHOICES = { page: 'Just this page', site: 'This site for the run', no: 'No' } as const;

export type Permission = { state: 'allowed'; by: 'site' | 'page' } | { state: 'refused' | 'waiting'; post: number } | { state: 'unasked' };

interface RequestRow { /** The post's number in the run. */ post: number; agent_name: string; url: string; host: string; ts: number; choice: string | null }

/**
 * Every request, with the user's answer as it is on the board now. Nothing else
 * records a permission, so changing the answer there is enough to take one back.
 */
export function webRequests(db: Db, runId: string) {
  return db.all<RequestRow>(
    'SELECT p.number AS post, q.agent_name, q.url, q.host, q.ts, r.choice FROM web_requests q JOIN posts p ON p.id = q.post_id LEFT JOIN responses r ON r.post_id = q.post_id AND r.author_id = ? WHERE q.run_id = ? ORDER BY q.post_id', USER_ID, runId,
  ).map((row) => ({ post: row.post, agent: row.agent_name, url: row.url, host: row.host, at: row.ts, answer: (Object.keys(WEB_CHOICES) as Array<keyof typeof WEB_CHOICES>).find((key) => WEB_CHOICES[key] === row.choice) ?? null }));
}

export function permissionFor(db: Db, runId: string, access: WebAccess, url: URL): Permission {
  if (access.level === 'sites' && access.sites.includes(url.hostname)) return { state: 'allowed', by: 'site' };
  const requests = webRequests(db, runId).filter((request) => request.host === url.hostname);
  if (requests.some((request) => request.answer === 'site')) return { state: 'allowed', by: 'site' };
  const same = requests.find((request) => request.url === url.href);
  if (!same) return { state: 'unasked' };
  if (same.answer === 'page') return { state: 'allowed', by: 'page' };
  return { state: same.answer === 'no' ? 'refused' : 'waiting', post: same.post };
}

/** What the user is asked. The app words it, so that an agent cannot make one address look like another. */
export function requestText(url: URL, name: string, reason: string): string {
  const after = url.href.slice(url.origin.length + 1);
  const carries = url.search || after.length > 150 || after.split('/').some((part) => part.length > 60);
  return [
    'May I read this page on the internet?', `\`${url.href}\``, `The site is **${url.hostname}**.`,
    ...(carries ? ['Everything after the site\'s name is sent to that site too. Check that it holds nothing private.'] : []),
    `> ${name}'s reason: ${reason.replace(/\s+/g, ' ').replace(/[\\`*_[\]<>~|#]/g, '\\$&').trim()}`,
  ].join('\n\n');
}

export function webReads(db: Db, runId: string) {
  return db.all<{ id: number; agent_name: string; url: string; final_url: string | null; title: string | null; error: string | null; ts: number }>(
    'SELECT id, agent_name, url, final_url, title, error, ts FROM web_reads WHERE run_id = ? ORDER BY id', runId,
  ).map((row) => ({ id: row.id, agent: row.agent_name, url: row.url, finalUrl: row.final_url, title: row.title, error: row.error, at: row.ts }));
}

export const storedWebAccess = (text: string | null): WebAccess | null => parseJson<WebAccess | null>(text, null);

// ---- the network ----

const reserved = new net.BlockList();
for (const [base, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) reserved.addSubnet(base, bits, 'ipv4');
for (const [base, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) reserved.addSubnet(base, bits, 'ipv6');
/** All of IPv6 that is given out for the internet. What is outside it includes the forms that stand for an IPv4 address. */
const internet6 = new net.BlockList();
internet6.addSubnet('2000::', 3, 'ipv6');

/** Networks this computer is on. With IPv6 the devices at home have addresses that look like any other. */
function ownNetworks(): net.BlockList {
  const own = new net.BlockList();
  for (const address of Object.values(os.networkInterfaces()).flatMap((list) => list ?? [])) {
    const bits = Number(address.cidr?.split('/')[1]);
    const family = address.family === 'IPv6' ? 'ipv6' : 'ipv4';
    // A tunnel may claim half the internet as its network.
    if (bits >= (family === 'ipv6' ? 32 : 8)) own.addSubnet(address.address, bits, family);
  }
  return own;
}

/** Whether an address is out on the internet, and not this computer, the home network or something else that only answers from here. */
export function isPublic(address: string): boolean {
  const version = net.isIP(address);
  if (!version) return false;
  const family = version === 6 ? 'ipv6' : 'ipv4';
  if (version === 6 && !internet6.check(address, family)) return false;
  return !reserved.check(address, family) && !ownNetworks().check(address, family);
}

export interface Answer { status: number; headers: Record<string, string | string[] | undefined>; body: Readable }
/** Sends one request, without following where it leads. */
export type Ask = (url: URL, signal: AbortSignal) => Promise<Answer>;

export interface Network {
  resolve?: (host: string) => Promise<dns.LookupAddress[]>;
  allowed?: (address: string) => boolean;
  ca?: string;
  port?: number;
}

/**
 * Sends a request to the very addresses that were checked. Looking the name up
 * once to check it and again to connect would let a site answer with a harmless
 * address the first time and one at home the second.
 */
export function askSite(network: Network = {}, headers: Record<string,string> = {}): Ask {
  const resolve = network.resolve ?? ((host) => dns.promises.lookup(host, { all: true }));
  const allowed = network.allowed ?? isPublic;
  return (url, signal) => new Promise((done, fail) => {
    const lookup: net.LookupFunction = (host, options, callback) => {
      resolve(host).then((found) => {
        if (!found.length) throw new WebError(`${host} was not found.`);
        if (found.some(({ address }) => !allowed(address))) throw new WebError(`${host} is not on the public internet, so it cannot be read.`);
        const wanted = found.filter(({ family }) => !options.family || family === options.family);
        if (options.all) callback(null, wanted);
        else callback(null, (wanted[0] ?? found[0]!).address, (wanted[0] ?? found[0]!).family);
      }).catch((error) => callback(error instanceof WebError ? error : new WebError(`${host} was not found.`), '', 0));
    };
    const request = https.request(url, {
      method: 'GET', agent: false, lookup, signal, ...(network.ca ? { ca: network.ca } : {}), ...(network.port ? { port: network.port } : {}),
      headers: { ...headers, 'User-Agent': 'Mozilla/5.0 (compatible; Togetherness)', Accept: 'text/html, text/plain, application/json, text/*;q=0.9, */*;q=0.1', 'Accept-Encoding': 'gzip, deflate, br', 'Accept-Language': 'en, *;q=0.5' },
    }, (response: IncomingMessage) => done({ status: response.statusCode ?? 0, headers: response.headers, body: response }));
    request.on('error', fail);
    request.end();
  });
}

export function researchAddress(id:string,query:string) {
  const url=new URL(id==='web_search'?'https://api.search.brave.com/res/v1/web/search':'https://api.openalex.org/works');
  url.searchParams.set(id==='web_search'?'q':'search',query.slice(0,400));
  url.searchParams.set(id==='web_search'?'count':'per_page','8');
  return url;
}

/** The logged address is always keyless. Never forward credentials on redirects. */
export async function research(id:string,key:string,query:string,stop:AbortSignal) {
  const brave=id==='web_search';
  const url=researchAddress(id,query);
  if(!brave) url.searchParams.set('api_key',key);
  const answer=await askSite({},brave?{'X-Subscription-Token':key}:{})(url,AbortSignal.any([stop,AbortSignal.timeout(FETCH_MS)]));
  if(answer.status!==200){answer.body.destroy(); throw new WebError('Research request failed ('+answer.status+').');}
  const body=JSON.parse((await contentOf(url,answer)).toString('utf8').replaceAll(key,'[removed]'));
  const results=brave?body.web?.results:body.results;
  if(!Array.isArray(results)) throw new WebError('Unexpected search response.');
  return results.slice(0,8).map(item=>({
    title:String(item.title??item.display_name??'').slice(0,300),
    url:String(item.url??item.doi??item.id??'').slice(0,1000),
    detail:String(item.description??item.publication_year??'').slice(0,600),
  })).filter(item=>/^https?:\/\//i.test(item.url));
}

export interface WebPage { url: string; title: string | null; text: string }

export class WebReader {
  constructor(private ask: Ask = askSite()) {}

  /** `mayGo` is asked before every request after the first, because a page can lead anywhere. */
  async read(address: URL, mayGo: (url: URL) => boolean, stop: AbortSignal): Promise<WebPage> {
    const late = AbortSignal.timeout(FETCH_MS);
    const signal = AbortSignal.any([stop, late]);
    let url = address;
    try {
      for (let hops = 0; ; hops += 1) {
        const answer = await this.ask(url, signal);
        const to = answer.status >= 300 && answer.status < 400 && answer.headers.location;
        if (!to) return await this.pageOf(url, answer, stop);
        answer.body.destroy();
        if (hops === MAX_REDIRECTS) throw new WebError('The site kept sending the request elsewhere.');
        let next: URL;
        try { next = new URL(String(to), url); } catch { throw new WebError('The site sent the request to something that is not an address.'); }
        url = webAddress(next.href);
        if (!mayGo(url)) throw new WebElsewhere(url.href);
      }
    } catch (error) {
      if (error instanceof WebError) throw error;
      if (stop.aborted) throw new WebError('The run was stopped.');
      if (late.aborted) throw new WebError(`${url.hostname} did not answer in full within ${FETCH_MS / 1000} seconds.`);
      const code = String((error as NodeJS.ErrnoException).code ?? '');
      throw new WebError(/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO/.test(code) ? `${url.hostname} has no valid certificate, so it was not read.` : `${url.hostname} could not be reached.`);
    }
  }

  private async pageOf(url: URL, answer: Answer, stop: AbortSignal): Promise<WebPage> {
    const type = String(answer.headers['content-type'] ?? '').toLowerCase();
    const kind = type.split(';')[0]!.trim();
    if (answer.status < 200 || answer.status >= 300) {
      answer.body.destroy();
      throw new WebError(`${url.hostname} answered ${answer.status}${answer.status === 404 ? ' (not found)' : answer.status === 403 || answer.status === 401 ? ' (not allowed)' : ''}.`);
    }
    if (kind && !/^text\/|[/+](json|xml|yaml|x-yaml|javascript|x-ndjson)$/.test(kind)) {
      answer.body.destroy();
      throw new WebError(`That is ${kind.slice(0, 80)}, and only text can be read.`);
    }
    const data = await contentOf(url, answer);
    if (data.subarray(0, 8000).includes(0)) throw new WebError('That is not text.');
    const isHtml = /html/.test(kind) || (!kind && /^\s*<(!doctype|html)/i.test(data.subarray(0, 500).toString('latin1')));
    const charset = /charset=["']?([\w-]+)/.exec(type)?.[1] ?? (isHtml ? /<meta[^>]+charset=["']?([\w-]+)/i.exec(data.subarray(0, 2048).toString('latin1'))?.[1] : undefined) ?? 'utf-8';
    let decoder: InstanceType<typeof TextDecoder>;
    try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
    const content = decoder.decode(data);
    if (!isHtml) return { url: url.href, title: null, text: content };
    const { title, text } = await textOf({ html: content, base: url.href }, stop);
    return { url: url.href, title, text };
  }
}

const DECODERS: Record<string, () => zlib.Gunzip | zlib.Inflate | zlib.BrotliDecompress> = { gzip: zlib.createGunzip, 'x-gzip': zlib.createGunzip, deflate: zlib.createInflate, br: zlib.createBrotliDecompress };

/** Counted after unpacking: a small download can unpack to something huge. */
async function contentOf(url: URL, answer: Answer): Promise<Buffer> {
  const packed = String(answer.headers['content-encoding'] ?? '').trim().toLowerCase();
  const decode = DECODERS[packed];
  if (packed && packed !== 'identity' && !decode) {
    answer.body.destroy();
    throw new WebError(`${url.hostname} sent the page in a form that cannot be read.`);
  }
  // What goes wrong is also thrown to whoever reads the result.
  const body: Readable = decode ? pipeline(answer.body, decode(), () => undefined) : answer.body;
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of body) {
    size += part.length;
    if (size > MAX_PAGE_BYTES) throw new WebError(`The page is larger than ${MAX_PAGE_BYTES / 1024 / 1024} MB.`);
    parts.push(part);
  }
  return Buffer.concat(parts);
}

/** In a thread of its own, with a time limit: a page can be written to take forever to take apart. */
function textOf(task: PageTextTask, stop: AbortSignal): Promise<PageText> {
  return new Promise((resolve, reject) => {
    const file = path.join(import.meta.dirname, `web-text-worker${path.extname(import.meta.filename)}`);
    const worker = new Worker(file, { workerData: task, env: {}, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    const end = (settle: () => void) => {
      clearTimeout(timer);
      stop.removeEventListener('abort', stopped);
      void worker.terminate();
      settle();
    };
    const failed = () => end(() => reject(new WebError('The page could not be turned into text.')));
    const stopped = () => end(() => reject(new WebError('The run was stopped.')));
    const timer = setTimeout(failed, TEXT_MS);
    stop.addEventListener('abort', stopped, { once: true });
    worker.once('message', (result: PageText) => end(() => resolve(result)));
    worker.once('error', failed);
    worker.once('exit', failed);
    if (stop.aborted) stopped();
  });
}
