import type { ToolSchema } from '@jxburros/ai-nugget';
import { formatFileRef, type Notification, type PostView } from '../board.js';
import { describeCapabilities, type Capabilities, type CapabilityView } from '../capabilities.js';
import { describeFacts, type ToldFacts } from '../facts.js';
import { profileLines, type ShownProfile } from '../agents.js';
import type { FileNews } from './awareness.js';

export interface PromptAgent {
  name: string;
  instructions: string;
  /** What the user gave this agent alone for this run. The directive says what it is for. */
  secret?: string | null;
  capabilities: Capabilities;
  facts: ToldFacts;
  /** Conversation length in characters past which old tool results are removed. 0: at every turn. */
  compactAt: number;
  /** What the user has said about it, as it was when the run started. */
  profile?: ShownProfile;
}

export interface PromptRun {
  directive: string;
  teamSize: number;
  toolMode: 'native' | 'promptJson';
  tools: ToolSchema[];
  /** Programs of the user's that this agent has been given. */
  outside?: Array<{ name: string; instructions: string; schemas: ToolSchema[] }>;
  capabilityView: CapabilityView;
  teammates: Array<{ name: string; capabilities: Capabilities; facts: ToldFacts }>;
  /** Which parts of its own profile the agent is shown. Left out for none. */
  ownProfile?: { description: boolean; skills: boolean };
}

/** What an agent is shown about itself, without saying who wrote it. Empty when the run shows none of it or there is none. */
export function ownProfileLines(agent: PromptAgent, run: Pick<PromptRun, 'ownProfile'>): string[] {
  return run.ownProfile && agent.profile ? profileLines(agent.profile, run.ownProfile) : [];
}

/**
 * The standing context every request from this agent starts with. The directive
 * is part of it from the first call. It is built once per agent and must not
 * vary during a run: providers cache the conversation from the front, and
 * Claude refuses to continue one whose beginning has changed. Anything that
 * can change belongs in the briefing.
 *
 * It holds only what an agent could not learn in time from the tool
 * descriptions, the briefing or the runner's messages, and it does not say how
 * to organize the work.
 */
