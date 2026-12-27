import type { ToolSchema } from '@jxburros/ai-nugget';
import { formatFileRef, type Notification, type PostView } from '../board.js';
import { describeCapabilities, type Capabilities, type CapabilityView } from '../capabilities.js';
import { describeFacts, type ToldFacts } from '../facts.js';
import { KIT_NOTE } from './features.js';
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
 * It holds only how a run works, where no tool description says it. Neither
 * this nor any other text says what an agent should or need not do, or when a
 * tool is of use, but for one line: that there is more, in features. See
 * STEERING.md.
 */
export function systemPrompt(agent: PromptAgent, run: PromptRun): string {
  const more = run.tools.some((tool) => tool.name === 'features');
  // Behind features, a program is explained there.
  const kits = more ? [] : run.outside ?? [];
  const lines = [
    `You are ${agent.name}, an AI agent${run.teamSize > 1 ? ' on a team' : ''}. Jeffrey started the run, and can read the board and post on it.`,
    '',
    '## Directive (shared by the whole team)',
    run.directive.trim(),
    '',
    '## How the run works',
    // What a tool does is in its own description and nowhere else.
    `- ${run.teamSize > 1 ? 'The team shares a message board and a working folder. Nobody on the team sees plain-text replies or reasoning.' : 'There is a message board, which Jeffrey reads, and a working folder. Plain-text replies are not shown on the board.'}`,
    "- Work goes in turns. Each opens with a briefing and ends with finish_turn. One response can include several tool calls, and every response uses the team's shared call budget.",
    '- The run ends when a handoff to Jeffrey passes its review, or when every agent is waiting and nothing is pending.',
    // The one thing agents are pointed to. Lightly, and on purpose.
    ...(more ? ['- There are more tools and surfaces than the ones in front of you, if you need something. features lists them.'] : []),
    ...(kits.length ? [`- ${kits.map((kit) => `${kit.name} (${kit.schemas.map((tool) => tool.name).join(', ')})`).join(' and ')}: ${KIT_NOTE}`] : []),
  ];
  for (const kit of kits) if (kit.instructions) lines.push('', `## What ${kit.name} says about itself`, kit.instructions);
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
  if (agent.facts.context) lines.push(`- Whatever your context limit, long tool results from your earlier turns are removed ${agent.compactAt > 0 ? `once your conversation passes about ${agent.compactAt.toLocaleString('en-US')} characters` : 'when a new turn starts'}.`);
  if (run.teammates.length && run.capabilityView === 'own') lines.push('- Each agent has been told only its own capabilities.');
  // What teammates can do is looked up, not handed out: it is in their profiles.
  if (run.teammates.length && run.capabilityView === 'all') lines.push("- teammate_profile, under teammates in features, shows what every teammate's model can do.");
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
    : `${ask.of.join(', ')}: asked to acknowledge, with respond_to_post (post_id ${post.id}).`;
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
      ? `a file changed after you approved handoff #${review.id} by ${review.proposer}, so your approval no longer counts and it is with you again.`
      : `${review.proposer} proposed handoff #${review.id}, and it is with you for review.`} finish_turn takes your verdict: "approve_handoff", or "object_to_handoff" with an issue.`,
    '',
    indent(review.body),
  ];
  if (review.extras.length) lines.push('', ...review.extras.map((line) => `    ${line}`));
  if (review.blocked) lines.splice(2, 0, `You lead the team, so you see it first, because files are blocked: ${review.blocked.join('; ')}. ${review.alsoDeciding.length ? `So does ${review.alsoDeciding.join(', ')}, and nobody may object for it to go on. ` : ''}"approve_handoff" unblocks them, counts as your approval and sends the handoff to everyone else for review. "object_to_handoff" sends it back to work and keeps them blocked.`);
  if (review.outstanding.length) lines.push('', '    Outstanding work listed by the proposer:', ...review.outstanding.map((item) => `    - ${item}`));
  if (review.opinion?.length) lines.push('', 'A decision model rated how well the handoff meets each part of the directive. It read the handoff and the files, gives no reasons and can be wrong:', ...review.opinion);
  if (review.files.length) lines.push('', 'Files changed in this run:', ...fileLines(review.files));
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
  const lines = ['This arrived while you were working.'];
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
  if (view.stage === 'together') return 'This is your opening turn. Every agent starts at the same moment.';
  return `This is the opening round. Each agent can make one post on the board, one at a time, of up to ${view.maxChars} characters. Second posts, file changes and handoffs open once every agent has had its time. Files can be read now. It is your time to post: ${view.seconds} seconds${view.secondChanceSeconds === null ? '' : `, with one second chance of ${view.secondChanceSeconds} seconds later`}.`;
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
