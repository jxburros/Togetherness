import type { PostView } from '../board.js';
import { diaryOf } from '../diary.js';
import { parseJson, type Db } from '../db.js';
import type { Workspace } from '../workspace.js';
import { describeMade } from './awareness.js';
import { formatPost } from './prompt.js';
import { offeredAs, unwrap } from './features.js';
import { MAX_BOARD_CHARS, newest } from './reading.js';

const MAX_OWN_CHARS = 8000;
const MAX_DIARY_CHARS = 8000;

/** The last entries that fit, oldest first, and how many had to go. */
function latest(entries: string[], max: number): { kept: string[]; dropped: number } {
  let room = max;
  let from = entries.length;
  while (from > 0 && entries[from - 1]!.length <= room) room -= entries[from -= 1]!.length;
  return { kept: entries.slice(from), dropped: from };
}

/** What the agent did, one line per action. Posts are on the board, which it gets in full. */
function ownActions(db: Db, runId: string, agentId: string): string[] {
  const rows = db.all<{ turn: number; content: string }>("SELECT turn, content FROM transcript WHERE run_id = ? AND agent_id = ? AND kind = 'reply' ORDER BY id", runId, agentId);
  const lines: string[] = [];
  for (const row of rows) {
    const reply = parseJson<{ failed?: string; truncated?: boolean; calls?: Array<{ name: string; arguments: unknown }> }>(row.content, {});
    if (reply.failed || reply.truncated) continue;
    for (const call of (reply.calls ?? []).map((one) => unwrap(one as Parameters<typeof unwrap>[0]))) {
      const args = (typeof call.arguments === 'string' ? parseJson<Record<string, unknown>>(call.arguments, {}) : call.arguments ?? {}) as Record<string, unknown>;
      if (call.name === 'post_message' || call.name === 'send_private_message' || call.name === 'respond_to_post' || call.name === 'features' || call.name === 'list_files') continue;
      const line = `- Turn ${row.turn}: ${offeredAs(call.name)}${args.path ?? args.url ? ` ${String(args.path ?? args.url)}` : ''}${call.name === 'finish_turn' ? ` ${String(args.action ?? '')}${args.note ? ` (${String(args.note)})` : ''}` : ''}`;
      if (lines.at(-1) !== line) lines.push(line);
    }
  }
  return lines;
}

const ON_DISK: Record<string, string> = {
  changed_outside: 'changed since by someone outside the team',
  missing: 'no longer there',
  restored: 'put back by Jeffrey to how it was before the run',
  unknown: 'cannot be read now',
};

/**
 * What an agent is told when its team is brought back. Its earlier
 * conversation is not replayed: it may be gone, too long, or refused by a
 * provider that signs its replies.
 */
export function recap(db: Db, runId: string, agentId: string, posts: PostView[], workspace: Workspace, standing: number | null, space: string[] = [], more: { privately?: string[]; leading?: string[] } = {}): { text: string; posts: PostView[] } {
  const board = newest(posts, MAX_BOARD_CHARS);
  const own = latest(ownActions(db, runId, agentId), MAX_OWN_CHARS);
  const diary = latest(diaryOf(db, runId).filter((entry) => entry.agentId === agentId && !entry.hidden).map((entry) => `Turn ${entry.turn}: ${entry.body}`), MAX_DIARY_CHARS);
  const privately = latest(more.privately ?? [], MAX_OWN_CHARS);
  const files = workspace.changedFiles().map((file) => `- ${file.path}: ${file.deleted ? 'deleted' : file.created ? 'created' : 'edited'} by ${[...new Set(file.changes.map((change) => change.agent_name))].join(', ')}${ON_DISK[file.disk] ? `; ${ON_DISK[file.disk]}` : ''}`);
  files.push(...workspace.made().map((file) => `- ${file.path}: ${describeMade(file).what}${workspace.madeContent(file) ? '' : '; changed since, or no longer there'}`));
  const omitted = (count: number, what: string) => (count ? [`(${count} earlier ${what} left out)`] : []);
  const text = [
    'You worked on this directive with the same team before, and that work had ended. Jeffrey has brought the team back, with a message that follows. Your earlier conversation is not available; this is the record of it. Files may have changed since: the record says what they were then.',
    '',
    standing === null
      ? 'If every agent is waiting and nothing is pending, the run ends again.'
      : `If every agent is waiting and no file was changed, the run ends again and handoff #${standing} stands. If files were changed, a new handoff is needed for the run to end with one.`,
    '',
    'What you did:', ...omitted(own.dropped, 'actions'), ...(own.kept.length ? own.kept : ['- Nothing on record.']),
    ...(diary.kept.length || diary.dropped ? ['', 'Your diary entries:', ...omitted(diary.dropped, 'entries'), ...diary.kept] : []),
    '',
    'Files the team changed:', ...(files.length ? files : ['- None.']),
    ...(space.length ? ['', `The shared workspace is as the team left it and holds: ${space.join(', ')}.`] : []),
    ...(more.leading?.length ? ['', ...more.leading] : []),
    ...(privately.kept.length || privately.dropped ? ['', 'Your private messages:', ...omitted(privately.dropped, 'messages'), ...privately.kept] : []),
    '',
    'The message board so far:', ...omitted(board.omitted.length, 'posts'), ...(board.posts.length ? board.posts.map(formatPost) : ['(empty)']),
  ].join('\n');
  return { text, posts: board.posts };
}
