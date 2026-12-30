import { newId, parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { InputError } from './providers.js';
import { actionText, fieldText, fileWatchText, timerText, viewText, watchText, type Action, type Field, type FileWatch, type SpaceObject, type Timer, type View, type Watch } from './space.js';

/**
 * The tools that teams made in their shared workspaces, kept by themselves so
 * that they outlive the run. What is kept is how a tool is built: its fields,
 * actions, watches, timers and views. What the team put in it is not, though a
 * condition or value can hold words from the project.
 *
 * Only the user sees them so far. `team` says which names in a design belong
 * to agents of that run, for when a later team can take one over.
 */

export interface Design {
  about: string;
  sealed: boolean;
  anonymous?: boolean;
  fields: Field[];
  actions: Array<Pick<Action, 'name' | 'by' | 'steps'>>;
  watches: Array<Pick<Watch, 'name' | 'by' | 'if' | 'when' | 'wake'>>;
  /** Those that go by a link field of the object. One on a path belongs to that folder and is not kept. */
  fileWatches: Array<Pick<FileWatch, 'name' | 'by' | 'field' | 'on' | 'if' | 'values' | 'wake'>>;
  timers: Array<Pick<Timer, 'name' | 'by' | 'if' | 'afterTurns' | 'values' | 'wake'>>;
  views: Array<Pick<View, 'name' | 'by' | 'if' | 'sortBy' | 'descending' | 'countBy'>>;
}

interface Tools { objects: SpaceObject[]; files: FileWatch[] }

interface ToolRow { id: string; from_run: string; name: string; made_by: string; made_at: number; saved_at: number; design: string; team: string; entries: number; uses: number; dropped: number }

function designOf(object: SpaceObject, files: FileWatch[]): Design {
  return {
    about: object.about,
    sealed: object.seal !== 'none',
    ...(object.anonymous ? { anonymous: true } : {}),
    fields: object.fields,
    actions: object.actions.map(({ name, by, steps }) => ({ name, by, steps })),
    // One on a single entry means nothing without that entry.
    watches: object.watches.filter((watch) => watch.entry === undefined).map(({ name, by, if: tests, when, wake }) => ({ name, by, if: tests, when, wake })),
    fileWatches: files.filter((watch) => watch.object === object.name).map(({ name, by, field, on, if: tests, values, wake }) => ({ name, by, ...(field ? { field } : {}), on, if: tests, values, wake })),
    timers: object.timers.map(({ name, by, if: tests, afterTurns, values, wake }) => ({ name, by, if: tests, afterTurns, values, wake })),
    views: object.views.map(({ name, by, if: tests, sortBy, descending, countBy }) => ({ name, by, if: tests, ...(sortBy ? { sortBy } : {}), descending, ...(countBy ? { countBy } : {}) })),
  };
}

/** How often its actions, watches, timers and views were used or went off. */
const usesOf = (object: SpaceObject, files: FileWatch[]) => [...object.actions, ...object.watches, ...object.timers, ...object.views, ...files.filter((watch) => watch.object === object.name)].reduce((sum, item) => sum + item.used, 0);

/** Save every tool that is new or different since `before`. A tool the team takes away again is kept and marked. */
export function keepDesigns(db: Db, hub: EventHub | null, runId: string, team: string[], before: Tools, now: Tools): void {
  let changed = false;
  for (const object of now.objects) {
    const old = before.objects.find((candidate) => candidate.name === object.name && candidate.at === object.at);
    const design = JSON.stringify(designOf(object, now.files));
    const uses = usesOf(object, now.files);
    if (old && JSON.stringify(designOf(old, before.files)) === design && old.entries.length === object.entries.length && usesOf(old, before.files) === uses) continue;
    // The most entries it ever held says more about its use than what was left at the end.
    db.run(
      `INSERT INTO space_tools (id, from_run, name, made_by, made_at, saved_at, design, team, entries, uses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(from_run, name, made_at) DO UPDATE SET saved_at = excluded.saved_at, design = excluded.design, entries = MAX(entries, excluded.entries), uses = excluded.uses`,
      newId('tool'), runId, object.name, object.by, object.at, Date.now(), design, JSON.stringify(team), object.entries.length, uses,
    );
    changed = true;
  }
  for (const object of before.objects) {
    if (now.objects.some((candidate) => candidate.name === object.name && candidate.at === object.at)) continue;
    db.run('UPDATE space_tools SET dropped = 1 WHERE from_run = ? AND name = ? AND made_at = ?', runId, object.name, object.at);
    changed = true;
  }
  if (changed) hub?.emit('space-tools');
}

/** Once: the tools of runs from before the app saved them. */
export function keepEarlierDesigns(db: Db): void {
  if (db.getSetting('spaceToolsKept', false)) return;
  db.tx(() => {
    for (const { run_id: run, state } of db.all<{ run_id: string; state: string }>('SELECT run_id, state FROM spaces')) {
      const team = db.all<{ name: string }>('SELECT name FROM run_agents WHERE run_id = ? AND (standby = 0 OR activated_at IS NOT NULL) ORDER BY position', run).map((row) => row.name);
      keepDesigns(db, null, run, team, { objects: [], files: [] }, { files: [], ...parseJson<{ objects: SpaceObject[] }>(state, { objects: [] }) });
    }
    db.setSetting('spaceToolsKept', true);
  });
}

/** Its parts in words. */
function rulesOf(design: Design, name: string) {
  const part = <T extends { name: string; by: string }>(block: string, list: T[], words: (item: T) => string) => list.map((item) => ({ block, name: item.name, by: item.by, text: words(item) }));
  return [
    ...part('action', design.actions, (action) => actionText(action, name)), ...part('watch', design.watches, watchText), ...part('watch', design.fileWatches, fileWatchText),
    ...part('timer', design.timers, timerText), ...part('view', design.views, viewText),
  ];
}

/** Every saved tool, newest first, with the run it is from while that still exists. */
export function savedTools(db: Db) {
  return db.all<ToolRow & { number: number | null; title: string | null; deleted_at: number | null }>('SELECT t.*, r.number, r.title, r.deleted_at FROM space_tools t LEFT JOIN runs r ON r.id = t.from_run ORDER BY t.made_at DESC, t.rowid DESC')
    .map((row) => {
      const design = JSON.parse(row.design) as Design;
      return {
        id: row.id, name: row.name, madeBy: row.made_by, madeAt: row.made_at, team: parseJson<string[]>(row.team, []), entries: row.entries, uses: row.uses, dropped: row.dropped === 1,
        run: { id: row.deleted_at === null ? row.from_run : null, number: row.number, title: row.title },
        about: design.about, sealed: design.sealed, anonymous: design.anonymous === true, fields: design.fields.map(fieldText), rules: rulesOf(design, row.name),
      };
    });
}

export function forgetTool(db: Db, hub: EventHub, id: string): void {
  if (!db.run('DELETE FROM space_tools WHERE id = ?', id).changes) throw new InputError('That tool is no longer saved.');
  hub.emit('space-tools');
}
