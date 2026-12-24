import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Request, Response } from 'express';
import type { Access } from './access.js';
import { InputError } from './providers.js';
import { fileType } from './viewer.js';
import { BoundaryError, resolveInside } from './workspace.js';

/**
 * Opens pages that agents made in the user's own browser. Agents wrote their
 * scripts, so a page gets no more than it needs to work:
 *
 *  - It runs in a sandboxed frame, as an origin of its own that is nobody's. It
 *    cannot read this app's pages, answers or sign-in, and requests that would
 *    change something are refused for coming from elsewhere.
 *  - Its policy lets it load its own files and nothing else, and the page
 *    around it does not let the frame go to another address.
 *  - Its files have an address with a random part, good for twelve hours and
 *    for as long as the device that opened it is signed in.
 *
 * Such a frame has no storage. What a page saves is handed to the page around
 * it instead, which keeps it apart for each run.
 */

const LIFE_MS = 12 * 3600_000;
const MOST = 200;
const SANDBOX = 'allow-scripts allow-forms allow-modals allow-pointer-lock allow-downloads';
const MAX_SAVED_CHARS = 1_000_000;

/** Stands in for localStorage and sessionStorage, which such a frame does not have. The saved values come as the frame's name. */
const STORAGE = `(()=>{let start={};try{start=JSON.parse(window.name)||{}}catch{}
const make=(from,save)=>{const d=new Map(Object.entries(from));const done=()=>save&&save(Object.fromEntries(d));
const own={getItem:k=>d.has(String(k))?d.get(String(k)):null,setItem:(k,v)=>{d.set(String(k),String(v));done()},removeItem:k=>{d.delete(String(k));done()},clear:()=>{d.clear();done()},key:i=>[...d.keys()][i]??null};
return new Proxy(own,{get:(t,k)=>k==='length'?d.size:k in t?t[k]:d.has(k)?d.get(k):undefined,set:(t,k,v)=>{own.setItem(k,v);return true},deleteProperty:(t,k)=>{own.removeItem(k);return true},has:(t,k)=>k in t||d.has(k),ownKeys:()=>[...d.keys()],getOwnPropertyDescriptor:(t,k)=>d.has(k)?{value:d.get(k),enumerable:true,configurable:true,writable:true}:undefined})};
const local=make(start,all=>{const text=JSON.stringify(all);window.name=text;parent.postMessage({togetherness:'save',text},'*')});
Object.defineProperty(window,'localStorage',{value:local,configurable:true});Object.defineProperty(window,'sessionStorage',{value:make({}),configurable:true});
document.currentScript.remove()})()`;

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The page's own scripts must find the storage already there. */
export function withStorage(html: string): string {
  const text = html.replace(/^\uFEFF/, '');
  const start = /^(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i.exec(text)?.[0].length ?? 0;
  return `${text.slice(0, start)}<script>${STORAGE}</script>${text.slice(start)}`;
}

interface Opened { root: () => string; until: number; device: string | null }

export function openPages(app: Express, access: Access | null, find: (runId: string, handoff: number, which: string) => { path: string; label: string; root: () => string }): void {
  const opened = new Map<string, Opened>();

  const wrapper = (req: Request, res: Response) => {
    const runId = String(req.params.run);
    let page: ReturnType<typeof find>;
    try {
      page = find(runId, Number(req.params.handoff), String(req.params.which));
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      res.status(404).type('text/plain').send(error.message);
      return;
    }
    const now = Date.now();
    for (const [token, one] of opened) if (one.until < now || opened.size >= MOST) opened.delete(token);
    const token = crypto.randomBytes(24).toString('base64url');
    opened.set(token, { root: page.root, until: now + LIFE_MS, device: access ? access.deviceOf(res) : null });
    const src = `/play/${token}/${page.path.split('/').map(encodeURIComponent).join('/')}`;
    const script = `const f=document.createElement('iframe'),k=${JSON.stringify(`togetherness.saved.${runId}`).replaceAll('<', '\\u003c')};
try{f.name=localStorage.getItem(k)||'{}'}catch{}
addEventListener('message',e=>{if(e.source===f.contentWindow&&e.data&&e.data.togetherness==='save'&&typeof e.data.text==='string'&&e.data.text.length<=${MAX_SAVED_CHARS})try{localStorage.setItem(k,e.data.text)}catch{}});
Object.assign(f,{id:'app',title:document.title,sandbox:${JSON.stringify(SANDBOX)},allow:'autoplay *; fullscreen *; gamepad *',allowFullscreen:true,src:${JSON.stringify(src).replaceAll('<', '\\u003c')}});
f.addEventListener('load',()=>f.focus());
// Only now: a frame that is there already does not take its name along to the page.
document.body.append(f);`;
    const hash = crypto.createHash('sha256').update(script).digest('base64');
    res.removeHeader('X-Frame-Options');
    res.set({
      'Content-Security-Policy': `default-src 'none'; frame-src ${addresses(req, `/play/${token}/`)}; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    });
    res.type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(page.label)}</title>
<style>html,body{margin:0;height:100%}iframe{display:block;border:0;width:100%;height:100%;background:#fff}</style>
<body><script>${script}</script></body></html>`);
  };
  app.get('/open/:run/:handoff/:which', ...(access ? [access.signedIn] : []), wrapper);

  app.use('/play/:token', (req, res) => {
    const token = String(req.params.token);
    const one = opened.get(token);
    const own = addresses(req, `/play/${token}/`);
    res.removeHeader('X-Frame-Options');
    res.set({
      // Also when somebody opens the address outside its frame.
      'Content-Security-Policy': `sandbox ${SANDBOX}; default-src ${own} 'unsafe-inline' 'unsafe-eval' data: blob:; base-uri ${own}; form-action 'none'; frame-ancestors 'self'; webrtc 'block'`,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'X-DNS-Prefetch-Control': 'off',
      // Its origin is nobody's, so to a browser even its own files come from elsewhere.
      'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin',
    });
    const refuse = (text: string) => { res.status(404).type('text/plain').send(text); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return refuse('Not found.');
    if (!one || one.until < Date.now() || (access && !access.isSignedIn(one.device))) return refuse('This page is no longer open. Start it again from the run.');
    try {
      let file = resolveInside(one.root(), decodeURIComponent(req.path).replace(/^\/+/, '') || 'index.html');
      if (file.isDirectory) file = resolveInside(one.root(), `${file.rel}/index.html`);
      if (!file.exists || file.isDirectory) return refuse('Not found.');
      if (/\.html?$/i.test(path.extname(file.rel))) {
        res.type('html').send(withStorage(fs.readFileSync(file.abs, 'utf8')));
        return;
      }
      res.set('Content-Type', fileType(file.rel));
      // Sound and video are asked for in parts.
      res.sendFile(file.abs, { dotfiles: 'allow', cacheControl: false }, (error) => { if (error && !res.headersSent) refuse('Not found.'); });
    } catch (error) {
      if (error instanceof BoundaryError || error instanceof InputError || error instanceof URIError) return refuse('Not found.');
      throw error;
    }
  });
}

/** An address on this app for a policy, whether the browser came by HTTP or, through a proxy, HTTPS. The host was checked at the door. */
function addresses(req: Request, at: string): string {
  const host = String(req.headers.host ?? '').replace(/[^\w.:[\]-]/g, '');
  return `http://${host}${at} https://${host}${at}`;
}
