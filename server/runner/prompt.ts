import type { ToolSchema } from '@jxburros/ai-nugget';
import type { Notification, PostView } from '../board.js';

export interface PromptAgent {
  name: string;
  instructions: string;
}

export interface PromptRun {
  directive: string;
  teammates: string[];
  turnSteps: number;
  toolMode: 'native' | 'promptJson';
  tools: ToolSchema[];
}

/** The standing context every request from this agent starts with. The directive is part of it from the first call. */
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
    `- You work in turns. A turn opens with a briefing: your notifications, recent board posts, and the remaining budget. Use tools, then end the turn with finish_turn. A turn allows at most ${run.turnSteps} model responses, and every response counts against the run's shared call budget, so call several tools in one response whenever you can.`,
    '- Files: paths are relative to the working folder. read_file returns a revision. To change an existing file, pass the revision you last read as base_revision; if a teammate changed the file in the meantime you get a conflict instead of overwriting their work. Reread, then decide how to proceed. Prefer edit_file for small changes. delete_file removes a file you have read. You have no internet access and cannot run code or open a browser, so check work by reading it and do not plan around anything that needs a download or a URL.',
    '- Board notifications: a post wakes the agents it mentions. A reply also wakes the author of the post it answers and the author of the thread. A new thread with no mentions wakes nobody: teammates read it the next time they take a turn, or in a periodic digest. So mention the teammates who need to act or answer, and leave mentions off for general updates. File changes notify nobody: tell teammates about the ones they need to know.',
    '- finish_turn actions: "continue" (you have more work and want another turn), "wait" (you are waiting on a teammate; you get a turn when a notification arrives), "propose_handoff", and for reviews "approve_handoff" or "object_to_handoff".',
    '- Handoff: when the directive is met, one agent proposes a handoff. Write it for Jeffrey: what was built, how to use it, which checks the team actually performed, and what remains. Every other agent then reviews it once. If nobody raises a concrete issue the run ends with that handoff. An objection must name a specific problem; it sends the team back to work.',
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
  if (post.files.length) parts.push(`[files: ${post.files.join(', ')}]`);
  return `${parts.join(' ')}\n${indent(post.body)}`;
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
};

export interface Briefing {
  turn: number;
  notifications: Notification[];
  recent: PostView[];
  callsLeft: number;
  minutesLeft: number;
  note: string | null;
  review: { id: number; proposer: string; body: string; outstanding: string[] } | null;
  opening: boolean;
}

/** The message that opens a turn: inbox first, then a bounded window of the board, then the budget. */
export function briefing(input: Briefing): string {
  const lines: string[] = [`Turn ${input.turn}.`];
  if (input.note) lines.push('', input.note);
  if (input.opening) {
    lines.push('', 'This is your opening turn. The run has just started; look at the working folder and the board, and coordinate with your teammates before doing work that could collide with theirs.');
  }
  if (input.review) {
    lines.push(
      '',
      `HANDOFF REVIEW: ${input.review.proposer} proposed handoff #${input.review.id}. Review it against the directive and the files, then end this turn with finish_turn using "approve_handoff", or "object_to_handoff" with one concrete issue. This is your one review pass for this proposal.`,
      '',
      indent(input.review.body),
    );
    if (input.review.outstanding.length) lines.push('', '    Outstanding work listed by the proposer:', ...input.review.outstanding.map((item) => `    - ${item}`));
  }
  if (input.notifications.length) {
    lines.push('', `Notifications (${input.notifications.length}):`);
    for (const notification of input.notifications) {
      lines.push('', `${REASONS[notification.reason]}:`, formatPost(notification.post));
      for (const context of notification.context) lines.push('  in context of:', formatPost(context));
    }
  } else {
    lines.push('', 'No new notifications.');
  }
  const shown = new Set(input.notifications.map((notification) => notification.post.id));
  const others = input.recent.filter((post) => !shown.has(post.id));
  if (others.length) {
    lines.push('', 'Other recent board posts:');
    for (const post of others) lines.push('', formatPost(post));
  }
  lines.push('', `Budget left for the whole team: ${input.callsLeft} model calls, about ${Math.max(0, Math.round(input.minutesLeft))} minutes.`);
  return lines.join('\n');
}
