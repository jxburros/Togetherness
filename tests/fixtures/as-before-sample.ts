// The same samples are in tests/as-before.test.ts: what a run could have before 0.22.0, apart from leaders.
export const TOOL_SETS = {
  plain: { look: false, diary: false, globalBoard: false },
  everything: { look: true, diary: true, globalBoard: true, space: true, code: { javascript: ['lodash'], python: ['numpy'] }, privately: true, web: { level: 'sites', sites: ['docs.python.org'] }, alerts: true },
  some: { look: true, diary: false, globalBoard: false, code: { javascript: [] }, web: { level: 'ask', sites: [] } },
} as const;
const agent = (name: string, more: Record<string, unknown> = {}) => ({ name, instructions: 'Be plain.', capabilities: { text: true, vision: true }, facts: { context: 200000, output: 50000, knowledge: '2025-03' }, compactAt: 400000, ...more });
export const PROMPTS = [
  { agent: agent('Ada'), view: 'hidden', mode: 'native', tools: 'plain' },
  { agent: agent('Ada', { secret: 'The word is fig.' }), view: 'own', mode: 'native', tools: 'everything' },
  { agent: agent('Bo', { instructions: '', compactAt: 0 }), view: 'own', mode: 'promptJson', tools: 'some' },
] as const;
export const MATES = [{ name: 'Cy', capabilities: { text: true }, facts: {} }];
export const DIRECTIVE = 'Build a parser.\nWrite tests for it.';
export const BRIEFING = { turn: 3, notifications: [], recent: [], files: [], providers: ["Cy's provider is answering again."], space: { messages: [], changes: [] }, privately: [], team: ['Cy: waiting for a message'], owed: [], owedInFull: true, turnSteps: 20, now: 'Friday, December 25, 2026 at 12:00 (UTC)', minutesGone: 4.2, callsLeft: 480, minutesLeft: 40.5, maxFileKb: 512, maxPostChars: 8000, note: 'A note.', review: { id: 2, proposer: 'Cy', body: 'Done.', outstanding: ['Tests'], again: false, extras: [], blocked: null, alsoDeciding: [], files: [] }, opening: { stage: 'round', seconds: 90, secondChanceSeconds: 60, maxChars: 600 } };
