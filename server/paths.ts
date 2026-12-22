import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Where app state lives: the database (including stored credentials) and
 * nothing else. Always outside any working folder; `assertOutsideDataDir`
 * enforces that when a run is created.
 */
export function resolveDataDir(): string {
  const override = process.env.TOGETHERNESS_DATA_DIR?.trim();
  if (override) return path.resolve(override);
  if (process.platform === 'win32') {
    const base = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(base, 'Togetherness');
  }
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'Togetherness');
  const base = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'togetherness');
}

export function ensureDataDir(dir: string): string {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // mkdir's mode is ignored for a directory that already exists.
  if (process.platform !== 'win32') {
    try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
  }
  return fs.realpathSync.native(dir);
}

/** Walk up from this module to find a file that ships with the app (works from `server/` and `dist/server/`). */
export function findAppFile(relative: string): string {
  let dir = import.meta.dirname;
  for (let i = 0; i < 6; i += 1) {
    const candidate = path.join(dir, relative);
    if (fs.existsSync(candidate)) return candidate;
    dir = path.dirname(dir);
  }
  throw new Error(`App file not found: ${relative}`);
}

export function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' || process.platform === 'darwin' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** True when `child` is `parent` or lies inside it. Both must already be real paths. */
export function isInside(parent: string, child: string): boolean {
  if (samePath(parent, child)) return true;
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}
