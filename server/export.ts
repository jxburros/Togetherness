import crypto from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import Markdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { formatFileRef, type PostView } from './board.js';
import { describeCapabilities } from './capabilities.js';
import { describeFacts } from './facts.js';
import { parseJson, type Db } from './db.js';
import { spaceMarkdown } from './space.js';
import { Chart, CHART_STYLE, readChart } from './chart.js';
import { shownThing } from './handoff.js';
import type { RunManager } from './runner/manager.js';
import { zip, type ZipEntry } from './zip.js';

/**
 * One run as a zip: a page that shows everything in the order it happened, the
 * same thing as data, each agent's full transcript, every file change and the
 * files as the run left them. The page is self-contained and loads nothing.
 */

type State = ReturnType<RunManager['state']>;

interface ChangeRow { id: number; path: string; agent_name: string; op: string; rev_before: string | null; rev_after: string; before: string | null; after: string; ts: number }
interface TranscriptRow { id: number; agent_id: string; turn: number; kind: string; content: string; ts: number }
interface ActivityRow { id: number; ts: number; agent_name: string | null; kind: string; summary: string }
interface RequestRow { agent_name: string | null; model: string; status: string; attempt: number; started_at: number; finished_at: number | null; prov_input: number | null; prov_output: number | null; prov_cached: number | null; error: string | null; purpose: string | null }
interface Reply { text?: string; reasoning?: string; calls?: Array<{ name: string; arguments: unknown }>; truncated?: boolean; failed?: string }

const OUTCOMES: Record<string, string> = {
  handoff: 'Handoff approved by the team',
  idle: 'Ended idle', stopped: 'Stopped', limit: 'Ended at a limit', blocked: 'Ended blocked', interrupted: 'Interrupted',
};
const TOLD_CAPABILITIES: Record<State['run']['capabilityView'], string> = {
  hidden: 'Agents were not told what any model can do.',
  own: 'Each agent was told only what its own model can do.',
  all: 'Every agent was told what every model on the team can do.',
};
/** Longest piece of text put on the page; the transcripts hold the whole of it. */
const PAGE_TEXT_LIMIT = 6000;

const escape = (text: unknown) => String(text ?? '').replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const pad = (value: number, width = 2) => String(value).padStart(width, '0');
const clock = (at: number) => { const d = new Date(at); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
const day = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const usd = (value: number) => `$${value.toFixed(value >= 1 ? 2 : 4)}`;
const clip = (text: string) => (text.length > PAGE_TEXT_LIMIT ? `${text.slice(0, PAGE_TEXT_LIMIT)}\n[${text.length - PAGE_TEXT_LIMIT} more characters in the transcript]` : text);
const fence = (text: string, language = '') => {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const marks = '`'.repeat(longest + 1);
  return `${marks}${language}\n${text}\n${marks}`;
};
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';

/** Agents' Markdown as HTML. Raw HTML in it is dropped, and links and images are shown as text, so the page loads nothing. */
function markdown(text: string): string {
  return renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [remarkGfm, remarkBreaks],
    components: {
      a: ({ href, children }) => createElement('span', null, children, href && String(children) !== href ? ` (${href})` : ''),
      img: ({ alt, src }) => createElement('span', null, `[image: ${alt || src || ''}]`),
      input: ({ checked }) => createElement('span', null, checked ? '☑ ' : '☐ '),
    },
  }, text));
}

interface HandoffFile { handoff: number; path: string; type: string; data: Buffer }

