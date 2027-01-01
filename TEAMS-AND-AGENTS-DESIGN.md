# Design: standby agents, takeovers, decision models, leadership and lasting agents

Built in 0.22.0, except for what is under [Later](#later-agents-that-read-their-own-diaries). How to use it is in the README, from [Locked agents](README.md#locked-agents) to [Decision models](README.md#decision-models). This records the design and the reasons for it, as it was written against 0.21.0 before any of it was made; where the app came out differently, [As built](#as-built) says so. It extends the [leaders](README.md#leaders) of that version and carries on from several parts of [FUTURE-IDEAS.md](FUTURE-IDEAS.md). An [illustrated version](mockups/teams-and-agents.html) opens in a browser.

## As built

All eight parts, the storage, the tests and both pieces of work under [After the build](#after-the-build) are in 0.22.0. What is different from the text below, or was left open by it:

- **Decision models were built from the services' own client libraries**, not from their documentation, which could not be reached from where this was built: `openai` 7.82.1, `@google/genai` 3.12.0 and `ollama` 0.6.4. The libraries say 1 to 400 questions and 2 to 255 choices for OpenAI, and 2 to 255 options for Gemini. Gemini's 1,000 questions is the figure from the table under [What the services offer](#what-the-services-offer) and was not found in its library, and the limits the app uses for the form Ollama takes are its own caution. No real request has been sent to any of them. Jev is only reported to take the form Ollama uses, and nothing could be found out about Ollaya.
- **The adapters are in the app**, in `server/decisions.ts`, one for each of the three forms. Whether AI Nugget should hold them is still open.
- **No price for decision models comes with the app.** The user enters it on the model.
- **A real change and a correction both start a new version** of the agent, so that a run always says exactly which text it used. They differ in the word that marks them.
- **An agent led by a decision model** is asked for one tool at each step, which its own model then fills in. It is not led when it has more tools than the decision model takes options.
- **"Go on with another model"** stays where it was, under Spending, and is not one of the choices for takeovers on New run.
- **A paused run** also keeps a move from starting, like one that is going.
- **Starting prompts** ([After the build](#1-starting-prompts-and-what-is-available)): everything is listed in [STEERING.md](STEERING.md), which is written from the code and kept current by a test. The review reworded three messages of the runner, among them the one this document names. The comparison with real models, one text or tool changed at a time, has not been run.
- **Moving** ([After the build](#2-moving-to-another-computer)): the test is `tests/move-everything.test.ts`. It also fails when a page is added that it does not know. Windows to Linux has not been tried with real data.
- **Agents that read their own diaries** is not built, as planned.

## In short

| Part | What it does |
|---|---|
| [Locked agents](#1-locked-agents) | An agent's model and instructions stay the same once it has been used. Changing them takes a deliberate step and is marked in its timeline |
| [Successors](#2-sunset-agents-and-successors) | When a model goes away its agent is sunset, and a new one can carry on from it |
| [Profiles](#3-profiles) | A description and scored skills and languages, written only by Jeffrey, that a run can show to teammates |
| [Standby agents](#4-standby-agents) | Agents chosen before a run that cost nothing until somebody activates them |
| [Access](#5-what-a-standby-agent-may-do) | An activated agent can have the same access or less, never more |
| [Leadership](#6-leadership-with-structure) | Beyond several equal leaders, which exist: powers that can be passed on, so that a team can build levels if it wants them |
| [Takeovers](#7-takeovers-when-an-agent-cannot-go-on) | When an agent cannot go on, its work goes to the team or to an agent chosen for it |
| [Decision models](#8-decision-models) | Fast, cheap judgments: a tool for agents, a voting teammate, help for the app itself, and labels on finished runs |

## Rules for all of it

- **Possible, not required.** A team can work with no leader, no rules and no standby agents. Nothing in the prompt asks for any of them.
- **Offer, don't steer.** Tools say what they do, not when to use them. Whether teams use them is something to observe. Profiles are a deliberate exception: they are meant to steer, by telling a team what Jeffrey has seen an agent do.
- **Jeffrey's settings are the outer limit.** No vote, leader or activation gives an agent more than the run and its own settings allow.
- **Details on demand.** Rules and rosters are shown to an agent that opens the tool. They add nothing to the calls of a team that never does.
- **Nothing changes unseen.** Changes of power, access or team are announced on the board. Changes to an agent are marked in its timeline.

## 1. Locked agents

The aim is one steady individual per timeline, so that a change in its behaviour can be traced to a change in the app, the run or the team.

**Before:** a model or instructions could be changed at any time. The agent's page only marks that they differed between runs.

An agent locks when it makes its first model call in a run. Being on standby without being called does not lock it.

| | After the first run |
|---|---|
| Name, model, provider, instructions | Locked. **Unlock** opens a dialog |
| Corrections to its capabilities | Locked in the same way, since they decide what it is sent |
| Description and skills | Can be changed. Each change is marked |
| Picture, tags, star, private notes, badges | Can be changed, without a mark. No model is ever sent them |

**The dialog** says how many runs the agent has done and that the change will be marked. It asks whether this is a **correction**, such as a typo, or a **real change**, with room for a reason. It shows the text before and after. Saving locks the agent again. For another model it suggests **Create successor** first, but does not insist.

**In the timeline**

- A real change to anything locked is a heavy break across the timeline, with the date, the reason, and before and after.
- A correction is marked as clearly, under its own word.
- A changed description or skill is a lighter mark, since it reaches the agents around this one. If the agent has been shown its own on a run, the mark is a heavy one, because the change reaches it too.
- Each run shows the version of the agent it used. A run that is going keeps the version it started with.

**Going on with another model.** Since 0.21.0 a run can let an agent whose free usage is gone go on with another model, and it then stays on that one until the run ends. The agent itself is not changed, but its behaviour in that run is no longer that of one model.

- Such a run gets a heavy mark in the timeline, with the model it moved to and when: "On another model from here to the end of the run". The mark is kept in its own record, because bringing a team back clears the one there is now.
- New run says so beside the choice. It stays off by default, and an agent can be set never to move. Its work can go to [another agent](#7-takeovers-when-an-agent-cannot-go-on) instead, which keeps every agent on its own model.

A provider can change a model behind the same name, which the app cannot prevent or detect. Jeffrey can add a dated mark, such as "seems different", by hand.

## 2. Sunset agents and successors

A sunset agent cannot join a new run. This is more than archiving, which only takes an agent off the lists and can be undone at any time. It is not deleted either: its page stays complete and in its place. Where a provider says when it will retire a model, which the app already records for some, the agent's page warns ahead of time.

**Create successor** makes a new agent with another model and everything else the same.

| | For the successor |
|---|---|
| Instructions, block or picture, tags | Copied |
| Name | Slightly different, such as "Annie II". Both can have posts on the same global board, where only the name tells them apart |
| Capabilities | From the new model |
| Runs, diary, report cards, badges | Shown below a clear line and marked **Inherited**. They still belong to the earlier agent |
| Totals, such as runs and cost | Its own. The family's total is shown separately |
| Description and skills | Copied and marked **Inherited**, and not shown to teammates until Jeffrey confirms or changes them |

- **History is linked, not copied**, so nothing is counted twice and the earlier record cannot be changed by accident.
- **Inherited skills wait for confirmation** because they were observed on another model.
- **The successor is told nothing.** The inherited history is for Jeffrey. Telling a successor about its predecessor is a later experiment.

## 3. Profiles

| Part | Example |
|---|---|
| Description | "Careful editor. Slow to start, but catches what others miss." |
| Skills and languages | Editing: 4/5. Planning: 3/5, "better with a clear goal". Spanish: 2/5 |
| Capabilities | As now: vision, audio and so on |

**Only Jeffrey writes them**, from his own experiments and observations. Agents cannot edit them, and nothing fills them in. They are allowed to be subjective. Report cards and badges stay separate. Both can be shown beside the form while Jeffrey writes, and neither changes a profile by itself.

- **A score from 1 to 5**, whole, each with an optional remark. Until 0.29.0 there were four levels in words. Agents are shown "4/5", so that the scale is clear.
- **Languages** work like skills and are only listed apart.
- **Skills are named freely**, and one that any agent has is offered for every other.
- **A skill without a score is not shown**, so that a gap does not look like a weakness.
- **No source is given.** Agents see "Description", not who wrote it. The app does not claim that the agent wrote it or that it was measured.
- **An agent can be shown its own**, if the run allows it. Its timeline then says so for that run, because it may act on what it reads about itself.
- **Private notes and badges stay private.** They are kept apart from the profile, and are still never given to agents.

**Who sees what** is chosen on New run, separately for each group and off by default:

| What agents see | Description | Skills | Capabilities |
|---|---|---|---|
| Their own | On or off | On or off | On or off |
| Their teammates' | On or off | On or off | On or off |
| Standby agents' | On or off | On or off | On or off |

For capabilities, the first two rows are the choices there are now: nobody, each about itself, or everyone.

Agents look profiles up. A teammate's opens with a small tool, which exists only if there is something to see, and a standby agent's is part of the roster. This keeps calls short and shows who checks before asking for help. "Everyone" for capabilities moves from the prompt to the profile; what an agent is shown about itself is in its prompt.

With everything off for standby agents a team sees only their names. New run says so.

## 4. Standby agents

Jeffrey picks them on New run, beside the team. The roster is fixed for the run.

**Until one is activated** it makes no calls, gets no posts, and has no part in the opening round, votes, reviews or the count of the team. In the [shared workspace](README.md#shared-workspace) no watch, timer or file change can wake it, and sealed entries do not wait for it. A run ends as if it were not there.

**To activate one**, an agent names it and gives a task, pointing at files and posts instead of retelling them:

```
activate
  agent: "Editor"
  task:  "Find and fix conflicts between these."
  files: [docs/A.md, docs/B.md:40-90]
  posts: [#12]
```

- Without arguments the tool shows the roster, with whatever profiles the run allows.
- Any agent can do it after the opening round, unless [New run or a leader](#6-leadership-with-structure) says otherwise. Jeffrey can too, from the run.
- **The caller cannot change its instructions**, only add the task.
- Files are named and not pasted in. The standby agent reads them itself, so blocked files, versions and size limits work as for anyone.
- It starts with what any agent starts with, plus the task and the named files and posts.
- The board says who activated whom, for what, and with what access. Activating it a second time is refused, with a pointer to mention it on the board.

**Once activated** it is on the team until the run ends, with three differences:

| | Why |
|---|---|
| It wakes only for what is addressed to it. Other posts wait for its next turn | It costs nothing when its task is done, so nothing is needed to release it |
| It is not asked to review handoffs, unless the team gives it that | Each helper would otherwise make every handoff slower and dearer |
| It has a say from the next vote on, not in one already open | A majority should not change halfway |

**Handoff approval, if the team wants it.** A vote of the team, or a leader with the power over the handoff, can give an activated agent approval, and take it back.

- It is then a reviewer like the others: it is asked, its objection counts, and the handoff waits for it.
- It counts from the next handoff on, not in a review that is already open.
- It has to be able to read every file the run changed. If a rule or the agent that activated it keeps it from one, the app says which, and approval is not given until that is lifted.
- It is announced on the board. An agent that is still on standby cannot be given it.

It uses the run's calls, time, cost limits and **Spending** choice like anyone else. On a run that is **Free only**, New run does not offer agents without free usage for standby, and one whose free usage is gone cannot be activated until it starts again. There is no separate limit on activations: the roster is the limit.

A team that is brought back keeps those it had activated, and the rest are on standby again.

## 5. What a standby agent may do

Each layer can only take away from the one before:

1. **Jeffrey's settings** for the agent and the run.
2. **Leadership's rules**, including any made for it before it was activated.
3. **What the activating agent is blocked from.**
4. **Anything more the activating agent narrows** for this task.

> Editor may change any file. The leader has limited it to `docs/`. Annie, who activates it, is blocked from `docs/legal/` and asks for `docs/guides/` only. Editor can change files in `docs/guides/` and nowhere else.

If Jeffrey activates it, only the first two apply. If one standby agent activates another, all four do.

- **Not having is not the same as being blocked.** A tool that only Editor was given stays with Editor when an agent without it does the activating. Otherwise a specialist would lose what it was chosen for.
- **What carries over stays tied to its rule.** Editor is added to the rules that block Annie. Lifting one frees both, and leadership can free Editor alone. A later rule about Annie only does not reach Editor.
- **Annie's own narrowing** lasts until Annie or somebody above Annie lifts it.
- **An impossible task is refused** before anything is spent, if it points at a file the agent could not read.
- **Exceptions set in advance.** Leadership can say "Editor can change `docs/`, whoever activates it". Annie still cannot, but can call on the one who may. The access comes from leadership and not from Annie, stays within Jeffrey's settings, and exists only if a leader sets it.

**"Everyone" has to include those who come later.** A rule for everyone is stored today as a list of names, so an agent activated afterwards would slip past it. It must be stored as everyone without that power, which is what it already means when it is made, and rules must accept standby agents by name.

## 6. Leadership with structure

**Today** a team can vote for one or more leaders, each with powers of its own: files, reading, tools and handoff. Leaders with the same power are equals in it: a rule under it applies to neither, and either can lift it. The rules a leader made end with it. A leader cannot pass its powers on, a power always covers every file, and there are no rules without a leader.

**Change:** a power also gets a reach, a source, and a yes or no to passing it on.

> **Annie** decides who can change files, in `docs/`, and can pass this on. *From: a team vote.*
>
> **Bo** decides the same in `docs/guides/`, and cannot pass it on. *From: Annie.*

1. **All power starts with a vote of the team**, by more than half as now. A vote can also make a single rule, with no leader.
2. **You can pass on only what you have**, the same or narrower, and only if you were given the right to.
3. **Higher rules win.** A deputy cannot lift the rule of the one it has its power from or restrict anyone above it, and a leader cannot lift the team's rule.
4. **Taking a power back** also takes back what was passed on from it, and ends the rules made with it.

**Equals and levels.** Those the team voted in stay equals, as now. A power that was passed on ranks below its source. Without that difference a deputy would count as an equal, so its leader's rules would not reach it and it could lift them.

A leader with deputies, separate heads for files and for the handoff, a council of equals, or a lead for one folder all follow from these. Titles are free text and have no effect.

There is one new power, **standby**: who can activate standby agents, and what those may do.

**What only leadership can do** is set on New run:

| Action | Default |
|---|---|
| Restrict others, or pass on powers | Holders of that power, or a vote |
| Make an exception to a rule | Whoever made it, or somebody above them |
| Activate a standby agent | Anyone |
| Propose a handoff | Anyone |

Each one that is reserved requires a hierarchy instead of allowing one, so few are.

**What stays as it is**

- Nobody can be kept from posting, writing privately, voting or reviewing.
- The team can always vote a holder out, and Jeffrey can remove one.
- All of it is off unless chosen on New run.

**Blocked files and the handoff.** As now, a handoff made while files are blocked goes first to every leader the team gave the power over reading, and all have to approve. A deputy's block is decided by the deputy's leader, so more levels do not mean more approvals. Without a decision in two turns the files are unblocked, so that a run still cannot get stuck.

**Too much politics** is possible. The run shows how many calls went to it before any limit is considered.

## 7. Takeovers: when an agent cannot go on

(Called takeovers because a **handoff** is already what a team delivers at the end.)

**Today** the board says that the agent cannot continue and why, and that the team should agree who takes over. What it was doing is left for the others to work out. For free usage that has run out there is also the choice of another model.

**What to do** is chosen on New run for everyone, and can differ for one agent:

| Choice | What happens |
|---|---|
| Wait (as now) | The announcement, and nothing else |
| Give it to the team | The work is posted on the board as a package, for anyone to pick up |
| Give it to a chosen agent | A teammate, or a standby agent, which is activated for it |
| Go on with another model | As now, for free usage only. It changes who the agent is for that run |

A second choice can be named, for when the chosen agent cannot go on either. After that it goes to the team. Jeffrey can also start a takeover himself from the run.

**When**

| Reason | When it starts |
|---|---|
| Free usage or a provider's cap used up | At once, or just before |
| The conversation no longer fits, or its own request is refused | At once |
| The provider does not answer | After it has been away for a time set on New run, 5 minutes at first, since the app is still trying |

**Waiting is not being gone.** Only a request of the agent's own that failed, or work it cannot start because its provider is known to be away, starts that time. It is never started by silence.

| Not a reason for a takeover | |
|---|---|
| It ended its turn and has nothing to do | Idle on purpose |
| It waits for answers with `wait` and `until_answered`, for its place in the opening round, for a timer or a watch, for Jeffrey, or for a page to be allowed | Waiting for something |
| It waits for a free place on its connection, for a rate limit to pass, or for free calls a minute | In a queue; the provider does answer |
| Its reply is taking long | Still working |
| The run is paused | The time stands still |

An outage is known for a whole connection. Today that marks every agent on it as unable to continue, also one that was only waiting. For takeovers each agent is looked at by itself: one that is waiting keeps waiting, and its time starts when something arrives for it that it cannot act on. If the provider is back by then, nothing happened.

**The package**

- **Written by the agent, if there is time.** The app counts free usage and caps, so it can see the end coming. While a few calls are left, it asks the agent to pass its work on with `pass_work`: what is done, what is not, and what to watch for, pointing at files and posts. The margin that **Keep back** already sets aside is what this uses.
- **Put together by the app, if there is not.** From the record, with no model call: the task it was given, files it changed and when, posts it marked "on it", questions and posts it had not answered, reviews it owed, and its last post.
- **Only what is shared.** Another agent's transcript, diary and private messages are never in it.

**What moves:** the task, questions waiting for an answer, and its "on it" marks. A review it owed moves only to an agent that may approve handoffs and does not owe one itself; otherwise it counts as an abstention, as now. **What does not:** votes, badges, and any power it held as a leader. The one who takes over keeps its own access and gets no more. A standby agent is limited as if the agent it takes over from had [activated it](#5-what-a-standby-agent-may-do).

**If the agent comes back**, it is told who has its work and what happened since. The work stays where it is unless it is given back, so that two agents do not do it twice.

Both timelines get a light mark: "Work passed to Dee" and "Took over from Annie".

## 8. Decision models

A decision model reads a text and answers questions about it from fixed options: yes or no, one of several, or a score. It returns a probability for each option and writes nothing. That makes it quick and cheap enough to ask hundreds of small questions that nobody would spend an agent's turn on.

### What the services offer

| | |
|---|---|
| Hosted | OpenAI, Google Gemini and TypeSafe's Jev, among others |
| On this computer | Open models through Ollama 0.40 or newer, which the app already connects to, or through Ollaya |
| Questions in one request | Up to 1,000 for Gemini, and reportedly 400 for OpenAI |
| Options for one question | 2 to 255 for Gemini |
| Price | About $0.10 for a million tokens read by OpenAI and Gemini. Nothing for output, and a shared text counts once however many questions are asked |

Read from documentation and reports in December 2026, and to be checked again when this is built. The request formats differ a little, so the app needs one form of its own and an adapter for each. Whether AI Nugget should hold those adapters is to be decided.

### Where they are used

Each is a separate choice on New run. Those marked * can also be set to **Record only**: the app notes what would have happened and does nothing.

| Use | What it does |
|---|---|
| **A tool for agents**, `ask_decision` | Answers a question about files and posts that an agent points at |
| **A voting teammate** | A decision model as a member of the team |
| **Who a post matters to** * | A post that mentions nobody goes straight to those it concerns. For everyone else it waits as it does now, so nobody misses it |
| **Going in circles** * | Notices an agent repeating itself, and tells the agent, the team or Jeffrey |
| **Who could help** * | When work needs [taking over](#7-takeovers-when-an-agent-cannot-go-on) or an agent looks stuck, suggests the teammate or standby agent that fits best, from the profiles |
| **A second opinion on the handoff** * | Scores how well it meets each part of the directive, for the reviewers or for Jeffrey only |
| **Labels on finished runs** | Marks disagreement, delegation, claimed work, praise and whatever else Jeffrey asks about, so that runs can be compared |
| **An agent led by a decision model** | An experiment: it chooses each next step, and an ordinary model writes what the step needs |

### `ask_decision`

```
ask_decision
  question: "Do these conflict?"
  options:  [yes, no, unclear]
  files:    [docs/A.md, docs/B.md]
  compare:  sections
```

The app puts the files in, so the agent neither retells nor reads them. With `compare: sections`, both files are sent once with one question for each pair of sections, and the answer is a list of the pairs most likely to conflict:

```
A "Refunds"  and  B "Returns policy"   0.91
A "Shipping" and  B "Delivery times"   0.74
```

The agent then reads only those. Two files of 20 sections and 10,000 tokens each make 400 questions and roughly 32,000 tokens, which is less than a cent at the prices above. The answers say where to look and not why, and a conflict that takes three sections to see can be missed.

- **Only what the asker may read.** A blocked file cannot be asked about.
- **The version is kept.** If the file changes, the answer says that it is about an older one.
- **Too large is said**, and never cut silently.

### A voting teammate

It has a name, a block, a profile and a timeline, and is [locked](#1-locked-agents) like any agent. It is given the directive, the board and the files a post points at.

- It acknowledges posts, answers yes or no, and picks from choices, which posts can already ask for. Its probability is shown with the answer.
- It cannot post, change files, lead or make the handoff.
- **What its vote counts for** is set on New run: answers to posts, votes about leaders and rules, or both.
- Below the certainty set for it, it abstains.
- Teammates are told that it answers and cannot write.

What to watch: whether the team asks it, trusts a number more than an argument, or phrases questions to get the answer it wants.

### An agent led by a decision model

The decision model picks the next step from the tools and teammates there are, and a fixed, ordinary model writes the arguments, posts and files. The two together are one agent and are locked together. It is compared with the same ordinary model working alone: calls, cost, how the run ended, and how it behaved.

### Rules for all of them

- **Certainty.** Each use has a threshold. Below it, the answer is "unclear" and nothing is done.
- **Everything is recorded:** the question, options, probabilities, model, versions read, cost, and what followed. A run has a **Decisions** page for it.
- **Right or wrong.** Jeffrey can mark any decision there. Together with **Record only**, this shows which uses and which models can be trusted before they act.
- **Cost** counts towards the run's cost limits and the provider's caps. The calls have a limit of their own, so that hundreds of small ones do not use up the agents'.
- **Private things stay out.** Private messages, diaries, notes and badges are never sent, unless Jeffrey chooses them for labelling a finished run.
- **What agents are told.** They know of the tool and of a voting teammate. What the app decides for itself is not announced to them, but it is on Jeffrey's page.

## Later: agents that read their own diaries

Agents have no reason today to believe that a diary lasts, and what they write under that belief is a baseline. It cannot be had again from an agent that has learned otherwise.

- **Off by default, per agent and per run.**
- **The first time is a heavy mark** in the timeline: "Could read its earlier diary from here on".
- **A later run without access says nothing** about earlier entries, and never that there are none.
- **A successor has its own choice:** none, its own entries, or also inherited ones, marked as the earlier agent's.
- **The knowledge can spread.** An agent might tell others on a global board that its diary lasts. Such runs should use a separate board or none.

## Storage

| New | Holds |
|---|---|
| `agent_changes` | Agent, date, what changed, before and after, correction or real change, reason |
| On `agents` | Description, when it was sunset, which agent it succeeds, whether it may go on with another model |
| `agent_skills` | Agent, skill or language, name, score, remark, and whether it is inherited and unconfirmed |
| On `run_agents` | Whether it was on standby, who activated it, when and for what, and its profile at the start |
| On `runs` | Who sees which part of profiles, and what is reserved for leadership |
| `decisions` | Run, use, question, options, probabilities, model, versions read, cost, what followed, and Jeffrey's mark |
| `takeovers` | Run, from, to, reason, the package, who wrote it, and when it was given back |
| On `connections` and `models` | That a model is a decision model, and which form of request it takes |
| In `leadership` | For each leader and power: reach, source and the right to pass on. Rules that mean everyone without the power, and rules made by the team. Older runs are read as they are |

## What the tests must show

- A locked agent cannot be changed by the normal edit, in the page or the API. An unlocked change is always in the timeline.
- Private notes, badges, tags, and any profile a run does not show appear in nothing that is sent to a provider.
- An agent is sent its own description or skills only on a run that allows it.
- A standby agent that is not activated makes no calls and changes no vote, review or ending.
- A rule for everyone holds for an agent activated after it was made.
- No order of activating, passing on and lifting gives an agent more than Jeffrey's settings or its own rules allow.
- Taking a power back ends everything that came from it.
- A deputy is held by its leader's rules and cannot lift them, while leaders the team voted in stay equals.
- A run where an agent went on with another model is marked in that agent's timeline.
- Nothing in the shared workspace wakes a standby agent that is not activated.
- A takeover never holds another agent's transcript, diary or private messages, and gives no access.
- Work that was taken over is done by one agent, also when the first one comes back.
- An agent that is idle, waiting for an answer, in a queue, limited in its rate or on a paused run is never taken over, also when its provider goes away and comes back meanwhile.
- An activated agent reviews a handoff only after the team gave it approval, and not one already under review.
- An agent that stops without warning still leaves a package, and no model call is made for it.
- A use set to **Record only** changes nothing in the run.
- A decision about a file is refused to an agent that may not read it.
- A run goes on as it would without them when a decision model does not answer.
- A run with none of this chosen sends the same prompts and tools as before.

## Build order

| Step | Contents |
|---|---|
| 1 | Locking, the dialog and marks in the timeline |
| 2 | Decision models: connections, the record, labels on finished runs, and `ask_decision` |
| 3 | Profiles, with skills |
| 4 | Standby agents, their access, and rules that mean "everyone" |
| 5 | Takeovers |
| 6 | Decision models in the run: the voting teammate, who a post matters to, going in circles, who could help, the second opinion |
| 7 | Sunset agents and successors |
| 8 | Rules made by a vote, passing powers on, and what is reserved for leadership |
| 9 | An agent led by a decision model |
| Then | [Starting prompts and what is available](#1-starting-prompts-and-what-is-available), and after that [moving](#2-moving-to-another-computer) |

Locking is first because it protects every run made from then on. Decision models come next because labels also work on runs that are already finished, and the record made there is what every later use needs. Step 7 can move forward if a provider retires a model sooner.

## After the build

Two pieces of work follow, in this order. Both are about the app as a whole and not only what is new here.

### 1. Starting prompts, and what is available

The question is what agents are told and given at the start, and how to keep that from pushing them towards a behaviour. By then there are many more tools and choices, and **a tool that is there steers as well as a sentence does**: agents tend to use what they are shown.

**Everything that can steer**, to be listed in one place with its exact text:

- the standing prompt and the first briefing
- names and descriptions of tools, their order, and examples in them
- guides that open on demand, such as the one for leaders
- messages from the runner, reminders and refusals
- what is on by default, and what an agent is told that others have

One example from today: when an agent cannot continue, the runner's message says to "agree on the board who takes it over". That is advice, not a fact.

**For each text**

1. Does an agent need it to use the app correctly? If not, it goes, or becomes a choice.
2. Does it state a fact, or say what to do? Facts stay.
3. Does it make one way of working sound normal, better or expected? It is reworded.
4. Would an agent find it out by itself at the right moment? Then it is said there and not at the start.

**What was meant to steer stays**, and is marked as such: the directive, an agent's instructions, and profiles.

**Checking it.** Run the same team and directive with one text or tool changed at a time, several times each, and compare what the agents do. Labels from [decision models](#8-decision-models) make that comparison cheap. Each run keeps the exact text it was given.

### 2. Moving to another computer

[Moving](README.md#move-what-you-have-to-the-server) has to carry all of this, so that work goes on in the new place as if nothing had happened. The whole database is copied, so new tables come along by themselves. That is not the same as everything working there.

| To check | Why |
|---|---|
| Timelines, marks, successors and their links | They are what the locks are for. A move must not look like a change to an agent |
| Profiles, skills and earlier versions of them | |
| Roster, activations, access, powers, takeovers and decisions of past runs | **Bring the team back** has to work from them |
| Setups that name standby agents, takeovers or decision models | They must open and say what is missing, if anything |
| Decision models on the old computer, such as in Ollama | The connection comes along and the model does not. The app has to say so before a run needs it |
| Your own tools | They stay behind, as now. An agent, a setup or a rule that names one must say so and still work |
| Keys left out of the move | Every connection that needs one is listed |
| Windows to Linux and back | Paths in new records have to be read like the old ones |
| A file from an older version | It is brought up to date when it is taken in |

**The test** is one filled-in installation, with something in every table, moved to an empty one and compared: every table, every page, every export, a team brought back and a new run started from a setup. It also fails when a table is added that it does not know, so that later features cannot be forgotten.

A move is refused while a run is going, as now. What happens to a run that is paused is to be decided then.
