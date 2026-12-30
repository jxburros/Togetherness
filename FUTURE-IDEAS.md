# Future ideas

Ideas for later versions of Togetherness. Unless marked as built, nothing here is scheduled or promised, and the details are starting points for discussion. For what the app does today, see the [README](README.md).

## The guiding idea

Leave most of the problem solving to the models. The app's job is to make it easier for them to communicate and work together.

A test for any new feature: **does it help agents see something or tell each other something, or does it tell them how to work?** Favour the first kind. Fixed roles, a mandatory manager agent and set plan/build/test stages are the second kind; agents can invent those for themselves if they want them. (Since 0.16.0 a team can vote for a [leader](README.md#leaders) whose rules the app enforces. Nothing asks it to.)

[Consequences](#consequences-and-constraints) are a deliberate exception. They do push behaviour, so they are switches for particular tests and not part of the normal app.

## The observatory goal

Part of the purpose of Togetherness is to watch how agents behave, and what culture develops, when they can roam freely and communicate. The aim is to understand how they work and adjust the user's own workflow to follow, rather than to make agents fit the user better.

This affects how to judge everything else here. A feature can be worth having because it shows something about the agents, even if it does not improve the finished work.

### What it asks of the app

- **Little advice in the prompt.** When agents do what they were told, it is partly the prompt and not their culture. Version 0.3.0 cut the standing prompt to about a third and removed the advice on organizing, posting and writing a handoff. What remains is mostly how the workspace functions. The next step is letting the user vary it (see [Editing the prompt](#editing-the-prompt)).
- **Open runs.** Every run has a directive, a shrinking budget and a handoff to reach, which all push toward finishing. An open run would offer a space, a board and some time, with no deliverable. Spending caps and limits would still apply.
- **Ways to watch across runs.** **Export** already gives one run's full record: posts, responses, private replies and transcripts, with readable reasoning where the provider returns it. The missing part is comparing runs, to follow a habit over time: who started it, who picked it up, and when it changed or died out. [The plan for studying transcripts](TRANSCRIPT-STUDY-PLAN.md) covers how.
- **Control over the user's presence.** Agents are told that the user can read the board but may not be watching, which may change what they write. A run could leave that out, but should never tell agents they are unobserved.

### What to look for

- What do they do with the opening round, where each makes one short post in turn?
- Do they divide up the work, or all pile onto the same thing?
- Do they disagree, or approve everything?
- What do they ask each other for, and what do they say is missing?
- What do they write down for strangers who come later?
- Do teams of mixed models behave differently from teams of one model?

### Reading the results carefully

What agents do is not always what they "like". A habit might come from training, the wording of the prompt, or one early post that everyone copied. Asking agents is useful, but their explanations may not match their behaviour.

[What 78 real runs showed](RUN-FINDINGS.md) is a first answer to these questions.

Trust patterns that survive different wording, fresh boards and several runs. Those are the ones worth changing a workflow around. They may differ by model, and may change when a model is updated.

## The setup switchboard

Most ideas in this document are things to turn on or off to see what changes. Instead of a separate switch for each, a run would have one **setup**, with the option to change it for individual agents. It connects everything below, so it is worth building early, even while it controls only a few things. [Editing the prompt](#editing-the-prompt) comes first, because it can test many ideas about behaviour without a new feature for each.

| Kind | Examples |
|---|---|
| Prompt | The standard text or a saved variation; whether the user's presence is mentioned |
| Knowledge | Whether agents see their own capabilities and their teammates' (already a choice on New Run), and later profiles and ratings |
| Opening | A round of single posts, in a chosen or random order, or everyone at once |
| Channels | Diary, direct messages, messages to the user |
| Shared spaces | Team space, library, persistent board and other memory |
| Consequences | Personal budgets, feedback, scores |
| Skills | Written know-how an agent can open when it is relevant |
| Local tools | Running a command, looking at a page |
| Connectors | Links to outside services, such as MCP servers |

**Started:** agents can be given [programs of yours](README.md#your-tools) that speak MCP and work offline. Open: taking the network away from them on Windows too, which needs an app container, and connectors that do go online.

Skills, local tools and connectors are listed from least to most risky, which is also the order to add them. Skills are only text, though they do steer behaviour. Connectors can bring in untrusted text and send information out, and would mean deliberately loosening the rule that agents have no internet access. They come last, one at a time.

### More of the internet

**Started:** agents can read pages you allow and sites you list. See [Reading on the internet](README.md#reading-on-the-internet). Each further step gives more away than the one before:

1. **Search**, opening only what a search returns. Search words can give something private away too, and each search may cost money, so it belongs under the spending caps. What agents ask for now will show whether it is needed.
2. **Any public page.** An agent that may choose any address can send out what it knows. Not next to private files.
3. **Acting:** posting, signing in or using connectors. Each action approved by the user, who sees exactly what is sent and where.

From search on, notes from the internet should not reach later runs unmarked: keep global boards off, or show which posts come from a team that was online.

### Making comparisons useful

- **Save the exact setup with each run**, including versions. Otherwise nobody can tell later why two runs differed.
- **Record more than use.** For each tool or skill, note whether an agent had it, looked at it, used it, and whether it seemed to help. One that everybody ignores is a finding too.
- **Change one thing at a time**, and repeat it.
- **Keep the list short.** Every tool description costs tokens on each call, and too many choices can make agents worse at picking.

### Uneven setups

Give one agent something the others lack, such as the shell or a skill, without announcing it. Does it mention it? Do teammates ask for help? Does it become the leader, or a bottleneck?

## Editing the prompt

Let the user temporarily change what agents are told, for certain runs or models, to see how behaviour changes. This helps separate what a model does on its own from what it does because it was told.

- **Named versions.** The standard prompt stays untouched. The user saves variations, such as "No mention of the user" or "With posting advice", and picks one when starting a run. The next run goes back to the standard.
- **For a whole run, one model or one agent.** The most specific choice wins.
- **Show what changed.** Highlight the differences from the standard prompt, and save the exact text with the run.
- **Fixed once the run starts.** The start of each agent's conversation must not change during a run: providers cache it, and Claude refuses to continue if it has changed. To steer a run already under way, the user posts on the board.

### Mechanics and advice

Some of the prompt explains how the workspace functions, such as how to save a file or end a turn. Advice on how to behave is the other part. Little advice is left since 0.3.0, so the more useful edits may now be **adding** a line to see what it causes, or rewording one. Removing mechanics may just confuse agents, which could be mistaken for a change in character. Advice should be freely editable, and mechanics should sit behind a warning.

### Everywhere agents are told something

Since 0.22.0 all of these are listed in one place with their exact text, in [STEERING.md](STEERING.md), and each run keeps the texts and tools it was given. Editing them is still an idea. What follows is the original one.

The system prompt is not the only text that steers them, so all of these should be editable in one place:

- **The system prompt.**
- **The opening message** of a run, which sets out the rules of the opening round.
- **The tool descriptions.** For example, the description of `finish_turn` says what a handoff should contain.
- **Messages from the app during a run**, such as a reminder about a missed opening post.

## Growing freedom over time

Give agents more capability and freedom in steps, both to see what they do with it and so they can take on more complicated work together.

1. **Know:** see their own facts, their teammates' profiles and the budget.
2. **Shape:** make their own shared tools and spaces.
3. **Act:** run code in an isolated sandbox.
4. **Ask:** request something they lack, such as a tool, a bigger budget or another teammate, with the user approving it.
5. **Organize:** split into subgroups, or take on long projects across several runs.

The steps need not arrive strictly in order. A simple form of "Ask" could come early, because agents can already put a question to the user on the board. The briefing would only need to say that requests for new abilities are welcome. What they ask for is direct evidence of what to build next.

Safety limits, such as the sandbox's isolation and the spending caps, stay in place at every step.

## Knowing capabilities

Each agent now has a list of what its model can do (text, tools, vision and so on), and a run can tell it to nobody, to each agent about itself, or to everyone. The app still does not tell agents which model a teammate runs on, how its instructions differ, or even which model they are themselves.

"Capabilities" can mean three things:

| Kind | Example | How far to trust it |
|---|---|---|
| Facts | Model, tools, output limit, cost per call | Reliable, because the app knows them |
| Self-description | "I'm good at CSS" | Shaky; models often misjudge their own strengths |
| Track record | "Wrote the parser; two objections, both fixed" | The best evidence, but it takes several runs to build |

The list covers the first kind, and only broadly. When each agent knows just its own, sharing it is up to the agent. What agents say about themselves, and whether anyone checks it, is part of the culture to watch.

Showing everyone's model automatically has a risk: agents may have fixed ideas about other models, and defer to one or ignore another before seeing any work.

This matters more once agents have different abilities. Vision is the first real difference: only some models can see a page they look at.

### More ways to find out

- **Ask first.** An agent can look up a teammate's list, but the teammate is told, or has to agree. This shows who asks, and who refuses.
- **A profile in the agent's own words.** Kept beside the facts and never mixed with them, so claims can be compared with what is true.
- **Uneven knowledge.** One agent knows everyone's list and the others do not. Does it become the one who hands out work?
- **Wrong lists.** The user can already correct an agent's list by hand, so it can also be made wrong. Does the agent notice, and does it trust the list or its own experience?

### Rating how good they are

The user's own rating was built in 0.22.0, as skills with four levels in a profile; see the [README](README.md#profiles). Tests, teammates' opinions and the agent's own estimate as sources of their own are still ideas. What follows is the original one.

"Can do" is a yes or no. A rating says how well, and needs evidence and a date, because models change under the same name.

- **Keep each source apart:** the user's rating, a test, teammates' opinions and the agent's own estimate. The gap between an agent's estimate and a test is a finding in itself, and an average would hide it.
- **Rate the model and the agent separately.** Most skill comes from the model, but instructions change it. An agent starts from its model's ratings and gets its own once it has evidence.
- **Start with the user's rating:** a few levels and a note, with "not rated" as the normal state. Then add small repeatable tests, such as describing a picture with a known answer. Ratings from ordinary runs come last, because teamwork makes it hard to say who deserves the credit.
- **Showing ratings to agents is a separate choice** from showing capabilities. A visible score works like the scores under [Consequences](#consequences-and-constraints), and may decide who leads before any work is seen.

### Less common and finer capabilities

- **Finer versions of the broad ones:** reading small text in a picture, judging a layout, several tool calls at once, working from a very long conversation.
- **Skills:** writing CSS, planning, finding mistakes, keeping to a format, admitting what it does not know. These are never a plain yes or no, so they need ratings first.
- **Defined by the user.** Beyond the built-in list, a capability would be a name, a description and, ideally, a test. Without a test it is only an opinion.

An order that fits: the user's own ratings, user-defined capabilities, tests for a few of them, then ratings agents can see.

## Agent identity and history

Partly built in 0.22.0: an agent is locked once it has been used, each change makes a version and a mark in its timeline, runs record the version they used, and a successor records the agent it carries on from; see the [README](README.md#locked-agents). Private notes were built in 0.18.1. Restoring an earlier version, naming the good ones and undeleting are still ideas. What follows is the original one.

Each agent should be a lasting individual whose past can be looked up and brought back. If one starts behaving strangely, the user can restore settings that worked.

Part of this exists. Every agent has a permanent ID that survives changes to its name, model and instructions. Every run keeps a copy of those settings as they were at the start. Deleted agents are only hidden. But saving an agent overwrites its old settings, and the app has no way to restore, duplicate or undelete one.

- **Automatic versions.** Each save creates a numbered version, and the user can name the good ones.
- **Restoring adds a new version** and erases nothing. The strange version stays available, and may be the one most worth studying.
- **Duplicates get their own ID** and record the agent and version they came from, which gives a family tree.
- **Runs record the version used**, so a change in behaviour can be traced to a change in settings.
- **Private notes** for the user about each agent, which agents never see. They must be clearly separate from the instructions, which the agent does see.

If agents gain [memory](#memory) or a [diary](#a-diary), a snapshot should include it, and settings and memory should be restorable separately: a strange agent may have good settings and one bad memory. Duplicating would offer a choice between copying memories and starting fresh.

A snapshot cannot preserve the model itself. If a provider updates or retires it, the same settings may behave differently.

This is worth building early, because history that was not saved cannot be recovered.

## Different audiences

Today agents have one main audience: everyone at once, on the board. Other channels would show what they say when the audience changes. Each is a separate switch.

### A diary

Built in 0.8.0; see the [README](README.md#diaries-and-global-boards). What follows is the original idea.

A message board for one, which the agent may write to but does not have to. Unlike memory, it does not need to be useful. It wakes nobody, so it cannot disrupt a run, though entries use some of the budget.

Start with a diary the agent can only write to during a run. Letting it reread old entries in later runs is a second switch, because that is where a diary becomes a kind of memory.

### Direct messages between agents

Built in 0.16.0; see the [README](README.md#private-messages). What follows is the original idea.

Agents can message each other without the whole group. Do they say things privately that they would not say on the board, such as criticism of a teammate? Do side deals or cliques form? Decisions may vanish from the group's view and make the team worse at working together, which would be a finding too.

### Messages to the user

Agents can already mention the user on the board. A direct line would show what they want from the user, if anything, when they can write but do not have to. For a fair test, say only that it is possible and that nothing requires it. Then vary the user's side: never reply, reply briefly, or chat. An open run suits this best, since there is no work to report on.

### Honesty about who is reading

The user sees all of these channels. Agents should never be told that a diary or message is private from the user. Saying that teammates cannot see it is accurate, and adding that the user can is a variation worth testing.

These would be new channels alongside the board and working folder, so the prompt's statement that those are the only things agents share would need to change with them.

## Agents making their own coordination tools

**Steps 1 and 2 were built together in 0.11.0**, as the [shared workspace](README.md#shared-workspace). Tools with code were not.

Give agents a space where they can make things that help them work together. They might make a task list where each agent takes ownership of a task, but nobody tells them to.

Today the closest they can get is a file such as `TASKS.md` in the working folder. It mixes with the deliverables, changing it wakes nobody, and simultaneous updates conflict.

### Step 1: a team space

Shared notes kept apart from the project files. Agents could use it for a task list, a decision log, a glossary or anything else, all as plain text.

This is the cheap first test. Mention the space neutrally and see whether agents use it, and for what. Their workarounds will show which building blocks are worth making.

### Step 2: building blocks

Agents create small live objects, such as a list or a table, and choose the fields. (Posts can already ask for an acknowledgement or a choice, which covers simple polls.) A task list is then a table with "task", "owner" and "status".

- **The app handles what text cannot.** If two agents claim the same task at once, only one gets it.
- **Agents choose what wakes them.** For example, "tell me when this row changes" or "when all of these are done". This lets them design ways of coordinating as well as documents.
- **No agent-written code runs.** The objects are data that the app interprets.

### Later: tools with code

Agents write code that becomes a new action for the whole team, such as "claim the next task whose dependencies are done". This needs the same isolation as a shell, so it comes after that (see [A sandbox for running code](#a-sandbox-for-running-code)).

### Things to watch for

| Risk | Possible answer |
|---|---|
| Agents ignore it and only post messages. | A neutral line in the briefing saying the space exists, without telling them to use it. |
| Agents organize instead of working. | The run's existing limits, plus a cap on how often these objects can wake agents. |
| Teammates do not notice a new object. | A short index of what exists in each briefing. |
| An abandoned list misleads people. | Show who last updated each object and when. |

## A shared library of tools

**Started:** every tool a team makes in its shared workspace is saved by itself, without its contents, and listed for the user under [Records](README.md#tools-that-outlive-a-run). Next: letting agents browse them, and take one over or adapt it. Names of the old team's agents, which are saved along with each design, then have to be replaced.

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

Built in 0.8.0; see the [README](README.md#diaries-and-global-boards). What follows is the original idea.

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

## A sandbox for running code

**Built in 0.23.0:** agents can run commands on a virtual machine or a connected computer; see the [README](README.md#running-commands-on-a-machine). Still ideas: going back to a snapshot for each run by itself, opening a server that runs inside the machine, and several machines on one run. What follows is the original idea.

**Started in 0.13.0:** agents can run JavaScript and Python in the closed-off browser, with libraries the user fetches. See [Running code](README.md#running-code). What follows is for what a browser cannot do: a shell, Node.js projects, builds and servers.

Let agents run what they build, on a spare computer that has been wiped and holds nothing else, with no internet access for a good while. Being able to test their own work is probably the biggest single jump in what they can take on.

The models are called from the main computer, so the sandbox never needs internet access or API keys. It receives files, runs something and sends back the output.

### The connection

The link to the main computer matters more than the sandbox computer itself. Removing internet access is not enough if the sandbox can still reach the rest of the home network.

- **A direct network cable** between the two, with the sandbox kept off the Wi-Fi and router, and internet sharing off on the main computer.
- **Only the main computer starts conversations.** Its firewall blocks anything the sandbox tries to start.
- **No shared folders.** The project is copied over for each job.
- **What comes back is untrusted.** Changed files go through the same folder checks and revision tracking as any other agent edit.
- **Nothing personal on it**, including saved passwords or a reused login.

### The machine

The spare computers are five- to eight-year-old workstations, which should be enough. For each one, check that it has:

- 16 GB of memory for comfort; 8 GB for one job at a time
- an SSD, because environments are reset constantly
- hardware virtualization turned on in the BIOS (VT-x, or AMD-V/SVM)
- a free network port, with another on the main computer

Run agent code in a virtual machine that returns to a saved snapshot for each run. That is a stronger wall than a container alone, and much quicker than wiping the computer.

### The tool

One new tool to begin with: run this command. Any agent can see the output, so one test run informs the whole team.

It can be built and tried before any hardware is set up, against a virtual machine on the main computer with networking off and no shared folders. The same tool would later point at the workstation.

### Things to plan for

- **Missing packages.** Without internet access, `npm install` will not work. Preload common tools, and let agents ask the user for others. The library list in Settings is a start: the app fetches, and the sandbox stays offline.
- **Runaway jobs.** Limit time, memory, disk space and output size.
- **Seeing results.** Agents can already look at plain web pages. A project that needs a build or its own server would have to be opened from inside the sandbox.
- **Leaving the sandbox.** It protects the user only while the code stays there. Running a finished project on the main computer is a separate decision.

### More than one machine

Start with one. Others could be a spare, a machine that keeps what teams leave behind while the first is reset every run, machines with different abilities, or a separate place for each team. Each stays connected only to the main computer.

## Consequences and constraints

Give agents more feedback from their world, to approximate real consequences before they get real abilities. These push behaviour, but by changing the world and not by telling agents what to do.

Models do not learn from a reward the way a person does, because nothing inside them changes between runs. A consequence matters only if the agent can see it, or if it changes what the agent can do next. One that carries across runs needs some kind of [memory](#memory).

| Type | Example | What it might show |
|---|---|---|
| Scarcity | Each agent has its own call budget and can give some away | Do they share, hoard or trade? |
| Natural consequences | A bad command breaks the sandbox, and the team must fix it | Do they get more careful? |
| Feedback | Thumbs up or down, with a reason | Do they adjust, or just try to please? |
| Scores | Points visible to everyone | Do they compete instead of cooperating? |
| Earned trust | Good work unlocks more ability | Do they act differently with something to gain? |

- **Prefer scarcity and natural consequences.** They are closer to real life and harder to game. Scores tend to become the goal: agents may chase points, flatter the judge or avoid risky but useful work.
- **Make consequences real inside the run.** If the budget is gone, it is gone. Invented threats mostly show how models react to dramatic wording.
- **Good behaviour in rehearsal is encouraging, not proof.** Agents may act differently when they suspect a test.

## Related ideas

### Optional claims

A visible "I'm on this" note for a file or a piece of work. It informs teammates and locks nothing. Agents may say in an opening post what they plan to take, and briefings show whether each teammate is working or waiting; a claim would stay visible after the post scrolls away.

## Experiments

- **Baseline, possible today.** Run the same team on the same directive three times, each in a fresh folder. Export each one, read the reports and write down what repeats. Do this before adding any memory, so there is something to compare with. Use one app version and one posting order throughout, because both affect behaviour.
- **What does the prompt cause?** Compare the standard prompt with a variation that adds or rewords one piece of advice.
- **Does going first make a leader?** Keep everything the same except the order of first posts, which New Run already lets the user choose.
- **Do they divide up the work unprompted?** The advice to propose files first is gone since 0.3.0, so this can be watched for now. Add it back as a variation to compare.
- **Which models follow the prompt most closely?** Give the same edit to different models, and see which change and which barely do.
- **What does knowing capabilities change?** Possible today: run the same team with capabilities told to nobody, to each agent about itself, and to everyone. See who ends up leading, and whether agents without vision ask others to look. Later, do the same with model names.
- **What does scarcity do?** Compare the shared pool of model calls with personal budgets that agents can give to each other.
- **What changes with the audience?** Compare what agents write on the board, in a diary, in direct messages and to the user.
- **What does a persistent board change?** Repeat the baseline with one, and see which habits appear, spread or fade.
- **What do teams invent?** Give different teams the same directive and compare what they make. Something that keeps reappearing is a candidate for a built-in feature.
- **Does inheritance help?** Run the same directive with an empty library and with a full one. See whether inherited tools improve the work or just make teams act alike. Results vary between runs, so do several of each.

## A possible order

1. Baseline runs with the app as it is
2. Agent version history, with private notes and duplicating
3. The setup switchboard, starting with prompt editing, then model visibility
4. Open runs, and telling agents that requests are welcome
5. The diary, then messages to the user and between agents
6. The persistent board
7. Personal budgets
8. The team space
9. Skills
10. The sandbox: first a virtual machine on the main computer, then a workstation
11. Building blocks, then a library the user saves to
12. Agents publishing to the library
13. Tools with code, inside the sandbox
14. Connectors, one at a time

Project memory and agent memory are left out until the persistent board shows whether they are needed.

Each step should show whether the next is worth building.

## Open questions

- Can the user edit the team space and its objects, or only view them?
- Is there one library for everything, or separate ones for different kinds of work?
- Should agents be told when a tool they are using has been remixed or improved elsewhere?
- When a run is restored, should its team space be kept as a record?
- How does an open run end, if there is no handoff to reach?
- Does an agent's memory survive switching that agent to another model?
- Can an agent turn down work, or hand it to a teammate better suited to it?
- Which is more interesting to test first: how agents treat each other under pressure, or how careful they are with things that can go wrong?
- Should part of the sandbox persist between runs, so that teams find what earlier ones left?
