import { InputError } from './providers.js';
import { zip, type ZipEntry } from './zip.js';

/** What the user can tick when exporting a run or an agent, and how the ticked parts become a download. */

export interface Part {
  key: string;
  title: string;
  /** What it holds, where the title does not say. */
  note?: string;
  /** Left out where a number would mean nothing. */
  count?: number;
  /** Roughly, before zipping. Only for parts that can be big. */
  bytes?: number;
  /** Not ticked until the user ticks it. */
  off?: boolean;
}

/** The parts asked for in the address: a comma-separated list, or `standard` when it says nothing. */
export function chosenParts<K extends string>(input: unknown, known: readonly K[], standard: readonly K[] = known): Set<K> {
  if (input === undefined) return new Set(standard);
  const keys = String(input).split(',').map((key) => key.trim()).filter(Boolean);
  if (!keys.length) throw new InputError('Choose something to export.');
  for (const key of keys) if (!(known as readonly string[]).includes(key)) throw new InputError(`"${key}" is not a part that can be exported.`);
  return new Set(keys as K[]);
}

export interface Download { file: string; type: string; data: Buffer }

const TYPES: Record<string, string> = { md: 'text/markdown; charset=utf-8', html: 'text/html; charset=utf-8', json: 'application/json; charset=utf-8' };

/** A zip in a folder of its own with a README, or the file itself when there is only one document in it. */
export function pack(name: string, readme: string, entries: ZipEntry[]): Download {
  const [only] = entries;
  if (!only) throw new InputError('There is nothing in the parts you chose.');
  // Documents the app writes have plain names at the top. Agents' own files keep their folder, and so the zip.
  const type = entries.length === 1 && /^[a-z-]+\.[a-z]+$/.test(only.name) ? TYPES[only.name.split('.')[1]!] : undefined;
  if (type) return { file: `${name}-${only.name}`, type, data: Buffer.from(only.data) };
  return { file: `${name}.zip`, type: 'application/zip', data: zip([{ name: 'README.txt', data: readme }, ...entries].map((entry) => ({ ...entry, name: `${name}/${entry.name}` }))) };
}

/** The lines of a README about files that are in the zip: a name or folder, and what it is. */
export function contents(lines: Array<[string, string]>, entries: ZipEntry[]): string {
  return lines.filter(([name]) => entries.some((entry) => (name.endsWith('/') ? entry.name.startsWith(name) : entry.name === name)))
    .map(([name, about]) => `${name.padEnd(21)} ${about.replaceAll('\n', `\n${' '.repeat(22)}`)}`).join('\n');
}
