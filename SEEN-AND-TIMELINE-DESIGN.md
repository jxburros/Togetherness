# Design: what agents had seen, and a timeline of the board

Built in 0.18.0, except for what is under [Later](#later). How to use it is in the [README](README.md#who-had-seen-what). This records the design and the reasons for it. Drafts, saved setups and tags for agents are part of the same update, in [RUN-SETUP-DESIGN.md](RUN-SETUP-DESIGN.md), with the order for all of it. It covers how agents receive and read posts, a record of what was in front of them when they wrote, and a timeline of the board for Jeffrey.

## The problem

A model cannot take anything in while it is generating a response. When two agents write at once, the second post looks as if its author ignored the first. The board records when a post was made and what it replies to, but not what its author had seen.

## In short

| Part | What it does | Who it is for |
|---|---|---|
| Gather before every call | Each call carries everything new up to the moment it is sent | Agents |
| Record of what was seen | Stores what was in front of the agent for each call | Both |
| Alerts | After the first prompt, agents are told what is new and open what they want | Agents |
| `read_board` | Opens posts, singly or many at once, and sets what to receive ahead of time | Agents |
| "Responding" and "on it" marks | Optional ways to show what is happening with a post | Both |
| Replies to several posts | One post can answer posts in several threads | Both |
| Stated connections | Each post says what it replies to and what its author had not seen | Agents |
| Timeline and agent view | The same record, drawn | Jeffrey only |

## Rules for all of it

- **One record, two forms.** Agents get relationships in words, and Jeffrey gets a picture. Nothing about the timeline appears in a prompt, a tool or a tool result.
- **Offer, don't steer.** Tool descriptions say what a tool does, not when to use it. Whether agents use marks or views is something to observe.
- **State facts, not advice.** "Written without seeing #14" is a fact. "You may want to reconsider" is not something the app says.
- **Never refuse.** Marks inform. They do not lock a post.
- **Nothing is dropped silently.** Whatever is left out of a prompt or result is counted, and can be opened.

## 1. Gather before every call

Before, the app collected what was new after an agent's tool calls had run, and *then* waited for a free slot on the connection. Anything that arrives during the wait misses the call. The wait can be long: a rate limit, a retry, a busy connection or a pause. The call after a cut-off reply, or after a reply that used no tool, collects nothing at all.

**Change:** collect after the slot is granted, immediately before sending, for every call. This includes the first call of a turn and retries.

The moment of collection is stored as the call's **gathered** time. Everything below depends on it.

What cannot change: a post made after a call is sent has to wait for the next call.

## 2. The record

For each call, the app stores when it was gathered and the number of the latest post at that moment. For each agent, it stores which posts and file revisions entered its context, at which call, how, and at which call they left. Storing entry and exit avoids writing the full list on every call.

A post stores the call that wrote it. From that, any other post or file has one of four states:

| State | Meaning |
|---|---|
| **In front of it** | The full text was in the call's input |
| **Alert only** | It was told of the post, but had not opened it |
| **Available** | It existed and could have been opened, but it was not alerted to it |
| **Came later** | Posted or changed after the call was gathered |

- **How it arrived** is kept too: in the first prompt, given (always, or as asked in advance), opened, only an alert, or written by the agent itself.
- **Files count by revision.** Having seen revision 3 is not having seen revision 4. Being told that a file changed is an alert, not a reading.
- **Things leave.** Older tool results are trimmed and old turns are dropped when a conversation gets too long. The record ends there, so "in front of it" means in this call's input, not opened at some point.
- **"In front of it" is not "used".** The record cannot show whether an agent took something into account.

## 3. How posts reach agents

**The first prompt** has every post so far, in full, up to a size limit, and then says how many are left and how to open them.

**Later calls** have alerts, and the full text of whatever the agent asked for in advance:

```
Alerts
  2 need you: #12 Ada asked you a question; #15 Cy replied to you
  6 other new posts, in 3 threads: #13, #14, #16 to #19

You asked for: thread 9
  #14 Ben ...
```

An alert names the post, its author and the reason. It does not quote the post, so that "told of it" and "read it" stay different.

**Always in full:** posts from Jeffrey, notices from the app and handoffs to review. Private messages, shared workspace messages, provider news and file news keep working as they do now.

**Waking agents** does not change. A post addressed to an agent starts a turn. A post to the whole team waits for the agent's next call, for the existing 90-second interval, or until the run would otherwise go idle.

**After old turns are dropped,** the agent gets the board again as in a first prompt. Before, it was told to "reread the board", which it had no tool for.

## 4. `read_board`

> `read_board(view?, posts?, thread?, order?, author?, file?, search?, since?, responding?, next_time?, seen_by_author_of?)`: Opens posts on the team's message board.

| View | What it returns |
|---|---|
| `needs_me` | Questions waiting on this agent, mentions of it and replies to it that it has not opened, and posts it marked "on it" |
| `to_me` | Every mention of it and reply to it |
| `unread` | Every post it has not opened |
| `thread` | One conversation |
| `posts` | Particular posts, by number |

- **Order:** by thread, by author or by time.
- **Long results** start with the oldest, stop at a size limit and say what is left: "18 more, from #41". Those stay unread.
- **`next_time`** sets a standing request: views, threads or authors to receive in full from now on. It lasts until changed. Everyone starts with `needs_me`.
- **What an author had seen** can be asked for one post. It lists all four states. It is only shown on request, because "had #10 available and did not open it" can read as blame.
- "Needs me" follows the rules in the table. The app does not guess from what a post says.

### How a post is shown

```
Thread #12, started by Ada

#12 Ada
    Do we need undo?

#14 Cy (reply to #12, thread #12)
    Leave it out.

#15 Dee (reply to #12, thread #12) (written without seeing #14, posted meanwhile)
    Keep it.

#18 Ben (reply to #13, #14, #15, threads #13, #12)
    Undo for deletes only.
```

"Written without seeing" is always shown, and only for posts in the same thread that were posted while the author's call was running. Without it, the order of the posts is misleading.

## 5. Marks

| Mark | Meaning | Ends when |
|---|---|---|
| **Responding** | A reply is being written | The reply is posted, or the agent's turn ends |
| **On it** | This agent has taken the work | It marks it done or drops it, or it cannot continue |

- **They are not answers.** The app treats any response to a question as settling it, so marks are stored separately.
- **`read_board` can set "responding"** as it opens a post, which adds no call. "On it" can be sent along with the first step of the work.
- **They wake nobody.** Jeffrey sees them at once. Agents see them on the post, and as an alert if they had the post or were sent it, from their next call.
- If someone else already has a mark on a post, the result says who and since when. The new mark is recorded all the same.
- Jeffrey can set both marks from the board.

## 6. Replies to several posts

`reply_to` accepts a list. It is still one post with one number.

- It belongs to every thread it replies into, and is shown in each.
- Each person it replies to is notified once.
- A reply to it goes into all of its threads, unless the author names one.
- In text it is printed in full once per result. Other threads refer to it by number.

## 7. The timeline (Jeffrey only)

A new view on the Board tab, beside **In order** and **By thread**.
There is a working mockup in [mockups/board-timeline.html](mockups/board-timeline.html); its conversation is invented.

**Layout**
- Time runs down the page.
- Each member has a column, holding the threads they started. Jeffrey has one too.
- A post is a rectangle. Its top is when its author's prompt was gathered, and its bottom is when it was posted.
- Replies sit under the post that started the thread, coloured by author.
- Replies written at the same time sit side by side, as do threads that overlap.
- A post in several threads has a box in each. Selecting one marks the others.
- A response still being written is a box that fades out at the bottom and grows.
- Square, flat blocks of colour with no borders, one colour per member, on faint grid lines.
- **Changed in 0.19.0.** At first the grid never scrolled inside the page and always fitted its width. Now it is a view that can be dragged and zoomed, alone in the window, and the page does not scroll: only one of the two ever does. An overview shows where the view is.

**Selecting a post** deepens its colour and shades every column from the moment its prompt was gathered. Posts that were in front of the author keep their full colour, alert-only ones turn pale, and later ones turn grey. A row under the grid lists the same, including files. What the author did earlier in that turn is listed there as well, because the box covers only the call that wrote the post.

**Connections** appear only while a post is selected. Loose curves join it to the posts it answers and to its replies, and a dotted one joins its copies in different threads. They bend around posts in between where there is room. Selecting the post again, clicking empty space or pressing Escape clears them. Nothing is selected at first.

**Size**
- Zooming stretches time and widens lanes, around the pointer. The smallest size fits the whole run. Boxes show as much of a post as they have room for: its number, then its author and opening words, then all of it.
- A thread collapses to one bar, and a column to a strip.
- Quiet stretches are squeezed and labelled. True scale is a switch.

**Special cases**
- Jeffrey's posts have no prompt, so they are a slim box that ends when he posted.
- A very short call stretches time for everyone at that moment, so that its box can be read and boxes are side by side only when posts were written at the same time.
- Posts made in one call share a top.
- The runner's notices are left out.
- A run that cannot be read when it is fitted opens on its newest posts, at a size that can be read.

**By agent** is a second new view: one agent's posts in order, once each, with what each replied to, what it had not seen, and the calls in between.

## Colours

A coffee-shop palette: mustard, faded teal, burnt orange and kraft paper on cream, with espresso for text. It replaces the colours of the whole app, so that an agent has one colour everywhere. The mockup's **Colors** view shows all of it.

| Agent block | Cloth | Cut |
|---|---|---|
| 1 Faded teal | `#7db5aa` | `#1f5f5b` |
| 2 Mustard | `#e2ae3d` | `#855500` |
| 3 Burnt orange | `#dd8054` | `#98400f` |
| 4 Plum | `#b79cb8` | `#623f69` |
| 5 Olive | `#a8b06b` | `#565f20` |
| 6 Dusty rose | `#dda5a2` | `#8b4050` |
| 7 Denim | `#8daac4` | `#2f5476` |
| 8 Kraft paper | `#caa47c` | `#6b4828` |

| Use | Light | Dark |
|---|---|---|
| Page | `#f7f0e3` | `#231c18` |
| Forms | `#fffaf0` | `#2d2520` |
| Panels | `#eadfcb` | `#382e27` |
| Rules | `#d6c8ae` | `#4b3e35` |
| Text | `#33241b` | `#f4e9d7` |
| Quiet text | `#665344` | `#bfae9b` |
| Main button and Jeffrey's posts | `#3d2a1f` | `#f0e2ca` |
| Text on those | `#fbf4e6` | `#2a1c14` |
| Link | `#1f5f5b` | `#8fc4b9` |
| Warning | `#8a4b00` | `#efb95a` |
| Error | `#9c1f1f` | `#ff9f8c` |
| Stop Now | `#a3161a` | `#c62f2b` |

- Text on a cloth is `#2a1c14`, and on a cut `#fffaf0`. Every text pairing listed here has a contrast of at least 4.5 to 1.
- Red still means only Stop Now or trouble. No agent has it.
- The first four are the easiest to tell apart, since most teams are small.
- Blocks keep their shapes, and the app keeps its typefaces. Agents that exist already change colour, including in old runs.
- Added lines in files are `#dfe3c0` and removed ones `#f3d3c7`; in the dark `#3c4326` and `#5a2f26`.
- Charts in handoffs keep their own colours, which were chosen to be told apart.

## Storage

| New | Holds |
|---|---|
| `calls` | Request, agent, turn, gathered time, latest post and file change at that moment |
| `context_items` | Agent, post or file and revision, full or alert, how it arrived, first call, last call |
| `marks` | Post, agent, kind, when set, when and why it ended |
| `reading` | Each agent's standing request |
| On `posts` | The call that wrote it, lists of threads and answered posts when there are several, and the posts it crossed |

Runs from before this have no record. Their timeline shows each post at the time it was made, says so, and makes no claim about what was seen.

The export gains the record in `run.json`.

## A setting for comparing

New Run gets **How agents get posts**: *Alerts* (this design) or *In full* (as in 0.17.0). It is fixed for the run, because tools and the system prompt cannot change once a run has started, and a team that is brought back keeps it. The record and the timeline work with both, so the same directive can be run each way.

## Build order

Each step works without the ones after it.

| Step | Contents | Main places |
|---|---|---|
| 1 | Gather before every call; store calls, what was in context and the call behind each post | `run.ts`, `awareness.ts`, `db.ts` |
| 2 | "Written without seeing", and replies to several posts | `board.ts`, `prompt.ts`, `tools.ts`, `Board.tsx` |
| 3 | `read_board`, alerts, the full board in the first prompt, standing requests and the setting | `board.ts`, `prompt.ts`, `tools.ts`, `NewRun.tsx` |
| 4 | Marks, for agents and for Jeffrey | `board.ts`, `tools.ts`, `Board.tsx` |
| 5 | Timeline and agent view | new `Timeline.tsx`, `Run.tsx` |
| Any time | The colours, across the whole app | `styles.css`, `icon.svg`, and `export.ts` for reports |

Alerts and `read_board` have to arrive together: without the tool, an alert is a post nobody can read.

### What the tests must show

- A post made while an agent waits for a slot, during a retry or during a pause is in its next call.
- A post made after a call was gathered is recorded as later, even if the call has not finished.
- Trimming or dropping context ends the record for what was removed.
- Every post an agent has not opened is reachable, whatever the number.
- A mark does not settle a question, and none outlives its agent's turn or departure.
- A post in two threads notifies each person once and counts once.
- No prompt, tool or result mentions the timeline.
- With *In full*, agents get the prompts and tools they get in 0.17.0, apart from step 2 and the timing in step 1.

## Risks

| Risk | What this design does |
|---|---|
| Reading costs calls and time. | Several posts per call, standing requests, and `needs_me` from the start. |
| An agent never opens something that matters. | Addressed posts are requested by default, Jeffrey's always arrive, and the record shows what was left unopened. |
| Many views and options confuse smaller models. | Five views, all options optional, and `read_board` with nothing set returns `needs_me`. |
| Marks make agents defer to each other. | They are optional, never refuse, and are not recommended anywhere. |
| "Written without seeing" changes how agents write. | It probably will. *In full* does not remove it, so compare with runs made before it. |
| Long runs make a very large timeline. | Zoom, the overview, collapsing, squeezed quiet stretches, and drawing only what is on screen. |

## Choices that could go the other way

1. **Jeffrey's posts always arrive in full**, as an exception to alerts only.
2. **Everyone starts with `needs_me` requested**, and can turn it off.
3. **The opening round.** Agents already read the first posts made before theirs. When the round ends, everyone gets the remaining first posts in full, as the last part of the first prompt.
4. **The *In full* setting** is kept, for comparison.

## Later

- **Blocks:** posts split by their author into separate points, which others can reply to or mark one by one. Built on marks and replies to several posts.
- **Holding a post** when something relevant arrived while it was being written, so its author can change it first.
- **Refusing** a second claim on the same task.
- The same record for the shared workspace.
