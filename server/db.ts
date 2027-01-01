import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';

// Loaded through getBuiltinModule so bundlers and test runners that do not
// know the `node:sqlite` specifier leave it alone.
const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS connections (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  base_url TEXT,
  kind TEXT NOT NULL,
  tool_mode TEXT NOT NULL DEFAULT 'auto',
  max_concurrent INTEGER NOT NULL DEFAULT 1,
  cap_no_more REAL NOT NULL,
  cap_stop REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  cycle_id TEXT NOT NULL,
  last_test_ok INTEGER,
  last_test_message TEXT,
  last_test_at INTEGER,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- Credentials stay in this file and are never returned by the API.
CREATE TABLE IF NOT EXISTS secrets (connection_id TEXT PRIMARY KEY, api_key TEXT NOT NULL);

-- Browsers signed in to a copy that runs as a server. Only a hash of each one's token is kept.
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  place TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS models (
  connection_id TEXT NOT NULL,
  model TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  input_rate REAL,
  output_rate REAL,
  cached_input_rate REAL,
  cache_write_rate REAL,
  max_output_tokens INTEGER,
  effective_date TEXT,
  rate_source TEXT,
  catalog_version TEXT,
  capabilities TEXT,
  PRIMARY KEY (connection_id, model)
);

-- What a provider gives away for free; see free.ts.
CREATE TABLE IF NOT EXISTS allowances (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  name TEXT NOT NULL,
  models TEXT NOT NULL,
  shared INTEGER NOT NULL,
  requests REAL,
  tokens REAL,
  value REAL,
  per_minute INTEGER,
  period TEXT NOT NULL,
  zone TEXT NOT NULL,
  reserve REAL NOT NULL,
  overflow TEXT NOT NULL,
  -- Until when it counts as used up because the provider or the user said so, by model, or under '' for all of them.
  spent TEXT NOT NULL DEFAULT '{}'
);

CREATE TABLE IF NOT EXISTS cycles (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  archived_at INTEGER
);

CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  connection_id TEXT NOT NULL,
  cycle_id TEXT NOT NULL,
  run_id TEXT,
  agent_id TEXT,
  agent_name TEXT,
  model TEXT NOT NULL,
  attempt INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  app_input INTEGER NOT NULL DEFAULT 0,
  app_output INTEGER NOT NULL DEFAULT 0,
  app_cached INTEGER NOT NULL DEFAULT 0,
  app_estimated INTEGER NOT NULL DEFAULT 1,
  prov_input INTEGER,
  prov_output INTEGER,
  prov_cached INTEGER,
  prov_cache_write INTEGER,
  prov_reported_at INTEGER,
  provider_request_id TEXT,
  rate_input REAL NOT NULL DEFAULT 0,
  rate_output REAL NOT NULL DEFAULT 0,
  rate_cached REAL,
  rate_cache_write REAL,
  currency TEXT NOT NULL DEFAULT 'USD',
  error TEXT
);
CREATE INDEX IF NOT EXISTS requests_cycle ON requests (cycle_id);
CREATE INDEX IF NOT EXISTS requests_run ON requests (run_id);
CREATE INDEX IF NOT EXISTS requests_model ON requests (connection_id, model);

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  model TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  look INTEGER NOT NULL DEFAULT 0,
  picture TEXT,
  -- Only what the user set by hand; the rest follows from the model.
  capabilities TEXT,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);

-- The user's own notes about an agent. Never given to agents.
CREATE TABLE IF NOT EXISTS agent_notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  changed_at INTEGER
);
CREATE INDEX IF NOT EXISTS agent_notes_agent ON agent_notes (agent_id, id);

-- Agent pictures, by the hash of their bytes. Past runs keep the one they started with.
CREATE TABLE IF NOT EXISTS pictures (
  id TEXT PRIMARY KEY,
  mime TEXT NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  directive TEXT NOT NULL,
  folder TEXT NOT NULL,
  status TEXT NOT NULL,
  pause_reason TEXT,
  outcome TEXT,
  reason TEXT,
  max_calls INTEGER NOT NULL,
  max_minutes REAL NOT NULL,
  turn_steps INTEGER NOT NULL,
  calls_used INTEGER NOT NULL DEFAULT 0,
  active_ms INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  options TEXT,
  capability_view TEXT,
  diary INTEGER NOT NULL DEFAULT 0,
  global_board_id TEXT,
  -- The newest global post when the run started; its agents see nothing newer from other runs.
  global_seen INTEGER NOT NULL DEFAULT 0,
  shared_space INTEGER NOT NULL DEFAULT 0,
  -- Runs are known by number; a title is the user's own and optional.
  number INTEGER,
  title TEXT,
  -- 1 when the app made the folder for this run, which is what allows clearing it.
  own_folder INTEGER NOT NULL DEFAULT 0,
  -- When the folder was deleted from the app. The run's records stay.
  cleared_at INTEGER
);