/** A handoff as HTML, with its pictures and charts in the page itself. */
function handoffHtml(handoff: State['handoffs'][number], files: HandoffFile[], pictures: Picture[]): string {
  const start = handoff.extras.start.map((one) => `<li>${escape(one.label)}: <code>files/${escape(one.path)}</code></li>`).join('');
  const page = handoff.extras.page ? `<p>The team made a page of its own for this handoff: <code>files/${escape(handoff.extras.page)}</code></p>` : '';
  return `${page}${start ? `<p>What it lets you start:</p><ul>${start}</ul>` : ''}<div class="quote md">${renderToStaticMarkup(createElement(Markdown, {
    remarkPlugins: [remarkGfm, remarkBreaks],
    urlTransform: (url) => url,
    components: {
      a: ({ href, children }) => createElement('span', null, children, href && String(children) !== href ? ` (${href})` : ''),
      input: ({ checked }) => createElement('span', null, checked ? '☑ ' : '☐ '),
      img: ({ alt, src }) => {
        const thing = shownThing(String(src ?? ''));
        const file = 'look' in thing ? null : files.find((one) => one.handoff === handoff.id && one.path.toLowerCase() === thing.path.toLowerCase());
        const look = 'look' in thing ? pictures.find((one) => one.id === thing.look) : null;
        const image = look ? { type: 'image/jpeg', data: look.data } : file?.type.startsWith('image/') ? file : null;
        if (image) return createElement('img', { alt: alt ?? '', src: `data:${image.type};base64,${image.data.toString('base64')}` });
        return createElement('span', null, file ? `[${alt || file.path}: ${handoffFileName(file)}]` : `[not available: ${alt || src || ''}]`);
      },
      pre: ({ children }) => {
        const inner = (children as { props?: { className?: string; children?: unknown } } | null)?.props;
        const chart = inner?.className === 'language-chart' ? readChart(String(inner.children)) : null;
        return chart && typeof chart !== 'string' ? createElement(Chart, { chart }) : createElement('pre', null, children);
      },
    },
  }, handoff.body))}</div>`;
}

const handoffFileName = (file: HandoffFile) => `handoff/${file.handoff}/${file.path}`;

function patchOf(change: ChangeRow): string {
  return createTwoFilesPatch(change.before === null ? '/dev/null' : `a/${change.path}`, change.op === 'delete' ? '/dev/null' : `b/${change.path}`, change.before ?? '', change.after, '', '', { context: 3 });
}

function diffHtml(patch: string): string {
  const lines = patch.split('\n').slice(3);
  return `<pre class="diff">${lines.map((line) => `<span class="${line.startsWith('+') ? 'add' : line.startsWith('-') ? 'del' : line.startsWith('@') ? 'gap' : ''}">${escape(line) || ' '}</span>`).join('')}</pre>`;
}

function askLines(post: PostView): string[] {
  const lines: string[] = [];
  if (post.marks.length) lines.push(...post.marks.map((mark) => `${mark.author} ${mark.done ? 'took this on and finished' : mark.kind === 'on_it' ? 'took this on' : 'was responding'}`));
  if (post.ask) lines.push(`${post.ask.choices.length ? `Question (${post.ask.choices.join(' / ')})` : 'Acknowledgement'} asked of ${post.ask.of.join(', ')}${post.ask.waitingOn.length ? `; no response from ${post.ask.waitingOn.join(', ')}` : ''}`);
  for (const response of post.responses) lines.push(`${response.author}: ${response.choice ?? 'acknowledged'}${response.note ? ` (${response.note})` : ''}`);
  return lines;
}

function postHeading(post: PostView): string {
  return `#${post.id} ${post.author}${post.mentions.length ? ` to ${post.mentions.join(', ')}` : ''}${post.repliesTo.length ? ` (reply to ${post.repliesTo.map((id) => `#${id}`).join(', ')})` : ''}${post.unseen.length ? ` (written without seeing ${post.unseen.map((id) => `#${id}`).join(', ')})` : ''}`;
}

function boardMarkdown(state: State): string {
  return ['# Message board', ...state.posts.map((post) => [
    `## ${postHeading(post)}`,
    `_${clock(post.at)}_`,
    // Posts have headings of their own; quoting keeps them inside this one.
    post.body.split('\n').map((line) => `> ${line}`).join('\n'),
    ...(post.files.length ? [`Files: ${post.files.map((ref) => `\`${formatFileRef(ref)}\``).join(', ')}`] : []),
    ...(askLines(post).length ? [askLines(post).map((line) => `- ${line}`).join('\n')] : []),
  ].join('\n\n'))].join('\n\n') + '\n';
}

const CARD_STATUS: Record<string, string> = { asking: 'Still answering.', unread: 'Its answer was not a report card. What it said:', unable: 'No card:' };

function cardsMarkdown(state: State): string {
  return ['# Report cards', 'What each agent said after the run, on its own. Teammates did not see it. The record is what the app logged about that agent.', ...state.cards.map((card) => [
    `## ${card.agent}`,
    `_Asked ${day(card.askedAt)} ${clock(card.askedAt)}_`,
    `Record: ${card.record}`,
    ...(card.answers
      ? [
          ...card.answers.map(({ title, text }) => `**${title}**\n\n${text === null ? 'Nothing to report.' : quoted(text)}`),
          ...card.teammates.map((entry) => `**On ${entry.name}**\n\n${quoted(entry.assessment)}`),
        ]
      : [CARD_STATUS[card.status]!, ...(card.detail ? [quoted(card.detail)] : [])]),
  ].join('\n\n'))].join('\n\n') + '\n';
}

