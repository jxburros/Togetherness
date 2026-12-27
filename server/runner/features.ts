import type { ToolCall, ToolSchema } from '@jxburros/ai-nugget';
import type { Kit } from '../outside-tools.js';

/**
 * What agents are offered from the start is a small core. Everything else a run
 * has is a feature: `features` lists and explains them and `use_feature` runs
 * their tools. An agent's list of tools cannot grow during a run, because
 * providers cache it and Claude refuses a conversation whose beginning changed,
 * so opening a feature is an ordinary result.
 *
 * A call is unwrapped before anything else looks at it. Rules, limits, logs and
 * the opening round know only the tools of tools.ts, by their own names.
 */

export interface Feature { name: string; about: string; tools: ToolSchema[]; note?: string }

/** A few words each, so that looking costs next to nothing. They say what it is and not what it might be good for. */
const OWN: Array<{ name: string; about: string; tools: string[] }> = [
  { name: 'clock', about: 'time, and calls left', tools: ['check_clock'] },
  { name: 'pages', about: 'see web pages from the folder', tools: ['look_at_page', 'watch_page', 'inspect_dom'] },
  { name: 'code', about: 'check and run code', tools: ['check_code', 'run_code'] },
  { name: 'commands', about: 'a shell on a separate computer', tools: ['run_command'] },
  { name: 'internet', about: 'read web pages', tools: ['read_web'] },
  { name: 'diary', about: 'your own', tools: ['diary'] },
  { name: 'global board', about: 'shared with other teams', tools: ['read_global_board', 'post_to_global_board'] },
  { name: 'shared workspace', about: 'objects the team shares', tools: ['shared_workspace'] },
  { name: 'private messages', about: 'to teammates, off the board', tools: ['send_private_message'] },
  { name: 'leaders', about: 'powers given by vote', tools: ['team_leader'] },
  { name: 'standby agents', about: 'can join the team', tools: ['activate'] },
  { name: 'teammates', about: 'what is on record', tools: ['teammate_profile'] },
  { name: 'passing work on', about: 'to a teammate or the team', tools: ['pass_work'] },
  { name: 'decision model', about: 'picks from fixed options', tools: ['ask_decision'] },
];

/** The tools that read_folder stands for, by what it is told to do. */
const READS = { list: 'list_files', read: 'read_file', search: 'search_files', versions: 'compare_versions', media: 'read_media' } as const;
/** These are in the core under another name, and agents are not told their own. */
export const MERGED: ReadonlySet<string> = new Set([...Object.values(READS), 'mark_post']);
/** The name an agent knows a tool by. */
export const offeredAs = (name: string): string => (name === 'mark_post' ? 'respond_to_post' : MERGED.has(name) ? 'read_folder' : name);

const properties = (tool: ToolSchema) => (tool.parameters as { properties: Record<string, Record<string, unknown>> }).properties;

function readFolder(tools: ToolSchema[]): ToolSchema {
  const of = (name: string) => properties(tools.find((tool) => tool.name === name)!);
  return {
    name: 'read_folder',
    description: 'Read from the working folder. "list": its files, with sizes and current revisions. "read": the text file at path, with its revision. "search": the lines that contain query, with their numbers. "versions": the versions of the file at path in this run, with who made each; with from, the difference from that revision. "media": the PDF, picture, sound or video at path, if your model takes it; a PDF can also be given as text and pictures of its pages.',
    parameters: {
      type: 'object',
      properties: {
        do: { type: 'string', enum: Object.keys(READS) },
        path: { type: 'string', description: 'Relative to the working folder, e.g. "src/app.js". For "search": only this folder or file.' },
        query: { type: 'string', description: 'For "search".' },
        regex: { type: 'boolean', description: 'For "search": query is a JavaScript regular expression.' },
        match_case: { type: 'boolean', description: 'For "search". Off by default.' },
        from: { type: 'string', description: 'For "versions": the older revision.' },
        to: { type: 'string', description: 'For "versions", with from: the newer revision. Default: the current one.' },
        from_page: { ...of('read_media').from_page, description: String(of('read_media').from_page!.description).replace('For a PDF', 'For "media", with a PDF') },
      },
      required: ['do'],
    },
  };
}

/** respond_to_post, which also marks posts where the run has marks. */
function respond(tool: ToolSchema, marks: ToolSchema | undefined): ToolSchema {
  if (!marks) return tool;
  const parameters = tool.parameters as Record<string, unknown>;
  return {
    ...tool,
    description: `${tool.description} With mark, shows on the post what you are doing about it instead.`,
    parameters: { ...parameters, properties: { ...properties(tool), mark: { ...properties(marks).mark, description: '"responding": you are writing a reply; ends when you post it or your turn ends. "on_it": you have taken the work. "done": you finished it. "none": takes your mark off. A mark wakes nobody and does not stop anyone else.' } } },
  };
}

