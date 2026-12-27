import fs from 'node:fs';
import path from 'node:path';
import { briefing, midTurnUpdate, systemPrompt } from '../../server/runner/prompt.js';
import { offered } from '../../server/runner/features.js';
import { toolsFor } from '../../server/runner/tools.js';
import { BRIEFING, DIRECTIVE, MATES, PROMPTS, TOOL_SETS } from './as-before-sample.js';

/** Writes as-before.json. Only for when texts are changed on purpose: read the difference. */
const made = {
  tools: Object.fromEntries(Object.entries(TOOL_SETS).map(([name, set]) => [name, toolsFor(set as any)])),
  prompts: PROMPTS.map((sample) => systemPrompt(sample.agent as any, { directive: DIRECTIVE, teamSize: 2, toolMode: sample.mode, tools: offered(toolsFor(TOOL_SETS[sample.tools] as any)), capabilityView: sample.view as any, teammates: MATES as any })),
  briefing: briefing(BRIEFING as any),
  update: midTurnUpdate([], null, 'A note.', [], ['Cy may be slow.']),
};
fs.writeFileSync(path.join(import.meta.dirname, 'as-before.json'), `${JSON.stringify(made, null, 1)}\n`);
