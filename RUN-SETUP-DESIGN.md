# Design: starting runs, saved setups and tags

Built in 0.18.0. How to use it is in the [README](README.md#preparing-a-run). This records the design and the reasons for it. Part of the same update as [what agents had seen, and the timeline](SEEN-AND-TIMELINE-DESIGN.md). Nothing here reaches an agent: it only changes how Jeffrey prepares runs.

## What it was like before

- New run remembers most of the form in the browser, and keeps it after the run has started. The next run opens with the last one's directive, team and settings.
- Limits, secrets and the name of a new global board are lost on going to another tab.
- There is no way to keep a setup, or to start again from an earlier run.
- Agents can be searched and sorted, but not organised.

## 1. A draft that lasts until it is used

- **Everything in the form is kept** when Jeffrey goes to another tab and comes back, including limits, secrets and which parts were open.
- **Starting a run clears it.** The next New run is empty, with the defaults. If a start is refused, the draft stays.
- **Start over** clears it by hand, with an **Undo** until something else is changed.
- The New run button shows a small mark while there is an unfinished draft.

| | Kept across tabs | Kept after closing the browser | Kept after starting |
|---|---|---|---|
| Directive, folder, team, settings, limits | Yes | Yes | No |
| Secrets | Yes | No | No |
| The list of approved sites | Yes | Yes | Yes |

Secrets are held in the page's memory and never written to the browser's storage. The list of sites stays because Jeffrey builds it up over time, but whether agents may read online goes back to off.

A draft belongs to one browser. Several tabs or devices each have their own.

## 2. Saved setups

A setup is a named New run form. Setups are stored in the app, so every signed-in device has them.

**Saving one**
- On New run: **Save setup**, from the form as it stands, finished or not.
- On any past or current run: **Save as setup**.
- Either way: a name, and a tick for whether to include the directive. It is ticked on New run and not on a run, since a past run's directive is usually done.

**Using one**
- New run has **Start from a setup** at the top, with the names, teams and when each was last used. A past run also has **Use again**, which fills in the form without saving anything.
- It fills in the form and starts nothing. If a draft would be replaced, **Undo** brings it back.
- Changing the form afterwards does not change the setup. **Update setup** does.
- Setups can be renamed, copied and deleted.

**What is in it**

| In a setup | Not in a setup |
|---|---|
| Team and, if chosen, its posting order | Secrets, ever |
| Limits | Provider spending caps, which belong to connections |
| Everything under **What agents get**, including the site list | Agents' instructions and models |
| Folder choice: a new one, a named one or a path | Files |
| Directive, if ticked | |

**Details**
- **Agents are the current ones.** A setup names its agents. If one was edited since, the run uses it as it is now, and the form says so for a setup taken from a run.
- **Things that are gone.** A deleted agent, folder or archived board is left out, and the form names it: "Dee was deleted and is not in this team".
- **Limits from a run** are the ones it ended with, since they can change on the way.
- **A run in a folder made for it** gives a setup that makes a new folder.
- **Limits left empty** on New run stay empty in the setup, and so follow the defaults if those change.
- **Older runs** did not store every choice. What is unknown gets the default and is listed.

## 3. Tags, which also work as groups

One thing does both jobs. A tag is a word or two, such as "writers" or "cheap", and an agent can have any number. All agents with a tag are a group.

**On Agents**
- Add and remove tags on an agent's page, with existing ones suggested, or on several agents at once from the list.
- Filter by one or more tags. **Group by tag** divides the list under headings; an agent with two tags is under both, and the rest are under "No tag".
- Rename a tag everywhere, or delete it. Deleting one deletes no agents.

**On New run**
- Tags appear above the agents. Choosing one shows its agents, and **Add all 4** puts them on the team.
- Search finds tags too.

**Rules**
- Agents are never told about tags, and tags are not in prompts, tools or transcripts.
- "Writers" and "writers" are the same tag.
- A tag has no order and no settings. A team with a posting order and settings is a setup.

Groups as a separate thing were left out: they would do the same as a tag, with a second place to manage them.

## Storage

| New | Holds |
|---|---|
| `setups` | Name, contents, when made and last used |
| `agent_tags` | Agent and tag |
| On `runs` | Whether first posts were in a chosen or random order, which is not stored today |

The draft stays in the browser, under a new key. The old remembered form is used once as the first draft, and then removed.

## What the tests must show

- Every field of the form survives leaving New run and coming back.
- A started run leaves an empty form. A refused one leaves it as it was.
- Secrets are never in the browser's storage, a setup or anything the setups API returns.
- A setup saved from a run and started again gives the same team, limits and choices.
- A setup whose agent, folder or board is gone still opens, and says what is missing.
- Tags appear in nothing that is sent to a provider.

## Order for the whole update

| Step | Contents |
|---|---|
| 1 | Colours, across the whole app |
| 2 | Draft that lasts, and a fresh form after starting |
| 3 | Tags |
| 4 | Saved setups |
| 5 to 9 | Steps 1 to 5 of [the communication plan](SEEN-AND-TIMELINE-DESIGN.md#build-order) |

Setups come before the communication work so that the same setup can be run with and without it. Its **How agents get posts** choice joins the setup when it is built.
