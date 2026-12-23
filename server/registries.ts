import crypto from 'node:crypto';
import zlib from 'node:zlib';
import semver from 'semver';
import { compareVersions, isPrerelease, parseVersion, satisfies } from './pep440.js';
import { InputError } from './providers.js';
import { safeName } from './zip.js';

/**
 * Downloads packages from npm, PyPI and Pyodide, and nowhere else. Nothing
 * that is downloaded is run here: there are no install scripts, and a package
 * that would need one, or a build, does not work. Every file is compared with
 * the checksum its registry publishes.
 */

export type Fetch = typeof fetch;

const NPM = 'https://registry.npmjs.org/';
const PYPI = 'https://pypi.org/';
const PYPI_FILES = 'https://files.pythonhosted.org/';
const PYODIDE = 'https://cdn.jsdelivr.net/pyodide/';

/** Most hijacked releases are found and withdrawn within days, so a version has to be this old before it is chosen. */
export const MIN_AGE_DAYS = 7;
const MAX_LISTING_BYTES = 60 * 1024 * 1024;
const MAX_FILE_BYTES = 120 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 200 * 1024 * 1024;

const oldEnough = (published: unknown) => typeof published === 'string' && Date.now() - Date.parse(published) >= MIN_AGE_DAYS * 86_400_000;
const tooNew = (name: string) => new InputError(`Every version of ${name} that fits is less than ${MIN_AGE_DAYS} days old. Name an exact version to use one anyway.`);

export interface NpmVersion {
  name: string;
  version: string;
  tarball: string;
  integrity: string;
  dependencies: Record<string, string>;
}

export interface Wheel { name: string; version: string; filename: string; url: string; sha256: string }

export class Registries {
  private listings = new Map<string, Promise<any>>();
  /** Downloads begun before anyone asked for them; each is handed over once. */
  private early = new Map<string, Promise<Buffer | null>>();

  constructor(private get: Fetch, private signal: AbortSignal) {}

