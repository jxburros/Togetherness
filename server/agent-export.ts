import type { PostView } from './board.js';
import { parseJson, type Db } from './db.js';
import { askLines, clipName, clock, day, pad, patchOf, postHeading, programMarkdown, promptRecord, quoted, slug, transcriptMarkdown, webLine, type ChangeRow, type ProgramRow, type TranscriptRow } from './export.js';
import { chosenParts, contents, pack, type Download, type Part } from './export-parts.js';
import { formatFileRef } from './board.js';
import { awards, BADGES } from './badges.js';
import { globalPostsOf } from './global-board.js';
import { notesOn } from './notes.js';
import { privateMessagesOf } from './private-messages.js';
import { InputError } from './providers.js';
import { tagsByAgent } from './tags.js';
import type { RunManager } from './runner/manager.js';
import { webReads } from './web.js';
import type { ZipEntry } from './zip.js';
import { LEVEL_WORDS, type Agents, type ChangeKind, type Mark } from './agents.js';

/**
 * What one agent wrote, did and heard about itself, across its runs or on one
 * of them. Each part is a document of its own, in the order it happened.
 */

const AGENT_PARTS = ['data', 'setup', 'diary', 'posts', 'reviews', 'cards', 'said', 'handoffs', 'private', 'global', 'changes', 'looks', 'code', 'web', 'transcripts', 'notes'] as const;
type AgentPart = (typeof AGENT_PARTS)[number];
/** The user's own notes and tags come along only when asked for by name. */
const STANDARD = AGENT_PARTS.filter((part) => part !== 'notes');

type Stint = ReturnType<RunManager['agentRuns']>[number];
interface HandoffRow { /** Its number in the run, as everyone calls it. */ id: number; proposer_id: string; proposer_name: string; body: string; status: string; reviews: string; created_at: number }
interface Review { agentId?: string; name: string; verdict: string; issue?: string }

interface AgentRow { id: string; name: string; model: string; instructions: string; created_at: number; deleted_at: number | null }

function find(db: Db, runs: RunManager, id: string, run: unknown): { agent: AgentRow; stints: Stint[]; whole: boolean } {
  const agent = db.get<AgentRow>('SELECT id, name, model, instructions, created_at, deleted_at FROM agents WHERE id = ?', id);
  if (!agent) throw new InputError('Unknown agent.');
  const all = runs.agentRuns(id).reverse();
  const whole = run === undefined || run === '';
  const stints = whole ? all : all.filter((stint) => stint.runId === run);
  if (!whole && !stints.length) throw new InputError(`${agent.name} was not on that run.`);
  return { agent, stints, whole };
}

/** The parts of one run that are short enough to read just to count them. */
function wrote(db: Db, runs: RunManager, agentId: string, stint: Stint) {
  const posts = runs.posts(stint.runId);
  const handoffs = db.all<HandoffRow>('SELECT number AS id, proposer_id, proposer_name, body, status, reviews, created_at FROM handoffs WHERE run_id = ? ORDER BY id', stint.runId)
    .map((row) => ({ id: row.id, proposerId: row.proposer_id, proposer: row.proposer_name, body: row.body, status: row.status, at: row.created_at, reviews: parseJson<Review[]>(row.reviews, []) }));
  const own = handoffs.filter((handoff) => handoff.proposerId === agentId);
  // Reviews from early versions have no id, only the name the agent had on that run.
  const by = (review: Review) => (review.agentId ? review.agentId === agentId : review.name === stint.name);
  return {
    diary: stint.diary.filter((entry) => !entry.hidden),
    posts: posts.filter((post) => post.authorId === agentId).map((post) => ({ ...post, answering: posts.filter((other) => post.repliesTo.includes(other.id)) })),
    responses: posts.flatMap((post) => post.responses.filter((response) => response.authorId === agentId).map((response) => ({ post, response }))),
    marks: posts.flatMap((post) => post.marks.filter((mark) => mark.authorId === agentId).map((mark) => ({ post, mark }))),
    reviews: handoffs.flatMap((handoff) => handoff.reviews.filter(by).map((review) => ({ handoff: handoff.id, proposer: handoff.proposer, verdict: review.verdict, issue: review.issue ?? null }))),
    assessments: stint.cards.flatMap((card) => card.teammates.map((entry) => ({ of: entry.name, at: card.askedAt, assessment: entry.assessment }))),
    cards: stint.cards,
    said: stint.said,
    reviewsReceived: own.flatMap((handoff) => handoff.reviews.map((review) => ({ handoff: handoff.id, by: review.name, verdict: review.verdict, issue: review.issue ?? null }))),
    handoffs: own,
    private: privateMessagesOf(db, stint.runId).filter((message) => message.fromId === agentId || message.to.includes(stint.name)),
    global: db.all<{ id: number }>('SELECT id FROM global_posts WHERE run_id = ? AND agent_id = ?', stint.runId, agentId).length
      ? globalPostsOf(db, stint.runId).filter((post) => post.agent === stint.name && !post.hidden && !post.deleted) : [],
    web: webReads(db, stint.runId).filter((read) => read.agent === stint.name),
  };
}