-- Folders with a name, meant for many runs.
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS run_agents (
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  connection_id TEXT NOT NULL,
  connection_name TEXT NOT NULL,
  model TEXT NOT NULL,
  instructions TEXT NOT NULL,
  look INTEGER,
  picture TEXT,
  capabilities TEXT,
  state TEXT NOT NULL DEFAULT 'ready',
  state_detail TEXT,
  turns INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id, agent_id)
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'post',
  thread_id INTEGER,
  reply_to INTEGER,
  body TEXT NOT NULL,
  mentions TEXT NOT NULL DEFAULT '[]',
  file_refs TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  ask TEXT,
  handoff_id INTEGER
);
CREATE INDEX IF NOT EXISTS posts_run ON posts (run_id, id);

-- Acknowledgements (choice is null) and answers to questions. One per person per post; a new one replaces it.
CREATE TABLE IF NOT EXISTS responses (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  post_id INTEGER NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  choice TEXT,
  note TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (post_id, author_id)
);
CREATE INDEX IF NOT EXISTS responses_run ON responses (run_id, post_id);

-- What each agent was told, said and did, call by call. Only the export reads it.
CREATE TABLE IF NOT EXISTS transcript (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  turn INTEGER NOT NULL,
  kind TEXT NOT NULL,
  content TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS transcript_run ON transcript (run_id, id);

-- What agents saw when they looked at a page they were building.
CREATE TABLE IF NOT EXISTS looks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  path TEXT NOT NULL,
  screen TEXT NOT NULL,
  steps TEXT NOT NULL,
  notes TEXT NOT NULL,
  image BLOB NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS looks_run ON looks (run_id, id);

-- Files programs made that are not text, such as sounds. Only that they were made: file_changes holds text, so
-- their content and earlier versions are not kept.
CREATE TABLE IF NOT EXISTS made_files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  path TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  -- 'made' or 'deleted'
  op TEXT NOT NULL,
  type TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  revision TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS made_files_run ON made_files (run_id, id);

-- Messages between some of the agents. recipients holds names.
CREATE TABLE IF NOT EXISTS private_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  recipients TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS private_messages_run ON private_messages (run_id, id);

-- Who leads a team, with which powers and rules, and the vote that is open.
CREATE TABLE IF NOT EXISTS leadership (run_id TEXT PRIMARY KEY, state TEXT NOT NULL);

-- The pictures, sounds and other files that handoffs show, as they were then: the folder may change or go.
CREATE TABLE IF NOT EXISTS handoff_files (
  handoff_id INTEGER NOT NULL,
  path TEXT NOT NULL,
  type TEXT NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (handoff_id, path)
);

CREATE TABLE IF NOT EXISTS diary_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  turn INTEGER NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  hidden_at INTEGER
);
CREATE INDEX IF NOT EXISTS diary_run ON diary_entries (run_id, id);

-- The team's shared workspace as it is now, and everything that happened in it.
CREATE TABLE IF NOT EXISTS spaces (run_id TEXT PRIMARY KEY, state TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS space_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  -- Null for what happened by itself, such as a timer running out.
  agent_name TEXT,
  verb TEXT NOT NULL,
  blocks TEXT NOT NULL,
  object TEXT NOT NULL,
  entry INTEGER,
  text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS space_events_run ON space_events (run_id, id);

-- What teams made in their shared workspaces, without what was in it. The run's id is not called run_id, because
-- deleting a run clears every table that has one, and these and badges outlive it.
CREATE TABLE IF NOT EXISTS space_tools (
  id TEXT PRIMARY KEY,
  from_run TEXT NOT NULL,
  name TEXT NOT NULL,
  made_by TEXT NOT NULL,
  made_at INTEGER NOT NULL,
  saved_at INTEGER NOT NULL,
  design TEXT NOT NULL,
  -- Names of the agents on that run.
  team TEXT NOT NULL,
  -- The most entries it held, and how often its parts were used.
  entries INTEGER NOT NULL,
  uses INTEGER NOT NULL,
  -- 1 when the team took it away again.
  dropped INTEGER NOT NULL DEFAULT 0,
  UNIQUE (from_run, name, made_at)
);

-- Badges the user gave agents for what they did on a run. Never given to agents. One can be given several times.
CREATE TABLE IF NOT EXISTS agent_badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  from_run TEXT NOT NULL,
  badge TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_badges_agent ON agent_badges (agent_id, id);
CREATE INDEX IF NOT EXISTS agent_badges_run ON agent_badges (from_run, id);

CREATE TABLE IF NOT EXISTS global_boards (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  archived_at INTEGER
);

CREATE TABLE IF NOT EXISTS global_posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id TEXT NOT NULL,
  number INTEGER NOT NULL,
  run_id TEXT NOT NULL,
  team INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  model TEXT NOT NULL,
  thread INTEGER NOT NULL,
  reply_to INTEGER,
  title TEXT,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  hidden_at INTEGER,
  deleted_at INTEGER,
  UNIQUE (board_id, number)
);
CREATE INDEX IF NOT EXISTS global_posts_run ON global_posts (run_id, id);

