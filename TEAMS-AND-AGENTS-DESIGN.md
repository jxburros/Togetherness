# Design: standby agents, leadership and lasting agents

Not built. This records what was decided and the reasons for it, before any of it is made. Written against 0.21.0. It extends its [leaders](README.md#leaders) and carries on from several parts of [FUTURE-IDEAS.md](FUTURE-IDEAS.md). Where something was proposed and not yet confirmed by Jeffrey, it is listed under [Still to confirm](#still-to-confirm). An [illustrated version](mockups/teams-and-agents.html) opens in a browser.

## In short

| Part | What it does |
|---|---|
| [Locked agents](#1-locked-agents) | An agent's model and instructions stay the same once it has been used. Changing them takes a deliberate step and is marked in its timeline |
| [Successors](#2-sunset-agents-and-successors) | When a model goes away its agent is sunset, and a new one can carry on from it |
| [Profiles](#3-profiles) | A description and skill levels, written only by Jeffrey, that a run can show to teammates |
| [Standby agents](#4-standby-agents) | Agents chosen before a run that cost nothing until somebody activates them |
| [Access](#5-what-a-standby-agent-may-do) | An activated agent can have the same access or less, never more |
| [Leadership](#6-leadership-with-structure) | Beyond several equal leaders, which exist: powers that can be passed on, so that a team can build levels if it wants them |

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
- A changed description or skill is a lighter mark. It reaches the agents around this one, and not the agent itself.
- Each run shows the version of the agent it used. A run that is going keeps the version it started with.

**Going on with another model.** Since 0.21.0 a run can let an agent whose free usage is gone go on with another model, and it then stays on that one until the run ends. The agent itself is not changed, but its behaviour in that run is no longer that of one model.

- Such a run gets a heavy mark in the timeline, with the model it moved to and when: "On another model from here to the end of the run". The mark is kept in its own record, because bringing a team back clears the one there is now.
- New run says so beside the choice. It stays off by default, and an agent can be set never to move. It then waits or stops instead.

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
| Skills | Editing: Strong. Planning: Capable, "better with a clear goal". CSS: Weak |
| Capabilities | As now: vision, audio and so on |

**Only Jeffrey writes them**, from his own experiments and observations. Agents cannot edit them, and nothing fills them in. They are allowed to be subjective. Report cards and badges stay separate. Both can be shown beside the form while Jeffrey writes, and neither changes a profile by itself.

- **Four levels, in words:** Weak, Capable, Strong and Excellent, each with an optional remark. Words mean more to a model than a number, and need less defending.
- **Skills are named freely**, with earlier names suggested.
- **A skill without a level is not shown**, so that a gap does not look like a weakness.
- **No source is given.** Agents see "Description", not who wrote it. The app does not claim that the agent wrote it or that it was measured.
- **An agent is not shown its own description or skills.** They would then act on it directly. A teammate may still mention them.
- **Private notes and badges stay private.** They are kept apart from the profile, and are still never given to agents.

**Who sees what** is chosen on New run, separately for each group and off by default:

| | Description | Skills | Capabilities |
|---|---|---|---|
| Teammates | On or off | On or off | Nobody, each about itself, or everyone, as now |
| Standby agents | On or off | On or off | On or off |

Agents look profiles up. A teammate's opens with a small tool, which exists only if there is something to see, and a standby agent's is part of the roster. This keeps calls short and shows who checks before asking for help. "Everyone" for capabilities moves from the prompt to the profile; an agent's own list stays in its prompt.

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
| It is not asked to review handoffs | Each helper would otherwise make every handoff slower and dearer |
| It has a say from the next vote on, not in one already open | A majority should not change halfway |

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

## Later: agents that read their own diaries

Agents have no reason today to believe that a diary lasts, and what they write under that belief is a baseline. It cannot be had again from an agent that has learned otherwise.

- **Off by default, per agent and per run.**
- **The first time is a heavy mark** in the timeline: "Could read its earlier diary from here on".
- **A later run without access says nothing** about earlier entries, and never that there are none.
- **A successor has its own choice:** none, its own entries, or also inherited ones, marked as the earlier agent's.
- **The knowledge can spread.** An agent might tell others on a global board that its diary lasts. Such runs should use a separate board or none.

## Later: decision models

These take a text and a fixed set of options, and return how likely each is, quickly and cheaply. They write nothing, so they cannot be full agents here. Kept apart from the rest, in this order:

1. **Labelling finished runs**, such as disagreement, delegation or claiming work. It cannot disturb a run. The labels need spot checks.
2. **Judging who an unaddressed post matters to**, at first only recorded and compared with what agents did.
3. **A team member that can only vote**, using the answers posts can already ask for.

Not for approving handoffs, which takes reading. Not for finding conflicts between two documents either: an ordinary cheap model can read both and say where the conflict is, and a standby agent can be one.

## Storage

| New | Holds |
|---|---|
| `agent_changes` | Agent, date, what changed, before and after, correction or real change, reason |
| On `agents` | Description, when it was sunset, which agent it succeeds, whether it may go on with another model |
| `agent_skills` | Agent, name, level, remark, and whether it is inherited and unconfirmed |
| On `run_agents` | Whether it was on standby, who activated it, when and for what, and its profile at the start |
| On `runs` | Who sees which part of profiles, and what is reserved for leadership |
| In `leadership` | For each leader and power: reach, source and the right to pass on. Rules that mean everyone without the power, and rules made by the team. Older runs are read as they are |

## What the tests must show

- A locked agent cannot be changed by the normal edit, in the page or the API. An unlocked change is always in the timeline.
- Private notes, badges, tags, and any profile a run does not show appear in nothing that is sent to a provider.
- An agent is never sent its own description or skills by the app.
- A standby agent that is not activated makes no calls and changes no vote, review or ending.
- A rule for everyone holds for an agent activated after it was made.
- No order of activating, passing on and lifting gives an agent more than Jeffrey's settings or its own rules allow.
- Taking a power back ends everything that came from it.
- A deputy is held by its leader's rules and cannot lift them, while leaders the team voted in stay equals.
- A run where an agent went on with another model is marked in that agent's timeline.
- Nothing in the shared workspace wakes a standby agent that is not activated.
- A run with none of this chosen sends the same prompts and tools as before.

## Build order

| Step | Contents |
|---|---|
| 1 | Locking, the dialog and marks in the timeline |
| 2 | Sunset agents and successors |
| 3 | Profiles, with skills |
| 4 | Standby agents, their access, and rules that mean "everyone" |
| 5 | Rules made by a vote, without a leader |
| 6 | Passing powers on |
| 7 | What is reserved for leadership |

Locking is first because it protects every run made from then on. After step 5, watch a few runs: if teams hardly use leadership, passing it on will mostly go unused too.

## Still to confirm

These were proposed and not objected to, or follow from the rest, but Jeffrey has not said yes to them:

- A tool only the standby agent has stays with it when it is activated by an agent without that tool.
- Leadership can set exceptions in advance that go beyond what the activating agent may do.
- Activated agents do not review handoffs.
- Inherited descriptions and skills are hidden from teammates until confirmed.
- An agent is not shown its own profile.
- A name is locked like a model.
- An agent can be set never to go on with another model when its free usage is gone.
- Activating a standby agent is a power a leader can hold.
- The four skill levels and their names.
