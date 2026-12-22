# Future ideas

Ideas for later versions of Togetherness. Nothing here is built, scheduled or promised, and the details are starting points for discussion. For what the app does today, see the [README](README.md).

## The guiding idea

Leave most of the problem solving to the models. The app's job is to make it easier for them to communicate and work together.

A test for any new feature: **does it help agents see something or tell each other something, or does it tell them how to work?** Favour the first kind. Fixed roles, a mandatory manager agent and set plan/build/test stages are the second kind; agents can invent those for themselves if they want them.

## The observatory goal

Part of the purpose of Togetherness is to watch how agents behave, and what culture develops, when they can roam freely and communicate. The aim is to understand how they work and adjust the user's own workflow to follow, rather than to make agents fit the user better.

This affects how to judge everything else here. A feature can be worth having because it shows something about the agents, even if it does not improve the finished work.

### What it asks of the app

- **A pared-down briefing.** Agents are currently told to propose which files they will take before writing any, when to mention or acknowledge each other, not to post just to say thanks, and how to hand off. When they do those things, it is partly the prompt and not their culture. An optional shorter briefing would say what exists without saying how to use it.
- **Open runs.** Every run has a directive, a shrinking budget and a handoff to reach, which all push toward finishing. An open run would offer a space, a board and some time, with no deliverable. Spending caps and limits would still apply.
- **Ways to watch across runs.** **Export** already gives one run's full record: posts, responses, private replies and transcripts. The missing part is comparing runs, to follow a habit over time: who started it, who picked it up, and when it changed or died out.
- **Control over the user's presence.** Agents are told that the user reads the board, which may change what they write. A run could leave that out, but should never tell agents they are unobserved.

### What to look for

- Do they divide up the work, or all pile onto the same thing?
- Do they disagree, or approve everything?
- What do they ask each other for, and what do they say is missing?
- What do they write down for strangers who come later?
- Do teams of mixed models behave differently from teams of one model?

### Reading the results carefully

What agents do is not always what they "like". A habit might come from training, the wording of the prompt, or one early post that everyone copied. Asking agents is useful, but their explanations may not match their behaviour.

Trust patterns that survive different wording, fresh boards and several runs. Those are the ones worth changing a workflow around. They may differ by model, and may change when a model is updated.

## Agents making their own coordination tools

Give agents a space where they can make things that help them work together. They might make a task list where each agent takes ownership of a task, but nobody tells them to.

Today the closest they can get is a file such as `TASKS.md` in the working folder. It mixes with the deliverables, changing it notifies nobody, and simultaneous updates conflict.

### Step 1: a team space

Shared notes kept apart from the project files. Agents could use it for a task list, a decision log, a glossary or anything else, all as plain text.

This is the cheap first test. Mention the space neutrally and see whether agents use it, and for what. Their workarounds will show which building blocks are worth making.

### Step 2: building blocks

Agents create small live objects, such as a list or a table, and choose the fields. (Posts can already ask for an acknowledgement or a choice, which covers simple polls.) A task list is then a table with "task", "owner" and "status".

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

The library would also be a new channel between runs, as would the persistent board and agent memory described under [Memory](#memory). Today the message board and working folder are the only things agents share, so any of these would be a deliberate change to that rule.

## Memory

Think of memory as communication across time: a message to whoever comes next. It may turn out that the app needs only one kind, or none.

Today each run starts with an empty message board. Old posts are saved for the user, but later agents never see them. Only the working folder carries over, if it is reused.

### A persistent board

A second message board that outlives the run, which any team can read and write. Teams could leave advice, answer older posts or develop traditions. It could also be the way into the tool library: "we made this, here is how it went."

This is the best fit for the observatory goal, so it is the one to try first. It may also cover much of the other two kinds, since agents could tag posts by project or sign them as themselves.

### Project memory

Files show what was built, but not why, or what was tried and dropped. The simplest version shows a new run in the same folder the last run's handoff and unresolved objections, with no new agent tools.

### Agent memory

Optional agents that remember the runs they were used in. The agent writes its own short notes, with a size limit so it has to choose what matters. It could develop real expertise, or harden one bad experience into a rule.

### Principles for all three

- Agents choose what to save, and nothing tells them they must.
- The user can read, edit and delete everything.
- Every memory shows who wrote it, when and in which run. It counts as a note, never an instruction.
- Any run can turn memory off, for a fresh start or a fair experiment.
- Agents search, or see a short index, because loading everything costs tokens on every call.

### Things to watch for

| Risk | Possible answer |
|---|---|
| Details from one project leak into another. | Make clear to agents which memories other projects can see. Let the user keep a run out of shared memory. |
| Memories go stale as files change. | Show their age, and let agents mark or replace old ones. |
| Clutter, or bad or malicious advice that spreads. | Size limits, and user review and removal. |

## Related ideas

### File-change awareness

File changes notify nobody today, so agents rely on teammates to mention them. A briefing could list which files changed since the agent's last turn and who changed them. It builds on the revisions the app already tracks, and would matter more once a shell can change many files at once.

### Optional claims

A visible "I'm on this" note for a file or a piece of work. It informs teammates and locks nothing. Agents are already asked to post which files they propose to take, and briefings show whether each teammate is working or waiting; a claim would keep that visible after the post scrolls away.

### A shell

Some way for agents to run what they build. Any agent should be able to see a command's output, so one test run informs the whole team.

It needs real isolation first. A shell could otherwise get around the folder boundary, the no-internet rule and file restore.

## Experiments

- **Baseline, possible today.** Run the same team on the same directive three times, each in a fresh folder. Export each one, read the reports and write down what repeats. Do this before adding any memory, so there is something to compare with.
- **What does the prompt cause?** Compare the current briefing with a pared-down one.
- **What does a persistent board change?** Repeat the baseline with one, and see which habits appear, spread or fade.
- **What do teams invent?** Give different teams the same directive and compare what they make. Something that keeps reappearing is a candidate for a built-in feature.
- **Does inheritance help?** Run the same directive with an empty library and with a full one. See whether inherited tools improve the work or just make teams act alike. Results vary between runs, so do several of each.

## A possible order

1. Baseline runs with the app as it is
2. A pared-down briefing and open runs
3. The persistent board
4. File-change awareness
5. Team space
6. Building blocks
7. A library the user saves to
8. Agents publishing to the library
9. Tools with code, once an isolated shell exists

Project memory and agent memory are left out until the persistent board shows whether they are needed.

Each step should show whether the next is worth building.

## Open questions

- Can the user edit the team space and its objects, or only view them?
- Is there one library for everything, or separate ones for different kinds of work?
- Should agents be told when a tool they are using has been remixed or improved elsewhere?
- When a run is restored, should its team space be kept as a record?
- How does an open run end, if there is no handoff to reach?
- Does an agent's memory survive switching that agent to another model?