CREATE TABLE IF NOT EXISTS global_reads (
  board_id TEXT NOT NULL,
  thread INTEGER NOT NULL,
  run_id TEXT NOT NULL,
  team INTEGER NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  ts INTEGER NOT NULL,
  UNIQUE (board_id, thread, run_id, agent_id)
);

-- Every model call of a run, with the moment its prompt was gathered: what came later cannot have been in it.
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  turn INTEGER NOT NULL,
  request_id TEXT,
  gathered_at INTEGER NOT NULL,
  -- The newest post and file change at that moment.
  last_post_id INTEGER NOT NULL,
  last_change_id INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS calls_run ON calls (run_id, agent_id, id);

-- Posts and file versions in an agent's prompt: from the first call that held them up to, not including, until_call.
CREATE TABLE IF NOT EXISTS context_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  -- 'post' or 'file'; ref is the post's number or the file's path.
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  revision TEXT,
  -- 'full', or 'alert' when the agent was only told of it.
  level TEXT NOT NULL,
  how TEXT NOT NULL,
  from_call INTEGER NOT NULL,
  until_call INTEGER
);
CREATE INDEX IF NOT EXISTS context_items_agent ON context_items (run_id, agent_id, from_call);

-- "Responding" and "on it". Not answers: a question with a mark is still open.
CREATE TABLE IF NOT EXISTS marks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  post_id INTEGER NOT NULL,
  author_id TEXT NOT NULL,
  author_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  at INTEGER NOT NULL,
  ended_at INTEGER,
  -- 'posted', 'turn', 'done', 'dropped' or 'left'.
  ended_why TEXT
);
CREATE INDEX IF NOT EXISTS marks_run ON marks (run_id, post_id);

-- What each agent asked to be given in full from then on.
CREATE TABLE IF NOT EXISTS reading (run_id TEXT NOT NULL, agent_id TEXT NOT NULL, wants TEXT NOT NULL, PRIMARY KEY (run_id, agent_id));

CREATE TABLE IF NOT EXISTS agent_tags (agent_id TEXT NOT NULL, tag TEXT NOT NULL COLLATE NOCASE, PRIMARY KEY (agent_id, tag));

-- New run forms the user saved.
CREATE TABLE IF NOT EXISTS setups (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  form TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  used_at INTEGER
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  post_id INTEGER NOT NULL,
  reason TEXT NOT NULL,
  delivered_at INTEGER,
  response_id INTEGER
);
CREATE INDEX IF NOT EXISTS notifications_agent ON notifications (run_id, agent_id, delivered_at);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  agent_id TEXT,
  agent_name TEXT,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  data TEXT
);
CREATE INDEX IF NOT EXISTS activity_run ON activity (run_id, id);

-- One row per file the run touched: the version from before the run, and the
-- last version the run wrote (used to notice outside edits before restoring).
CREATE TABLE IF NOT EXISTS file_originals (
  run_id TEXT NOT NULL,
  path TEXT NOT NULL,
  existed INTEGER NOT NULL,
  content TEXT,
  hash TEXT,
  last_hash TEXT,
  restored_at INTEGER,
  PRIMARY KEY (run_id, path)
);

CREATE TABLE IF NOT EXISTS file_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  path TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  op TEXT NOT NULL,
  rev_before TEXT,
  rev_after TEXT NOT NULL,
  before TEXT,
  after TEXT NOT NULL,
  ts INTEGER NOT NULL,
  -- The other path, when a file was moved: recorded as a deletion and a creation.
  moved TEXT
);
CREATE INDEX IF NOT EXISTS file_changes_run ON file_changes (run_id, id);

CREATE TABLE IF NOT EXISTS handoffs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  proposer_id TEXT NOT NULL,
  proposer_name TEXT NOT NULL,
  body TEXT NOT NULL,
  outstanding TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  reviews TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

-- What agents answered when they were asked, after a run, how it went. Only for the user.
CREATE TABLE IF NOT EXISTS report_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  asked_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  detail TEXT,
  answers TEXT,
  facts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS report_cards_run ON report_cards (run_id, id);

