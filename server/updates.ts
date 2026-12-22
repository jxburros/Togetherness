import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from './db.js';
import type { EventHub } from './events.js';
import { findAppFile } from './paths.js';
import { InputError } from './providers.js';
import { unzipTo } from './zip.js';

/**
 * Updates from this app's GitHub releases.
 *
 * An installed copy keeps each version in its own folder, `versions/<version>`,
 * next to a small launcher (packaging/launcher.mjs). An update is unpacked
 * beside the running version, `current.json` is pointed at it, and the server
 * exits with RESTART so the launcher starts the new one. If that does not come
 * up, the launcher goes back. App data lives elsewhere and is not touched.
 *
 * A copy run from source has no launcher: it is told about new versions but
 * never changed, since that folder is somebody's working tree.
 */

const REPOSITORY = 'jxburros/Togetherness';
const LATEST = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const DOWNLOADS = `https://github.com/${REPOSITORY}/releases/download/`;
export const RELEASES_PAGE = `https://github.com/${REPOSITORY}/releases/latest`;
const MAX_PACKAGE_BYTES = 200 * 1024 * 1024;
const CHECK_EVERY_MS = 24 * 60 * 60_000;
const FIRST_CHECK_MS = 3_000;
/** Exit code that asks the launcher to start whatever `current.json` names. The launcher has its own copy. */
export const RESTART = 75;

export interface Release {
  version: string;
  notes: string;
  publishedAt: string | null;
  size: number;
  url: string;
  sha256: string;
}

type Phase = 'idle' | 'checking' | 'downloading' | 'unpacking' | 'restarting';

export interface UpdateOptions {
  /** Root of an installed copy (the launcher's folder); null when running from source. */
  installDir: string | null;
  /** Ends this process so the launcher can start the new version. */
  restart: () => void;
  /** A version the launcher tried and had to back out of. */
  failedVersion?: string | null;
}

export function installedVersion(): string {
  return String((JSON.parse(fs.readFileSync(findAppFile('package.json'), 'utf8')) as { version?: unknown }).version ?? '0.0.0');
}

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Positive when `a` is newer. Both must be plain x.y.z versions. */
export function compareVersions(a: string, b: string): number {
  const [left, right] = [a, b].map((version) => version.split('.').map(Number)) as [number[], number[]];
  for (let i = 0; i < 3; i += 1) if (left[i] !== right[i]) return left[i]! - right[i]!;
  return 0;
}

/** Read GitHub's description of a release, taking nothing for granted. Throws if it is not one this app can install. */
export function readRelease(data: any): Release {
  const version = /^v(.+)$/.exec(String(data?.tag_name ?? ''))?.[1] ?? '';
  if (!VERSION.test(version) || data.draft || data.prerelease) throw new InputError('The latest release on GitHub is not one this app can install.');
  const name = `Togetherness-${version}.zip`;
  const asset = Array.isArray(data.assets) ? data.assets.find((candidate: any) => candidate?.name === name) : undefined;
  if (!asset) throw new InputError(`Release ${version} has no ${name}.`);
  const url = String(asset.browser_download_url ?? '');
  const sha256 = /^sha256:([0-9a-f]{64})$/.exec(String(asset.digest ?? ''))?.[1];
  if (!url.startsWith(DOWNLOADS) || !sha256) throw new InputError(`Release ${version} does not have a download that can be checked.`);
  const size = Number(asset.size);
  if (!(size > 0 && size <= MAX_PACKAGE_BYTES)) throw new InputError(`Release ${version} has an unexpected size.`);
  return {
    version,
    // The release workflow leaves a marker comment at the end of the notes.
    notes: String(data.body ?? '').replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, 50_000),
    publishedAt: typeof data.published_at === 'string' ? data.published_at : null,
    size,
    url,
    sha256,
  };
}