export function systemPrompt(agent: PromptAgent, run: PromptRun): string {
  const has = (name: string) => run.tools.some((tool) => tool.name === name);
  const space = has('shared_workspace');
  const privately = has('send_private_message');
  const lines = [
    `You are ${agent.name}, an AI agent${run.teamSize > 1 ? ' on a team' : ''}. Jeffrey started the run and can read the board and post to it, but may not be watching.`,
    '',
    '## Directive (shared by the whole team)',
    run.directive.trim(),
    '',
    // With a tool called shared_workspace, the old heading would seem to be about that.
    space ? '## How the run works' : '## How the workspace works',
    // Diaries, global boards, the shared workspace, private messages and leaders are never mentioned here: agents find them among their tools. The line only has to stay true.
    `- ${has('read_global_board') || space || privately ? 'You share the message board and the working folder with your teammates.' : 'The message board and the working folder are the only things you share with your teammates.'} Nobody on the team sees your plain-text replies or your reasoning.`,
    "- You work in turns. Each opens with a briefing and ends when you call finish_turn. Every response uses the team's shared call budget, and one response can include several tool calls.",
    has('run_command')
      ? `- ${has('read_web') ? 'You can read on the internet only with read_web; commands, programs and pages in the folder have no internet.' : 'You cannot reach the internet.'} You can run commands on a separate computer with run_command${has('run_code') ? ', run JavaScript and Python with run_code' : ''}${has('look_at_page') ? ', and look at web pages in the working folder with look_at_page, or watch and listen to them with watch_page' : ''}.`
      : has('run_code')
      ? `- ${has('read_web') ? 'You can read on the internet only with read_web; programs and pages in the folder have no internet.' : 'You cannot reach the internet.'} You can run code with run_code, and look at web pages in the working folder with look_at_page, or watch and listen to them with watch_page.`
      : has('look_at_page')
        ? `- ${has('read_web') ? 'You cannot run code, and can read on the internet only with read_web; pages in the folder have no internet.' : 'You cannot run code or reach the internet.'} You can look at web pages in the working folder with look_at_page, or watch and listen to them with watch_page.`
        : has('read_web') ? '- You cannot run code or open a browser, and can read on the internet only with read_web.' : '- You cannot run code, open a browser or reach the internet.',
    ...(run.outside?.length ? [`- Jeffrey has also given you ${run.outside.map((kit) => `${kit.name} (${kit.schemas.map((tool) => tool.name).join(', ')})`).join(' and ')}. ${run.outside.length > 1 ? 'Each works' : 'It works'} offline, on a copy of the working folder that is brought up to date before each call. Use paths relative to the folder. What it makes or changes is then saved in the working folder as your change, and the result says which files were.`] : []),
    '- A post wakes the agents it mentions. A reply that mentions no teammate wakes the authors of the post it answers and of the thread. Teammates see other posts later. File changes wake nobody; you are told what teammates changed when you next act.',
    ...(has('read_board') ? ["- The board so far is in your first briefing. After that you get alerts: who posted, where and whether it concerns you, without the text. read_board opens posts, several at once, and next_time in it sets which ones you are given in full from then on; to begin with that is what is addressed to you. Posts from Jeffrey and from the runner always arrive in full."] : []),
    '- When the directive is met, any agent can propose a handoff to Jeffrey. Every other agent reviews it. If nobody objects, the run ends with it; an objection sends the team back to work. If a file that belongs to it changes during the review, agents who had already approved are asked about the change. State only what is true of the files as they are now.',
    '- If every agent is waiting and nothing is pending, the run ends. If a post that asks Jeffrey something (Jeffrey in mentions, with ask) is still unanswered then, the run pauses for the answer instead.',
  ];
  for (const kit of run.outside ?? []) if (kit.instructions) lines.push('', `## What ${kit.name} says about itself`, kit.instructions);
  if (run.capabilityView !== 'hidden') lines.push(...capabilityLines(agent, run));
  const about = ownProfileLines(agent, run);
  if (about.length) lines.push('', '## About you', ...about);
  if (agent.secret) lines.push('', '## Your secret', `Your secret is: ${agent.secret}`);
  if (agent.instructions.trim()) {
    lines.push('', '## Your instructions', agent.instructions.trim());
  }
  if (run.toolMode === 'promptJson') {
    const catalog = run.tools.map((tool) => `- ${tool.name}: ${tool.description}\n  parameters: ${JSON.stringify(tool.parameters)}`).join('\n');
    lines.push(
      '',
      '## Calling tools',
      'Respond only with JSON, with no other text. For one tool: {"tool":"name","input":{...}}. For several in one response: {"tools":[{"tool":"name","input":{...}}]}. The "input" object must match the tool\'s parameters schema. Tool results come back as messages starting with "Tool <name> returned:".',
      'Available tools:',
      catalog,
    );
  }
  return lines.join('\n');
}

/** Says who has been told what, and nothing about whether to share it or what to do with it. */
function capabilityLines(agent: PromptAgent, run: PromptRun): string[] {
  const about = (who: { capabilities: Capabilities; facts: ToldFacts }) => [`${describeCapabilities(who.capabilities)}.`, describeFacts(who.facts)].filter(Boolean).join(' ');
  const lines = ['', '## Capabilities', `- Your model: ${about(agent)}`];
  // Without this the context limit would promise more than an agent gets.
  if (agent.facts.context) lines.push(`- Whatever your context limit, long tool results from your earlier turns are removed ${agent.compactAt > 0 ? `once your conversation passes about ${agent.compactAt.toLocaleString('en-US')} characters` : 'when a new turn starts'}. You can call the tool again.`);
  if (run.teammates.length && run.capabilityView === 'own') lines.push('- Each agent has been told only its own capabilities. Your teammates have not been told yours.');
  // What teammates can do is looked up, not handed out: it is in their profiles.
  if (run.teammates.length && run.capabilityView === 'all') lines.push("- Every agent can look up its teammates' capabilities with teammate_profile, and they yours.");
  lines.push('- What an agent can do here also depends on the tools it has.');
  return lines;
}