-- The programs agents ran. path is null for code that came with the call, which is then in code.
CREATE TABLE IF NOT EXISTS code_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  path TEXT,
  language TEXT NOT NULL,
  code TEXT,
  args TEXT NOT NULL,
  output TEXT NOT NULL,
  error TEXT,
  ms INTEGER NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS code_runs_run ON code_runs (run_id, id);

-- Pages on the internet that agents asked the user for, each with the post that asks. The answer is the user's
-- response to that post and is stored nowhere else.
CREATE TABLE IF NOT EXISTS web_requests (
  post_id INTEGER PRIMARY KEY,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  url TEXT NOT NULL,
  host TEXT NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS web_requests_run ON web_requests (run_id, post_id);

-- Every page the app fetched for an agent, or tried to. What it said is in the transcript.
CREATE TABLE IF NOT EXISTS web_reads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  url TEXT NOT NULL,
  -- Where it was found, if the site sent the request on.
  final_url TEXT,
  title TEXT,
  error TEXT,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS web_reads_run ON web_reads (run_id, id);

-- Programs of the user's that agents can be given. served is what each said it offers when it was last checked;
-- off names the tools in it that are left out.
CREATE TABLE IF NOT EXISTS outside_tools (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  command TEXT NOT NULL,
  args TEXT NOT NULL,
  endings TEXT NOT NULL,
  off TEXT NOT NULL,
  served TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- What an embedding model made of each text that can be searched, to find it by meaning. Made again when it is gone.
CREATE TABLE IF NOT EXISTS search_vectors (key TEXT PRIMARY KEY, hash TEXT NOT NULL, vector BLOB NOT NULL);

-- Places runs work in: a folder on this computer that new folders are made in, and maybe a machine that commands
-- are run on. The first has no path of its own; it is the home folder in the settings.
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  path TEXT,
  machine_id TEXT,
  created_at INTEGER NOT NULL
);

-- Computers set apart for running commands; see machines.ts. code is the pairing code, never shown again. info is what
-- the machine last said about itself, problem why it could not be reached.
CREATE TABLE IF NOT EXISTS machines (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  address TEXT NOT NULL,
  port INTEGER NOT NULL,
  code TEXT NOT NULL,
  info TEXT,
  problem TEXT,
  checked_at INTEGER,
  created_at INTEGER NOT NULL
);

-- What agents did with them.
CREATE TABLE IF NOT EXISTS outside_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  agent_name TEXT NOT NULL,
  program TEXT NOT NULL,
  tool TEXT NOT NULL,
  args TEXT NOT NULL,
  result TEXT NOT NULL,
  failed INTEGER NOT NULL,
  files TEXT NOT NULL,
  ms INTEGER NOT NULL,
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS outside_calls_run ON outside_calls (run_id, id);

-- Marks in an agent's timeline: whatever about it changed that could explain a change in what it does.
CREATE TABLE IF NOT EXISTS agent_changes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  -- 'change' or 'correction' of what is locked, 'profile', 'moved' for a run it went on in with another model,
  -- 'diary', 'sunset', 'successor', or 'note' for a mark the user made by hand.
  kind TEXT NOT NULL,
  -- 1 when it reached the agent itself, 0 when only those around it.
  heavy INTEGER NOT NULL DEFAULT 0,
  -- A list of { field, before, after }.
  what TEXT NOT NULL DEFAULT '[]',
  reason TEXT NOT NULL DEFAULT '',
  -- The agent's version from then on, for a change to what is locked.
  version INTEGER,
  -- The run a mark is about, if it is about one. It goes when that run is deleted.
  run_id TEXT
);
CREATE INDEX IF NOT EXISTS agent_changes_agent ON agent_changes (agent_id, id);

-- What the user has seen an agent do well or badly. Only the user writes these.
CREATE TABLE IF NOT EXISTS agent_skills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id TEXT NOT NULL,
  -- 'skill' or 'language'.
  kind TEXT NOT NULL DEFAULT 'skill',
  name TEXT NOT NULL COLLATE NOCASE,
  -- 1 to 5. Null for one without a score, which no agent is shown.
  score INTEGER,
  remark TEXT NOT NULL DEFAULT '',
  -- 1 while it is as it was copied from the agent this one succeeds. Not shown to agents until the user confirms it.
  inherited INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE (agent_id, name)
);

