import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { readChart } from './chart.js';
import { mediaType } from './media.js';
import { FileError, resolveInside } from './workspace.js';

/** What a handoff can hold besides text: pictures, sound, charts, a page of its own, and buttons that open what was built. */

export const MAX_START = 6;
const MAX_LABEL_CHARS = 60;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Of all the files in one handoff, because the app keeps a copy of each. */
export const MAX_HANDOFF_BYTES = 30 * 1024 * 1024;

export interface StartSpec { path: string; label: string; kind: 'page' | 'program'; args: string[] }
export interface HandoffExtras { start: StartSpec[]; page: string | null }
export const NO_EXTRAS: HandoffExtras = { start: [], page: null };

const PAGE = /\.html?$/i;
const PROGRAM = /\.([cm]?[jt]sx?|py)$/i;

/** A picture's address as a path in the folder, or the number of something an agent looked at. */
export function shownThing(source: string): { look: number } | { path: string } {
  const look = /^look:(\d+)$/i.exec(source.trim());
  if (look) return { look: Number(look[1]) };
  let file = source.trim().replace(/^\.\//, '');
  try { file = decodeURIComponent(file); } catch { /* A % that is part of the name. */ }
  return { path: file };
}

/** Everything a handoff's text shows, and what is wrong with its charts. */
export function readHandoff(body: string): { sources: string[]; problems: string[] } {
  const sources = new Set<string>();
  const problems: string[] = [];
  renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [remarkGfm],
    urlTransform: (url) => url,
    components: {
      img: ({ src }) => { sources.add(String(src ?? '')); return null; },
      code: ({ className, children }) => {
        if (className !== 'language-chart') return null;
        const chart = readChart(String(children));
        if (typeof chart === 'string') problems.push(`A chart cannot be drawn: ${chart}.`);
        return null;
      },
    },
  }, body));
  return { sources: [...sources], problems };
}

/** The buttons and the page an agent asked for, checked for shape only. */
export function readExtras(args: Record<string, unknown>): HandoffExtras | string {
  const start: StartSpec[] = [];
  for (const raw of (Array.isArray(args.start) ? args.start : []) as Array<Record<string, unknown>>) {
    const file = String(raw.path ?? '').trim();
    const kind = PAGE.test(file) ? 'page' : PROGRAM.test(file) ? 'program' : null;
    if (!kind) return `${file || 'A start button'} cannot be started: name an .html page, or a JavaScript, TypeScript or Python program.`;
    const label = String(raw.label ?? '').replace(/\s+/g, ' ').trim();
    if (!label || label.length > MAX_LABEL_CHARS) return `Each start button needs a label of up to ${MAX_LABEL_CHARS} characters.`;
    start.push({ path: file, label, kind, args: kind === 'program' && Array.isArray(raw.args) ? raw.args.map(String) : [] });
  }
  if (start.length > MAX_START) return `A handoff can have ${MAX_START} start buttons at most.`;
  const page = args.show_page === undefined ? null : String(args.show_page).trim();
  if (page !== null && !PAGE.test(page)) return 'show_page must be an .html file.';
  return { start, page };
}

/** A picture, sound, video or PDF from the folder, for showing in a handoff. */
export function readShown(root: string, input: string): { path: string; type: string; data: Buffer } {
  const file = resolveInside(root, input);
  if (!file.exists || file.isDirectory) throw new FileError(`No file at ${file.rel}.`);
  if (fs.statSync(file.abs).size > MAX_FILE_BYTES) throw new FileError(`${file.rel} is larger than the ${MAX_FILE_BYTES / 1024 / 1024} MB that can be shown.`);
  const data = fs.readFileSync(file.abs);
  const type = path.extname(file.rel).toLowerCase() === '.svg' && /<svg[\s>]/i.test(data.toString('utf8')) ? 'image/svg+xml' : mediaType(data)?.mime;
  if (!type) throw new FileError(`${file.rel} is not a picture, sound, video or PDF that can be shown.`);
  return { path: file.rel, type, data };
}

/** For reviewers, who read the handoff as text. */
export function extrasLines(extras: HandoffExtras): string[] {
  return [
    ...(extras.page ? [`Jeffrey is shown the page ${extras.page}, with this text folded below it.`] : []),
    ...extras.start.map((one) => `Start button "${one.label}": ${one.kind === 'page' ? 'opens' : 'runs'} ${one.path}${one.args.length ? ` with ${one.args.join(' ')}` : ''}.`),
  ];
}