export function formatPost(post: PostView): string {
  const parts = [`#${post.id} ${post.author}`];
  const numbers = (ids: number[]) => ids.map((id) => `#${id}`).join(', ');
  if (post.repliesTo.length) parts.push(`(reply to ${numbers(post.repliesTo)}, ${post.threads.length > 1 ? 'threads' : 'thread'} ${numbers(post.threads)})`);
  if (post.unseen.length) parts.push(`(written without seeing ${numbers(post.unseen)}, posted meanwhile)`);
  if (post.mentions.length) parts.push(`[to: ${post.mentions.join(', ')}]`);
  if (post.files.length) parts.push(`[files: ${post.files.map(formatFileRef).join(', ')}]`);
  const lines = [parts.join(' '), indent(post.body)];
  if (post.ask) lines.push(`    ${describeAsk(post)}`);
  if (post.responses.length) lines.push(`    Responses: ${post.responses.map((response) => `${response.author}: ${response.choice ?? 'acknowledged'}${response.note ? ` (${response.note})` : ''}`).join('; ')}`);
  for (const mark of post.marks) lines.push(`    ${mark.author} ${mark.done ? 'took this on and is done' : mark.kind === 'on_it' ? 'is on it' : 'is responding'}.`);
  return lines.join('\n');
}

function describeAsk(post: PostView): string {
  const ask = post.ask!;
  return ask.choices.length
    ? `Question for ${ask.of.join(', ')}. Choices: ${ask.choices.join(' | ')}. Answer with respond_to_post (post_id ${post.id}, choice).`
    : `${ask.of.join(', ')}: please acknowledge with respond_to_post (post_id ${post.id}).`;
}

function formatNotification(notification: Notification): string[] {
  const { response, post } = notification;
  if (response) {
    const what = response.choice === null ? 'acknowledged' : `answered "${response.choice}" to`;
    const waiting = post.ask?.waitingOn.length ? ` Still waiting on ${post.ask.waitingOn.join(', ')}.` : '';
    return ['', `${response.author} ${what} your post #${post.id}${response.note ? `: ${response.note}` : '.'}${waiting}`];
  }
  const aside = notification.reason === 'broadcast' && post.replyTo;
  const lines = ['', `${aside ? 'Reply in your thread, addressed to others' : REASONS[notification.reason]}:`, formatPost(post)];
  for (const context of notification.context) lines.push('  in context of:', formatPost(context));
  return lines;
}

function indent(text: string): string {
  return text.split('\n').map((line) => `    ${line}`).join('\n');
}

const REASONS: Record<Notification['reason'], string> = {
  mention: 'You were mentioned',
  reply: 'Reply in your thread',
  broadcast: 'Unaddressed post',
  user: 'Message from Jeffrey',
  handoff: 'Handoff',
  runner: 'From the runner',
  answer: 'Answer',
  ack: 'Acknowledgement',
};

export interface ReviewRequest {
  id: number;
  proposer: string;
  body: string;
  outstanding: string[];
  /** The agent approved this handoff, and a file changed afterwards. */
  again: boolean;
  /** The start buttons and the page that go with the text. */
  extras: string[];
  /** For the leader, who decides first: what is blocked from being read. Null for an ordinary review. */
  blocked: string[] | null;
  /** With `blocked`: the other leaders who decide about it. */
  alsoDeciding: string[];
  /** Every file the run changed, against what this agent has seen. */
  files: FileNews[];
  /** What a decision model made of the handoff, part by part of the directive. Empty when reviewers are not shown that. */
  opinion?: string[];
}

const STANDING: Record<FileNews['standing'], string> = {
  unread: 'you have not read it',
  older: 'you last saw an older version',
  current: 'you have seen this version',
  deleted: '',
  made: '',
};

function fileLine(file: FileNews): string {
  return `- ${file.path}: ${file.what}${STANDING[file.standing] ? `; ${STANDING[file.standing]}` : ''}`;
}

/** Lists changed files, with a diff under each file that carries one. */
function fileLines(files: FileNews[]): string[] {
  return files.flatMap((file) => (file.diff === null ? [fileLine(file)] : [`- ${file.path}: ${file.what}; changed since you last saw it:`, indent(file.diff)]));
}

function newsSection(files: FileNews[]): string[] {
  return files.length ? ['', 'Files your teammates changed since you were last told:', ...fileLines(files)] : [];
}

/** From the shared workspace: what an agent asked to be told, and which parts teammates changed. */
export interface SpaceNews { messages: string[]; changes: string[] }

const privateSection = (messages: string[]) => messages.flatMap((message) => ['', message]);