  private async download(url: string, most: number, headers: Record<string, string> = {}): Promise<Buffer | null> {
    let response: Response;
    try {
      // A registry has no reason to send us elsewhere.
      response = await this.get(url, { redirect: 'error', headers: { 'User-Agent': 'library-fetch', ...headers }, signal: AbortSignal.any([this.signal, AbortSignal.timeout(10 * 60_000)]) });
    } catch (error) {
      if (this.signal.aborted) throw error;
      throw new InputError(`${new URL(url).host} could not be reached.`);
    }
    if (response.status === 404) return null;
    if (!response.ok || !response.body) throw new InputError(`${new URL(url).host} answered ${response.status}.`);
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of response.body) {
      size += part.length;
      if (size > most) throw new InputError(`A download from ${new URL(url).host} is larger than ${Math.round(most / 1024 / 1024)} MB.`);
      parts.push(part);
    }
    return Buffer.concat(parts);
  }

  /** Begin a download that will be wanted soon. If it fails, whoever then asks for it hears why. */
  begin(url: string): void {
    if (this.early.has(url)) return;
    const download = this.download(url, MAX_FILE_BYTES);
    download.catch(() => undefined);
    this.early.set(url, download);
  }

  private file(url: string): Promise<Buffer | null> {
    const early = this.early.get(url);
    this.early.delete(url);
    return early ?? this.download(url, MAX_FILE_BYTES);
  }

  private listing(url: string, accept: string, keep: (data: any) => unknown): Promise<any> {
    let found = this.listings.get(url);
    if (!found) {
      found = this.download(url, MAX_LISTING_BYTES, { Accept: accept }).then((data) => data && keep(JSON.parse(data.toString('utf8'))));
      found.catch(() => undefined);
      this.listings.set(url, found);
    }
    return found;
  }

  // ---- npm ----

  /** Ask about packages that will be wanted soon, all at once. */
  expect(names: string[]): void {
    for (const name of names) if (isNpmName(name)) void this.npmListing(name).catch(() => undefined);
  }

  /** Of what npm knows about a package, often many megabytes, only what is used here. */
  private npmListing(name: string): Promise<any> {
    return this.listing(NPM + name.replace('/', '%2f'), 'application/json', (data) => ({
      'dist-tags': data['dist-tags'], time: data.time,
      versions: data.versions && Object.fromEntries(Object.entries<any>(data.versions).map(([version, about]) => [version, {
        dist: { tarball: about.dist?.tarball, integrity: about.dist?.integrity }, deprecated: about.deprecated, dependencies: about.dependencies,
        optionalDependencies: about.optionalDependencies, peerDependencies: about.peerDependencies, peerDependenciesMeta: about.peerDependenciesMeta,
      }])),
    }));
  }

  /** The version to use for a range, or null when npm has no such package. An exact version is taken whatever its age. */
  async npm(name: string, range: string | null): Promise<NpmVersion | null> {
    if (!isNpmName(name)) throw new InputError(`"${name.slice(0, 100)}" is not a name npm uses.`);
    const data = await this.npmListing(name);
    if (!data?.versions) return null;
    const exact = range === null ? null : semver.valid(range);
    if (range !== null && semver.validRange(range) === null) throw new InputError(`${name} is asked for by something other than a version ("${range.slice(0, 100)}"), and only versions from npm are used.`);
    const latest: string | undefined = data['dist-tags']?.latest;
    let version: string | null | undefined = exact && data.versions[exact] ? exact : undefined;
    if (exact && !version) throw new InputError(`${name} has no version ${exact}.`);
    if (!version) {
      const fits = Object.keys(data.versions).filter((candidate) => semver.valid(candidate) && (range === null
        ? !semver.prerelease(candidate) && (!latest || semver.lte(candidate, latest))
        : semver.satisfies(candidate, range)));
      if (!fits.length) throw new InputError(`${name} has no version that fits ${range ?? 'here'}.`);
      const old = fits.filter((candidate) => oldEnough(data.time?.[candidate]));
      if (!old.length) throw tooNew(name);
      const kept = old.filter((candidate) => !data.versions[candidate].deprecated);
      version = semver.rsort(kept.length ? kept : old)[0]!;
    }
    const about = data.versions[version];
    const tarball = String(about.dist?.tarball ?? '');
    const integrity = String(about.dist?.integrity ?? '');
    if (!tarball.startsWith(NPM) || !/^sha512-/.test(integrity)) throw new InputError(`${name} ${version} does not have a download that can be checked.`);
    const optional = new Set([...Object.keys(about.optionalDependencies ?? {}), ...Object.entries<any>(about.peerDependenciesMeta ?? {}).filter(([, meta]) => meta?.optional).map(([peer]) => peer)]);
    const dependencies = Object.fromEntries(Object.entries<string>({ ...about.peerDependencies, ...about.dependencies }).filter(([dependency]) => !optional.has(dependency)));
    return { name, version, tarball, integrity, dependencies };
  }

  /** The files of an npm package that its code or its types can need. */
  async npmFiles(tarball: string, integrity: string, keep: (name: string) => boolean): Promise<Array<{ name: string; data: Buffer }>> {
    if (!tarball.startsWith(NPM)) throw new InputError('That is not a download from npm.');
    const data = await this.file(tarball);
    if (!data) throw new InputError('npm no longer has the download.');
    if (`sha512-${crypto.createHash('sha512').update(data).digest('base64')}` !== integrity.split(' ')[0]) throw new InputError('The download does not match the checksum on npm.');
    return untar(zlib.gunzipSync(data, { maxOutputLength: MAX_UNPACKED_BYTES }), keep);
  }

  pyodideCore(version: string, integrity: string, keep: (name: string) => boolean) {
    return this.npmFiles(`${NPM}pyodide/-/pyodide-${version}.tgz`, integrity, keep);
  }

  // ---- Python ----

  /** A package built for Pyodide. Its lock file, which came with a checked download, says what it must be. */
  async pyodideWheel(version: string, file: string, sha256: string): Promise<Buffer> {
    if (!/^[\w.+-]+\.(whl|zip|tar)$/.test(file)) throw new InputError(`"${file}" is not a package file.`);
    return this.checked(await this.file(this.pyodideUrl(version, file)), sha256, file);
  }

  pyodideUrl(version: string, file: string): string {
    return `${PYODIDE}v${version}/full/${file}`;
  }

  async wheel(wheel: Wheel): Promise<Buffer> {
    return this.checked(await this.file(wheel.url), wheel.sha256, wheel.filename);
  }

  private checked(data: Buffer | null, sha256: string, what: string): Buffer {
    if (!data) throw new InputError(`The download ${what} is gone.`);
    if (crypto.createHash('sha256').update(data).digest('hex') !== sha256) throw new InputError(`The download ${what} does not match its checksum.`);
    return data;
  }

  /** A package from PyPI that is written in Python alone; others would have to be built for the browser. Null when PyPI has no such package. */
  async pypi(name: string, range: string, python: string, exact: boolean): Promise<Wheel | null> {
    const data = await this.listing(`${PYPI}simple/${encodeURIComponent(name)}/`, 'application/vnd.pypi.simple.v1+json', (found) => found);
    if (!Array.isArray(data?.files)) return null;
    const running = parseVersion(python)!;
    const fits = (data.files as any[]).flatMap((file) => {
      const match = /^([A-Za-z0-9_.]+)-([^-]+)(?:-\d[^-]*)?-([^-]*py3[^-]*)-none-any\.whl$/.exec(String(file.filename));
      const version = match && parseVersion(match[2]!);
      if (!version || file.yanked || !satisfies(version, range) || (!exact && isPrerelease(version))) return [];
      if (typeof file['requires-python'] === 'string' && !satisfies(running, file['requires-python'])) return [];
      const sha256 = String(file.hashes?.sha256 ?? '');
      if (!String(file.url).startsWith(PYPI_FILES) || !/^[0-9a-f]{64}$/.test(sha256)) return [];
      return [{ parsed: version, old: oldEnough(file['upload-time']), wheel: { name, version: match[2]!, filename: String(file.filename), url: String(file.url), sha256 } }];
    });
    if (!fits.length) throw new InputError(`${name}${range ? ` (${range})` : ''} has no version that works here. It has to be written in Python alone, or be one of the packages built for Pyodide.`);
    const old = exact ? fits : fits.filter((file) => file.old);
    if (!old.length) throw tooNew(name);
    return old.reduce((best, file) => (compareVersions(file.parsed, best.parsed) > 0 ? file : best)).wheel;
  }
}