function cardsHtml(state: State): string {
  if (!state.cards.length) return '';
  const answer = (title: string, text: string | null) => `<p><strong>${escape(title)}</strong></p>${text === null ? '<p class="muted">Nothing to report.</p>' : `<div class="quote md">${markdown(text)}</div>`}`;
  return `<h2>Report cards</h2><p class="muted">What each agent said after the run, on its own. Teammates did not see it.</p>${state.cards.map((card) => `<details><summary>${escape(card.agent)} <span class="muted">asked ${escape(clock(card.askedAt))}${card.answers ? '' : `, ${card.status === 'asking' ? 'still answering' : 'no card'}`}</span></summary>`
    + `<p class="muted">Record: ${escape(card.record)}</p>`
    + (card.answers
      ? card.answers.map(({ title, text }) => answer(title, text)).join('') + card.teammates.map((entry) => answer(`On ${entry.name}`, entry.assessment)).join('')
      : `<p>${escape(CARD_STATUS[card.status])}</p>${card.detail ? `<div class="quote">${escape(card.detail)}</div>` : ''}`)
    + '</details>').join('')}`;
}

const quoted = (text: string) => text.split('\n').map((line) => `> ${line}`).join('\n');

function diaryMarkdown(state: State): string {
  return ['# Diaries', 'Teammates never saw these.', ...state.diary.map((entry) => `## ${entry.agent}, turn ${entry.turn}\n\n_${clock(entry.at)}_\n\n${quoted(entry.body)}`)].join('\n\n') + '\n';
}

const globalHeading = (post: State['globalPosts'][number]) => `G${post.number} ${post.agent}${post.title ? `: ${post.title}` : ` (reply to G${post.replyTo})`}`;

function globalMarkdown(state: State): string {
  return [`# Posts on the global board "${state.run.globalBoard!.name}"`, 'Only what this run posted.', ...state.globalPosts.map((post) => `## ${globalHeading(post)}\n\n_${clock(post.at)}_\n\n${quoted(post.body)}`)].join('\n\n') + '\n';
}

const TOLD: Record<string, string> = { system: 'Standing instructions', briefing: 'Briefing', update: 'Shown mid-turn', notice: 'Runner notice' };

function transcriptMarkdown(name: string, model: string, rows: TranscriptRow[]): string {
  const parts = [`# ${name} (${model})`, 'Everything this agent was told, said and did, in order. Teammates never saw this.'];
  if (!rows.length) parts.push('No transcript was recorded: the run was made before the app kept them, or the agent never got a turn.');
  let turn = 0;
  for (const row of rows) {
    if (row.turn !== turn) {
      turn = row.turn;
      parts.push(`## Turn ${turn}`);
    }
    const content = parseJson<any>(row.content, '');
    if (row.kind === 'reply') {
      const reply = content as Reply;
      parts.push(`### ${clock(row.ts)} ${name} replied${reply.truncated ? ' (cut off at the output limit)' : reply.failed ? ` (cut off: ${reply.failed}; nothing in it was carried out)` : ''}`);
      if (reply.reasoning) parts.push('**Reasoning the provider returned**', fence(reply.reasoning));
      if (reply.text) parts.push('**Text (seen by nobody)**', fence(reply.text));
      for (const call of reply.calls ?? []) parts.push(`**Tool call: ${call.name}**`, fence(typeof call.arguments === 'string' ? call.arguments : JSON.stringify(call.arguments, null, 2), 'json'));
    } else if (row.kind === 'results') {
      for (const result of content as Array<{ name: string; result: string }>) parts.push(`**Result: ${result.name}**`, fence(result.result));
    } else {
      parts.push(`### ${clock(row.ts)} ${TOLD[row.kind] ?? row.kind}`, fence(String(content)));
    }
  }
  return parts.join('\n\n') + '\n';
}

interface Item { at: number; order: number; who: string; kind: 'post' | 'private' | 'diary' | 'global' | 'space' | 'file' | 'look' | 'code' | 'web' | 'thought' | 'event'; html: string }

interface Picture { id: number; name: string; data: Buffer }

const stepText = (step: State['looks'][number]['steps'][number]) => [step.action, step.selector, step.text ? `"${step.text}"` : '', step.key].filter(Boolean).join(' ');

const clipName = (picture: string) => picture.replace(/\.jpg$/, '.webm');