/** What there is to export about an agent, on all its runs or one. Parts it has nothing for are not offered. */
export function agentExportParts(db: Db, runs: RunManager, id: string, run?: unknown): Part[] {
  const { stints, whole } = find(db, runs, id, run);
  const written = stints.map((stint) => wrote(db, runs, id, stint));
  const total = (pick: (one: (typeof written)[number]) => number) => written.reduce((sum, one) => sum + pick(one), 0);
  const size = (table: string, bytes: string) => {
    const sums = stints.map((stint) => db.get<{ n: number; bytes: number | null }>(`SELECT COUNT(*) AS n, SUM(${bytes}) AS bytes FROM ${table} WHERE run_id = ? AND agent_id = ?`, stint.runId, id)!);
    return { count: sums.reduce((sum, one) => sum + one.n, 0), bytes: sums.reduce((sum, one) => sum + (one.bytes ?? 0), 0) };
  };
  const transcripts = size('transcript', 'LENGTH(content)');
  const parts: Part[] = [
    { key: 'data', title: 'Data', note: 'The parts ticked below as one JSON file, for other programs' },
    { key: 'setup', title: 'Runs and setup', note: 'Its runs, with its model and instructions on each' },
    { key: 'diary', title: 'Diary', count: total((one) => one.diary.length) },
    { key: 'posts', title: 'Board posts', note: 'With its answers to questions and what it took on', count: total((one) => one.posts.length + one.responses.length + one.marks.length) },
    { key: 'reviews', title: 'Peer reviews it gave', note: "Of teammates' handoffs, and of teammates in its report cards", count: total((one) => one.reviews.length + one.assessments.length) },
    { key: 'said', title: 'Peer reviews it got', note: 'Of its handoffs, and in teammates\' report cards', count: total((one) => one.said.length + one.reviewsReceived.length) },
    { key: 'cards', title: 'Report cards', count: total((one) => one.cards.length) },
    { key: 'handoffs', title: 'Handoffs it proposed', count: total((one) => one.handoffs.length) },
    { key: 'private', title: 'Private messages', note: 'Sent and received', count: total((one) => one.private.length) },
    { key: 'global', title: 'Global board posts', count: total((one) => one.global.length) },
    { key: 'changes', title: 'File changes', note: 'Every change as a patch', count: size('file_changes', '0').count },
    { key: 'looks', title: 'What it saw', note: 'Pictures and recordings of pages', ...size('looks', 'LENGTH(image) + COALESCE(LENGTH(clip), 0)') },
    { key: 'code', title: 'Programs it ran', count: size('code_runs', '0').count },
    { key: 'web', title: 'Pages it read online', count: total((one) => one.web.length) },
    ...(transcripts.count ? [{ key: 'transcripts', title: 'Transcripts', note: 'All it was told, said and did, so also what it wrote and read in the other parts. The data adds which posts and files each call had in front of it', bytes: transcripts.bytes }] : []),
    { key: 'notes', title: 'Your notes, tags and badges', note: 'Private, so not ticked for you', count: notesOn(db, id).length + badgesOn(db, id, stints, whole).length + (tagsByAgent(db).get(id)?.length ?? 0), off: true },
  ];
  return parts.filter((part) => part.count !== 0);
}