export const isNpmName = (name: string) => /^(?:@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/i.test(name) && name.length <= 214;
export const isPyName = (name: string) => /^[a-z0-9](?:[a-z0-9._-]*[a-z0-9])?$/i.test(name) && name.length <= 100;

/** The regular files of a tar archive that `keep` wants, without the folder npm puts them all in. Links are left out. */
export function untar(archive: Buffer, keep: (name: string) => boolean): Array<{ name: string; data: Buffer }> {
  const files: Array<{ name: string; data: Buffer }> = [];
  const text = (at: number, length: number) => archive.toString('utf8', at, at + length).replace(/\0[\s\S]*$/, '');
  let long: string | null = null;
  for (let at = 0; at + 512 <= archive.length && archive[at] !== 0;) {
    const size = parseInt(text(at + 124, 12).trim() || '0', 8);
    if (!(size >= 0) || at + 512 + size > archive.length) throw new Error('The archive is damaged.');
    const type = text(at + 156, 1) || '0';
    const data = archive.subarray(at + 512, at + 512 + size);
    const prefix = text(at + 257, 5) === 'ustar' ? text(at + 345, 155) : '';
    if (type === 'x') long = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(data.toString('utf8'))?.[1] ?? long;
    else if (type === 'L') long = data.toString('utf8').replace(/\0[\s\S]*$/, '');
    else if (type !== 'g') {
      const name = (long ?? (prefix ? `${prefix}/` : '') + text(at, 100)).replace(/^\.\//, '');
      long = null;
      const inner = name.slice(name.indexOf('/') + 1);
      if (type === '0' && keep(inner)) {
        if (!safeName(inner)) throw new Error(`The archive has an unsafe entry: ${name.slice(0, 200)}`);
        files.push({ name: inner, data });
      }
    }
    at += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}
