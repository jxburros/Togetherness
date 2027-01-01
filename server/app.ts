import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebReader, type Ask } from './web.js';
import { Access, isLoopback, type Network } from './access.js';
import { CodeRunner } from './code.js';
import { Agents } from './agents.js';
import { awards, BADGES, changeBadgeNote, giveBadge, takeBadge } from './badges.js';
import { Db } from './db.js';
import { labelTable, LABELS, markDecision, readLabels } from './decisions.js';
import { deleteDiaryEntry, hideDiaryEntry } from './diary.js';
import { EventHub } from './events.js';
import { FolderDialog } from './folder-dialog.js';
import { deletedAgents } from './history.js';
import { modelHistory, modelsUsed } from './model-history.js';
import { archiveBoard, boardState, createBoard, deleteGlobalPost, hideGlobalPost, listBoards } from './global-board.js';
import { Libraries } from './libraries.js';
import { prunePictures, readPicture } from './pictures.js';
import { instanceId } from './instance.js';
import { ensureDataDir, resolveDataDir, findAppFile } from './paths.js';
import { sendBundle } from './offline-bundle.js';
import { prepareWheels, wheelEntries } from './wheels.js';
import { Catalog } from './catalog.js';
import { OutsideTools } from './outside-tools.js';
import { InputError, presets, Providers } from './providers.js';
import { openPages } from './player.js';
import { openCommand, openFolder } from './open-folder.js';
import { applyArrival, drain, isMove, movePlan, receiveMove, sendMove, suggestedFolder } from './move.js';
import { applyCatalogRates, priceCandidates } from './rates.js';
import { agentExportParts, buildAgentExport } from './agent-export.js';
import { buildExport, runExportParts } from './export.js';
import { buildTranscriptsExport } from './transcripts-export.js';
import type { Download } from './export-parts.js';
import { addNote, changeNote, deleteNote, notesOn } from './notes.js';
import type { Fetch } from './registries.js';
import { Setups } from './setups.js';
import { forgetTool, keepEarlierDesigns, savedTools } from './space-tools.js';
import { deleteTag, renameTag, tagMany } from './tags.js';
import { RunManager } from './runner/manager.js';
import { Updater, type UpdateOptions } from './updates.js';
import { Search } from './search.js';
import { MachinePacks } from './machine-packs.js';
import { RUNNER_FILE } from './machines.js';
import { Ledger } from './usage.js';
import { findBrowser, PageViewer } from './viewer.js';

export interface AppOptions {
  dataDir?: string;
  /** One port, or several to try in order. */
  port?: number | number[];
  /** Folder with the built web UI, when there is one. */
  webDir?: string | null;
  /** Extra origins allowed to call the API (the Vite dev server). */
  devOrigins?: string[];
  /** How this copy is installed. Left out, it counts as running from source and never checks by itself. */
  updates?: UpdateOptions;
  /** Ends the app, for the Quit button. Left out, there is none. */
  quit?: () => void;
  /** The browser agents see pages in. Left out, one is looked for; null means none. */
  browser?: string | null;
  /** Opens the system's folder window; tests bring their own. */
  folderDialog?: FolderDialog;
  /** Shows a folder in the file manager; tests bring their own. */
  openFolder?: (folder: string) => Promise<void>;
  /** Downloads libraries; tests bring their own. */
  libraryFetch?: Fetch;
  /** Asks sites for the pages agents read; tests bring their own. */
  askSite?: Ask;
  /** It runs without a window of its own. */
  background?: boolean;
  /** Let the user's other devices in, once they sign in. Left out, only this computer is answered. */
  server?: {
    /** Forget the password and every signed-in device first. */
    resetSignIn?: boolean;
    /** The networks that count as home; tests bring their own. */
    networks?: () => Network[];
    /** Its own addresses on a VPN; tests bring their own. */
    onVpn?: () => string[];
  };
}

export interface RunningApp {
  port: number;
  url: string;
  db: Db;
  hub: EventHub;
  ledger: Ledger;
  providers: Providers;
  runs: RunManager;
  recovered: number;
  /** Who may come in, when this is a server. */
  access: Access | null;
  close(): Promise<void>;
}

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function hostName(value: string | undefined): string {
  if (!value) return '';
  return value.startsWith('[') ? value.slice(0, value.indexOf(']') + 1) : value.split(':')[0] ?? '';
}

/**
 * The server holds credentials and can write files, so it only answers
 * requests that are plainly from this machine's own browser tab: a local Host
 * header (which defeats DNS rebinding), and for anything that changes state a
 * JSON body (which defeats cross-site form posts) and this app's own page as
 * the Origin: other programs on this computer serve pages too.
 */
function localOnly(devOrigins: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!LOCAL_HOSTS.has(hostName(req.headers.host))) {
      res.status(403).json({ error: 'This app only answers requests addressed to localhost.' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      const origin = req.headers.origin;
      if (origin) {
        let ok = false;
        try { ok = new URL(origin).host === req.headers.host || devOrigins.includes(origin); } catch { ok = false; }
        if (!ok) {
          res.status(403).json({ error: 'Cross-site requests are not accepted.' });
          return;
        }
      }
      if (!req.is('application/json') && !isMove(req)) {
        res.status(415).json({ error: 'Send JSON.' });
        return;
      }
    }
    next();
  };
}

