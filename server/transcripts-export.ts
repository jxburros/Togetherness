import type { Db } from './db.js';
import { clock, day, pad, slug, transcriptMarkdown, type TranscriptRow } from './export.js';
import { pack, type Download } from './export-parts.js';
import type { ZipEntry } from './zip.js';

/**
 * Every transcript the app holds, from every run, archived ones included, as one zip:
 * a folder per run with one file per agent, the same files a run's own export has,
 * and an index of the runs. Runs with no transcript, made before the app kept them,
 * are left out and named in the index. With no transcript at all, the index alone comes down.
 */

interface RunRow { id: string; number: number | null; title: string | null; directive: string; started_at: number }
interface AgentRow { agent_id: string; name: string; model: string }

const firstLine = (text: string, most = 200) => {
  const line = text.trim().split('\n')[0]!.trim();
  return line.length > most ? `${line.slice(0, most - 1)}…` : line;
};

export function buildTranscriptsExport(db: Db, now = Date.now()): Download {
  const runs = db.all<RunRow>('SELECT id, number, title, directive, started_at FROM runs ORDER BY started_at, rowid');
  const entries: ZipEntry[] = [];
  const index: string[] = [];
  const without: string[] = [];
  for (const run of runs) {
    const label = `Run ${run.number ?? '?'}${run.title ? `, ${run.title}` : ''}`;
    // One run's rows at a time, so a long history is not all read at once.
    const rows = db.all<TranscriptRow>('SELECT id, agent_id, turn, kind, content, ts FROM transcript WHERE run_id = ? ORDER BY id', run.id);
    if (!rows.length) {
      without.push(`- ${label} (${day(run.started_at)})`);
      continue;
    }
    const folder = `runs/${pad(run.number ?? 0, 4)}${run.title ? `-${slug(run.title)}` : ''}`;
    const roster = db.all<AgentRow>('SELECT agent_id, name, model FROM run_agents WHERE run_id = ? ORDER BY position', run.id);
    // Anyone with a transcript, in roster order; one no longer on the roster comes last, under its id.
    const ids = [...new Set([...roster.map((agent) => agent.agent_id).filter((id) => rows.some((row) => row.agent_id === id)), ...rows.map((row) => row.agent_id)])];
    const files: string[] = [];
    for (const [position, id] of ids.entries()) {
      const agent = roster.find((one) => one.agent_id === id);
      const name = agent?.name ?? id;
      const file = `${folder}/${pad(position + 1)}-${slug(name)}.md`;
      entries.push({ name: file, data: transcriptMarkdown(name, agent?.model ?? 'model unknown', rows.filter((row) => row.agent_id === id)) });
      files.push(`  - ${file.slice(folder.length + 1)}: ${name}`);
    }
    index.push(`## ${label}`, `${day(run.started_at)} ${clock(run.started_at)} · \`${folder}/\``, '', `Asked: ${firstLine(run.directive)}`, '', ...files, '');
  }
  const withRuns = runs.length - without.length;
  const indexText = [
    '# Every transcript',
    `${entries.length} transcript${entries.length === 1 ? '' : 's'} from ${withRuns} run${withRuns === 1 ? '' : 's'}, oldest first.`,
    '',
    ...index,
    ...(without.length ? ['## Runs without transcripts', 'Made before the app kept them, or no agent got a turn.', '', ...without, ''] : []),
  ].join('\n');
  const readme = `These are all the transcripts Togetherness holds, from every run, archived ones included.

index.md              Every run in it, with its directive and which file is which agent.
runs/                 A folder per run, one file per agent: what it was told, what it replied,
                      every tool call and its result.

The transcripts hold your directives, the agents' instructions and secrets, and the contents of the
files they read. They do not include API keys. Read them before you share them.
`;
  return pack(`togetherness-transcripts-${day(now)}`, readme, [{ name: 'index.md', data: indexText }, ...entries]);
}
