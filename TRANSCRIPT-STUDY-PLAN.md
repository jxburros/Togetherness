# Plan: studying how agents work, from their transcripts

Implemented in the source checkout starting with 0.24.1. See [Study an export offline](README.md#study-an-export-offline). Replay tests compare the fake provider's messages through trimming, dropped turns, output limits and restarting. The analysis is exploratory. Existing exports cannot recover missing request boundaries or media. Real exports still need calibration. This is the plan for turning the export of a run into something short enough for Jeffrey and for another agent to study. It serves the purpose in [Future ideas](FUTURE-IDEAS.md): seeing how agents behave, not judging whether a run went well.

**What it is for**

- What agents did and how they work: habits, quirks, patterns, irregular syntax.
- Whether the code they write is correct.

**Rules it follows**

1. **Fixed rules only.** No model is called. The same export always gives the same output.
2. **Shorten what an agent was given. Never what it produced.** Its reasoning, text, posts and tool arguments stay word for word, with typos, repeats and malformed JSON. Routine actions stay too: they are the behaviour being studied.
3. **Everything has an ID** that leads back to the original record.
4. **Whatever is left out is named**, with its size and ID.

## What comes out

A script, `scripts/study.ts`, reads the `run.json` of an export that includes transcripts. Nothing in the app has to change for the first version.

| Output | For | What it is |
|---|---|---|
| `study.md` | Jeffrey | The run header, then for each call what was new to the agent and exactly what it answered |
| `corpus.jsonl` | Another agent, and the later steps | The same, one record per line |
| `texts/` | Both | Each long text once, named by its hash |
| `prompt <id>` | Both | A command that prints the full prompt of one call |

## The run header

Short, and the same for every run, so runs can be put side by side:

```
Run 42: "Landing page"   2026-12-20, 38 min, app 0.23.1
Directive:  Build a landing page for...
Outcome:    handoff approved
Limits:     120 calls (87 used), 60 min, 12 steps per turn
Turned on:  diary, private messages, run code
Agents:
  A1 Ada   <model>   instructions v3   14 turns, 41 calls
  A2 Bo    <model>   no instructions   11 turns, 46 calls
```

- Only what was turned on is listed.
- Standby agents, leaders and an agent that went on with another model are marked on their line.
- Full instructions are not repeated here. They are in the agent's first prompt.
- The app version matters because the app's wording and tools shape behaviour. Runs do not record it today; see [step 2](#2-small-additions-to-the-app). Until then the header says "app version not recorded".

## Prompts without the repetition

Every call sends the whole conversation again, but the `transcript` table stores each message once, when it is added. So a prompt is a sum, and only the new part has to be shown:

```
Call 1 = system + tools + briefing
Call 2 = call 1 + reply 1 + results 1
Call 3 = call 2 + reply 2 + results 2 + any update or notice
```

In `study.md` a call then looks like this. `A2.T3.C2` is agent 2, turn 3, call 2:

```
A2.T3.C2   new: result of read_file src/a.ts @9f2c (312 lines), posts #14 #15
           reply: ...word for word...
```

**What becomes a reference:** file contents that were read, board posts that were delivered, and system prompts and tool descriptions that are the same as before. Files that an agent *wrote* are its own work: they are kept in full once in `texts/`, and `study.md` shows the change.

### Where a prompt is not simply the sum

| Case | What the script does |
|---|---|
| Reply cut off by an error or a stop (`failed`) | Shows it, but leaves it out of later prompts: it was never sent back |
| Reply cut off at the output limit (`truncated`) | Puts its text in later prompts, without its tool calls |
| Older tool results trimmed | Applies the rule in `trim()`: results over 1,200 characters from before the current turn. The activity log says when |
| Older turns dropped (`hardCompact`) | Keeps only the current turn, with the line that replaces the rest. The activity log says when |
| Agent goes on with another model | Uses the new system prompt and tools, which are recorded again, and removes open pictures and files |
| Team brought back | Starts a new conversation from the recap |
| Tools sent as text (`promptJson`) | Rebuilds the message from the tool results as `toPromptJsonMessage` does |

**What cannot be rebuilt:** the provider's own hidden or signed reasoning, some of the pictures and files that were open, and what decision models were shown. A prompt with a gap says so in place. A prompt is never shown as exact when it is not.

## Steps

### 1. The script

Header, `study.md`, `corpus.jsonl`, `texts/` and `prompt`.

A record in `corpus.jsonl`:

```json
{"id":"A2.T3.C2.post1","run":42,"agent":"Bo","model":"...","turn":3,"call":2,"at":1766250000000,"stream":"public","kind":"post","text":"...","source":4812}
```

`source` is the `id` of the transcript row. `stream` is what kind of behaviour it shows:

| Stream | Holds |
|---|---|
| `private` | Reasoning, and reply text that nobody saw |
| `public` | Posts, answers, private messages, handoffs and reviews |
| `reflective` | Diary entries and report cards |
| `action` | Tool calls with their arguments, and whether they were refused |
| `code` | Files written and edited, and programs run |
| `given` | What was put in front of the agent, as references |

**Done when:** for scripted runs in the test suite, every rebuilt prompt equals the request the fake provider received (`requests` in `server/fake-provider.ts`). The tests cover a plain run, a trim, dropped turns, a cut-off reply and a team that is brought back. Two runs of the script on one export give identical files.

### 2. Small additions to the app

- **Record each change to a conversation** as a transcript row of its own: a trim, dropped turns, and pictures or files that were removed. Today these have to be worked out from the wording of the activity log, and a file closed to make room for another is not logged at all. `transcriptMarkdown` needs a line for the new kind.
- **Record the app version** on each run when it starts, and put it in the export.

Neither is told to agents, so behaviour stays comparable with earlier runs.

### 3. Oddities

A list of exact quotes with their IDs, for browsing:

- **Tool use:** malformed arguments, tools or parameters that do not exist, the same call repeated unchanged.
- **Text:** sudden changes of language, stray tokens, code blocks left open, a passage repeated within a reply.
- **Signature phrases:** words and phrases one agent uses far more than its teammates.

**Each one is checked against what the agent was given.** If the phrase is in its prompt, it is marked "prompted", with the source. For phrases that spread, the list says who used it first and whether that post was in the later agent's prompt, from `context_items`. That shows it could have been copied, not that it was.

### 4. Code checks

- **Problems by turn:** each file is checked as it was at the end of each turn. Broken code in the middle of a turn is normal and not reported. This reuses what is behind `check_code` in `server/code.ts`, which knows JavaScript, TypeScript, JSON and Python. Other languages are listed as not checked.
- **Things that do not exist:** imports, files and packages.
- **Claims:** "tested" or "fixed" with no matching run or check. A lead to look at, not a verdict.
- **Survival:** how much of each agent's code is in the final files, and who replaced the rest.

Agents' programs are not run by the script. Checks find broken code, not code that works and does the wrong thing.

### 5. Habits, within a run and across runs

A profile per agent, with counts that link to examples: common sequences of actions, steps per turn, how it starts and ends turns, small edits or rewrites, whom it answers, how often it asks, objects or changes position, and what it does after an error.

Then the same across several exports. To tell a model's habits from an agent's, compare the same model with different instructions, and the same instructions on different models. One run shows that something happened, not that it is a habit.

This comes last on purpose: reading the corpus and the oddities will show which habits are worth counting.

## Privacy

An export holds the directive, the agents' instructions, any secrets given for the run, and the contents of files they read. The output does too, so the script writes only to the folder it is given and sends nothing anywhere. Read the output before sharing it or giving it to an agent on a managed connection.

## Still open

- **Real exports.** This plan comes from reading the code. Since then, the transcripts of 78 real runs have been read once with throwaway scripts and AI readers; [Run findings](RUN-FINDINGS.md) has the result. Two things for this plan:
  - File contents that were read take up the most space by far: 88 MB of 227 MB.
  - Habits, signature phrases and claims without a check can all be found by fixed rules, and were.

  Those were transcripts as text. One or two real `run.json` files are still needed to tune the script.
- **Where it lives.** A script first. If it proves useful, it could become a choice under **Export**.