-- Every question put to a decision model, with what it read, what it answered and what followed.
CREATE TABLE IF NOT EXISTS decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  -- 'ask', 'vote', 'routing', 'circles', 'help', 'opinion', 'label' or 'lead'.
  use TEXT NOT NULL,
  -- Who asked, or whom it is about.
  agent_id TEXT,
  agent_name TEXT,
  -- What it is about, in a few words: a post, a pair of sections, a handoff.
  subject TEXT NOT NULL DEFAULT '',
  question TEXT NOT NULL,
  options TEXT NOT NULL,
  -- By option. Null when the model did not answer.
  probabilities TEXT,
  -- The option it chose. Null when it did not answer or was not sure enough.
  answer TEXT,
  certainty REAL,
  threshold REAL NOT NULL DEFAULT 0,
  connection_id TEXT,
  model TEXT NOT NULL,
  -- Files with the revisions that were read, and posts.
  versions TEXT NOT NULL DEFAULT '{}',
  cost REAL NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'USD',
  request_id TEXT,
  record_only INTEGER NOT NULL DEFAULT 0,
  followed TEXT NOT NULL DEFAULT '',
  error TEXT,
  -- The user's own: 'right' or 'wrong'.
  mark TEXT,
  mark_note TEXT
);
CREATE INDEX IF NOT EXISTS decisions_run ON decisions (run_id, id);