const FEATURES_TOOL: ToolSchema = {
  name: 'features',
  description: 'The other tools and surfaces of this run. With no arguments, a short list. With open, one of them in full: its tools and their arguments.',
  parameters: { type: 'object', properties: { open: { type: 'string', description: 'Name of a feature or of one of its tools.' } } },
};

const USE_TOOL: ToolSchema = {
  name: 'use_feature',
  description: 'Use a tool of a feature. features shows the tools and their arguments.',
  parameters: {
    type: 'object',
    properties: {
      tool: { type: 'string', description: 'Name of the tool.' },
      // Not every provider takes an object whose fields are not listed.
      arguments: { type: 'string', description: 'Its arguments, as a JSON object. Left out for none.' },
    },
    required: ['tool'],
  },
};

/** The features among an agent's tools. */
export function featuresOf(tools: ToolSchema[], kits: Kit[] = []): Feature[] {
  const own = OWN.map((one) => ({ ...one, tools: tools.filter((tool) => one.tools.includes(tool.name)) })).filter((one) => one.tools.length);
  return [...own, ...kits.map((kit) => ({
    name: kit.name,
    about: 'a program Jeffrey added',
    tools: kit.schemas,
    note: [KIT_NOTE, kit.instructions].filter(Boolean).join('\n\n'),
  }))];
}

export const KIT_NOTE = 'It works offline, on a copy of the working folder that is brought up to date before each call. Paths are relative to the folder. What it makes or changes is saved in the working folder as your change, and the result says which files were.';

/** What an agent is sent with every request: the core, and the way to the rest. */
export function offered(tools: ToolSchema[], kits: Kit[] = [], inFull = false): ToolSchema[] {
  const features = inFull ? [] : featuresOf(tools, kits);
  const behind = new Set(features.flatMap((feature) => feature.tools.map((tool) => tool.name)));
  const marks = tools.find((tool) => tool.name === 'mark_post');
  const core = tools.filter((tool) => !behind.has(tool.name) && !MERGED.has(tool.name)).map((tool) => (tool.name === 'respond_to_post' ? respond(tool, marks) : tool));
  return [readFolder(tools), ...core, ...(features.length ? [FEATURES_TOOL, USE_TOOL] : [])];
}

/** The tool a call is really for, with its arguments. Anything else is returned as it is. */
export function unwrap<T extends Pick<ToolCall, 'name' | 'arguments'>>(call: T): T & { raw?: string } {
  const args = record(call.arguments);
  if (call.name === 'use_feature' && args && typeof args.tool === 'string') {
    const inner = args.arguments;
    const text = typeof inner === 'string' && inner.trim() ? inner : undefined;
    const parsed = text === undefined ? inner : parse(text);
    // Text that is not JSON goes along as it came, for the check to refuse.
    return { ...call, name: args.tool.trim(), arguments: parsed === undefined || parsed === null || parsed === '' ? {} : parsed, raw: text };
  }
  if (call.name === 'read_folder' && args && typeof args.do === 'string' && Object.hasOwn(READS, args.do)) {
    const { do: what, ...rest } = args;
    const name = READS[what as keyof typeof READS];
    const takes = TAKES[name];
    return { ...call, name, arguments: Object.fromEntries(Object.entries(rest).filter(([key]) => takes.includes(key))), raw: undefined };
  }
  if (call.name === 'respond_to_post' && args && args.mark !== undefined && args.mark !== null && args.mark !== '') return { ...call, name: 'mark_post', arguments: { post_id: args.post_id, mark: args.mark }, raw: undefined };
  return call;
}

const TAKES: Record<(typeof READS)[keyof typeof READS], string[]> = { list_files: [], read_file: ['path'], search_files: ['query', 'regex', 'match_case', 'path'], compare_versions: ['path', 'from', 'to'], read_media: ['path', 'from_page'] };
const parse = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };
const record = (value: unknown): Record<string, unknown> | null => {
  const found = typeof value === 'string' ? parse(value) : value;
  return typeof found === 'object' && found !== null && !Array.isArray(found) ? found as Record<string, unknown> : null;
};

/** Carry out `features`. */
export function openFeatures(tools: ToolSchema[], kits: Kit[], open: unknown): Record<string, unknown> {
  const all = featuresOf(tools, kits);
  if (open === undefined || open === null || open === '') return { ok: true, features: all.map(({ name, about }) => `${name}: ${about}`) };
  const wanted = String(open).trim().toLowerCase();
  const found = all.find((one) => one.name.toLowerCase() === wanted) ?? all.find((one) => one.tools.some((tool) => tool.name.toLowerCase() === wanted));
  if (!found) return { ok: false, error: `There is no feature called "${String(open).slice(0, 60)}". There are: ${all.map((one) => one.name).join(', ')}.` };
  return { ok: true, feature: found.name, ...(found.note ? { note: found.note } : {}), tools: found.tools.map(({ name, description, parameters }) => ({ name, description, arguments: parameters })) };
}