/** Antivirus software on Windows can hold a new folder open for a moment. */
async function moveInto(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

export class Updater {
  readonly current = installedVersion();
  private latest: Release | null = null;
  private checkedAt: number | null = null;
  private phase: Phase = 'idle';
  private received = 0;
  private error: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private stopped = new AbortController();

  constructor(private db: Db, private hub: EventHub, private activeRun: () => boolean, private options: UpdateOptions) {}

  /** Check now and then while the app is open, if the user has left that on. */
  start(): void {
    const next = (delay: number) => {
      this.timer = setTimeout(() => {
        if (this.auto()) void this.check().catch(() => undefined);
        next(CHECK_EVERY_MS);
      }, delay);
      this.timer.unref();
    };
    next(FIRST_CHECK_MS);
  }

  close(): void {
    if (this.timer) clearTimeout(this.timer);
    this.stopped.abort();
  }

  /** True from the start of a download until the restart. No run may start in between. */
  get installing(): boolean {
    return this.phase === 'downloading' || this.phase === 'unpacking' || this.phase === 'restarting';
  }

  private auto(): boolean {
    return this.db.getSetting<boolean>('updateChecks', true);
  }

  setAuto(on: boolean): void {
    this.db.setSetting('updateChecks', on);
    this.hub.emit('updates');
  }

  status() {
    const { latest } = this;
    return {
      current: this.current,
      installed: this.options.installDir !== null,
      auto: this.auto(),
      phase: this.phase,
      progress: this.phase === 'downloading' && latest ? Math.min(1, this.received / latest.size) : null,
      checkedAt: this.checkedAt,
      error: this.error,
      failedVersion: this.options.failedVersion ?? null,
      releasesPage: RELEASES_PAGE,
      available: latest && compareVersions(latest.version, this.current) > 0
        ? { version: latest.version, notes: latest.notes, publishedAt: latest.publishedAt, size: latest.size }
        : null,
    };
  }

  private set(phase: Phase): void {
    this.phase = phase;
    this.hub.emit('updates');
  }

  async check(): Promise<void> {
    if (this.phase !== 'idle') return;
    this.error = null;
    this.set('checking');
    try {
      const response = await fetch(LATEST, {
        headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'update-check' },
        signal: AbortSignal.any([this.stopped.signal, AbortSignal.timeout(20_000)]),
      });
      if (response.status === 404) this.latest = null; // Nothing has been released yet.
      else if (!response.ok) throw new InputError(`GitHub answered ${response.status}${response.status === 403 || response.status === 429 ? '; it may be limiting requests from this network. Try again later' : ''}.`);
      else this.latest = readRelease(await response.json());
      this.checkedAt = Date.now();
    } catch (error) {
      this.error = `Could not check for updates. ${error instanceof InputError ? error.message : 'GitHub could not be reached.'}`;
    } finally {
      this.set('idle');
    }
  }

  /** Download, check and unpack the latest release, then restart into it. Resolves once the work has begun. */
  install(): void {
    const { installDir } = this.options;
    if (!installDir) throw new InputError('This copy runs from source, so it does not replace itself.');
    if (this.phase !== 'idle') throw new InputError('An update is already in progress.');
    const release = this.latest;
    if (!release || compareVersions(release.version, this.current) <= 0) throw new InputError('There is no newer version to install.');
    if (this.activeRun()) throw new InputError('Finish or stop the current run first. Updating restarts the app.');
    this.error = null;
    this.received = 0;
    this.set('downloading');
    void this.replace(installDir, release).catch((error: unknown) => {
      if (this.stopped.signal.aborted) return;
      console.error('[update]', error);
      this.error = `Version ${release.version} was not installed; this version is unchanged. ${error instanceof InputError ? error.message : `(${(error as NodeJS.ErrnoException)?.code ?? (error instanceof Error ? error.message : 'unknown error')})`}`;
      this.set('idle');
    });
  }

  private async replace(installDir: string, release: Release): Promise<void> {
    const versions = path.join(installDir, 'versions');
    const target = path.join(versions, release.version);
    const work = fs.mkdtempSync(path.join(versions, '.update-'));
    try {
      const archive = await this.download(release);
      this.set('unpacking');
      // The package holds a whole installed copy; an update needs only the version folder.
      const unpacked = path.join(work, release.version);
      unzipTo(archive, unpacked, `Togetherness/versions/${release.version}/`);
      const manifest = JSON.parse(fs.readFileSync(path.join(unpacked, 'package.json'), 'utf8')) as { version?: unknown };
      if (manifest.version !== release.version || !fs.existsSync(path.join(unpacked, 'dist', 'server', 'index.js'))) throw new InputError('The download is not a complete copy of the app.');
      // Left from an attempt that did not start.
      fs.rmSync(target, { recursive: true, force: true });
      await moveInto(unpacked, target);
    } finally {
      fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    }
    const pointer = path.join(installDir, 'current.json');
    fs.writeFileSync(`${pointer}.new`, `${JSON.stringify({ version: release.version, previous: this.current })}\n`);
    fs.renameSync(`${pointer}.new`, pointer);
    this.set('restarting');
    // Let the page hear about it first.
    setTimeout(this.options.restart, 400);
  }

  private async download(release: Release): Promise<Buffer> {
    const response = await fetch(release.url, {
      headers: { 'User-Agent': 'update-check' },
      signal: AbortSignal.any([this.stopped.signal, AbortSignal.timeout(15 * 60_000)]),
    });
    if (!response.ok || !response.body) throw new InputError(`The download failed (${response.status}).`);
    const parts: Uint8Array[] = [];
    const hash = crypto.createHash('sha256');
    let told = 0;
    for await (const part of response.body) {
      this.received += part.length;
      if (this.received > release.size) throw new InputError('The download is larger than GitHub said it would be.');
      hash.update(part);
      parts.push(part);
      if (this.received - told > release.size / 50) {
        told = this.received;
        this.hub.emit('updates');
      }
    }
    if (this.received !== release.size || hash.digest('hex') !== release.sha256) throw new InputError('The download does not match the checksum on GitHub.');
    return Buffer.concat(parts);
  }
}