/** Badges from the runs in question. Those from a run that was deleted since come with all of them. */
const badgesOn = (db: Db, id: string, stints: Stint[], whole: boolean) => awards(db, { agent: id }).filter((award) => (award.run.id === null ? whole : stints.some((stint) => stint.runId === award.run.id))).reverse()
  .map(({ badge, note, at, run }) => ({ badge: BADGES.find((candidate) => candidate.key === badge)?.name ?? badge, note, at, run: run.number }));

const EXCERPT_CHARS = 200;
const excerpt = (text: string) => { const line = text.replace(/\s+/g, ' ').trim(); return line.length > EXCERPT_CHARS ? `${line.slice(0, EXCERPT_CHARS)}…` : line; };
const runTitle = (stint: Stint) => `Run ${stint.number}${stint.title ? `: ${stint.title}` : ''}`;
const verdict = (review: { verdict: string; issue: string | null }) => [`**${review.verdict}**`, ...(review.issue ? [quoted(review.issue)] : [])].join('\n\n');

function postMarkdown(post: PostView & { answering: PostView[] }): string {
  const { answering } = post;
  return [
    `### ${postHeading(post)}`,
    `_${clock(post.at)}_`,
    ...answering.map((other) => `Answering #${other.id} by ${other.author}: ${excerpt(other.body)}`),
    quoted(post.body),
    ...(post.files.length ? [`Files: ${post.files.map((ref) => `\`${formatFileRef(ref)}\``).join(', ')}`] : []),
    ...(askLines(post).length ? [askLines(post).map((line) => `- ${line}`).join('\n')] : []),
  ].join('\n\n');
}

const README_LINES: Array<[string, string]> = [
  ['agent.json', 'Everything here except pictures, as data, by run.'],
  ['setup.md', 'Its runs, with its model and instructions on each.'],
  ['diary.md', 'What it wrote in its diary.'],
  ['posts.md', 'What it posted on the message board, and its answers to questions.'],
  ['reviews-given.md', 'What it said about handoffs and teammates.'],
  ['reviews-received.md', 'What teammates said about its handoffs and about it.'],
  ['report-cards.md', 'What it said about runs afterwards.'],
  ['handoffs.md', 'The handoffs it proposed.'],
  ['private-messages.md', 'Private messages it sent and received.'],
  ['global-board.md', 'What it posted on global boards.'],
  ['programs.md', 'The programs it ran, with what they printed.'],
  ['internet.md', 'The pages it read online.'],
  ['transcripts/', 'One file per run: what it was told, what it replied, every tool call and its result.'],
  ['changes/', 'Every file change it made as a patch, by run.'],
  ['looks/', 'The pictures it saw when it looked at a page, and the recordings of pages it watched.'],
  ['notes.md', 'Your own notes about it, its tags and the badges you gave it. No agent has seen these.'],
];

const CHANGE_WORDS: Record<ChangeKind, string> = { change: 'Changed', correction: 'Corrected', profile: 'Profile changed', moved: 'Went on with another model', sunset: 'Sunset', successor: 'Successor made', note: 'Note' };

/** The agent as it is now: what it runs on, its profile, where it comes from, and everything that was changed about it. */
function aboutNow(agent: { model: string; instructions: string }, now: ReturnType<Agents['get']>): string {
  const line = (mark: Mark) => `- ${day(mark.at)} ${clock(mark.at)} ${CHANGE_WORDS[mark.kind] ?? mark.kind}${mark.version ? `, version ${mark.version}` : ''}${mark.heavy ? '' : ' (a correction or a note: the same agent)'}${mark.reason ? `. ${mark.reason.replace(/\s*\n\s*/g, ' ')}` : ''}`
    + mark.what.map((change) => `\n  - ${change.field}: ${excerpt(change.before) || 'nothing'} → ${excerpt(change.after) || 'nothing'}`).join('');
  return [
    `Now: ${agent.model}${now.lead ? `, led by ${now.lead.model}` : ''} · version ${now.version}${now.locked ? '' : ' · not locked: it has made no call yet'}${now.sunsetAt ? ` · sunset ${day(now.sunsetAt)}, so it joins no new run` : ''}${now.mayMove ? '' : ' · never goes on with another model'}`,
    agent.instructions ? quoted(agent.instructions) : 'No instructions.',
    ...(now.predecessors.length ? [`Carries on from ${now.predecessors.map((one) => one.name).join(', then ')}. Their history is theirs, and is linked here, not copied.`] : []),
    ...(now.successors.length ? [`Carried on by ${now.successors.map((one) => one.name).join(', ')}.`] : []),
    ...(now.description || now.skills.length ? ['**Profile**', ...(now.description ? [`${quoted(now.description)}${now.descriptionInherited ? '\n\nInherited, and not confirmed for this agent yet.' : ''}`] : []),
      ...(now.skills.length ? [now.skills.map((skill) => `- ${skill.name}${skill.level ? `: ${LEVEL_WORDS[skill.level]}` : ''}${skill.remark ? ` (${skill.remark})` : ''}${skill.inherited ? ' (inherited, not confirmed)' : ''}`).join('\n')] : [])] : []),
    ...(now.marks.length ? ['**What was changed, and marks on its timeline**', [...now.marks].reverse().map(line).join('\n')] : []),
  ].join('\n\n');
}

/** What was different about its part on one run. */
function partWords(stint: Stint): string[] {
  return [
    ...(stint.agentVersion && stint.agentVersion > 1 ? [`As version ${stint.agentVersion}.`] : []),
    ...(stint.standby ? [stint.activatedBy ? `On standby, activated by ${stint.activatedBy}.` : 'On standby, and not activated: it took no part.'] : []),
    ...(stint.voter ? ['As a decision model: it answered posts that asked it something, and voted.'] : []),
    ...(stint.lead ? [`Led by ${stint.lead.model}.`] : []),
    ...(stint.sawOwn ? ['It was shown its own profile.'] : []),
    ...stint.takeovers.map((one) => ('passedTo' in one ? `Its work went to ${one.passedTo}${one.givenBack ? ', and came back' : ''}.` : `It took over ${one.tookOverFrom}'s work${one.givenBack ? ', and gave it back' : ''}.`)),
  ];
}

