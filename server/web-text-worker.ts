import { parentPort, workerData } from 'node:worker_threads';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

/**
 * Turns a page into text an agent can read, with headings, lists, tables, code
 * and links in Markdown. Nothing on the page is run or loaded. What the page
 * hides from people is left out, because that is where instructions meant only
 * for a model would be.
 *
 * Runs in a thread of its own; see web.ts. The tree is walked without
 * recursion, because a page can be nested as deeply as its author likes.
 */

export interface PageTextTask { html: string; base: string }
export interface PageText { title: string | null; text: string }

type Node = DefaultTreeAdapterTypes.ChildNode;
type Element = DefaultTreeAdapterTypes.Element;

const MOST_CHARS = 1_000_000;
const SKIP = new Set(['head', 'script', 'style', 'noscript', 'template', 'svg', 'math', 'iframe', 'object', 'canvas', 'audio', 'video', 'button', 'select', 'input', 'textarea', 'dialog']);
/** What surrounds a page's own content. Left out of pages that do not say where that is. */
const AROUND = new Set(['nav', 'footer', 'aside']);
const PARAGRAPHS = new Set(['p', 'ul', 'ol', 'dl', 'table', 'blockquote', 'figure', 'section', 'article', 'details', 'hr', 'form']);
const LINES = new Set(['div', 'main', 'header', 'footer', 'nav', 'aside', 'tr', 'dt', 'dd', 'figcaption', 'summary', 'caption', 'address', 'fieldset', 'legend', 'body']);

const isElement = (node: Node): node is Element => 'tagName' in node;
const attribute = (element: Element, name: string) => element.attrs.find((one) => one.name === name)?.value;
const isHidden = (element: Element) => attribute(element, 'hidden') !== undefined || attribute(element, 'aria-hidden') === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(attribute(element, 'style') ?? '');

function* elements(root: { childNodes: Node[] }): Generator<Element> {
  const stack: Node[] = [...root.childNodes].reverse();
  while (stack.length) {
    const node = stack.pop()!;
    if (!isElement(node)) continue;
    yield node;
    for (let i = node.childNodes.length - 1; i >= 0; i -= 1) stack.push(node.childNodes[i]!);
  }
}

function textUnder(root: Element, base: string, whole: boolean): string {
  let out = '';
  /** Line breaks owed before the next text, and whether a space is. */
  let breaks = 0;
  let space = false;
  let pre = 0;
  let lists = 0;
  const line = (count: number) => { breaks = Math.max(breaks, count); space = false; };
  const put = (text: string) => {
    if (out && breaks) out = `${out.trimEnd()}${'\n'.repeat(breaks)}`;
    else if (space && out && !/\s$/.test(out)) out += ' ';
    breaks = 0;
    space = false;
    out += text;
  };
  const link = (element: Element): string | null => {
    const to = attribute(element, 'href');
    if (!to || to.startsWith('#') || pre) return null;
    try {
      const url = new URL(to, base);
      return /^https?:$/.test(url.protocol) ? url.href : null;
    } catch { return null; }
  };

  // An element is on the stack twice: to enter it and, under its content, to leave it.
  const stack: Array<{ node: Node; leave: boolean }> = [{ node: root, leave: false }];
  while (stack.length && out.length < MOST_CHARS) {
    const { node, leave } = stack.pop()!;
    if (!isElement(node)) {
      if (!('value' in node)) continue;
      if (pre) { if (node.value) put(node.value); continue; }
      const words = node.value.replace(/\s+/g, ' ');
      if (words.startsWith(' ')) space = true;
      if (words.trim()) put(words.trim());
      if (words.endsWith(' ')) space = true;
      continue;
    }
    const name = node.tagName;
    if (!leave) {
      if (SKIP.has(name) || isHidden(node) || (!whole && AROUND.has(name))) continue;
      stack.push({ node, leave: true });
      for (let i = node.childNodes.length - 1; i >= 0; i -= 1) stack.push({ node: node.childNodes[i]!, leave: false });
    }
    if (/^h[1-6]$/.test(name)) { line(2); if (!leave) put(`${'#'.repeat(Number(name[1]))} `); }
    else if (name === 'pre') {
      // The marks themselves are lines of their own.
      if (!leave) { line(2); put('```\n'); pre += 1; } else { pre -= 1; put(out.endsWith('\n') ? '```' : '\n```'); line(2); }
    } else if (name === 'ul' || name === 'ol') { line(lists > (leave ? 1 : 0) ? 1 : 2); lists += leave ? -1 : 1; }
    else if (name === 'li') { line(1); if (!leave) put(`${'  '.repeat(Math.min(6, Math.max(0, lists - 1)))}- `); }
    else if (name === 'br') { if (!leave) { if (pre) put('\n'); else line(1); } }
    else if (name === 'td' || name === 'th') { if (leave) { space = true; put('|'); space = true; } }
    else if (name === 'code' && !pre) { if (!leave) put('`'); else { space = false; put('`'); } }
    else if (name === 'img') { const alt = attribute(node, 'alt')?.trim(); if (!leave && alt) put(`[image: ${alt.replace(/\s+/g, ' ')}]`); }
    else if (name === 'a') { const to = link(node); if (leave && to) { space = true; put(`(${to})`); } }
    else if (PARAGRAPHS.has(name)) line(2);
    else if (LINES.has(name)) line(1);
  }
  return out.replace(/\n{3,}/g, '\n\n').trim().slice(0, MOST_CHARS);
}

function read({ html, base }: PageTextTask): PageText {
  const document = parse(html);
  let title: string | null = null;
  let body: Element | null = null;
  let main: Element | null = null;
  let from = base;
  for (const element of elements(document)) {
    if (element.tagName === 'title' && title === null) title = element.childNodes.map((node) => ('value' in node ? node.value : '')).join('').replace(/\s+/g, ' ').trim().slice(0, 300) || null;
    else if (element.tagName === 'body') body ??= element;
    else if (element.tagName === 'base' && from === base) { try { from = new URL(attribute(element, 'href') ?? '', base).href; } catch { /* as if it were not there */ } }
    else if ((element.tagName === 'main' || attribute(element, 'role') === 'main') && !isHidden(element)) main ??= element;
  }
  const inside = main ? textUnder(main, from, true) : '';
  // Some pages mark an almost empty part as the main one.
  const all = inside.length >= 500 || !body ? '' : textUnder(body, from, false);
  return { title, text: all.length > inside.length * 3 || !main ? all : inside };
}

parentPort!.postMessage(read(workerData as PageTextTask));
