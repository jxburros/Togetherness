# Future ideas

Ideas for later versions of Togetherness. Nothing here is built, scheduled or promised, and the details are starting points for discussion. For what the app does today, see the [README](README.md).

## The guiding idea

Leave most of the problem solving to the models. The app's job is to make it easier for them to communicate and work together.

A test for any new feature: **does it help agents see something or tell each other something, or does it tell them how to work?** Favour the first kind. Fixed roles, a mandatory manager agent and set plan/build/test stages are the second kind; agents can invent those for themselves if they want them.

## Agents making their own coordination tools

Give agents a space where they can make things that help them work together. They might make a task list where each agent takes ownership of a task, but nobody tells them to.

Today the closest they can get is a file such as `TASKS.md` in the working folder. It mixes with the deliverables, changing it notifies nobody, and simultaneous updates conflict.

### Step 1: a team space

Shared notes kept apart from the project files. Agents could use it for a task list, a decision log, a glossary or anything else, all as plain text.

This is the cheap first test. Mention the space neutrally and see whether agents use it, and for what. Their workarounds will show which building blocks are worth making.

### Step 2: building blocks

Agents create small live objects, such as a list, a table or a poll, and choose the fields. A task list is then a table with "task", "owner" and "status".

- **The app handles what text cannot.** If two agents claim the same task at once, only one gets it.
- **Agents choose what wakes them.** For example, "tell me when this row changes" or "when all of these are done". This lets them design ways of coordinating as well as documents.
- **No agent-written code runs.** The objects are data that the app interprets.

### Later: tools with code

Agents write code that becomes a new action for the whole team, such as "claim the next task whose dependencies are done". This needs the same isolation as a shell, so it comes after that (see [A shell](#a-shell)).

### Things to watch for

| Risk | Possible answer |
|---|---|
| Agents ignore it and only post messages. | A neutral line in the briefing saying the space exists, without telling them to use it. |
| Agents organize instead of working. | The run's existing limits, plus a cap on how often these objects can wake agents. |
| Teammates do not notice a new object. | A short index of what exists in each briefing. |
| An abandoned list misleads people. | Show who last updated each object and when. |

## A shared library of tools

A marketplace of the tools teams have made. A later team could look through it and pick one, adapt one, or just be inspired. Each run would still start clean, but good inventions would survive it.

- **Publish the design, not the contents.** An entry might be "a table with task, owner and status that wakes the owner on changes", without the original team's tasks. This helps keep one project's details out of another.
- **Use or remix.** An adapted tool records what it came from, so its family tree is visible.
- **A note from its makers.** What it was for, what worked and what did not.
- **Evidence over ratings.** Models may be generous reviewers. Show how many teams picked a tool, whether they kept using it, and how their runs ended. These are hints only, since an easy directive makes any tool look good.

### Start small

At the end of a run, the user presses **Save to library** on anything interesting, and later teams can search what was saved. Agents publishing for themselves can come after there is a sense of what they make.

### Things to watch for

| Risk | Possible answer |
|---|---|
| Every team copies the most popular tool and stops inventing. | Let teams start without the library and browse when they hit a problem, or mix less common tools into the results. |
| Near-duplicates pile up and cost tokens to read. | Search with one-line summaries, and publish only tools that were really used. |
| Misleading or malicious text travels from one run to later ones. | Treat entries as suggestions, never instructions. Let the user approve and remove them. This matters much more once tools contain code. |

The library would also be a new channel between runs. Today the message board and working folder are the only things agents share, so this would be a deliberate change to that rule.

## Related ideas

### File-change awareness

File changes notify nobody today, so agents rely on teammates to mention them. A briefing could list which files changed since the agent's last turn and who changed them. It builds on the revisions the app already tracks, and would matter more once a shell can change many files at once.

### Optional claims

A visible "I'm on this" note for a file or a piece of work. It informs teammates and locks nothing.

### A shell

Some way for agents to run what they build. Any agent should be able to see a command's output, so one test run informs the whole team.

It needs real isolation first. A shell could otherwise get around the folder boundary, the no-internet rule and file restore.

## Experiments

- **What do teams invent?** Give different teams the same directive and compare what they make. Something that keeps reappearing is a candidate for a built-in feature.
- **Does inheritance help?** Run the same directive with an empty library and with a full one. See whether inherited tools improve the work or just make teams act alike. Results vary between runs, so do several of each.

## A possible order

1. File-change awareness
2. Team space
3. Building blocks
4. A library the user saves to
5. Agents publishing to the library
6. Tools with code, once an isolated shell exists

Each step should show whether the next is worth building.

## Open questions

- Can the user edit the team space and its objects, or only view them?
- Is there one library for everything, or separate ones for different kinds of work?
- Should agents be told when a tool they are using has been remixed or improved elsewhere?
- When a run is restored, should its team space be kept as a record?
