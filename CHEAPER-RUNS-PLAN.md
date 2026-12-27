# Plan: cheaper runs

Not built yet. Three changes that make agents send less, for the same work:

1. [Reading part of a file](#1-reading-part-of-a-file)
2. [Not sending again what the agent still has](#2-not-sending-again-what-the-agent-still-has)
3. [Tools whose descriptions open on demand](#3-tools-whose-descriptions-open-on-demand)

## Why these

Every call sends the agent's whole conversation again. A file read in call 5 of 40 is input 36 times. Caching makes the repeats cheaper where the provider has it, but not free. So what counts is what gets into a conversation, and how many calls follow.

Today:

- `read_file` always returns the whole file, up to 512 KB. That can be over 100,000 tokens.
- Reading the same version twice puts it in the conversation twice.
- Every tool's name, description and parameters go with every call, used or not. The [tool setup plan](TOOL-SETUP-PLAN.md) would offer 71 more.
- Old tool results are removed only once a conversation passes about 400,000 characters.

**Rules for all three**

- **Nothing is lost.** An agent can always get the full text.
- **Say what a tool does, not when to use it**, as [STEERING.md](STEERING.md) asks.
- **Never rewrite what was sent.** An agent's tools and earlier messages stay as they are, or its cached prompt is lost and Claude refuses the conversation.
- **They change behaviour**, if only a little. Each comes in a version of its own, and runs should record the app version first (step 2 of the [transcript plan](TRANSCRIPT-STUDY-PLAN.md#2-small-additions-to-the-app)), so runs from before and after are not mixed up.

## 0. Measure first

Free: it reads runs that are already over. From the `run.json` of an export with transcripts, count per agent:

| Count | Tells whether to build |
|---|---|
| Characters of `read_file` results, by size of file, times the calls that followed | 1 |
| Of those, the reads of a version whose text was still in the conversation | 2 |
| Characters of tool descriptions, times calls, and which tools were used at all | 3 |

Tokens are estimated at four characters each and shown next to the input the provider reported, with its cached share. If a count is small, that change waits.

## 1. Reading part of a file

`read_file` gets two optional parameters, `from_line` and `to_line`:

```
read_file {"path":"src/app.ts","from_line":120,"to_line":180}
→ {"ok":true,"path":"src/app.ts","revision":"9f2c...","lines":"120-180 of 2140","content":"..."}
```

- **The text has no line numbers in it**, because `edit_file` needs exact text. `search_files` already gives line numbers, so a search leads straight to a range.
- **`revision` is the whole file's**, so a part is enough for `edit_file`.
- **Long files stop at a limit.** Without a range, a file over 40,000 characters returns its first whole lines up to there, with `lines` and "Pass from_line 801 for more." A range is held to the same limit. The limit is a new entry under **Limits**, "Longest read", and 0 turns it off.
- **A single line over the limit**, as in minified code, is returned whole. Otherwise there would be no way to get the rest.
- A range past the end is refused with the number of lines. An empty file is returned as it is today.

**What must not go wrong: a part counting as the whole.** `FileAwareness.saw()` marks a file as read, and reviews and [who had seen what](README.md#who-had-seen-what) rely on that.

- A part does not call `saw()`. The file stays "unread" or "older" in briefings and reviews.
- `context_items` gets a third level, `part`, with the lines. `server/seen.ts`, the run page and the export show it as "part of it".
- After `edit_file`, an agent that had only seen a part is not marked as having seen the whole. `fileTouched()` does that today for every edit.
- `write_file` can already replace a file the agent never read, using a revision from `list_files`. That stays as it is.

**Where:** `server/runner/tools.ts`, the `read_file` case and `fileTouched()` in `server/runner/run.ts`, `server/runner/awareness.ts`, `server/runner/limits.ts`, `server/seen.ts`.

**Tests:** ranges, both ends, Windows line endings, the limit, a long single line, an edit after a partial read, and a reviewer who read only a part.

## 2. Not sending again what the agent still has

When an agent reads a version whose text is still in its conversation:

```
{"ok":true,"path":"src/app.ts","revision":"9f2c...","unchanged":true,
 "note":"This version is already in your conversation, from turn 3. Pass again: true to get it once more."}
```

- **`again: true` always sends it.** An agent may have good reason to want it close by.
- **Only for texts over 4,000 characters.** An agent that then asks again has made one more call, which can cost more than a small file. The number is a guess until step 0.
- **Parts count too.** A range is skipped if its lines were sent before, alone or within a longer read.

**How the app knows it is still there.** Not from `FileAwareness` or the "full" entries in `context_items`: both also count a version the agent only edited, and an edited file's full text may never have been in the conversation, or may have been trimmed since. So each agent gets a separate list of texts that were really sent: path, revision, lines and the message that holds them. Only two things go on it:

- a `read_file` result
- the content of the agent's own successful `write_file`

An entry counts only while its message is in the conversation and untrimmed. `trim()` and `hardCompact()` drop the entries of what they remove. When in doubt, the text is sent.

After `edit_file` the file has a new revision, so reading it sends the text. That is on purpose: putting old text and edits together in its head is where a model makes mistakes.

**Rules about blocked files come first**, as now: a file that has been blocked since is refused, not called unchanged.

**Where:** the `read_file` and `write_file` cases, `trim()` and `hardCompact()` in `server/runner/run.ts`, and the description of `read_file`.

**Tests:** a repeat, `again`, a teammate's change in between, the agent's own edit, a trim, dropped turns, a part within a whole, a file blocked in between, and two reads in one response.

**A fix that belongs here:** since `context_items` can say an agent had a version in full after the text was trimmed, the page on who had seen what can be wrong for edited files. The new list can correct it.

## 3. Tools whose descriptions open on demand

**Built in 0.24.0, and for more than this plans.** The two tools are called `features` and `use_feature`. They hold the app's own optional tools as well as yours, on every run, so there is no choice for it on New run. What follows is the plan as it was.

For tools added under **Your tools**, and later the catalog. The app's own tools stay as they are: agents need most of them in every run.

Two fixed tools stand in for all of them:

| Tool | What it does |
|---|---|
| `open_tools` | Its description lists each tool on demand by name, with one line. Called with names, it returns their full descriptions and parameters |
| `use_tool` | Runs one: `{"name":"vixl_render","arguments":{...}}` |

**Why not add a tool to the list when it is needed?** The tools are at the start of every prompt, so a change in the middle of a run makes the provider read everything again at full price. Two fixed tools and a normal result keep the start the same. The shared workspace does the same with its guide. It also works with every provider, and with models that get their tools as text.

**When it is used.** A choice on New run, **Descriptions of your tools**:

- **Automatic** (default): on demand if an agent's added tools come to more than about 3,000 tokens together
- **Always in full**
- **On demand**

It is fixed when the run starts and recorded with it. Opening a description costs a call, and the description is then in the conversation anyway. So this saves money when an agent has many tools and uses few, and costs more when it uses nearly all of them. Step 0 shows which it is.

**Details**

- **`use_tool` is unwrapped first** in `executeCall()`. Leaders' rules, copies of the folder, logs and limits then see the real tool, as if it had been called directly. This matters most for the rules: a blocked tool must not be reachable by another name.
- **Arguments are checked against the tool's own parameters**, because the provider cannot do it any more. An error returns those parameters, so a wrong first try needs no second look.
- **An unknown name** returns the closest names. A tool can be used without being opened first.
- **What a program says about itself** (`Kit.instructions`), now in the standing prompt, is given when one of its tools is first opened.
- **After a trim** a description may be gone. `open_tools` gives it again.
- **An agent led by a decision model** gets everything in full: that model picks each step from the list of tools.
- **The transcript keeps the call as the agent made it**, and the result names the real tool, so exports, recaps and report cards count it under its own name.

**Where:** `toolsFor()` and `checkArguments()` in `server/runner/tools.ts`, `executeCall()` in `server/runner/run.ts`, `server/runner/prompt.ts`, `server/outside-tools.ts`, `server/runner/recap.ts`, `server/runner/cards.ts`, New run and saved setups.

**Tests:** opening and using a tool, a leader's block reached through `use_tool`, wrong arguments, an unknown name, a trim, tools sent as text, a led agent, the automatic choice on both sides of the line, and that the tools sent are identical in every call of a run.

## Order

| Step | Why there |
|---|---|
| 0. Measure, and record the app version on runs | Costs nothing, and shows which change is worth most |
| 1. Parts of files | The least complicated, and it settles what "having read a file" means |
| 2. Unchanged files | Builds on that |
| 3. Tools on demand | The largest. Needed before the tool catalog, not before |

Each step also updates the README and runs `npm run steering`, since all three change what agents are told.

## Knowing whether it worked

For each step, compare a few ordinary runs from before and after:

- input tokens per call, and the cached share
- calls per run: a saving that causes more calls may be none
- how often agents pass `again: true`, read a file in many small parts, or open the same description twice
- edits refused because the text did not match, which would mean agents see too little

Runs differ a lot from one to the next, so a few of them show only large effects. No savings are promised here: nothing has been measured yet.

## Still open

- The numbers 40,000 characters, 4,000 characters and 3,000 tokens are starting points, to be set after step 0.
- Whether long output of programs and commands should be shortened when it arrives. That is the next candidate, and not part of this plan.