-- Work that went from an agent that could not go on to the team or to another agent.
CREATE TABLE IF NOT EXISTS takeovers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  from_id TEXT NOT NULL,
  from_name TEXT NOT NULL,
  -- Null when it went to the team.
  to_id TEXT,
  to_name TEXT,
  reason TEXT NOT NULL,
  package TEXT NOT NULL,
  -- 'agent' when the one passing it on wrote it, 'app' when the app put it together from the record.
  written_by TEXT NOT NULL,
  post_id INTEGER,
  created_at INTEGER NOT NULL,
  given_back_at INTEGER
);
CREATE INDEX IF NOT EXISTS takeovers_run ON takeovers (run_id, id);
`;

export type Row = Record<string, unknown>;

export class Db {
  readonly raw: DatabaseSync;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.raw = new sqlite.DatabaseSync(file);
    if (file !== ':memory:' && process.platform !== 'win32') {
      try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
    }
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = OFF; PRAGMA busy_timeout = 4000;');
    // Together, so that it is flushed to the disk once instead of for every statement, and an upgrade that is cut off leaves nothing half done.
    this.tx(() => {
      this.raw.exec(SCHEMA);
      this.migrate();
    });
  }

  /** Bring a database made by an earlier build up to the current shape. */
  private migrate(): void {
    const has = (table: string, column: string) => this.all<{ name: string }>(`PRAGMA table_info(${table})`).some((row) => row.name === column);
    if (!has('runs', 'options')) this.raw.exec('ALTER TABLE runs ADD COLUMN options TEXT');
    if (!has('requests', 'app_cached')) this.raw.exec('ALTER TABLE requests ADD COLUMN app_cached INTEGER NOT NULL DEFAULT 0');
    if (!has('posts', 'ask')) this.raw.exec('ALTER TABLE posts ADD COLUMN ask TEXT');
    if (!has('posts', 'handoff_id')) this.raw.exec('ALTER TABLE posts ADD COLUMN handoff_id INTEGER');
    if (!has('notifications', 'response_id')) this.raw.exec('ALTER TABLE notifications ADD COLUMN response_id INTEGER');
    if (!has('agents', 'look')) {
      this.raw.exec('ALTER TABLE agents ADD COLUMN look INTEGER NOT NULL DEFAULT 0');
      this.all<{ id: string }>('SELECT id FROM agents WHERE deleted_at IS NULL ORDER BY created_at, rowid')
        .forEach((agent, index) => this.run('UPDATE agents SET look = ? WHERE id = ?', index, agent.id));
    }
    if (!has('agents', 'picture')) this.raw.exec('ALTER TABLE agents ADD COLUMN picture TEXT');
    if (!has('run_agents', 'look')) this.raw.exec('ALTER TABLE run_agents ADD COLUMN look INTEGER');
    if (!has('run_agents', 'picture')) this.raw.exec('ALTER TABLE run_agents ADD COLUMN picture TEXT');
    for (const table of ['models', 'agents', 'run_agents']) if (!has(table, 'capabilities')) this.raw.exec(`ALTER TABLE ${table} ADD COLUMN capabilities TEXT`);
    for (const table of ['models', 'run_agents']) if (!has(table, 'facts')) this.raw.exec(`ALTER TABLE ${table} ADD COLUMN facts TEXT`);
    // For watching a page: how long, what was heard, and the recording.
    for (const [column, type] of [['seconds', 'REAL'], ['sound', 'TEXT'], ['clip', 'BLOB']] as const) if (!has('looks', column)) this.raw.exec(`ALTER TABLE looks ADD COLUMN ${column} ${type}`);
    if (!has('run_agents', 'secret')) this.raw.exec('ALTER TABLE run_agents ADD COLUMN secret TEXT');
    if (!has('runs', 'capability_view')) this.raw.exec('ALTER TABLE runs ADD COLUMN capability_view TEXT');
    if (!has('runs', 'report_cards')) this.raw.exec('ALTER TABLE runs ADD COLUMN report_cards INTEGER NOT NULL DEFAULT 0');
    // Null for the run's own calls; 'card' for report cards, which do not count towards its call limit.
    if (!has('requests', 'purpose')) this.raw.exec('ALTER TABLE requests ADD COLUMN purpose TEXT');
    if (!has('runs', 'diary')) this.raw.exec('ALTER TABLE runs ADD COLUMN diary INTEGER NOT NULL DEFAULT 0');
    if (!has('runs', 'global_board_id')) this.raw.exec('ALTER TABLE runs ADD COLUMN global_board_id TEXT');
    if (!has('file_changes', 'moved')) this.raw.exec('ALTER TABLE file_changes ADD COLUMN moved TEXT');
    if (!has('runs', 'global_seen')) this.raw.exec('ALTER TABLE runs ADD COLUMN global_seen INTEGER NOT NULL DEFAULT 0');
    if (!has('runs', 'shared_space')) this.raw.exec('ALTER TABLE runs ADD COLUMN shared_space INTEGER NOT NULL DEFAULT 0');
    if (!has('runs', 'private_messages')) this.raw.exec('ALTER TABLE runs ADD COLUMN private_messages INTEGER NOT NULL DEFAULT 0');
    if (!has('runs', 'leaders')) this.raw.exec('ALTER TABLE runs ADD COLUMN leaders INTEGER NOT NULL DEFAULT 0');
    // Start buttons and a page to show. Null for none.
    if (!has('handoffs', 'extras')) this.raw.exec('ALTER TABLE handoffs ADD COLUMN extras TEXT');
    if (!has('runs', 'run_code')) this.raw.exec('ALTER TABLE runs ADD COLUMN run_code INTEGER NOT NULL DEFAULT 0');
    // What agents may read on the internet. Null for nothing.
    if (!has('runs', 'web')) this.raw.exec('ALTER TABLE runs ADD COLUMN web TEXT');
    if (!has('runs', 'number')) {
      this.raw.exec('ALTER TABLE runs ADD COLUMN number INTEGER');
      this.all<{ id: string }>('SELECT id FROM runs ORDER BY started_at, rowid').forEach((run, index) => this.run('UPDATE runs SET number = ? WHERE id = ?', index + 1, run.id));
    }
    if (!has('runs', 'title')) this.raw.exec('ALTER TABLE runs ADD COLUMN title TEXT');
    if (!has('runs', 'own_folder')) this.raw.exec('ALTER TABLE runs ADD COLUMN own_folder INTEGER NOT NULL DEFAULT 0');
    if (!has('runs', 'cleared_at')) this.raw.exec('ALTER TABLE runs ADD COLUMN cleared_at INTEGER');
    // Lists for a post that answers several; thread_id and reply_to then hold the first of each.
    // written_unseen: posts in its threads that went up while it was being written. call_id: the call that wrote it.
    for (const [column, type] of [['threads', 'TEXT'], ['replies_to', 'TEXT'], ['written_unseen', 'TEXT'], ['call_id', 'INTEGER']] as const) if (!has('posts', column)) this.raw.exec(`ALTER TABLE posts ADD COLUMN ${column} ${type}`);
    // What people and agents call a post, a handoff or a look: it starts at 1 in every run. The id is for good and unique
    // in the whole database. Runs from before this keep their ids as numbers, since their posts name each other by them.
    for (const table of ['posts', 'handoffs', 'looks']) {
      if (!has(table, 'number')) {
        this.raw.exec(`ALTER TABLE ${table} ADD COLUMN number INTEGER`);
        this.raw.exec(`UPDATE ${table} SET number = id`);
      }
      this.raw.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${table}_number ON ${table} (run_id, number)`);
    }
    // 'alerts', or null for runs whose agents are given posts in full.
    if (!has('runs', 'posts_as')) this.raw.exec('ALTER TABLE runs ADD COLUMN posts_as TEXT');
    // 'random' or a list of agent ids. Null when everyone started at once, and on older runs, which did not keep it.
    if (!has('runs', 'posting_order')) this.raw.exec('ALTER TABLE runs ADD COLUMN posting_order TEXT');
    // The outside tools a run has and which agents may use each. Null for none.
    if (!has('runs', 'outside')) this.raw.exec('ALTER TABLE runs ADD COLUMN outside TEXT');
    // Archived runs are out of the list. Of a deleted run only this row is left, without its words: numbers are not used
    // twice, and what it cost still counts.
    for (const column of ['archived_at', 'deleted_at']) if (!has('runs', column)) this.raw.exec(`ALTER TABLE runs ADD COLUMN ${column} INTEGER`);
    // The allowance a request was made on, and 1 if that covered it.
    if (!has('requests', 'free')) this.raw.exec('ALTER TABLE requests ADD COLUMN free TEXT');
    if (!has('requests', 'free_share')) this.raw.exec('ALTER TABLE requests ADD COLUMN free_share REAL NOT NULL DEFAULT 0');
    this.raw.exec('CREATE INDEX IF NOT EXISTS requests_free ON requests (free, started_at)');
    // What a run may spend, and the model that agents go on with when their free usage is gone. Null as each allowance says, and for none.
    for (const column of ['spending', 'fallback']) if (!has('runs', column)) this.raw.exec(`ALTER TABLE runs ADD COLUMN ${column} TEXT`);
    // The model an agent went on with, once it did.
    if (!has('run_agents', 'moved_to')) this.raw.exec('ALTER TABLE run_agents ADD COLUMN moved_to TEXT');
    // Agents the user put first, or out of the way.
    if (!has('agents', 'starred')) this.raw.exec('ALTER TABLE agents ADD COLUMN starred INTEGER NOT NULL DEFAULT 0');
    if (!has('agents', 'archived_at')) this.raw.exec('ALTER TABLE agents ADD COLUMN archived_at INTEGER');
    this.raw.exec('DROP TABLE IF EXISTS usage_refreshes');
    // ---- 0.22.0: locked agents, profiles, successors, standby agents, takeovers and decision models ----
    const add = (table: string, columns: Array<[string, string]>) => { for (const [column, type] of columns) if (!has(table, column)) this.raw.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`); };
    add('agents', [
      // What the user says about it, for teammates on runs that show it.
      ['description', "TEXT NOT NULL DEFAULT ''"], ['description_inherited', 'INTEGER NOT NULL DEFAULT 0'],
      // When it made its first model call. From then on its name, model, instructions and corrections stay as they are.
      ['locked_at', 'INTEGER'], ['version', 'INTEGER NOT NULL DEFAULT 1'],
      // A sunset agent joins no new run. `succeeds` is the agent it carries on from.
      ['sunset_at', 'INTEGER'], ['succeeds', 'TEXT'],
      // 0 for an agent that never goes on with another model when its free usage is gone.
      ['may_move', 'INTEGER NOT NULL DEFAULT 1'],
      // The decision model that picks its steps, for an agent led by one.
      ['lead_connection_id', 'TEXT'], ['lead_model', 'TEXT'],
    ]);
    add('run_agents', [
      // 1 for one that was picked to stand by. Until somebody activates it, it takes no part.
      ['standby', 'INTEGER NOT NULL DEFAULT 0'], ['activated_by', 'TEXT'], ['activated_at', 'INTEGER'],
      // What it was activated for: the task, the files and posts it was pointed at and what its access was narrowed to.
      ['task', 'TEXT'],
      // Its description and skills as they were when the run started.
      ['profile', 'TEXT'], ['agent_version', 'INTEGER'],
      // 1 when its own description or skills were in its prompt.
      ['saw_own', 'INTEGER NOT NULL DEFAULT 0'],
      ['may_move', 'INTEGER NOT NULL DEFAULT 1'],
      // 'voter' for a decision model as a teammate. Null for an ordinary agent.
      ['kind', 'TEXT'],
      // The decision model that picks its steps, as { connectionId, connectionName, model }.
      ['lead', 'TEXT'],
    ]);
    // Who sees which part of profiles, what is reserved for leadership, what becomes of the work of an agent that
    // cannot go on, and what decision models are used for. Null for none of it.
    add('runs', [['profiles', 'TEXT'], ['reserved', 'TEXT'], ['takeover', 'TEXT'], ['decisions', 'TEXT']]);
    // Which form of request its decision models take: 'openai', 'gemini' or 'systemone'. Null as its provider has it.
    add('connections', [['decision_form', 'TEXT']]);
    add('models', [['decision', 'INTEGER NOT NULL DEFAULT 0']]);
    // ---- 0.23.0: how agents use their model, models that decide and write, and faster service ----
    // What the user chose of effort, speed and other options, as JSON; see model-settings.ts. Null for the provider's defaults.
    add('agents', [['settings', 'TEXT'],
      // What a limited agent is: 'decision' for one that only answers. Null for one that writes, and for a model that can only be one of them.
      ['kind', 'TEXT']]);
    add('run_agents', [['settings', 'TEXT']]);
    add('models', [
      // 1 for a decision model that is an ordinary model as well.
      ['writes', 'INTEGER NOT NULL DEFAULT 0'],
      // What its provider charges for faster answers. Null when it has no such service, or its price is not known.
      ['fast_input_rate', 'REAL'], ['fast_output_rate', 'REAL'],
      // What the user says it is for, over what its name suggests; see kinds.ts. unit_rate is a price by the picture, minute or page.
      ['kind', 'TEXT'], ['unit_rate', 'REAL']]);
    // How many pictures, minutes or pages a request was, and the price of one when it was sent.
    add('requests', [['units', 'REAL NOT NULL DEFAULT 0'], ['rate_unit', 'REAL NOT NULL DEFAULT 0']]);
    // The machine agents can run commands on, as { id, name }. Null for none.
    add('outside_tools', [['catalog', 'TEXT']]);
    add('runs', [['machine', 'TEXT'], ['app_version', 'TEXT'], ['descriptions', 'TEXT']]);
    // ---- 0.29.0: scores from 1 to 5 in place of four words, and languages beside skills ----
    add('agent_skills', [['kind', "TEXT NOT NULL DEFAULT 'skill'"]]);
    if (!has('agent_skills', 'score')) {
      this.raw.exec('ALTER TABLE agent_skills ADD COLUMN score INTEGER');
      this.raw.exec("UPDATE agent_skills SET score = CASE level WHEN 'weak' THEN 1 WHEN 'capable' THEN 3 WHEN 'strong' THEN 4 WHEN 'excellent' THEN 5 END");
    }
    if (!this.get("SELECT 1 FROM workspaces WHERE path IS NULL")) this.run("INSERT INTO workspaces (id, name, path, created_at) VALUES ('main', 'Main', NULL, 0)");
    // Once only: models still at the old default output limit move to the new one. A 16,000 set later stays.
    if (this.get<{ user_version: number }>('PRAGMA user_version')!.user_version < 1) {
      this.raw.exec("UPDATE models SET max_output_tokens = 50000 WHERE max_output_tokens = 16000 AND connection_id IN (SELECT id FROM connections WHERE kind = 'managed')");
      this.raw.exec('PRAGMA user_version = 1');
    }
    // Once only: saved defaults hold every value, so those nobody changed would keep the old ones alive.
    if (this.get<{ user_version: number }>('PRAGMA user_version')!.user_version < 2) {
      const saved = this.getSetting<Record<string, unknown> | null>('runDefaults', null);
      if (saved) {
        const { callsPerAgent: _perAgent, ...kept } = saved;
        if (kept.turnSteps === 8) delete kept.turnSteps;
        this.setSetting('runDefaults', kept);
      }
      this.raw.exec('PRAGMA user_version = 2');
    }
    // Once only: agents that have been used are locked from the moment they were first called.
    if (this.get<{ user_version: number }>('PRAGMA user_version')!.user_version < 3) {
      this.raw.exec('UPDATE agents SET locked_at = (SELECT MIN(started_at) FROM requests WHERE requests.agent_id = agents.id AND requests.run_id IS NOT NULL) WHERE locked_at IS NULL');
      this.raw.exec('PRAGMA user_version = 3');
    }
    // Once only: GPT-6 Luna was taken for a decision model and nothing else. Agents that were made to answer stay so.
    if (this.get<{ user_version: number }>('PRAGMA user_version')!.user_version === 3) {
      this.raw.exec(`UPDATE agents SET kind = 'decision' WHERE EXISTS (SELECT 1 FROM models m WHERE m.connection_id = agents.connection_id AND m.model = agents.model AND m.decision = 1 AND m.model LIKE 'gpt-6-luna%')`);
      this.raw.exec("UPDATE models SET writes = 1 WHERE decision = 1 AND model LIKE 'gpt-6-luna%'");
      this.raw.exec('PRAGMA user_version = 4');
    }
  }

  run(sql: string, ...params: SQLInputValue[]): { changes: number; lastInsertRowid: number } {
    const result = this.raw.prepare(sql).run(...params);
    return { changes: Number(result.changes), lastInsertRowid: Number(result.lastInsertRowid) };
  }

  get<T = Row>(sql: string, ...params: SQLInputValue[]): T | undefined {
    return this.raw.prepare(sql).get(...params) as T | undefined;
  }

  all<T = Row>(sql: string, ...params: SQLInputValue[]): T[] {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.raw.exec('COMMIT');
      return value;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.get<{ value: string }>('SELECT value FROM settings WHERE key = ?', key);
    if (!row) return fallback;
    try { return JSON.parse(row.value) as T; } catch { return fallback; }
  }

  setSetting(key: string, value: unknown): void {
    this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
  }

  close(): void {
    this.raw.close();
  }
}

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function parseJson<T>(text: unknown, fallback: T): T {
  if (typeof text !== 'string') return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}