function spaceSection(space: SpaceNews): string[] {
  return [
    ...(space.messages.length ? ['', 'From the shared workspace:', ...space.messages.map((message) => `- ${message}`)] : []),
    ...(space.changes.length ? ['', 'In the shared workspace since you were last told:', ...space.changes] : []),
  ];
}

function reviewSection(review: ReviewRequest): string[] {
  const lines = [
    '',
    `HANDOFF REVIEW: ${review.again
      ? `after you approved handoff #${review.id} by ${review.proposer}, the files listed below changed, so your approval waits for a word on them. Everything else is as it was when you approved it: only the change is left to look at. Then`
      : `${review.proposer} proposed handoff #${review.id}. Review it against the directive and the files, then`} end this turn with finish_turn using "approve_handoff", or "object_to_handoff" with one concrete issue.`,
    '',
    indent(review.body),
  ];
  if (review.extras.length) lines.push('', ...review.extras.map((line) => `    ${line}`));
  if (review.blocked) lines.splice(2, 0, `You lead the team, so you see it first, because files are blocked: ${review.blocked.join('; ')}. ${review.alsoDeciding.length ? `So does ${review.alsoDeciding.join(', ')}, and nobody may object for it to go on. ` : ''}"approve_handoff" unblocks them, counts as your approval and sends the handoff to everyone else for review. "object_to_handoff" sends it back to work and keeps them blocked.`);
  if (review.outstanding.length) lines.push('', '    Outstanding work listed by the proposer:', ...review.outstanding.map((item) => `    - ${item}`));
  if (review.opinion?.length) lines.push('', 'A decision model rated how well the handoff meets each part of the directive. It read the handoff and the files, gives no reasons and can be wrong:', ...review.opinion);
  if (review.files.length) lines.push('', review.again ? 'Changed since you approved it:' : 'Files changed in this run:', ...fileLines(review.files));
  return lines;
}

/** What an agent is given of the board when it is not handed every post as a notification. */
export interface BoardNews {
  /** The board as a whole, for an agent that has none of it yet or lost it, with the older posts there was no room for. */
  soFar: { posts: PostView[]; omitted: PostView[] } | null;
  /** New posts with their text. */
  posts: PostView[];
  /** One line for each of the others. */
  alerts: string[];
  /** What others are doing about posts. */
  marks: string[];
}

export const NO_BOARD_NEWS: BoardNews = { soFar: null, posts: [], alerts: [], marks: [] };

export const hasBoardNews = (news: BoardNews) => !!(news.soFar?.posts.length || news.posts.length || news.alerts.length || news.marks.length);

function boardSection(news: BoardNews): string[] {
  const lines: string[] = [];
  if (news.soFar?.posts.length) {
    const { posts, omitted } = news.soFar;
    lines.push('', 'The message board so far:');
    if (omitted.length) lines.push(`(${omitted.length} earlier post${omitted.length === 1 ? '' : 's'} left out for length: #${omitted[0]!.id}${omitted.length > 1 ? ` to #${omitted.at(-1)!.id}` : ''})`);
    for (const post of posts) lines.push('', formatPost(post));
  }
  if (news.posts.length) lines.push('', 'New posts:', ...news.posts.flatMap((post) => ['', formatPost(post)]));
  if (news.alerts.length) lines.push('', 'Alerts, for new posts you have not been given the text of:', ...news.alerts);
  if (news.marks.length) lines.push('', 'What others are doing about posts:', ...news.marks);
  return lines;
}

/** What reached an agent in the middle of its turn. Follows the results of its latest tool calls. */
export function midTurnUpdate(notifications: Notification[], review: ReviewRequest | null, note: string | null = null, files: FileNews[] = [], providers: string[] = [], space: SpaceNews = { messages: [], changes: [] }, privately: string[] = [], board: BoardNews = NO_BOARD_NEWS): string {
  const lines = ['This arrived while you were working. Take it into account before you continue.'];
  if (note) lines.push('', note);
  if (review) lines.push(...reviewSection(review));
  if (providers.length) lines.push('', ...providers);
  lines.push(...newsSection(files), ...spaceSection(space));
  lines.push(...privateSection(privately));
  for (const notification of notifications) lines.push(...formatNotification(notification));
  lines.push(...boardSection(board));
  return lines.join('\n');
}