const block = (title: string, inner: string) => `<details><summary>${escape(title)}</summary>${inner}</details>`;

interface ProgramRow { id: number; agent_name: string; path: string | null; language: string; code: string | null; args: string; output: string; error: string | null; ms: number; ts: number }

function timeline(state: State, programs: ProgramRow[], pictures: Picture[], changes: ChangeRow[], transcript: TranscriptRow[], activity: ActivityRow[]): Item[] {
  const names = new Map(state.agents.map((agent) => [agent.id, agent.name]));
  const items: Item[] = [];
  const add = (at: number, who: string, kind: Item['kind'], html: string) => items.push({ at, order: items.length, who, kind, html });
  // Pushed in the order they should appear within one millisecond.
  for (const row of transcript) {
    if (row.kind !== 'reply') continue;
    const reply = parseJson<Reply>(row.content, {});
    if (!reply.text?.trim() && !reply.reasoning?.trim()) continue;
    const name = names.get(row.agent_id) ?? row.agent_id;
    add(row.ts, name, 'thought', block(`${name}'s private ${reply.reasoning?.trim() ? 'reasoning' : 'text'}${reply.failed ? ' (cut off)' : ''}`,
      `${reply.reasoning?.trim() ? `<pre>${escape(clip(reply.reasoning))}</pre>` : ''}${reply.text?.trim() ? `<pre>${escape(clip(reply.text))}</pre>` : ''}`));
  }
  for (const change of changes) {
    const verb = change.op === 'create' ? 'created' : change.op === 'delete' ? 'deleted' : change.op === 'edit' ? 'edited' : 'rewrote';
    add(change.ts, change.agent_name, 'file', block(`${change.agent_name} ${verb} ${change.path}`, diffHtml(patchOf(change))));
  }
  for (const look of state.looks) {
    const picture = pictures.find((entry) => entry.id === look.id);
    const about = [...(look.seconds ? [`Watched for ${look.seconds} seconds.`, look.sound === null ? 'Sound could not be recorded.' : look.sound.length ? `Sound: ${look.sound.join('; ')}` : 'No sound.'] : []), ...(look.steps.length ? [`After: ${look.steps.map(stepText).join('; ')}`] : []), ...look.notes];
    add(look.at, look.agent, 'look', `<figure><figcaption>${escape(look.agent)} looked at ${escape(look.path)} (${escape(look.screen.replace('_', ' '))})</figcaption>`
      + `${about.length ? `<ul class="refs">${about.map((line) => `<li>${escape(line)}</li>`).join('')}</ul>` : ''}`
      + `${picture ? `<img loading="lazy" alt="${escape(look.path)} as ${escape(look.agent)} saw it" src="data:image/jpeg;base64,${picture.data.toString('base64')}">` : ''}</figure>`);
  }
  for (const program of programs) {
    const args = parseJson<string[]>(program.args, []);
    add(program.ts, program.agent_name, 'code', block(`${program.agent_name} ran ${program.path ?? `some ${program.language === 'python' ? 'Python' : 'JavaScript'}`}${args.length ? ` with ${args.join(' ')}` : ''} (${(program.ms / 1000).toFixed(1)} s, ${program.error === null ? 'finished' : 'failed'})`,
      `${program.code === null ? '' : `<pre>${escape(clip(program.code))}</pre>`}<pre>${escape(clip(program.output)) || '(it printed nothing)'}</pre>${program.error === null ? '' : `<pre class="bad">${escape(clip(program.error))}</pre>`}`));
  }
  for (const read of state.web?.reads ?? []) add(read.at, read.agent, 'web', `<span class="${read.error === null ? '' : 'bad'}">${escape(read.agent)} ${read.error === null ? 'read' : 'tried to read'} <code>${escape(read.url)}</code>${read.finalUrl ? `, which led to <code>${escape(read.finalUrl)}</code>` : ''}${read.title ? ` (${escape(read.title)})` : ''}${read.error === null ? '' : `: ${escape(read.error)}`}</span>`);
  for (const post of state.posts) {
    const extra = askLines(post);
    add(post.at, post.author, 'post', `<article id="post-${post.id}"><h3>${escape(postHeading(post))}</h3><div class="md">${markdown(post.body)}</div>`
      + `${post.files.length ? `<p class="refs">${post.files.map((ref) => `<code>${escape(formatFileRef(ref))}</code>`).join(' ')}</p>` : ''}`
      + `${extra.length ? `<ul class="refs">${extra.map((line) => `<li>${escape(line)}</li>`).join('')}</ul>` : ''}</article>`);
  }
  for (const message of state.privateMessages) add(message.at, message.from, 'private', `<article><h3>Private: ${escape(message.from)} to ${escape(message.to.join(', '))}</h3><div class="md">${markdown(message.body)}</div></article>`);
  for (const entry of state.diary) add(entry.at, entry.agent, 'diary', `<article><h3>${escape(entry.agent)}'s diary</h3><div class="md">${markdown(entry.body)}</div></article>`);
  for (const post of state.globalPosts) add(post.at, post.agent, 'global', `<article><h3>Global board: ${escape(globalHeading(post))}</h3><div class="md">${markdown(post.body)}</div></article>`);
  // Posts and writes are above in full; everything else the log noted goes in as one line.
  for (const entry of activity) {
    if (['post', 'private', 'look', 'code', 'web', 'diary', 'global_post'].includes(entry.kind) || (entry.kind === 'file' && !entry.summary.includes('(no change)'))) continue;
    add(entry.ts, entry.agent_name ?? 'Runner', entry.kind === 'space' ? 'space' : 'event', `<span class="${['error', 'conflict', 'boundary'].includes(entry.kind) ? 'bad' : ''}">${escape(entry.summary)}</span>`);
  }
  return items.sort((a, b) => a.at - b.at || a.order - b.order);
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f7f0e3;--field:#fffaf0;--panel:#eadfcb;--text:#33241b;--muted:#665344;--rule:#d6c8ae;--bad:#9c1f1f;--add:#dfe3c0;--del:#f3d3c7}
@media(prefers-color-scheme:dark){:root{--bg:#231c18;--field:#2d2520;--panel:#382e27;--text:#f4e9d7;--muted:#bfae9b;--rule:#4b3e35;--bad:#ff9f8c;--add:#3c4326;--del:#5a2f26}}
*{box-sizing:border-box}body{margin:0 auto;max-width:60rem;padding:2rem 1.2rem 4rem;background:var(--bg);color:var(--text);font:17px/1.5 system-ui,sans-serif}
h1{margin:0 0 .3rem;font-size:1.9rem}h2{margin:2.4rem 0 .8rem;border-top:2px solid var(--text);padding-top:1rem}h3{margin:0;font-size:1rem}
.muted,time{color:var(--muted)}.bad{color:var(--bad)}code,pre{font-family:ui-monospace,Consolas,monospace;font-size:.86em;overflow-wrap:anywhere}
pre{white-space:pre-wrap;background:var(--panel);padding:.7rem;margin:.5rem 0;max-height:32rem;overflow:auto}.diff span{display:block}.diff .add{background:var(--add)}.diff .del{background:var(--del)}.diff .gap{color:var(--muted)}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:.35rem .7rem .35rem 0;border-bottom:1px solid var(--rule);vertical-align:top}.scroll{overflow-x:auto}
.quote,.md blockquote{background:var(--panel);padding:.8rem 1rem;margin:.5rem 0}.md>:first-child{margin-top:.2rem}.md>:last-child{margin-bottom:.2rem}.md h1,.md h2,.md h3,.md h4{font-size:1.05rem;border:0;padding:0;margin:.8rem 0 .3rem}.md ul,.md ol{padding-left:1.4rem}
.refs{margin:.4rem 0 0;color:var(--muted);font-size:.93rem}summary{cursor:pointer}
.filters{position:sticky;top:0;background:var(--bg);padding:.6rem 0;display:flex;flex-wrap:wrap;gap:.3rem 1.1rem;border-bottom:1px solid var(--rule)}.filters label{white-space:nowrap}
.item{display:grid;grid-template-columns:5rem minmax(0,1fr);gap:.8rem;padding:.35rem 0}.item.post,.item.diary,.item.global,.item.private{padding:.9rem 0}.item article{border-left:4px solid var(--rule);padding-left:.9rem}.item.event{font-size:.93rem;color:var(--muted)}time{font-size:.88rem;font-variant-numeric:tabular-nums}
figure{margin:0}.md img{max-width:100%}figure img{display:block;max-width:100%;max-height:32rem;border:1px solid var(--rule);margin-top:.5rem}
[hidden]{display:none!important}@media print{.filters{display:none}pre{max-height:none}}
`;

const SCRIPT = `
const boxes=[...document.querySelectorAll('.filters input')];
const apply=()=>{const off=new Set(boxes.filter(b=>!b.checked).map(b=>b.dataset.group+':'+b.value));
for(const item of document.querySelectorAll('.item'))item.hidden=off.has('kind:'+item.dataset.kind)||off.has('who:'+item.dataset.who)};
for(const box of boxes)box.addEventListener('change',apply);apply();
`;

function page(state: State, items: Item[], hasTranscript: boolean, files: HandoffFile[], pictures: Picture[]): string {
  const { run } = state;
  const hash = crypto.createHash('sha256').update(SCRIPT).digest('base64');
  const people = [...new Set(items.map((item) => item.who))];
  const kinds: Array<[Item['kind'], string, boolean]> = [['post', 'Posts', true], ...(run.privateMessages ? [['private', 'Private messages', true] as [Item['kind'], string, boolean]] : []), ...(run.diary ? [['diary', 'Diaries', true] as [Item['kind'], string, boolean]] : []), ...(run.globalBoard ? [['global', 'Global board posts', true] as [Item['kind'], string, boolean]] : []), ...(run.sharedSpace ? [['space', 'Shared workspace', true] as [Item['kind'], string, boolean]] : []), ['file', 'File changes', true], ['look', 'What agents saw', true], ...(run.runCode ? [['code', 'Programs they ran', true] as [Item['kind'], string, boolean]] : []), ...(state.web ? [['web', 'Pages they read online', true] as [Item['kind'], string, boolean]] : []), ['thought', 'Private reasoning', true], ['event', 'Everything else', false]];
  const total = state.usage.reduce((sum, entry) => sum + entry.usage.capTally, 0);
  const reviews = (handoff: State['handoffs'][number]) => handoff.reviews.map((review) => `${review.name}: ${review.verdict}${review.issue ? ` (${review.issue})` : ''}`);
  const latest = state.handoffs[0];
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-${hash}'">
<title>${escape(run.title ?? `Run ${run.number}`)}</title><style>${STYLE}${state.handoffs.some((handoff) => handoff.body.includes('```chart')) ? CHART_STYLE : ''}</style></head><body>
<h1>${escape(run.status === 'ended' ? OUTCOMES[run.outcome ?? ''] ?? run.outcome : `Run still ${run.status}`)}</h1>
<p class="muted">Run ${run.number}${run.title ? `, ${escape(run.title)}` : ''} · Started ${escape(day(run.startedAt))} ${escape(clock(run.startedAt))} · ${Math.floor(run.activeMs / 60_000)}:${pad(Math.floor(run.activeMs / 1000) % 60)} active · ${run.callsUsed} of ${run.limits.maxCalls} model calls · ${usd(total)} counted</p>
${run.reason ? `<p>${escape(run.reason)}</p>` : ''}
<h2>Directive</h2><div class="quote md">${markdown(run.directive)}</div>
<h2>Team</h2><div class="scroll"><table><tr><th>Agent</th><th>Model</th><th>Can do</th><th>Turns</th><th>Calls</th><th>Ended</th></tr>
${state.agents.map((agent) => `<tr><td>${escape(agent.name)}</td><td>${escape(agent.connectionName)} · ${escape(agent.model)}</td><td>${agent.capabilities ? escape([describeCapabilities(agent.capabilities), describeFacts(agent.facts)].filter(Boolean).join('. ')) : 'not recorded'}</td><td>${agent.turns}</td><td>${agent.calls}</td><td class="${agent.state === 'blocked' ? 'bad' : ''}">${escape(agent.state)}${agent.detail ? `: ${escape(agent.detail)}` : ''}</td></tr>`).join('\n')}</table></div>
<p class="muted">${TOLD_CAPABILITIES[run.capabilityView]}${run.diary ? ' Every agent had a diary.' : ''}${run.globalBoard ? ` The team could use the global board "${escape(run.globalBoard.name)}".` : ''}${run.sharedSpace ? ' The team had a shared workspace.' : ''}${run.runCode ? ' Agents could check and run code.' : ''}${state.web ? ` Agents could read on the internet: ${state.web.level === 'sites' ? `${escape(state.web.sites.join(', '))}, and other pages you allowed` : 'only pages you allowed'}.` : ''}${run.privateMessages ? ' Agents could message each other privately.' : ''}${run.leaders ? ` The team could name a leader${state.leadership.leader ? `; ${escape(state.leadership.leader)} led it at the end` : ''}.` : ''}</p>
<h2>Handoff</h2>${latest ? `<p class="muted">#${latest.id} by ${escape(latest.proposer)} · ${escape(latest.status)}</p><ul>${reviews(latest).map((line) => `<li>${escape(line)}</li>`).join('')}</ul>${handoffHtml(latest, files, pictures)}` : '<p>None was proposed.</p>'}
${state.handoffs.slice(1).map((handoff) => block(`Earlier proposal #${handoff.id} by ${handoff.proposer} (${handoff.status})`, `<ul>${reviews(handoff).map((line) => `<li>${escape(line)}</li>`).join('')}</ul>${handoffHtml(handoff, files, pictures)}`)).join('')}
<h2>Unresolved</h2>${state.unresolved.length ? `<ul>${state.unresolved.map((line) => `<li>${escape(line)}</li>`).join('')}</ul>` : '<p>Nothing was left open.</p>'}
${cardsHtml(state)}
<h2>Usage</h2><div class="scroll"><table><tr><th>Connection</th><th>Counted</th><th>Reported input</th><th>of it cached</th><th>Reported output</th><th>Requests</th></tr>
${state.usage.map((entry) => `<tr><td>${escape(entry.connectionName)}</td><td>${usd(entry.usage.capTally)}</td><td>${entry.usage.provider.input.toLocaleString('en-US')}</td><td>${entry.usage.provider.cached.toLocaleString('en-US')}</td><td>${entry.usage.provider.output.toLocaleString('en-US')}</td><td>${entry.usage.requests}</td></tr>`).join('\n')}</table></div>
<h2>Everything, in order</h2>
${hasTranscript ? '' : '<p class="muted">This run was made before the app kept transcripts, so private replies and tool results are missing. Posts, file changes and the activity log are complete.</p>'}
<div class="filters">${kinds.map(([kind, label, on]) => `<label><input type="checkbox" data-group="kind" value="${kind}"${on ? ' checked' : ''}> ${label}</label>`).join('')}</div>
<div class="filters">${people.map((name) => `<label><input type="checkbox" data-group="who" value="${escape(name)}" checked> ${escape(name)}</label>`).join('')}</div>
${items.map((item) => `<div class="item ${item.kind}" data-kind="${item.kind}" data-who="${escape(item.who)}"><time>${clock(item.at)}</time><div>${item.html}</div></div>`).join('\n')}
<script>${SCRIPT}</script></body></html>
`;
}

const README = `This is one Togetherness run.

report.html     Start here. Everything the agents said and did, in order. Opens in any browser, offline.
board.md        The message board on its own.
report-cards.md What each agent said about the run afterwards, if they were asked.
private-messages.md  Messages between some of the agents, if the run had them.
diary.md        What agents wrote in their diaries, if the run had them.
global-board.md What this run posted on its global board, if it used one.
workspace.md    What was in the team's shared workspace at the end, if it had one.
transcripts/    One file per agent: what it was told, what it replied, every tool call and its result.
changes/        Every file change as a patch, numbered in the order they were made.
files/          The files as the run left them. Sounds, pictures and others that are not
                text are missing if they have been changed or removed since.
handoff/        Pictures, sounds and other files that handoffs show, by the handoff's number.
looks/          The pictures agents saw when they looked at a page, if they did, and the
                recordings of pages they watched.
run.json        The same record as data.

Diary entries and global posts you hid or deleted are left out, except that transcripts still show what
each agent wrote and read.

It includes your directive, the agents' instructions and the contents of the files they read. It does not
include API keys. Read it before you share it.
`;

export function buildExport(db: Db, runs: RunManager, id: string): { name: string; zip: Buffer } {
  const whole = runs.state(id);
  const state: State = { ...whole, diary: whole.diary.filter((entry) => !entry.hidden), globalPosts: whole.globalPosts.filter((post) => !post.hidden && !post.deleted) };
  const changes = db.all<ChangeRow>('SELECT id, path, agent_name, op, rev_before, rev_after, before, after, ts FROM file_changes WHERE run_id = ? ORDER BY id', id);
  const transcript = db.all<TranscriptRow>('SELECT id, agent_id, turn, kind, content, ts FROM transcript WHERE run_id = ? ORDER BY id', id);
  const activity = db.all<ActivityRow>('SELECT id, ts, agent_name, kind, summary FROM activity WHERE run_id = ? ORDER BY id', id);
  const requests = db.all<RequestRow>('SELECT agent_name, model, status, attempt, started_at, finished_at, prov_input, prov_output, prov_cached, error, purpose FROM requests WHERE run_id = ? ORDER BY started_at, rowid', id);
  const pictures: Picture[] = state.looks.map((look, index) => ({ id: look.id, name: `looks/${pad(index + 1, 4)}-${slug(look.agent)}-${slug(look.path)}-${slug(look.screen)}.jpg`, data: runs.lookImage(id, look.id)! }));
  const shown: HandoffFile[] = state.handoffs.flatMap((handoff) => runs.handoffFiles(id, handoff.id).map((file) => ({ handoff: handoff.id, ...file })));
  const programs = db.all<ProgramRow>('SELECT id, agent_name, path, language, code, args, output, error, ms, ts FROM code_runs WHERE run_id = ? ORDER BY id', id);
  const { quilt: _quilt, activity: _recent, files: _files, ...rest } = state;

  const name = `togetherness-${day(state.run.startedAt)}-${clock(state.run.startedAt).replaceAll(':', '')}`;
  const entries: ZipEntry[] = [
    { name: 'README.txt', data: README },
    { name: 'report.html', data: page(state, timeline(state, programs, pictures, changes, transcript, activity), transcript.length > 0, shown, pictures) },
    { name: 'board.md', data: boardMarkdown(state) },
    ...(state.cards.length ? [{ name: 'report-cards.md', data: cardsMarkdown(state) }] : []),
    ...(state.run.privateMessages ? [{ name: 'private-messages.md', data: ['# Private messages', 'Only the agents named on a message saw it.', ...state.privateMessages.map((message) => `## ${message.from} to ${message.to.join(', ')}\n\n_${clock(message.at)}_\n\n${quoted(message.body)}`)].join('\n\n') + '\n' }] : []),
    ...(state.run.diary ? [{ name: 'diary.md', data: diaryMarkdown(state) }] : []),
    ...(state.run.globalBoard ? [{ name: 'global-board.md', data: globalMarkdown(state) }] : []),
    ...(state.space ? [{ name: 'workspace.md', data: spaceMarkdown(state.space) }] : []),
    {
      name: 'run.json',
      data: JSON.stringify({
        format: 'togetherness-run', version: 1, ...rest, activity, requests,
        // Every model call with the moment its prompt was put together, and which posts and file versions were in it: from one call up to, not including, another.
        calls: db.all('SELECT id, agent_id AS agentId, turn, gathered_at AS gatheredAt, (SELECT number FROM posts WHERE id = last_post_id) AS lastPost FROM calls WHERE run_id = ? ORDER BY id', id),
        inPrompt: db.all("SELECT agent_id AS agentId, kind, CASE kind WHEN 'post' THEN (SELECT number FROM posts WHERE id = CAST(ref AS INTEGER)) ELSE ref END AS ref, revision, level, how, from_call AS fromCall, until_call AS untilCall FROM context_items WHERE run_id = ? ORDER BY id", id),
        looks: state.looks.map((look, index) => ({ ...look, file: pictures[index]!.name, clip: look.clip ? clipName(pictures[index]!.name) : null })),
        codeRuns: programs.map((program) => ({ ...program, args: parseJson<string[]>(program.args, []) })),
        changes,
        transcript: transcript.map((row) => ({ ...row, content: parseJson<unknown>(row.content, null) })),
      }, null, 2),
    },
    ...state.agents.map((agent, index) => ({
      name: `transcripts/${pad(index + 1)}-${slug(agent.name)}.md`,
      data: transcriptMarkdown(agent.name, agent.model, transcript.filter((row) => row.agent_id === agent.id)),
    })),
    ...changes.map((change, index) => ({ name: `changes/${pad(index + 1, 4)}-${slug(change.agent_name)}-${slug(change.path)}.patch`, data: patchOf(change) })),
  ];
  entries.push(...shown.map((file) => ({ name: handoffFileName(file), data: file.data })));
  entries.push(...pictures.map(({ name: file, data }) => ({ name: file, data })));
  for (const [index, look] of state.looks.entries()) if (look.clip) entries.push({ name: clipName(pictures[index]!.name), data: runs.lookClip(id, look.id)! });
  // From the run's own records rather than the disk, which may have changed since. Paths were checked when written.
  const final = new Map(changes.map((change) => [change.path, change]));
  for (const change of final.values()) if (change.op !== 'delete') entries.push({ name: `files/${change.path}`, data: change.after });
  // Of files that are not text there is no other copy than the one on the disk.
  for (const file of state.made) {
    const now = runs.madeFile(id, file.id);
    if (now) entries.push({ name: `files/${file.path}`, data: now.data });
  }
  return { name, zip: zip(entries.map((entry) => ({ ...entry, name: `${name}/${entry.name}` }))) };
}
