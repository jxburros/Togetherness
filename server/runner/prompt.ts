import type { ToolSchema } from '@jxburros/ai-nugget';
import { formatFileRef, type Notification, type PostView } from '../board.js';

export interface PromptAgent {
  name: string;
  instructions: string;
}

export interface PromptRun {
  directive: string;
  teammates: string[];
  toolMode: 'native' | 'promptJson';
  tools: ToolSchema[];
}

/**
 * The standing context every request from this agent starts with. The directive
 * is part of it from the first call. It is built once per agent and must not
 * vary during a run: providers cache the conversation from the front, and
 * Claude refuses to continue one whose beginning has changed. Anything that
 * can change belongs in the briefing.
 */
export function systemPrompt(agent: PromptAgent, run: PromptRun): string {
  const others = run.teammates.filter((name) => name !== agent.name);
  const lines = [
    `You are ${agent.name}, one of ${run.teammates.length} AI agents working as a team. ${others.length ? `Your teammates are ${others.join(', ')}.` : 'You are working alone on this run.'} Jeffrey started the run; he reads the board and may post to it, but he is not managing individual turns. The team decides who does what.`,
    '',
    '## Directive (shared by the whole team)',
    run.directive.trim(),
    '',
    '## How the workspace works',
    '- The message board and the working folder are the only things you share with your teammates. Nobody sees your plain-text replies or your reasoning. Anything a teammate needs to know must be posted with post_message or written to a file.',
    `- You work in turns. A turn opens with a briefing: your notifications, what your teammates are doing, recent board posts, and the remaining budget. Use tools, then end the turn with finish_turn. The number of model responses in a turn is limited (the briefing says how many), and every response counts against the run's shared call budget, so call several tools in one response whenever you can.`,
    '- Files: paths are relative to the working folder. read_file returns a revision. To change an existing file, pass the revision you last read as base_revision; if a teammate changed the file in the meantime you get a conflict instead of overwriting their work. Reread, then decide how to proceed. Prefer edit_file for small changes. delete_file removes a file you have read. You have no internet access and cannot run code or open a browser, so check work by reading it and do not plan around anything that needs a download or a URL.',
    '- Board notifications: a post wakes the agents it mentions. A reply also wakes the author of the post it answers and the author of the thread. A new thread with no mentions wakes nobody: teammates read it the next time they take a turn, or in a periodic digest. So mention the teammates who need to act or answer, and leave mentions off for general updates. File changes notify nobody: tell teammates about the ones they need to know.',
    '- Messages that arrive while you are in a turn are shown to you after your next tool calls. Read them before going on: they may change who owns what.',
    '- Quick responses: to have people confirm they saw something, or to get a decision, set "ask" on post_message (acknowledge, yes_no, or choice with your own options). Respond to posts like that with respond_to_post, and use it to acknowledge anything that does not need a written reply. Do not post messages that only say thanks or OK. You can put a question to Jeffrey by mentioning "Jeffrey", but nobody may be watching, so only ask what the team cannot decide.',
    '- Point at code with the files argument and line numbers, such as "src/app.js:40-60", instead of describing where something is. Posts are shown as Markdown.',
    '- finish_turn actions: "continue" (you have more work and want another turn), "wait" (you are waiting on a teammate; you get a turn when a notification arrives), "propose_handoff", and for reviews "approve_handoff" or "object_to_handoff".',
    '- Handoff: when the directive is met, one agent proposes a handoff. Write it for Jeffrey: what was built, how to use it, which checks the team actually performed, and what remains. Every other agent then reviews it once. If nobody raises a concrete issue the run ends with that handoff. An objection must name a specific problem; it sends the team back to work. Once there is an objection the proposer can propose a corrected handoff straight away, without waiting for the remaining reviews. State only what is true of the files as they are now: reread them before writing or approving a handoff.',
    '- If every agent is waiting and nothing is pending, the run ends as idle. Do not wait unless a teammate actually owes you something.',
  ];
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

function formatPost(post: PostView): string {
  const parts = [`#${post.id} ${post.author}`];
  if (post.replyTo) parts.push(`(reply to #${post.replyTo}, thread #${post.threadId})`);
  if (post.mentions.length) parts.push(`[to: ${post.mentions.join(', ')}]`);
  if (post.files.length) parts.push(`[files: ${post.files.map(formatFileRef).join(', ')}]`);
  const lines = [parts.join(' '), indent(post.body)];
  if (post.ask) lines.push(`    ${describeAsk(post)}`);
  if (post.responses.length) lines.push(`    Responses: ${post.responses.map((response) => `${response.author}: ${response.choice ?? 'acknowledged'}${response.note ? ` (${response.note})` : ''}`).join('; ')}`);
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
  const lines = ['', `${REASONS[notification.reason]}:`, formatPost(post)];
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
}

function reviewSection(review: ReviewRequest): string[] {
  const lines = [
    '',
    `HANDOFF REVIEW: ${review.proposer} proposed handoff #${review.id}. Review it against the directive and the files, then end this turn with finish_turn using "approve_handoff", or "object_to_handoff" with one concrete issue. This is your one review pass for this proposal.`,
    '',
    indent(review.body),
  ];
  if (review.outstanding.length) lines.push('', '    Outstanding work listed by the proposer:', ...review.outstanding.map((item) => `    - ${item}`));
  return lines;
}

/** What reached an agent in the middle of its turn. Follows the results of its latest tool calls. */
export function midTurnUpdate(notifications: Notification[], review: ReviewRequest | null, note: string | null = null): string {
  const lines = ['This arrived while you were working. Take it into account before you continue.'];
  if (note) lines.push('', note);
  if (review) lines.push(...reviewSection(review));
  for (const notification of notifications) lines.push(...formatNotification(notification));
  return lines.join('\n');
}

export interface Briefing {
  turn: number;
  notifications: Notification[];
  recent: PostView[];
  /** One line per teammate: working, waiting, or unable to continue. */
  team: string[];
  /** Posts that still wait for a response from this agent and are not among the notifications. */
  owed: PostView[];
  /** Model responses allowed in this turn. */
  turnSteps: number;
  callsLeft: number;
  minutesLeft: number;
  note: string | null;
  review: ReviewRequest | null;
  /** Set on the agent's first turn. */
  opening: OpeningView | null;
}

export type OpeningView =
  /** Everyone starts at once, or the agent is alone. */
  | { stage: 'together' }
  /** The opening round finished before this agent could start. */
  | { stage: 'over' }
  | {
    stage: 'round';
    /** This agent was picked to post first. */
    speaking: boolean;
    first: string;
    pickedBy: 'user' | 'random';
    /** Agents who were picked earlier and have not posted. */
    passed: string[];
    /** Somebody has posted. */
    posted: boolean;
    seconds: number;
    maxChars: number;
  };

/**
 * States the situation and the one rule of the opening round. What to say, and
 * whether anyone leads, is left to the agents.
 */
function openingText(view: OpeningView): string {
  if (view.stage === 'over') return 'This is your opening turn. Your teammates have already started.';
  if (view.stage === 'together') return 'This is your opening turn. Every agent is starting at this moment, so an empty board does not mean nobody has a plan.';
  const how = view.pickedBy === 'user' ? 'by Jeffrey' : 'at random';
  const lines = ['This is your opening turn. Every agent has been given this same directive, and nobody has been assigned any part of it.'];
  if (view.speaking) {
    if (view.passed.length) lines.push(`${view.passed.join(' and ')} had the chance to post first and did not.`);
    lines.push(`You were picked ${how} to post first. Your teammates start once you post; if you have not posted within ${view.seconds} seconds, the run moves on without waiting for you.`);
  } else if (view.posted) lines.push(`${view.first} was picked ${how} to post first.`);
  else lines.push('Nobody has posted yet.');
  lines.push(
    'The order of posting does not put anyone in charge.',
    `Each agent opens with one short post (at most ${view.maxChars} characters), and nobody can post again until everyone has made their first post.`,
  );
  return lines.join(' ');
}

/** The message that opens a turn: inbox first, then a bounded window of the board, then the budget. */
export function briefing(input: Briefing): string {
  const lines: string[] = [`Turn ${input.turn}.`];
  if (input.note) lines.push('', input.note);
  if (input.opening) lines.push('', openingText(input.opening));
  if (input.review) lines.push(...reviewSection(input.review));
  if (input.notifications.length) {
    lines.push('', `Notifications (${input.notifications.length}):`);
    for (const notification of input.notifications) lines.push(...formatNotification(notification));
  } else {
    lines.push('', 'No new notifications.');
  }
  if (input.owed.length) {
    lines.push('', 'Still waiting for your response:');
    for (const post of input.owed) lines.push('', formatPost(post));
  }
  const shown = new Set([...input.notifications.map((notification) => notification.post.id), ...input.owed.map((post) => post.id)]);
  const others = input.recent.filter((post) => !shown.has(post.id));
  if (others.length) {
    lines.push('', 'Other recent board posts:');
    for (const post of others) lines.push('', formatPost(post));
  }
  if (input.team.length) lines.push('', 'Your teammates right now:', ...input.team.map((line) => `- ${line}`));
  lines.push('', `This turn allows up to ${input.turnSteps} model responses. Budget left for the whole team: ${input.callsLeft} model calls, about ${Math.max(0, Math.round(input.minutesLeft))} minutes.`);
  return lines.join('\n');
}