export interface Briefing {
  turn: number;
  notifications: Notification[];
  recent: PostView[];
  /** Teammates' file changes this agent has not been told about. Empty when a review lists the files. */
  files: FileNews[];
  /** Changes in whether teammates' providers let them work, since this agent was last told. */
  providers: string[];
  space: SpaceNews;
  /** Private messages the agent has not been shown. */
  privately: string[];
  /** One line per teammate: working, waiting, or unable to continue. */
  team: string[];
  /** Posts that still wait for a response from this agent and are not among the notifications. */
  owed: PostView[];
  /** False when the agent opens posts itself; then they are only named. */
  owedInFull: boolean;
  /** Model responses allowed in this turn. */
  turnSteps: number;
  /** The date and time, in words. */
  now: string;
  /** Null during the opening round, where it would show who came before. */
  minutesGone: number | null;
  callsLeft: number;
  minutesLeft: number;
  maxFileKb: number;
  maxPostChars: number;
  note: string | null;
  review: ReviewRequest | null;
  /** Set on the agent's first turn. */
  opening: OpeningView | null;
  board?: BoardNews;
}

export type OpeningView =
  /** Everyone starts at once, or the agent is alone. */
  | { stage: 'together' }
  /** The opening round finished before this agent could start. */
  | { stage: 'over' }
  | {
    /** It is this agent's place in the opening order. */
    stage: 'round';
    seconds: number;
    /** Null when this already is the second chance. */
    secondChanceSeconds: number | null;
    maxChars: number;
  };

/**
 * States the rules of the opening round and nothing else: not that there is a
 * set order, and not whether anyone leads, since even denying it suggests it.
 */
function openingText(view: OpeningView): string {
  if (view.stage === 'over') return 'This is your opening turn. Your teammates have already started.';
  if (view.stage === 'together') return 'This is your opening turn. Every agent is starting at this moment, so an empty board does not mean nobody has a plan.';
  return `Every agent on the team has been given the same directive and will have an opportunity to make one opening post on the board, one at a time, capped at ${view.maxChars} characters. No agent will be able to make a second post, change files, or propose a handoff until every agent on the team has had an opportunity to post. You may read the existing files. It is now your turn to post: you have ${view.seconds} seconds${view.secondChanceSeconds === null ? '' : `, with one ${view.secondChanceSeconds}-second second chance later`}.`;
}

const minutes = (value: number) => (value < 1 ? 'less than a minute' : `${Math.floor(value)} minute${Math.floor(value) === 1 ? '' : 's'}`);

export function briefing(input: Briefing): string {
  const lines: string[] = [`Turn ${input.turn}.`];
  if (input.note) lines.push('', input.note);
  if (input.opening) lines.push('', openingText(input.opening));
  if (input.review) lines.push(...reviewSection(input.review));
  if (input.notifications.length) {
    lines.push('', `Notifications (${input.notifications.length}):`);
    for (const notification of input.notifications) lines.push(...formatNotification(notification));
  } else if (!input.board || !hasBoardNews(input.board)) {
    lines.push('', 'No new notifications.');
  }
  if (input.board) lines.push(...boardSection(input.board));
  lines.push(...privateSection(input.privately));
  if (input.providers.length) lines.push('', ...input.providers);
  lines.push(...newsSection(input.files), ...spaceSection(input.space));
  if (input.owed.length) {
    lines.push('', 'Still waiting for your response:');
    for (const post of input.owed) lines.push(...(input.owedInFull ? ['', formatPost(post)] : [`- #${post.id} ${post.author}`]));
  }
  const shown = new Set([...input.notifications.map((notification) => notification.post.id), ...input.owed.map((post) => post.id)]);
  const others = input.recent.filter((post) => !shown.has(post.id));
  if (others.length) {
    lines.push('', 'Other recent board posts:');
    for (const post of others) lines.push('', formatPost(post));
  }
  if (input.team.length) lines.push('', 'Your teammates right now:', ...input.team.map((line) => `- ${line}`));
  lines.push('', `It is ${input.now}.${input.minutesGone === null ? '' : ` The run has been going for ${minutes(input.minutesGone)}.`}`);
  lines.push(`This turn allows up to ${input.turnSteps} model responses. Budget left for the whole team: ${input.callsLeft} model calls, about ${Math.max(0, Math.round(input.minutesLeft))} minutes. A file can be up to ${input.maxFileKb} KB and a post up to ${input.maxPostChars} characters.`);
  return lines.join('\n');
}