type Handler = (req: Request, res: Response) => unknown | Promise<unknown>;

const wrap = (handler: Handler) => async (req: Request, res: Response) => {
  try {
    const result = await handler(req, res);
    if (!res.headersSent) res.json(result ?? { ok: true });
  } catch (error) {
    if (error instanceof InputError) {
      res.status(400).json({ error: error.message });
      return;
    }
    console.error('[api]', req.method, req.path, error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Something went wrong.' });
  }
};

const param = (req: Request, name: string): string => String(req.params[name] ?? '');

export async function startApp(options: AppOptions = {}): Promise<RunningApp> {
  const dataDir = ensureDataDir(options.dataDir ?? resolveDataDir());
  applyArrival(dataDir);
  const db = new Db(path.join(dataDir, 'togetherness.sqlite'));
  keepEarlierDesigns(db);
  const hub = new EventHub();
  const ledger = new Ledger(db, hub);
  const providers = new Providers(db, ledger, hub);
  const agents = new Agents(db, hub, providers);
  const browser = options.browser === undefined ? findBrowser() : options.browser;
  const viewer = browser ? new PageViewer(browser) : null;
  const libraries = new Libraries(db, hub, dataDir, () => runs.busy(), options.libraryFetch);
  const runs: RunManager = new RunManager(db, hub, providers, ledger, dataDir, viewer, new CodeRunner(libraries, viewer), new WebReader(options.askSite));
  const packs = new MachinePacks(db, hub, dataDir, runs.machines, options.libraryFetch);
  const search = new Search(db, hub, providers, ledger);
  runs.packsOn = (id) => packs.words(id);
  const outside = new OutsideTools(db, hub, dataDir, (id) => runs.activeRuns().some((run) => run.usesOutside(id)));
  runs.outside = outside;
  const catalog = new Catalog(db,hub,runs.machines);
  const recovered = runs.recover();
  const updater = new Updater(db, hub, () => runs.busy(), options.updates ?? { installDir: null, restart: () => undefined });
  if (options.updates) updater.start();

  const app = express();
  let port = 0;
  app.disable('x-powered-by');
  const access = options.server ? new Access(db, hub, () => port, options.server.networks, options.server.onVpn) : null;
  if (options.server?.resetSignIn) access?.reset();
  app.use(access ? access.door : localOnly(options.devOrigins ?? ['http://127.0.0.1:5173', 'http://localhost:5173']));
  /** Whether the browser is on the computer the app runs on, so that a window opened here is seen. */
  const isHere = (req: Request) => !access || (req.res?.locals.place === 'home' && isLoopback(req.socket.remoteAddress ?? ''));
  // For a second copy that wants to know whether this one has its data folder.
  app.get('/api/instance', (req, res) => {
    if (isHere(req)) res.json({ instance: instanceId(dataDir), server: access !== null });
    else res.status(404).json({ error: 'Not found.' });
  });
  if (access) {
    app.use('/api', access.signIn());
    app.use('/api', access.signedIn);
  } else app.get('/api/session', (_req, res) => { res.json({ server: false, place: 'home', signedIn: true, needsSetup: false }); });
  app.use(express.json({ limit: '2mb' }));
  const api = express.Router();
  let latest: Response | null = null;

  if (access) api.use('/access', access.settings());
  api.get('/events', (_req, res) => {
    hub.attach(res);
    access?.follow(res);
  });
  api.get('/meta', wrap((req) => ({
    presets: presets(),
    dataDir,
    defaults: runs.defaults(),
    catalogUrl: db.getSetting<string>('catalogUrl', ''),
    activeRunIds: runs.activeRuns().map((run) => run.id),
    platform: process.platform,
    browser: viewer?.name ?? null,
    background: options.background ?? false,
    canOpenFolders: isHere(req) && (options.openFolder !== undefined || openCommand('') !== null),
    canQuit: options.quit !== undefined,
  })));
  api.post('/quit', wrap((req) => {
    if (!options.quit) throw new InputError('Stop the app where it was started.');
    const going = runs.activeRuns().length;
    if (going && req.body?.stopRun !== true) throw new InputError(going === 1 ? 'A run is in progress. Quitting ends it.' : `${going} runs are in progress. Quitting ends them.`);
    if (updater.installing) throw new InputError('The app is updating and will restart in a moment.');
    // Answer first.
    setTimeout(options.quit, 200);
  }));
  api.put('/settings', wrap((req) => {
    const body = req.body as { catalogUrl?: unknown; runDefaults?: Record<string, unknown> };
    if (body.catalogUrl !== undefined) {
      const url = String(body.catalogUrl ?? '').trim();
      if (url && !/^https:\/\//i.test(url)) throw new InputError('The rate catalog URL must start with https://');
      db.setSetting('catalogUrl', url);
    }
    if (body.runDefaults) runs.saveDefaults(body.runDefaults);
    hub.emit('providers');
    return { defaults: runs.defaults(), catalogUrl: db.getSetting<string>('catalogUrl', '') };
  }));

  // ---- updates ----
  api.get('/updates', wrap(() => updater.status()));
  api.put('/updates', wrap((req) => {
    if (typeof req.body?.auto !== 'boolean') throw new InputError('Choose whether to check for updates.');
    updater.setAuto(req.body.auto);
  }));
  api.post('/updates/check', wrap(() => updater.check()));
  api.post('/updates/install', wrap(() => updater.install()));

  // ---- moving to another computer ----
  const idle = (doing: string) => {
    if (runs.busy()) throw new InputError(`A run is in progress. Stop it or wait until it has ended, and then ${doing}.`);
    if (updater.installing) throw new InputError('The app is updating and will restart in a moment. Try again after that.');
    if (moving) throw new InputError('Something is being moved already. Wait until that is done.');
  };
  let moving = false;
  /** Everything came in, and is put in place at the next start. */
  let arrived = false;
  const oneMove = async <T>(work: () => Promise<T>): Promise<T> => {
    moving = true;
    try { return await work(); } finally { moving = false; }
  };
  const holds = () => ({ runs: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runs WHERE deleted_at IS NULL')!.n, agents: db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agents WHERE deleted_at IS NULL')!.n });
  // Only at the computer itself: keys are never sent to another device.
  api.get('/move', wrap((req) => ({ ...movePlan(db, dataDir), canSendKeys: isHere(req) })));
  api.get('/move/here', wrap((_req, res) => ({ ...holds(), into: suggestedFolder(), restarts: !!options.updates?.installDir, allowed: !access || res.locals.place === 'home', arrived })));
  api.get('/move/file', wrap(async (req, res) => {
    idle('gather everything');
    const keys = req.query.keys === '1';
    if (keys && !isHere(req)) throw new InputError('API keys can only be included in a browser on the computer the app runs on, not on this device.');
    const without = String(req.query.without ?? '').split(',').filter(Boolean);
    try {
      await oneMove(() => sendMove(db, dataDir, updater.current, { keys, libraries: req.query.libraries === '1', without }, res, () => {
        res.set({ 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="togetherness-move-${new Date().toISOString().slice(0, 10)}.tar.gz"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      }));
    } catch (error) {
      if (!res.headersSent) throw error;
      // The download breaks off, which is how the browser learns of it.
      console.error('[move] not finished:', error instanceof Error ? error.message : error);
      res.destroy();
    }
  }));
  api.post('/move', wrap(async (req, res) => {
    try {
      if (!isMove(req)) throw new InputError('Send the file that was made on the other computer.');
      if (access && res.locals.place !== 'home') throw new InputError('This can only be done from a device at home.');
      idle('bring everything in');
      const here = holds();
      if ((here.runs || here.agents) && req.query.replace !== '1') throw new InputError('There are runs or agents here already. Say that they may be replaced.');
      const arrival = await oneMove(() => receiveMove(db, dataDir, updater.current, req, { into: req.query.into }));
      const again = options.updates?.installDir ? options.updates.restart : options.quit;
      // Whatever is done from now on would be lost with the old data. Answer first.
      moving = true;
      arrived = true;
      if (again) setTimeout(again, 200);
      return arrival;
    } catch (error) {
      await drain(req);
      throw error;
    }
  }));

  // ---- libraries for agents' code ----
  api.post('/libraries/pack', wrap((req) => libraries.choosePack(req.body ?? {})));
  api.get('/machine-packs', wrap(() => ({ ...packs.state(), machines: runs.machines.list().map((machine) => ({ id: machine.id, name: machine.name, sent: packs.sent(machine.id) })) })));
  api.put('/machine-packs/:language', wrap((req) => packs.setList(param(req, 'language'), req.body?.list)));
  api.post('/machine-packs/:language/fetch', wrap((req) => packs.fetch(param(req, 'language'))));
  api.post('/machine-packs/:language/send', wrap((req) => packs.send(param(req, 'language'), String(req.body?.machineId ?? ''))));
  api.get('/libraries', wrap(() => libraries.status()));
  api.post('/libraries', wrap((req) => libraries.add(req.body ?? {})));
  api.post('/libraries/remove', wrap((req) => libraries.remove(req.body ?? {})));
  api.post('/libraries/fetch', wrap((req) => libraries.fetch(req.body?.newer === true)));

  // ---- the user's own tools ----
  // Adding one means starting a program, so that is only for whoever sits at this computer.
  const atHere = (req: Request) => { if (!isHere(req)) throw new InputError('Programs can only be added or changed in a browser on the computer the app runs on, not on this device.'); };
  api.get('/machine-packs/:language/download',wrap((req,res) => {
    atHere(req);
    const language = param(req,'language');
    return sendBundle(res, language, packs.bundle(language));
  }));
  api.post('/catalog/wheels/download',wrap(async (req,res) => {
    atHere(req);
    const ids = wheelEntries.filter(id => Array.isArray(req.body?.ids) && req.body.ids.includes(id));
    const tags = req.body?.tags;
    if (!ids.length || !Array.isArray(tags) || !tags.length || tags.length > 4000 ||
        tags.some(t => typeof t !== 'string' || !/^[a-z0-9_.-]{3,160}$/i.test(t)))
      throw new InputError('Choose Python packages and a valid runner profile.');
    await sendBundle(res,'python',await prepareWheels(ids,tags));
  }));
  api.post('/catalog/wheels',wrap(async req=>{
    atHere(req);
    const ids=wheelEntries.filter(id=>Array.isArray(req.body?.ids)&&req.body.ids.includes(id));
    if(!ids.length) throw new InputError('Choose supported Python packages.');
    const machineId=String(req.body?.machineId??'');
    await runs.machines.installWheels(machineId,ids);
    await catalog.add({ids,machineId});
  }));
  api.get('/catalog',wrap(()=>catalog.list()));
  api.post('/catalog',wrap(req=>{ atHere(req); return catalog.add(req.body??{}); }));
  api.get('/tools', wrap((req) => ({ ...outside.state(), canChange: isHere(req) })));
  api.post('/tools', wrap(async (req) => { atHere(req); return { id: await outside.add(req.body ?? {}) }; }));
  api.put('/tools/:id', wrap((req) => { atHere(req); return outside.change(param(req, 'id'), req.body ?? {}); }));
  api.post('/tools/:id/check', wrap((req) => { atHere(req); return outside.check(param(req, 'id')); }));
  api.post('/tools/:id/switch', wrap((req) => outside.switch(param(req, 'id'), req.body?.tool, req.body?.on)));
  api.delete('/tools/:id', wrap((req) => outside.remove(param(req, 'id'))));

  // ---- providers ----
  api.get('/connections', wrap(() => providers.list()));
  api.post('/connections', wrap((req) => providers.create(req.body)));
  api.patch('/connections/:id', wrap((req) => {
    const view = providers.update(param(req, 'id'), req.body);
    runs.retryConnection(view.id);
    return view;
  }));
  api.get('/free-presets', wrap(() => providers.freePresets()));
  api.post('/connections/:id/allowances', wrap((req) => providers.saveAllowance(param(req, 'id'), req.body ?? {})));
  api.post('/connections/:id/free-offer', wrap((req) => providers.takeFreeOffer(param(req, 'id'))));
  api.patch('/allowances/:id', wrap((req) => providers.changeAllowance(param(req, 'id'), req.body ?? {})));
  api.post('/allowances/:id/mark', wrap((req) => providers.markAllowance(param(req, 'id'), req.body?.model, req.body?.out === true)));
  api.delete('/allowances/:id', wrap((req) => providers.removeAllowance(param(req, 'id'))));
  api.delete('/connections/:id', wrap((req) => providers.remove(param(req, 'id'))));
  api.post('/connections/:id/test', wrap(async (req) => {
    const result = await providers.test(param(req, 'id'));
    if (result.ok) runs.retryConnection(param(req, 'id'));
    return result;
  }));
  api.get('/connections/:id/available-models', wrap(async (req) => {
    try {
      const models = await providers.availableModels(param(req, 'id'));
      return { models: providers.offered(param(req, 'id'), models) };
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError(`Could not list models: ${error instanceof Error ? error.message : 'request failed'}`);
    }
  }));
  api.put('/connections/:id/models', wrap((req) => providers.saveModel(param(req, 'id'), String(req.body?.model ?? ''), req.body ?? {})));
  api.post('/connections/:id/models/remove', wrap((req) => providers.removeModel(param(req, 'id'), String(req.body?.model ?? ''))));
  api.post('/connections/:id/archive', wrap((req) => {
    if (!providers.row(param(req, 'id'))) throw new InputError('Unknown connection.');
    ledger.archiveAndReset(param(req, 'id'));
    hub.emit('providers');
  }));
  api.get('/connections/:id/price-updates', wrap(async (req) => {
    try {
      return await priceCandidates(db, param(req, 'id'));
    } catch (error) {
      throw new InputError(error instanceof Error ? error.message : 'Could not load the rate catalog.');
    }
  }));
  api.post('/connections/:id/price-updates', wrap(async (req) => {
    const models = Array.isArray(req.body?.models) ? (req.body.models as unknown[]).map(String) : [];
    const applied = await applyCatalogRates(db, param(req, 'id'), models);
    hub.emit('providers');
    return { applied };
  }));

  const send = (res: Response, { file, type, data }: Download) => {
    res.set({ 'Content-Type': type, 'Content-Disposition': `attachment; filename="${file}"`, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(data);
  };

  // ---- searching everything, for the user ----
  api.get('/search', wrap((req) => search.find(String(req.query.q ?? ''))));
  api.get('/search/state', wrap(() => search.state()));
  api.put('/search/model', wrap((req) => search.choose(req.body?.model ?? null)));
  api.post('/search/read', wrap(() => search.read()));

  // ---- models, across every connection ----
  api.get('/models/used', wrap(() => modelsUsed(db)));
  api.get('/models/history', wrap((req) => modelHistory(db, providers, ledger, String(req.query.model ?? ''))));

  // ---- agents ----
  api.get('/agents', wrap(() => agents.list()));
  api.get('/agents/deleted', wrap(() => deletedAgents(db)));
  api.get('/skills', wrap(() => agents.knownSkills()));
  api.get('/agents/:id', wrap((req) => {
    const id = param(req, 'id');
    const agent = agents.get(id);
    // What the agents it carries on from did still belongs to them, and is shown as theirs.
    const inherited = agent.predecessors.map((earlier) => ({ agent: earlier, history: runs.agentRuns(earlier.id), awards: awards(db, { agent: earlier.id }) }));
    return { ...agent, notes: notesOn(db, id), history: runs.agentRuns(id), inherited };
  }));
  api.get('/agents/:id/export', wrap((req, res) => send(res, buildAgentExport(db, runs, param(req, 'id'), req.query))));
  api.get('/agents/:id/export/parts', wrap((req) => agentExportParts(db, runs, param(req, 'id'), req.query.run)));
  api.post('/agents/:id/notes', wrap((req) => addNote(db, hub, param(req, 'id'), req.body?.body)));
  api.patch('/agent-notes/:id', wrap((req) => changeNote(db, hub, Number(param(req, 'id')), req.body?.body)));
  api.delete('/agent-notes/:id', wrap((req) => deleteNote(db, hub, Number(param(req, 'id')))));
  api.post('/agents', wrap((req) => agents.create(req.body ?? {})));
  api.patch('/agents/:id', wrap((req) => agents.change(param(req, 'id'), req.body ?? {})));
  api.put('/agents/:id/profile', wrap((req) => agents.setProfile(param(req, 'id'), req.body ?? {})));
  api.post('/agents/:id/profile/confirm', wrap((req) => agents.confirmProfile(param(req, 'id'))));
  api.post('/agents/:id/sunset', wrap((req) => agents.sunset(param(req, 'id'))));
  api.post('/agents/:id/successor', wrap((req) => agents.successor(param(req, 'id'), req.body ?? {})));
  api.post('/agents/:id/marks', wrap((req) => agents.addMark(param(req, 'id'), req.body?.text)));
  api.delete('/agent-marks/:id', wrap((req) => agents.removeMark(Number(param(req, 'id')))));
  const deleteAgent = (id: string) => agents.remove(id);
  api.delete('/agents/:id', wrap((req) => {
    deleteAgent(param(req, 'id'));
    prunePictures(db);
    hub.emit('agents');
  }));
  // Several at once, from the list.
  api.post('/agents/several', wrap((req) => {
    const ids = Array.isArray(req.body?.agentIds) ? [...new Set((req.body.agentIds as unknown[]).map(String))] : [];
    if (!ids.length) throw new InputError('Choose at least one agent.');
    const act = ({
      star: (id) => db.run('UPDATE agents SET starred = 1 WHERE id = ?', id),
      unstar: (id) => db.run('UPDATE agents SET starred = 0 WHERE id = ?', id),
      archive: (id) => db.run('UPDATE agents SET archived_at = COALESCE(archived_at, ?) WHERE id = ?', Date.now(), id),
      unarchive: (id) => db.run('UPDATE agents SET archived_at = NULL WHERE id = ?', id),
      delete: deleteAgent,
    } as Record<string, (id: string) => unknown>)[String(req.body?.do)];
    if (!act) throw new InputError('Choose what to do with them.');
    db.tx(() => { for (const id of ids) act(id); });
    prunePictures(db);
    hub.emit('agents');
  }));
  const tagged = (change: (body: Record<string, unknown>) => void) => wrap((req) => {
    change(req.body ?? {});
    hub.emit('agents');
  });
  api.post('/tags', tagged((body) => tagMany(db, body)));
  api.post('/tags/rename', tagged((body) => renameTag(db, body)));
  api.post('/tags/delete', tagged((body) => deleteTag(db, body.tag)));
  api.get('/pictures/:id', wrap((req, res) => {
    const picture = readPicture(db, param(req, 'id'));
    if (!picture) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    res.set({
      'Content-Type': picture.mime,
      // The id is the hash of the bytes, so a picture never changes under its address.
      'Cache-Control': 'private, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'none'",
    });
    res.end(picture.data);
  }));

  // ---- folder picker ----
  const folderDialog = options.folderDialog ?? new FolderDialog();
  api.post('/fs/pick', wrap((req, res) => {
    if (!isHere(req)) return { unavailable: true };
    // Leaving the page closes the window; nobody is waiting for its answer.
    res.on('close', () => { if (!res.writableFinished && latest === res) folderDialog.close(); });
    latest = res;
    return folderDialog.pick(req.body?.start);
  }));
  // The page's own list, for when there is no window to open.
  api.get('/fs', wrap((req) => {
    const wanted = typeof req.query.path === 'string' && req.query.path.trim() ? req.query.path.trim() : os.homedir();
    if (!path.isAbsolute(wanted)) throw new InputError('Enter an absolute path.');
    let real: string;
    try { real = fs.realpathSync.native(wanted); } catch { throw new InputError('That folder does not exist.'); }
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(real, { withFileTypes: true }); } catch { throw new InputError('That folder cannot be read.'); }
    const dirs = entries.filter((entry) => entry.isDirectory() && !/^[$.]/.test(entry.name)).map((entry) => entry.name).sort((a, b) => a.localeCompare(b));
    const parent = path.dirname(real);
    const drives = process.platform === 'win32'
      ? 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((letter) => `${letter}:\\`).filter((drive) => fs.existsSync(drive))
      : [];
    return { path: real, parent: parent === real ? null : parent, dirs, files: entries.filter((entry) => entry.isFile()).length, drives, home: os.homedir() };
  }));
  api.post('/fs/mkdir', wrap((req) => {
    const parent = String(req.body?.path ?? '');
    const name = String(req.body?.name ?? '').trim();
    if (!path.isAbsolute(parent) || !name || /[\\/:*?"<>|]/.test(name) || name === '.' || name === '..') throw new InputError('Enter a simple folder name.');
    const target = path.join(parent, name);
    try { fs.mkdirSync(target); } catch (error) { throw new InputError(`Could not create the folder: ${(error as NodeJS.ErrnoException).code ?? 'error'}.`); }
    return { path: target };
  }));

  // ---- where runs work ----
  // Only folders the app already knows can be opened, so these take no path.
  const show = options.openFolder ?? ((folder: string) => openFolder(folder));
  const open = (req: Request, folder: string) => {
    if (!isHere(req)) throw new InputError('Folders open on the computer the app runs on, not on this device.');
    return show(folder);
  };
  api.get('/folders', wrap(() => ({ ...runs.folders.state(), leftovers: runs.leftoverCount() })));
  api.get('/folders/leftovers', wrap(() => runs.leftovers()));
  api.post('/folders/leftovers/clear', wrap((req) => ({ results: runs.clearMany(req.body?.runs) })));
  api.post('/folders/home/open', wrap((req) => open(req, runs.folders.home() ?? '')));
  api.post('/folders/:id/open', wrap((req) => open(req, runs.folders.pathOf(param(req, 'id')))));
  api.post('/runs/:id/open', wrap((req) => open(req, runs.folderOf(param(req, 'id')))));
  // ---- workspaces and machines ----
  api.post('/workspaces', wrap((req) => ({ id: runs.folders.addSpace(req.body ?? {}) })));
  api.patch('/workspaces/:id', wrap((req) => runs.folders.changeSpace(param(req, 'id'), req.body ?? {})));
  api.delete('/workspaces/:id', wrap((req) => runs.folders.removeSpace(param(req, 'id'))));
  api.get('/machines', wrap(() => runs.machines.list()));
  api.get('/machines/runner', wrap((_req, res) => send(res, { file: 'togetherness-runner.mjs', type: 'text/javascript; charset=utf-8', data: fs.readFileSync(findAppFile(RUNNER_FILE)) })));
  api.post('/machines', wrap((req) => runs.machines.add(req.body ?? {})));
  api.patch('/machines/:id', wrap((req) => runs.machines.change(param(req, 'id'), req.body ?? {})));
  api.post('/machines/:id/check', wrap((req) => runs.machines.check(param(req, 'id'))));
  api.post('/machines/:id/wipe', wrap((req) => runs.machines.wipe(param(req, 'id'))));
  api.delete('/machines/:id', wrap((req) => runs.machines.remove(param(req, 'id'))));
  api.put('/folders/home', wrap((req) => runs.folders.setHome(req.body?.path)));
  api.post('/folders', wrap((req) => ({ id: runs.folders.add(req.body ?? {}) })));
  api.patch('/folders/:id', wrap((req) => runs.folders.change(param(req, 'id'), req.body ?? {})));
  api.delete('/folders/:id', wrap((req) => runs.folders.remove(param(req, 'id'))));

  // ---- saved setups ----
  const setups = new Setups(db, runs.folders, providers);
  const changed = <T>(result: T): T => {
    hub.emit('setups');
    return result;
  };
  api.get('/setups', wrap(() => setups.list()));
  api.post('/setups', wrap((req) => changed({ id: setups.create(req.body ?? {}) })));
  api.patch('/setups/:id', wrap((req) => changed(setups.change(param(req, 'id'), req.body ?? {}))));
  api.post('/setups/:id/copy', wrap((req) => changed({ id: setups.copy(param(req, 'id')) })));
  api.delete('/setups/:id', wrap((req) => changed(setups.remove(param(req, 'id')))));
  api.get('/runs/:id/setup', wrap((req) => setups.ofRun(param(req, 'id'))));

  // ---- runs ----
  api.get('/runs', wrap((req) => runs.list(req.query)));
  api.post('/runs/:id/archive', wrap((req) => runs.archive(param(req, 'id'), req.body?.archived !== false)));
  api.delete('/runs/:id', wrap((req) => runs.remove(param(req, 'id'))));
  api.post('/runs', wrap((req) => {
    if (moving) throw new InputError('Everything is being moved. Start the run after that.');
    if (updater.installing) throw new InputError('The app is updating and will restart in a moment. Start the run after that.');
    return { id: runs.create(req.body ?? {}) };
  }));
  api.get('/runs/:id', wrap((req) => runs.state(param(req, 'id'))));
  api.patch('/runs/:id', wrap((req) => runs.rename(param(req, 'id'), req.body?.title)));
  api.get('/runs/:id/files', wrap((req) => runs.files(param(req, 'id'))));
  api.get('/runs/:id/changes/:change', wrap((req) => runs.change(param(req, 'id'), Number(param(req, 'change')))));
  api.get('/runs/:id/file', wrap((req) => runs.file(param(req, 'id'), req.query.path, req.query.revision)));
  api.get('/runs/:id/code/:ran', wrap((req) => runs.codeRun(param(req, 'id'), Number(param(req, 'ran')))));
  api.get('/runs/:id/tool-calls/:call', wrap((req) => runs.outsideCall(param(req, 'id'), Number(param(req, 'call')))));
  api.get('/runs/:id/looks/:look', wrap((req, res) => {
    const image = runs.lookImage(param(req, 'id'), Number(param(req, 'look')));
    if (!image) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'" });
    res.end(image);
  }));
  /** Sound and video, a part at a time when asked: some browsers play nothing otherwise. */
  const play = (req: Request, res: Response, file: { type: string; data: Buffer } | null) => {
    if (!file) {
      res.status(404).json({ error: 'Not found.' });
      return;
    }
    res.set({ 'Content-Type': file.type, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin', 'Content-Security-Policy': "default-src 'none'; media-src 'self'; style-src 'unsafe-inline'" });
    const asked = req.range(file.data.length);
    if (asked === -1) {
      res.status(416).set('Content-Range', `bytes */${file.data.length}`).end();
      return;
    }
    const part = Array.isArray(asked) && asked.type === 'bytes' && asked.length === 1 ? asked[0]! : null;
    if (part) res.status(206).set('Content-Range', `bytes ${part.start}-${part.end}/${file.data.length}`);
    res.end(part ? file.data.subarray(part.start, part.end + 1) : file.data);
  };
  api.get('/runs/:id/looks/:look/clip', wrap((req, res) => {
    const data = runs.lookClip(param(req, 'id'), Number(param(req, 'look')));
    play(req, res, data && { type: 'video/webm', data });
  }));
  api.get('/runs/:id/handoffs/:handoff/file', wrap((req, res) => {
    const files = runs.handoffFiles(param(req, 'id'), Number(param(req, 'handoff')));
    const wanted = String(req.query.path ?? '');
    play(req, res, files.find((file) => file.path === wanted) ?? files.find((file) => file.path.toLowerCase() === wanted.toLowerCase()) ?? null);
  }));
  api.post('/runs/:id/handoffs/:handoff/start/:which', wrap(async (req, res) => {
    const left = new AbortController();
    res.on('close', () => left.abort());
    return runs.startProgram(param(req, 'id'), Number(param(req, 'handoff')), Number(param(req, 'which')), left.signal);
  }));
  api.post('/runs/:id/leader/remove', wrap((req) => runs.controller(param(req, 'id')).removeLeader(req.body?.agent === undefined ? undefined : String(req.body.agent))));
  // Standby agents and work that passes from one agent to another.
  api.post('/runs/:id/activate', wrap((req) => runs.controller(param(req, 'id')).userActivate(req.body ?? {})));
  api.post('/runs/:id/takeovers', wrap((req) => runs.controller(param(req, 'id')).userTakeover(req.body ?? {})));
  // Decision models: what a run asked them, the user's own verdict on each, and labels on finished runs.
  api.get('/runs/:id/decisions', wrap((req) => runs.decisions(param(req, 'id'))));
  api.patch('/decisions/:id', wrap((req) => markDecision(db, hub, Number(param(req, 'id')), req.body ?? {})));
  api.post('/runs/:id/labels', wrap((req) => {
    if (moving) throw new InputError('Everything is being moved. Label the run after that.');
    return runs.label(param(req, 'id'), req.body ?? {});
  }));
  api.get('/labels', wrap(() => ({ built: LABELS, own: runs.ownLabels(), runs: labelTable(db) })));
  api.put('/labels', wrap((req) => {
    db.setSetting('labels', readLabels(req.body?.labels));
    hub.emit('labels');
  }));
  api.get('/runs/:id/renders/:render', wrap(async (req,res) => {
    const {file,name} = runs.machines.renders.download(param(req,'id'),param(req,'render'));
    res.attachment(name).set({'Content-Type':'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
    await new Promise<void>((resolve,reject) => res.sendFile(file, {dotfiles:'allow'}, error => {
      if (!error) resolve();
      else if (res.headersSent) { res.destroy(); resolve(); }
      else reject(error);
    }));
  }));
  api.delete('/runs/:id/renders/:render', wrap(req => runs.machines.renders.remove(param(req,'id'),param(req,'render'))));
  api.get('/runs/:id/made/:made', wrap((req, res) => play(req, res, runs.madeFile(param(req, 'id'), Number(param(req, 'made'))))));
  api.get('/runs/:id/export', wrap((req, res) => {
    send(res, buildExport(db, runs, param(req, 'id'), req.query.parts));
  }));
  // Every run's transcripts in one zip, archived runs included.
  api.get('/transcripts/export', wrap((_req, res) => send(res, buildTranscriptsExport(db))));
  api.get('/runs/:id/export/parts', wrap((req) => runExportParts(db, runs, param(req, 'id'))));
  api.post('/runs/:id/reassemble', wrap((req) => {
    if (moving) throw new InputError('Everything is being moved. Bring the team back after that.');
    if (updater.installing) throw new InputError('The app is updating and will restart in a moment. Bring the team back after that.');
    runs.reassemble(param(req, 'id'), req.body ?? {});
  }));
  api.post('/runs/:id/cards', wrap((req) => runs.askForCards(param(req, 'id'))));
  api.post('/runs/:id/pause', wrap((req) => runs.controller(param(req, 'id')).pause('user')));
  api.post('/runs/:id/resume', wrap((req) => runs.controller(param(req, 'id')).resume()));
  api.post('/runs/:id/stop', wrap((req) => runs.controller(param(req, 'id')).stop()));
  api.post('/runs/:id/limits', wrap((req) => runs.controller(param(req, 'id')).setLimits(req.body ?? {})));
  api.post('/runs/:id/posts', wrap((req) => runs.controller(param(req, 'id')).userPost(req.body ?? {})));
  api.post('/runs/:id/posts/:post/respond', wrap((req) => runs.controller(param(req, 'id')).userRespond(param(req, 'post'), req.body ?? {})));
  api.post('/runs/:id/posts/:post/mark', wrap((req) => runs.controller(param(req, 'id')).userMark(param(req, 'post'), req.body?.mark)));
  api.get('/runs/:id/posts/:post/seen', wrap((req, res) => { res.json(runs.seen(param(req, 'id'), Number(param(req, 'post')))); }));
  api.post('/runs/:id/restore', wrap((req) => ({ results: runs.restore(param(req, 'id'), req.body?.paths, req.body?.force) })));

  api.post('/runs/:id/designate', wrap((req) => runs.designate(param(req, 'id'), req.body ?? {})));
  api.get('/runs/:id/clear', wrap((req) => runs.clearPlan(param(req, 'id'))));
  api.post('/runs/:id/clear', wrap((req) => runs.clear(param(req, 'id'), req.body?.token)));

  // ---- the user's record: badges, and tools teams made ----
  api.get('/badges', wrap(() => BADGES));
  api.get('/awards', wrap((req) => awards(db, typeof req.query.run === 'string' ? { run: req.query.run } : {})));
  api.post('/runs/:id/badges', wrap((req) => giveBadge(db, hub, param(req, 'id'), req.body ?? {})));
  api.patch('/awards/:id', wrap((req) => changeBadgeNote(db, hub, Number(param(req, 'id')), req.body?.note)));
  api.delete('/awards/:id', wrap((req) => takeBadge(db, hub, Number(param(req, 'id')))));
  api.get('/space-tools', wrap(() => savedTools(db)));
  api.delete('/space-tools/:id', wrap((req) => forgetTool(db, hub, param(req, 'id'))));

  // ---- diaries and global boards ----
  // Hiding can be undone. Deleting removes the text here, but not from the transcripts of runs that wrote or read it.
  api.patch('/diary/:id', wrap((req) => hideDiaryEntry(db, hub, Number(param(req, 'id')), req.body?.hidden === true)));
  api.delete('/diary/:id', wrap((req) => deleteDiaryEntry(db, hub, Number(param(req, 'id')))));
  api.get('/global-boards', wrap(() => listBoards(db)));
  api.post('/global-boards', wrap((req) => ({ id: createBoard(db, hub, req.body?.name) })));
  api.get('/global-boards/:id', wrap((req) => boardState(db, param(req, 'id'))));
  api.patch('/global-boards/:id', wrap((req) => archiveBoard(db, hub, param(req, 'id'), req.body?.archived === true)));
  api.patch('/global-posts/:id', wrap((req) => hideGlobalPost(db, hub, Number(param(req, 'id')), req.body?.hidden === true)));
  api.delete('/global-posts/:id', wrap((req) => deleteGlobalPost(db, hub, Number(param(req, 'id')))));

  app.use('/api', api);
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found.' }); });

  openPages(app, access, (run, handoff, which) => runs.pageToOpen(run, handoff, which));

  const webDir = options.webDir === undefined ? null : options.webDir;
  if (webDir && fs.existsSync(path.join(webDir, 'index.html'))) {
    app.use(express.static(webDir));
    app.get(/.*/, (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
  }

  // Express would answer with a stack trace.
  app.use((error: { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    const status = error.status ?? 500;
    if (status >= 500) console.error('[app]', error);
    res.status(status).json({ error: status === 413 ? 'That is too large.' : status < 500 ? 'The request could not be read.' : 'Something went wrong.' });
  });

  const server = http.createServer(app);
  // Everything from another computer can take longer than the usual five minutes to arrive.
  server.requestTimeout = 6 * 3_600_000;
  const listen = (wanted: number) => new Promise<number>((resolve, reject) => {
    server.once('error', reject);
    // Loopback only, unless it is a server: then every IPv4 network. Not IPv6, whose addresses often have no
    // router between them and the internet.
    server.listen(wanted, access ? '0.0.0.0' : '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
  const wanted = [options.port ?? 0].flat();
  for (const [index, candidate] of wanted.entries()) {
    try {
      port = await listen(candidate);
      break;
    } catch (error) {
      // EACCES: Windows sets some ranges of ports aside for itself.
      const taken = ['EADDRINUSE', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '');
      if (!taken || index === wanted.length - 1) throw error;
    }
  }

  return {
    port,
    url: `http://127.0.0.1:${port}`,
    db,
    hub,
    ledger,
    providers,
    runs,
    recovered,
    access,
    async close() {
      updater.close();
      folderDialog.close();
      await libraries.close();
    await packs.close();
    await search.close();
      await runs.close();
      hub.close();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      ledger.close();
      db.close();
    },
  };
}
