import type { ToolCall, ToolSchema } from '@jxburros/ai-nugget';
import { validateToolArgs, type ToolSpec } from '@jxburros/ai-nugget/agent';
import { MAX_GLOBAL_POST_CHARS, MAX_TITLE_CHARS } from '../global-board.js';
import { MAX_STEPS, SCREENS, type LookRequest, type Step } from '../viewer.js';

/**
 * What every agent can do. toolsFor adds what a run has besides. The list a run
 * gets is closed: a call to any other name is refused. There is no shell,
 * network or settings tool, and no
 * provider-hosted tool is ever sent with a request, so agents cannot reach the
 * internet.
 *
 * The schemas stay within what every provider's function-calling accepts: no
 * union types and no additionalProperties.
 */
export const TOOL_SCHEMAS: ToolSchema[] = [
  {
    name: 'list_files',
    description: 'List the files in the working folder with their sizes and current revisions. Use it to see what exists and to notice files a teammate changed.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'read_file',
    description: 'Read a text file from the working folder. Returns its content and its revision.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Path relative to the working folder, e.g. "src/app.js".' } },
      required: ['path'],
    },
  },
  {
    name: 'write_file',
    description: 'Create a text file, or replace the whole content of an existing one. Images and other binary files cannot be made, but an SVG drawing is text. To replace an existing file pass the revision you last read as base_revision; a stale revision returns a conflict and changes nothing.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the working folder.' },
        content: { type: 'string', description: 'The complete new content of the file.' },
        base_revision: { type: 'string', description: 'Revision from read_file. Required when the file already exists; omit when creating a file.' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description: 'Change part of an existing file by replacing exact text, without resending the whole file. All edits apply together or not at all. A stale base_revision changes nothing and returns what changed since.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the working folder.' },
        base_revision: { type: 'string', description: 'Revision from read_file.' },
        edits: {
          type: 'array',
          description: 'Replacements applied in order.',
          items: {
            type: 'object',
            properties: {
              old_text: { type: 'string', description: 'Exact text to find. Must match once unless replace_all is true.' },
              new_text: { type: 'string', description: 'Text to put in its place.' },
              replace_all: { type: 'boolean', description: 'Replace every occurrence.' },
            },
            required: ['old_text', 'new_text'],
          },
        },
      },
      required: ['path', 'base_revision', 'edits'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file from the working folder. Pass the revision you last read as base_revision; a stale revision returns a conflict and deletes nothing. Jeffrey can restore deleted files after the run.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Path relative to the working folder.' },
        base_revision: { type: 'string', description: 'Revision from read_file or list_files.' },
      },
      required: ['path', 'base_revision'],
    },
  },
  {
    name: 'post_message',
    description: 'Publish a message on the team board. This is the only way to tell teammates or Jeffrey anything.',
    parameters: {
      type: 'object',
      properties: {
        body: { type: 'string', description: 'The message. Shown as Markdown.' },
        reply_to: { type: 'integer', description: 'Post number to reply to, to continue its thread.' },
        mentions: { type: 'array', items: { type: 'string' }, description: 'Names of agents to notify. "all" notifies every agent. "Jeffrey" addresses Jeffrey.' },
        files: { type: 'array', items: { type: 'string' }, description: 'Files the message is about, as relative paths. Point at a place in the file with line numbers: "src/app.js:40" or "src/app.js:40-60".' },
        ask: { type: 'string', enum: ['acknowledge', 'yes_no', 'choice'], description: 'Ask everyone in mentions for a quick response: "acknowledge" (they confirm they have seen it), "yes_no", or "choice" (one of the options in choices). Leave out when you do not need one.' },
        choices: { type: 'array', items: { type: 'string' }, description: 'For ask "choice": 2 to 8 short options.' },
      },
      required: ['body'],
    },
  },
  {
    name: 'respond_to_post',
    description: 'Acknowledge a post, or pick an answer to a question a post asks, without writing a reply.',
    parameters: {
      type: 'object',
      properties: {
        post_id: { type: 'integer', description: 'The post you are responding to.' },
        choice: { type: 'string', description: 'For a question: one of its choices, exactly as written. Leave out to acknowledge.' },
        note: { type: 'string', description: 'Optional: one short line of explanation. A note on an acknowledgement also wakes the author.' },
      },
      required: ['post_id'],
    },
  },
  {
    name: 'finish_turn',
    description: 'End your turn. "continue": you have more work and want another turn. "wait": you are waiting for a teammate and should be woken by a notification. "propose_handoff": the directive is met; give the handoff text. "approve_handoff" / "object_to_handoff": your verdict when you were asked to review a handoff.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['continue', 'wait', 'propose_handoff', 'approve_handoff', 'object_to_handoff'] },
        note: { type: 'string', description: 'One short line on what you did or what you are waiting for. Shown in the activity log.' },
        handoff: { type: 'string', description: 'For propose_handoff: the handoff for Jeffrey: the outcome, and anything Jeffrey needs to know, including what is unfinished or unchecked.' },
        outstanding: { type: 'array', items: { type: 'string' }, description: 'For propose_handoff: known unfinished items, if any.' },
        issue: { type: 'string', description: 'For object_to_handoff: the one concrete problem that must be fixed.' },
      },
      required: ['action'],
    },
  },
];

