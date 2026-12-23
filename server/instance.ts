import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');

/** Tried in this order when the port used last time is taken. */
const USUAL_PORTS = Array.from({ length: 10 }, (_, i) => 47317 + i);

/** Kept here because an unreferenced lock is garbage-collected, which would release it. */
const held = new Set<InstanceType<typeof sqlite.DatabaseSync>>();

const isPort = (value: number) => Number.isInteger(value) && value > 0 && value < 65536;

/**
 * Make this process the only one using the data folder. Returns false when
 * another one is. The operating system drops the lock when the process ends,
 * however it ends, so a crash leaves nothing to clean up.
 */
export function claimDataDir(dataDir: string): (() => void) | false {
  const lock = new sqlite.DatabaseSync(path.join(dataDir, 'running.lock'));
  try {
    lock.exec('BEGIN EXCLUSIVE');
    held.add(lock);
    return () => {
      held.delete(lock);
      lock.close();
    };
  } catch (error) {
    lock.close();
    if (/locked|busy/i.test(String((error as Error).message))) return false;
    throw error;
  }
}

const portFile = (dataDir: string) => path.join(dataDir, 'port');

/** The port the app used last, so that its address stays the same where possible. */
export function lastPort(dataDir: string): number | null {
  try {
    const port = Number(fs.readFileSync(portFile(dataDir), 'utf8'));
    return isPort(port) ? port : null;
  } catch { return null; }
}

export function rememberPort(dataDir: string, port: number): void {
  fs.writeFileSync(portFile(dataDir), `${port}\n`);
}

/** Ports to try, best first. 0 is any free one. A port the user asked for is the only one. */
export function portsToTry(dataDir: string, asked: string | undefined): number[] {
  if (asked?.trim()) {
    if (!isPort(Number(asked))) throw new Error(`TOGETHERNESS_PORT is not a port number: ${asked}`);
    return [Number(asked)];
  }
  const last = lastPort(dataDir);
  return [...new Set([...(last ? [last] : []), ...USUAL_PORTS, 0])];
}

/** Stands for a data folder without giving its path away. */
export const instanceId = (dataDir: string) => crypto.createHash('sha256').update(dataDir).digest('hex');

/** The copy that uses this data folder, if it answers on `port`. Any other program there does not count. */
export async function whoAnswers(port: number, dataDir: string): Promise<{ server: boolean } | null> {
  const ask = async (route: string) => {
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(3000) });
    return response.ok ? await response.json() as { instance?: unknown; server?: unknown; dataDir?: unknown } : null;
  };
  try {
    const answer = await ask('/api/instance');
    if (answer) return answer.instance === instanceId(dataDir) ? { server: answer.server === true } : null;
    // Up to 0.13.0 there was no such address.
    return (await ask('/api/meta'))?.dataDir === dataDir ? { server: false } : null;
  } catch { return null; }
}