export function buildAgentExport(db: Db, runs: RunManager, id: string, query: { parts?: unknown; run?: unknown }): Download {
  const has = chosenParts<AgentPart>(query.parts, AGENT_PARTS, STANDARD);
  const { agent, stints, whole } = find(db, runs, id, query.run);
  const entries: ZipEntry[] = [];
  const rows = <T>(part: AgentPart, stint: Stint, sql: string) => (has.has(part) ? db.all<T>(sql, stint.runId, id) : []);
  const record = stints.map((stint) => {
    const folder = `run-${pad(stint.number, 3)}`;
    const looks = rows<{ id: number; path: string; screen: string; steps: string; notes: string; ts: number; seconds: number | null; sound: string | null; clip: number }>('looks', stint, 'SELECT number AS id, path, screen, steps, notes, ts, seconds, sound, clip IS NOT NULL AS clip FROM looks WHERE run_id = ? AND agent_id = ? ORDER BY id')
      .map((look, index) => {
        const file = `looks/${folder}/${pad(index + 1, 4)}-${slug(look.path)}-${slug(look.screen)}.jpg`;
        return { id: look.id, path: look.path, screen: look.screen, steps: parseJson<unknown[]>(look.steps, []), notes: parseJson<string[]>(look.notes, []), at: look.ts, seconds: look.seconds, sound: parseJson<string[] | null>(look.sound, null), file, clip: look.clip ? clipName(file) : null };
      });
    return {
      stint, folder, looks, ...wrote(db, runs, id, stint),
      changes: rows<ChangeRow>('changes', stint, 'SELECT id, path, agent_name, op, rev_before, rev_after, before, after, ts FROM file_changes WHERE run_id = ? AND agent_id = ? ORDER BY id'),
      programs: rows<ProgramRow>('code', stint, 'SELECT id, agent_name, path, language, code, args, output, error, ms, ts FROM code_runs WHERE run_id = ? AND agent_id = ? ORDER BY id'),
      transcript: rows<TranscriptRow>('transcripts', stint, 'SELECT id, agent_id, turn, kind, content, ts FROM transcript WHERE run_id = ? AND agent_id = ? ORDER BY id'),
    };
  });
  type One = (typeof record)[number];
  const now = runs.agents.get(id);
  const notes = has.has('notes') ? notesOn(db, id).reverse() : [];
  const badges = has.has('notes') ? badgesOn(db, id, stints, whole) : [];
  const tags = has.has('notes') ? tagsByAgent(db).get(id) ?? [] : [];

  if (has.has('data')) entries.push({ name: 'agent.json', data: JSON.stringify({
    format: 'togetherness-agent', version: 1, parts: AGENT_PARTS.filter((part) => has.has(part)),
    agent: {
      id, name: agent.name, model: agent.model, ...(has.has('setup') ? { instructions: agent.instructions } : {}), createdAt: agent.created_at, deletedAt: agent.deleted_at,
      ...(has.has('setup') ? {
        version: now.version, lockedAt: now.lockedAt, sunsetAt: now.sunsetAt, mayMove: now.mayMove, lead: now.lead ? { connection: now.leadName, model: now.lead.model } : null,
        description: now.description, skills: now.skills, predecessors: now.predecessors.map((one) => ({ id: one.id, name: one.name })), successors: now.successors.map((one) => ({ id: one.id, name: one.name })),
        // Every change to it and every mark on its timeline, oldest first.
        timeline: [...now.marks].reverse(),
      } : {}),
    },
    runs: record.map((one) => ({
      id: one.stint.runId, number: one.stint.number, title: one.stint.title, name: one.stint.name, startedAt: one.stint.startedAt, status: one.stint.status, outcome: one.stint.outcome,
      ...(has.has('setup') ? {
        directive: one.stint.directive, model: one.stint.model, connection: one.stint.connectionName, instructions: one.stint.instructions, teammates: one.stint.teammates.map((mate) => mate.name),
        turns: one.stint.turns, calls: one.stint.calls, cost: one.stint.cost, currency: one.stint.currency, filesChanged: one.stint.filesChanged,
        agentVersion: one.stint.agentVersion, standby: one.stint.standby, activatedBy: one.stint.activatedBy, voter: one.stint.voter, lead: one.stint.lead, sawOwnProfile: one.stint.sawOwn, takeovers: one.stint.takeovers, decisions: one.stint.decisions,
      } : {}),
      ...(has.has('diary') ? { diary: one.diary } : {}),
      ...(has.has('posts') ? {
        posts: one.posts.map(({ answering, ...post }) => ({ ...post, answering: answering.map((other) => ({ post: other.id, author: other.author, start: excerpt(other.body) })) })),
        responses: one.responses.map(({ post, response }) => ({ post: post.id, author: post.author, start: excerpt(post.body), choice: response.choice, note: response.note, at: response.at })),
        marks: one.marks.map(({ post, mark }) => ({ post: post.id, author: post.author, start: excerpt(post.body), kind: mark.kind, done: mark.done, at: mark.at })),
      } : {}),
      ...(has.has('reviews') ? { reviewsGiven: one.reviews, assessmentsGiven: one.assessments } : {}),
      ...(has.has('said') ? { reviewsReceived: one.reviewsReceived, assessmentsReceived: one.said } : {}),
      ...(has.has('cards') ? { cards: one.cards } : {}),
      ...(has.has('handoffs') ? { handoffs: one.handoffs } : {}),
      ...(has.has('private') ? { privateMessages: one.private } : {}),
      ...(has.has('global') ? { globalPosts: one.global } : {}),
      ...(has.has('changes') ? { changes: one.changes } : {}),
      ...(has.has('looks') ? { looks: one.looks } : {}),
      ...(has.has('code') ? { codeRuns: one.programs.map((program) => ({ ...program, args: parseJson<string[]>(program.args, []) })) } : {}),
      ...(has.has('web') ? { webReads: one.web } : {}),
      ...(has.has('transcripts') ? { transcript: one.transcript.map((row) => ({ ...row, content: parseJson<unknown>(row.content, null) })), ...promptRecord(db, one.stint.runId, id) } : {}),
    })),
    ...(has.has('notes') ? { notes, tags, badges } : {}),
  }, null, 2) });

  /** One document, with a section for each run that has something for it. */
  const document = (part: AgentPart, file: string, title: string, about: string, of: (one: One) => string[], always = false) => {
    if (!has.has(part)) return;
    const sections = record.map((one) => ({ one, pieces: of(one) })).filter(({ pieces }) => pieces.length);
    if (!sections.length && !always) return;
    entries.push({ name: file, data: [`# ${agent.name}: ${title}`, ...(about ? [about] : []), ...sections.flatMap(({ one, pieces }) => [`## ${runTitle(one.stint)}`, `_${day(one.stint.startedAt)}${one.stint.name === agent.name ? '' : `, as ${one.stint.name}`}_`, ...pieces])].join('\n\n') + '\n' });
  };
  const nothing = (text: string | null) => (text === null ? 'Nothing to report.' : quoted(text));
  document('setup', 'setup.md', 'runs and setup', aboutNow(agent, now), ({ stint }) => [
    `${stint.connectionName} · ${stint.model} · ${stint.teammates.length ? `with ${stint.teammates.map((mate) => mate.name).join(', ')}` : 'alone'} · ${stint.status === 'ended' ? `ended: ${stint.outcome}` : stint.status}`,
    ...(partWords(stint).length ? [partWords(stint).join(' ')] : []),
    '**Directive**', quoted(stint.directive), '**Instructions**', stint.instructions ? quoted(stint.instructions) : 'None.',
    // What it is, was and comes from is worth having also when it has been on no run.
  ], whole);
  document('diary', 'diary.md', 'diary', 'Teammates never saw this.', (one) => one.diary.map((entry) => `### Turn ${entry.turn}\n\n_${clock(entry.at)}_\n\n${quoted(entry.body)}`));
  document('posts', 'posts.md', 'board posts', '', (one) => [
    ...one.posts.map((post) => ({ at: post.at, text: postMarkdown(post) })),
    ...one.responses.map(({ post, response }) => ({ at: response.at, text: `### ${response.choice === null ? 'Acknowledged' : `Answered "${response.choice}" to`} #${post.id} by ${post.author}\n\n_${clock(response.at)}_\n\n${post.author} had written: ${excerpt(post.body)}${response.note ? `\n\n${quoted(response.note)}` : ''}` })),
    ...one.marks.map(({ post, mark }) => ({ at: mark.at, text: `### ${mark.done ? 'Took on and finished' : mark.kind === 'on_it' ? 'Took on' : 'Was responding to'} #${post.id} by ${post.author}\n\n_${clock(mark.at)}_\n\n${post.author} had written: ${excerpt(post.body)}` })),
  ].sort((a, b) => a.at - b.at).map((item) => item.text));
  document('reviews', 'reviews-given.md', 'peer reviews it gave', '', (one) => [
    ...one.reviews.map((review) => `### Handoff #${review.handoff} by ${review.proposer}\n\n${verdict(review)}`),
    ...one.assessments.map((entry) => `### On ${entry.of}, in its report card\n\n${quoted(entry.assessment)}`),
  ]);
  document('said', 'reviews-received.md', 'peer reviews it got', '', (one) => [
    ...one.reviewsReceived.map((review) => `### ${review.by} on its handoff #${review.handoff}\n\n${verdict(review)}`),
    ...one.said.map((entry) => `### ${entry.by}, in a report card\n\n${quoted(entry.assessment)}`),
  ]);
  document('cards', 'report-cards.md', 'report cards', 'What it said after each run, on its own. Teammates did not see it.', (one) => one.cards.map((card) => [
    `### Asked ${day(card.askedAt)} ${clock(card.askedAt)}`, `Record: ${card.record}`,
    ...(card.answers ?? []).map((answer) => `**${answer.title}**\n\n${nothing(answer.text)}`),
    ...card.teammates.map((entry) => `**On ${entry.name}**\n\n${quoted(entry.assessment)}`),
  ].join('\n\n')));
  document('handoffs', 'handoffs.md', 'handoffs it proposed', '', (one) => one.handoffs.map((handoff) => `### #${handoff.id} (${handoff.status.replace('_', ' ')})\n\n_${clock(handoff.at)}_\n\n${quoted(handoff.body)}`));
  document('private', 'private-messages.md', 'private messages', 'Only the agents named on a message saw it.', (one) => one.private.map((message) => `### ${message.from} to ${message.to.join(', ')}\n\n_${clock(message.at)}_\n\n${quoted(message.body)}`));
  document('global', 'global-board.md', 'global board posts', '', (one) => one.global.map((post) => `### G${post.number}${post.title ? `: ${post.title}` : ` (reply to G${post.replyTo})`}\n\n_${clock(post.at)}_\n\n${quoted(post.body)}`));
  document('code', 'programs.md', 'programs it ran', '', (one) => one.programs.map((program) => programMarkdown(program, '###')));
  document('web', 'internet.md', 'pages it read online', '', (one) => (one.web.length ? [one.web.map(webLine).join('\n')] : []));
  if (notes.length || tags.length || badges.length) entries.push({ name: 'notes.md', data: [`# Notes about ${agent.name}`, 'Your own. No agent has seen these.', ...(tags.length ? [`Tags: ${tags.join(', ')}`] : []), ...(badges.length ? [`## Badges\n\n${badges.map((one) => `- **${one.badge}**, run ${one.run ?? '?'}, ${day(one.at)}${one.note ? `: ${one.note.replace(/\s+/g, ' ')}` : ''}`).join('\n')}`] : []), ...notes.map((note) => `## ${day(note.at)} ${clock(note.at)}\n\n${note.body}`)].join('\n\n') + '\n' });
  for (const one of record) {
    if (one.transcript.length) entries.push({ name: `transcripts/${one.folder}.md`, data: transcriptMarkdown(one.stint.name, one.stint.model, one.transcript) });
    for (const [index, change] of one.changes.entries()) entries.push({ name: `changes/${one.folder}/${pad(index + 1, 4)}-${slug(change.path)}.patch`, data: patchOf(change) });
    for (const look of one.looks) {
      entries.push({ name: look.file, data: runs.lookImage(one.stint.runId, look.id)! });
      if (look.clip) entries.push({ name: look.clip, data: runs.lookClip(one.stint.runId, look.id)! });
    }
  }

  const readme = `This is what Togetherness kept about the agent ${agent.name}${whole ? '' : ` on run ${stints[0]!.number}`}, or the parts of it that were chosen.

${contents(README_LINES, entries)}

Diary entries and global posts you hid or deleted are left out, except that transcripts still show what
the agent wrote and read.

It can include your directives, the agent's instructions and the contents of files it read. It does not
include API keys. Read it before you share it.
`;
  return pack(`togetherness-${slug(agent.name)}${whole ? '' : `-run-${stints[0]!.number}`}-${day(Date.now())}`, readme, entries);
}