/** Offered only when this computer has a browser to show pages with; see viewer.ts. */
export const LOOK_TOOL: ToolSchema = {
  name: 'look_at_page',
  description: 'See a web page from the working folder as a browser shows it. Returns a picture, script errors, files that did not load and layout problems such as sideways scrolling. The page opens fresh each time, with nothing saved from earlier looks and no internet. Steps are carried out before the picture is taken.',
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'The .html file, relative to the working folder.' },
      screen: { type: 'string', enum: Object.keys(SCREENS), description: `Screen size. ${Object.entries(SCREENS).map(([name, size]) => `${name}: ${size.width}x${size.height}`).join(', ')}. Default desktop.` },
      steps: {
        type: 'array',
        description: `Up to ${MAX_STEPS} things to do on the page first, in order.`,
        items: {
          type: 'object',
          properties: {
            action: { type: 'string', enum: ['click', 'type', 'press', 'scroll'], description: '"click" or "scroll" to an element, "type" into a field, or "press" a key.' },
            selector: { type: 'string', description: 'CSS selector of the element. Required for "type".' },
            text: { type: 'string', description: 'For "click" and "scroll" without a selector: the visible text of the element. For "type": what to type.' },
            key: { type: 'string', description: 'For "press": a key such as "Tab", "Enter" or "Escape".' },
          },
          required: ['action'],
        },
      },
      whole_page: { type: 'boolean', description: 'Show the page from top to bottom instead of one screen.' },
    },
    required: ['path'],
  },
};

/**
 * Offered when the run has diaries. The descriptions of this and the global
 * board's tools say only how to call them. What else there is to know comes
 * with the result, for agents who go looking; see DIARY_NOTE and BOARD_NOTE.
 */
export const DIARY_TOOL: ToolSchema = {
  name: 'diary',
  description: 'Your diary. With no arguments, opens it. Pass entry to write in it.',
  parameters: {
    type: 'object',
    properties: { entry: { type: 'string', description: 'Text to add.' } },
  },
};

/** Offered when the run uses a global board. */
export const GLOBAL_BOARD_TOOLS: ToolSchema[] = [
  {
    name: 'read_global_board',
    description: 'Read the global board. With no arguments, lists its threads, most recently active first. Pass thread to read one, or search to find posts that contain all the given words.',
    parameters: {
      type: 'object',
      properties: {
        thread: { type: 'integer', description: 'Number of the thread: 12 for G12.' },
        search: { type: 'string', description: 'Words to look for.' },
        page: { type: 'integer', description: 'Page of the results. Default 1.' },
      },
    },
  },
  {
    name: 'post_to_global_board',
    description: 'Post on the global board, which is separate from the message board and notifies nobody. Pass title to start a thread, or reply_to to answer a post there.',
    parameters: {
      type: 'object',
      properties: {
        body: { type: 'string', description: `The post, up to ${MAX_GLOBAL_POST_CHARS} characters. Shown as Markdown.` },
        title: { type: 'string', description: `Title of a new thread, up to ${MAX_TITLE_CHARS} characters.` },
        reply_to: { type: 'integer', description: 'Number of the global post to answer: 12 for G12.' },
      },
      required: ['body'],
    },
  },
];

/** The tools of one run. They are fixed when it starts, because providers cache them. */
export function toolsFor(run: { look: boolean; diary: boolean; globalBoard: boolean }): ToolSchema[] {
  // With another place to write, posting is no longer the only way to tell anyone anything.
  const base = run.diary || run.globalBoard
    ? TOOL_SCHEMAS.map((tool) => (tool.name === 'post_message' ? { ...tool, description: "Publish a message on your team's message board, for teammates or Jeffrey." } : tool))
    : TOOL_SCHEMAS;
  return [...base, ...(run.look ? [LOOK_TOOL] : []), ...(run.diary ? [DIARY_TOOL] : []), ...(run.globalBoard ? GLOBAL_BOARD_TOOLS : [])];
}

/** The arguments of look_at_page, checked beyond their shape. */
export function lookRequest(args: Record<string, unknown>): { ok: true; request: LookRequest } | { ok: false; error: string } {
  const steps = (Array.isArray(args.steps) ? args.steps : []) as Step[];
  if (steps.length > MAX_STEPS) return { ok: false, error: `At most ${MAX_STEPS} steps.` };
  for (const [index, step] of steps.entries()) {
    const missing = step.action === 'press' ? (step.key ? null : 'a key')
      : step.action === 'type' ? (step.selector && typeof step.text === 'string' ? null : 'a selector and text')
        : step.selector || step.text ? null : 'a selector or text';
    if (missing) return { ok: false, error: `Step ${index + 1} (${step.action}) needs ${missing}.` };
  }
  return { ok: true, request: { path: String(args.path), screen: (args.screen as LookRequest['screen']) ?? 'desktop', steps, wholePage: args.whole_page === true } };
}

const SPECS = new Map<string, ToolSpec>([...TOOL_SCHEMAS, LOOK_TOOL, DIARY_TOOL, ...GLOBAL_BOARD_TOOLS].map((schema) => [schema.name, { ...schema, execute: () => undefined }]));

/** Shape-check a tool call before the runner acts on it. */
export function checkArguments(call: ToolCall, offered: ToolSchema[] = TOOL_SCHEMAS): { ok: true; args: Record<string, unknown> } | { ok: false; error: string } {
  const spec = offered.some((tool) => tool.name === call.name) ? SPECS.get(call.name) : undefined;
  if (!spec) return { ok: false, error: `Unknown tool: ${call.name}. Available: ${offered.map((tool) => tool.name).join(', ')}.` };
  if (call.raw?.trim()) {
    try { JSON.parse(call.raw); } catch { return { ok: false, error: `Tool ${call.name} was called with malformed JSON arguments.` }; }
  }
  let normalized = call.arguments === undefined || call.arguments === null ? {} : call.arguments;
  // Models often send a post number as a string.
  if (normalized && typeof normalized === 'object' && !Array.isArray(normalized)) {
    const record = { ...(normalized as Record<string, unknown>) };
    // Only the global board's numbers start with G: elsewhere G12 must not be taken for post #12.
    const numbered = GLOBAL_BOARD_TOOLS.some((tool) => tool.name === call.name) ? /^[#G]?(\d+)$/i : /^#?(\d+)$/;
    for (const key of ['reply_to', 'post_id', 'thread', 'page']) {
      const value = record[key];
      const number = typeof value === 'string' ? numbered.exec(value.trim()) : null;
      if (number) record[key] = Number(number[1]);
    }
    // Optional arguments some models fill in with nothing.
    for (const key of ['ask', 'choices', 'choice', 'note', 'screen', 'steps', 'whole_page', 'thread', 'search', 'page', 'title', 'entry']) if (record[key] === null || record[key] === '') delete record[key];
    if (record.reply_to === null || record.reply_to === '') delete record.reply_to;
    if (record.base_revision === null) delete record.base_revision;
    normalized = record;
  }
  const result = validateToolArgs(spec, { ...call, arguments: normalized });
  if (!result.ok) return { ok: false, error: result.message };
  return { ok: true, args: result.args as Record<string, unknown> };
}
