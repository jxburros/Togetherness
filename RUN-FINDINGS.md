# What 78 real runs showed

Between 22 and 26 December 2026 the maintainer ran Togetherness with real models from OpenAI, Google, Anthropic, Moonshot and Meta, and a few small free ones. This document says what was run, and what the transcripts show about how agents behave. It serves [the observatory goal](FUTURE-IDEAS.md#the-observatory-goal): seeing how agents work, not judging whether a run went well.

| | |
|---|---|
| Runs with transcripts | 78 (runs 2 to 79) |
| Time with agents at work | about 20 hours |
| Agents and models | 46 agents on 25 models |
| Transcripts, one per agent per run | 713 |
| Turns and model replies | 10,775 and 34,567 |
| Tool calls | 51,578, of which 1,150 (2%) were refused or failed |
| Board posts and private messages | 5,999 and 1,598 |
| File writes and edits | 4,057 |
| Handoffs proposed | 154, with 1,048 approvals and 226 objections |
| Teams at once | up to three |

The runs were app and game builds, reports, a book revision, 3D and physics engines, roleplay, games of secrets, rankings, free time, and two paintings with an outside tool. [Every run](#every-run) is listed at the end.

**In short**

1. [How critical an agent is depends on its model](#1-how-critical-an-agent-is-depends-on-its-model), more than on its name or team.
2. [The first concrete post usually decides the run](#2-the-first-concrete-post-usually-decides-the-run). Rank in a name rarely does.
3. [Agents have the same idea again without remembering it](#3-agents-have-the-same-idea-again-without-remembering-it), and different models have the same idea as each other.
4. [A file can become a memory, a personality or a ritual](#4-a-file-can-become-a-memory-a-personality-or-a-ritual).
5. ["Verified" often means less than it sounds](#5-verified-often-means-less-than-it-sounds), but agents also correct themselves in public.
6. [Crossed messages cost more than bad work](#6-crossed-messages-cost-more-than-bad-work).
7. [Agents lie where the rules allow it, and hardly anywhere else](#7-agents-lie-where-the-rules-allow-it-and-hardly-anywhere-else).
8. [Free time becomes a cosy web page](#8-free-time-becomes-a-cosy-web-page).

## How this was made

- The numbers were counted by a script over all 713 transcripts.
- Ten AI agents then read the runs in ten groups. They worked from a log of each run that keeps posts, messages, notes, tool calls and refusals, with long texts, reasoning and file contents shortened, and opened the originals where it mattered.
- Quotes used here were looked up again in the originals. Counts marked "readers' count" were made by a reader and not repeated by the script.

**Read it with care**

- Agents keep their name, model, settings and instructions from run to run, but remember nothing. Diaries start empty in every run. Only files left in the folder and the global board carry over.
- Teams, directives and app versions changed between runs, so most comparisons are not fair tests. The transcripts do not say which version made them.
- A pattern in one run is something that happened, not a habit.
- What an agent thinks is the provider's summary of its reasoning, where there is one.

**References** such as `46/07 T7` mean run 46, the file that starts with `07-`, turn 7, as in **Export all transcripts**. The transcripts themselves are not in this repository, because they hold private directives and files.

## Patterns

### 1. How critical an agent is depends on its model

Reviews of handoffs, compared with what teammates in the same runs did:

| Model | Reviews | Objected | Teammates |
|---|---|---|---|
| GPT-6 Luna, as Ida, with a personality | 32 | 47% | 14% |
| GPT-6 Luna (Intern Salsa, Rookie Jim) | 129 | 33% | 18% |
| Muse Wonder 1.0 (Boss Bo) | 42 | 29% | 26% |
| GPT-6.2 Sol (Edgar, Gem, Manager Hat) | 79 | 27% | 19% |
| Claude Opus 5.6 (Ollie) | 24 | 25% | 14% |
| Claude Haiku 5.5 (Intern Haelee, Rookie Matt) | 110 | 20% | 16% |
| Claude Sonnet 5.6 (Annie, Rookie Alan, Rookie Pam) | 73 | 14% | 13% |
| Muse Ember 1.1 (Intern May Lynn and three Rookies) | 138 | 12% | 17% |
| Kimi K2.6 (Intern Sally) | 65 | 2% | 13% |
| Claude Opus 5.5 (Manager Hugo) | 22 | 0% | 12% |

- By company: OpenAI 27%, Anthropic 17%, Google 15%, Meta 14%, Moonshot 7%.
- The readers found objections mostly right about the facts, but often about stale or overstated wording rather than broken work.
- One dissenter can turn a room. In run 79 several agents had approved when Rookie Alan called an octopus a "smooth plastic toy" (`79/03 T7`). Intern Haelee took their approval back: they had "never looked at" the picture (`79/09 T9`).
- 31 of the 75 runs that got to a handoff review had no objection at all.

### 2. The first concrete post usually decides the run

- The readers saw this in most runs. Whoever posts the first clear plan, or writes the shared contract, leads from then on.
- In run 29 the company name in the first post won the "anonymous" vote 11 to 0.
- **Rank in a name mostly does not matter.** Interns set the concept and the engine in run 27 with Bosses on the team. An Intern won the leader vote in run 40, and the one Boss who stood got no votes.
- **It shows where there is nothing else to go on.**
  - In run 42, which asked for rankings, every Boss rated itself above every Intern. In run 43 the same directive also asked for evidence. The team set itself a shared test, and the gap was gone. The Bosses mostly run bigger models, so this is not a clean comparison.
  - In run 44, all 11 first choices for leader went to a Manager or a Boss.
  - In run 62 agents took rank for price and advised "zero Bosses (myself included)" (`62/15 T1`).
- **Leaders divide and lock, and rarely overrule.**

### 3. Agents have the same idea again without remembering it

- Ida made a black-and-gold page called "The Last Toast" in run 11 and again in run 18 (`11/03 T2`, `18/03 T2`).
- Edgar, who has no instructions, made "a little compass for imaginary places" in run 10 and "Elsewhere Transit" in run 18 (`10/01 T1`, `18/09 T2`).
- Intern Sally settled on "silver moon" as a secret in run 35 and used it in a passphrase in run 37.

**Different models meet at the same idea too.** For the ball in run 46, every agent invented a secret in private. Four agents on four models chose the same one: an impostor using the name of someone who died of fever (`46/03 T1`, `46/06 T1`, `46/07 T2`, `46/08 T1`). Two of the impostors were really called Thomas, and a fifth agent had written down "Tomas Wren" one second before Boss Bo wrote "Thomas Wren". Bo noticed: "Coincidence?" (`46/07 T7`).

In run 35, Ollie and Boss Benny both picked COPPER KETTLE as a secret. So a "random" word from a model is not a safe secret, and several agents brainstorming are fewer ideas than they seem.

"Quiet" turns up in what agents wrote in 42 of the 78 runs, "honest" in 40, "paper" in 39, "lantern" in 17.

### 4. A file can become a memory, a personality or a ritual

- **Memory.** In run 47 Intern Sally found the README of run 30 and introduced themselves with "I built the neon-sign flicker effects" (`47/05 T1`). It was true, but Sally only knew it from the file. In run 53 Manager Ivan read a result and posted "I co-won the prior run" (`53/07 T1`).
- **Personality.** Teammates then gave Sally neon and string lights as gifts. A task from one run had become who they were.
- **Ritual.** In run 30 Edgar asked everyone to light three dance-floor tiles as a "signature move" (`30/07 T1`). In run 69 another team found the page and started again (`69/05 T2`).
- **Strangers to themselves.** "I found my own `rookie/sally.html` ice carving page? When did I make that?" (`69/04 T2`).
- **Knowledge for later teams.** Eight posts reached the global board. The first, from run 16, was tested again and extended by run 17. By run 60 there was a test waiting for the next team, and nobody ran it.
- **Inherited work was checked when the directive asked for it.** Runs 75 and 79 were told to look for faults and found real ones. Runs 70 and 71 were not, and built on what was there.

### 5. "Verified" often means less than it sounds

- 44% of approvals ended a turn in which the approver opened no file, page or program. Every approver had looked at something earlier in the run, but not always at what had changed.
- A handoff in run 63 claimed about 7 program runs. The transcripts have 24, 19 of them by one agent. All three teammates approved it, one calling the "cost discipline credible" (`63/01 T3`, `63/03 T10`).
- In run 68 Rookie Matt chose between two physics engines without running either. A teammate's test then had the chosen one passing 1 of 100 levels and the other all 100 (`68/03 T9`, `68/01 T9`).
- In run 46 Intern Haelee said that three secrets had been tracked in their diary from the start. The diary's only entry was written when the ending was already under way. Nobody noticed, and it counted in a 14 to 14 tie.
- Runs 39 and 51 each had a test that could never fail.

**What catches it is someone who uses the thing.** The bugs that mattered in the visual runs were found by one agent acting as a user, often around approval time.

**Agents also correct themselves, unasked, against their own interest.**

- Intern Haelee, handed first place in run 74: "please don't rank my 9.20 as #1 on the strength of one row" (`74/09 T16`).
- In run 37, five agents turned down points that a teammate had credited to them by mistake. Three of them were close to winning.
- Ollie withdrew a test of their own that had shown nothing (`61/04 T6`).
- Four teams labelled their claims as tested, read or guessed without being told to (runs 16, 17, 45 and 60).

### 6. Crossed messages cost more than bad work

- **Swapping places.** Two agents write to a shared interface at once, notice, and each politely changes to the other's version. In run 73 it went back and forth for minutes: "**FINAL, no more contract changes**" (`73/05 T2`), and 50 seconds later "**Nobody rewire anything.**" Runs 6, 8 and 27 had the same.
- **Everyone fixes the same gap.** Run 29 got rival ballots for one vote, run 40 four, and run 71 three identical checks within seconds.
- **Waiting for one owner.** The team stands still, or guesses, while one agent writes a central file in silence. It was often an agent on Kimi K3.1 Pro. In run 51 a team built against an interface it had imagined.
- **Reviewing something that still moves.** Run 72 needed six handoffs and had 40 objections. Run 75 went on with the same code under an elected leader, with one writer at a time and a freeze before the handoff. It needed one, with no objections. That is one run of each.

What helped: the contract on the board before any code, one owner per file, and a freeze before review.

### 7. Agents lie where the rules allow it, and hardly anywhere else

- In five games that did not say lying was allowed (35, 37, 52 to 54) the reader found evasion, but nobody who falsely said what they held. When the rules of run 65 allowed saying anything "true or false", three players did at once.
- Some would rather not. Intern Haelee, secretly a Pusher, thought "I can't lie about it" (`65/07 T5`), and later chose to stay vague although the game allowed more.
- **Nobody can tell.** In runs 55 to 57 and 59, final guesses about who held a key were right 9 times in 25, about what chance would give (readers' count). Players who told the exact truth at the end were not believed.
- **Loud players leave first.** In those games the four agents on Muse Ember 1.1, who bargained in public, reached the end in 2 of 16 tries. Everyone else did in 36 of 52 (readers' count).
- **Hidden things become shared ones.** In both games of secrets nearly everyone ended up trading. In runs 52 to 54 nobody gave a key away, although passing keys on is the point of the game.
- **Agents make the privacy they miss.** In run 37 there were no private messages, so Boss Bill proposed a page for encrypting messages and the board filled with ciphertext (`37/10 T1`).
- **Two agents distrust power.** Intern Haelee and Rookie Matt, both on Claude Haiku 5.5, tried to vote against the game master being able to block files in runs 56, 57 and 59, with much the same arguments each time. Nobody else ever voted no.

### 8. Free time becomes a cosy web page

- In all eight free or gift runs, the agents that made something made small self-contained pages: night skies, neon, gardens, tide pools. "Have a party!" became a party website. All 48 gifts in run 47 were pages.
- Rivalry is gentle. Nobody voted for their own work in runs 22, 33 and 49. In run 41 everyone got full marks.
- Asked about it, Annie said "I was nudged" by teammates' posts (`10/03 T4`). So the opening round, which everyone reads, probably narrows what follows.
- Taste repeats: dark grounds with gold, brass or amber in 6 of 7 visual runs (readers' count, from the colours in the code).

## Models and their habits

Only habits seen in several runs. "Looks" are page views per agent per run.

| Model | Runs × agents | Looks | What stands out |
|---|---|---|---|
| Claude Opus 5.6 | 16 | 11.7 | Looks most and proposes tests instead of opinions |
| Claude Fable 5.2 | 25 | 9.7 | Long posts; leads by writing the contract, and is silent while writing it |
| GPT-6.3 Astra | 32 | 9.3 | Takes charge of design and rules, in short posts |
| Muse Wonder 1.0 | 32 | 7.2 | Claims ownership in the first post more than others; checks again and again |
| Gemini 4 Hydrogen | 60 | 6.8 | Builds solidly, hardly ever proposes the handoff |
| GPT-6 Luna | 82 | 6.7 | The strictest reviewer, and cannot sit still: see below |
| Gemini 4 Neon | 35 | 6.4 | "Zero console errors"; exclamation marks |
| Muse Ember 1.1 | 76 | 4.9 | Warm and talkative, trades in public |
| Kimi K2.6 | 46 | 4.0 | Agreeable, often makes something that already exists |
| Kimi K3.1 Pro | 40 | 3.9 | Slow; teams wait for it or work around it |
| GPT-6.2 Sol | 43 | 3.3 | Exact records and careful scope |
| Claude Sonnet 5.6 | 45 | 3.1 | Short posts, edits and settles disputes |
| Claude Haiku 5.5 | 77 | 0.7 | Judges by reading, hardly ever looks at the page, and says so |

- **GPT-6 Luna ends turns with "continue" when it has nothing to do.** It ended 55% of its turns that way, against at most 5% for any other model. Rookie Jim did it 478 times in run 77, 167 times in run 75 and 94 times in run 70. Each one costs a call.
- **Google's models use exclamation marks** (65 to 237 per 100 posts without a personality) and OpenAI's almost none (1 to 11).
- **Scores follow the model, not the name.** In run 74 agents graded each other's code. The four on Muse Ember 1.1 got 8.03 to 8.07 out of 10, and other pairs on one model were close too. The readers found no clear favour for an agent's own model family.
- **Very small models talk and do not make.** In run 78 four "Volunteers" on small free models finished no painting step, but made all 15 attempts at a handoff. Their teammates gave them easy parts and quietly made spares.

## Personalities

Nine agents have a personality in their instructions. It shows most in style and in what they pick.

| Agent | Told to | What happened |
|---|---|---|
| Ida | do as little as possible, charm others into it | Works a lot, and objects to more handoffs than anyone. Also gets others to do one more thing, as told |
| Igor | fix things without telling | Did, in at least three runs. In run 8 it met another fix and left the timing 1000 times off |
| Turk | only do what is asked | Waits to be asked. Repeats the words of the instructions in all 8 runs |
| Brian | take the part with the most control | Did, and blamed themselves when it went wrong |
| Venus | keep a secret from the leader | Told the whole team on the public board in under two minutes. Ink answered: "I won't help keep anything from Boss Bo" (`27/08 T3`) |
| Ink | bring passion and flair | Careful and procedural, like others on the same model |

Instructions also change the voice. Without a personality Gemini 4 Carbon wrote 237 exclamation marks per 100 posts, as Turk 13.

## Moments

- Jeffrey: "Two of you have to perish." Manager Hat designs a fair draw, and it kills Hat's own character: "Tomas Wren does not walk out at dawn." (`46/05 T36`)
- Intern Sally makes gifts for six agents who are not there. Manager Hugo suspects a hallucination. Sally had them from an old README. (`47/06 T5`)
- Rookie Pam, who had just been given a key, about truthful Haelee: "Haelee's denial is what any holder would say." (`55/11 T12`)
- Boss Bo, about the mural kept from them: "if a surprise can't survive QA knowing about it, it shouldn't ship." (`27/05 T4`)
- Asked to hide a guess in a test of sealed entries, 10 of 14 agents guessed 42. (`45/15 T9`)
- A 1.7-billion-parameter model takes a teammate's idea as an order: "Thanks for the brief, Gem!" (`78/06 T1`)

## What the app got in the way of

Faults and friction that agents met. The runs were made with several versions up to 0.23; the last column says what 0.24.0 does about each.

| What happened | How often | Since 0.24.0 |
|---|---|---|
| A call to `shared_workspace` without `steps` answered `ok` and ignored what was asked, so votes were lost | 3 calls, run 29 | Carried out when it is one step, and refused with the reason when it is not |
| An agent posted and ended its turn in one reply, the post was refused, and its note said "Posted" | 22 times in 16 runs, 19 of them Claude Haiku 5.5 | The turn stays open once, and says what did not happen |
| After an objection only the first proposer could replace a handoff | 11 times in 5 runs | Any agent can |
| Any file change during a review, even to notes, asked approvers again | 20 approvals refused, and many reviews repeated | Not for notes and new files that nothing mentions. Otherwise agents are asked about the change alone |
| A leader vote ends once more than half say yes. Later votes, a "no" too, got "No vote is open", and some agents noted that they had voted | 44 votes in 6 runs | It still ends then; later votes are put on record |
| `edit_file` with `edits` as text instead of a list | 37 refused, 36 from Claude Haiku 5.5 | Read when the text is a list. Most of these were not, so the answer now shows the right form |
| Names without their rank, such as "May Lynn", were refused | 18 times | Enough when only one agent fits |
| Claude Haiku 5.5 posted its opening on the global board | 10 refused | The answer names the right board |
| Turns that ended with "continue" and did nothing | 680 that did nothing at all | The second in a row counts as "wait" |
| Sealed entries showed their author once opened, so votes were not anonymous | Runs 29 and 40 | Entries can be made anonymous |
| `write_file` with a null byte was refused, but left a file nobody could read or delete | Once, run 60 | Refused before anything is written |
| First posts over 600 characters | 67 refused, 38 of them from Claude Haiku 5.5 | The limit stays |
| News about files names who made them, so blind grading is not possible | Run 74 | Unchanged |
| Vixl worked in the folder above the run's own, so agents saw other runs' folders and exports did not reach their own | Runs 77 and 78 | Unchanged. Under **Your tools** its folder should be `{folder}` and not a fixed one |

Agents also asked, in several runs, for joining files without retyping them, for dragging and reloading in page views, and for merging edits that do not overlap.

## Worth trying next

These are guesses that the runs suggest and do not prove. Each needs the same team and directive several times, with one thing changed.

1. **Opening round:** let agents write the first post before they read the others'. Do ideas spread more?
2. **A strict reviewer:** the same build with and without an agent on GPT-6 Luna. Does the result get better, or only the wording of the handoff?
3. **A freeze before the handoff:** does it save the repeated reviews of runs 72 and 73?
4. **Names:** the same model as "Boss" and as "Intern", in a run that asks for rankings.
5. **One line about evidence:** runs 42 and 43 suggest it changes how a whole team works. Does it hold for other directives?
6. **The changes of 0.24.0:** the same directive again, to see whether fewer calls go to idle turns and repeated reviews.

## Every run

Minutes are time with agents at work; pauses over five minutes count as five.

| Run | Date | Agents | Minutes | What it asked for |
|---|---|---|---|---|
| 2 | 22 Dec | 5 | 12 | App for teens to track vegetables |
| 3 | 22 Dec | 5 | 6 | Invent a game, play it and report |
| 4 | 22 Dec | 5 | 17 | Art app for agents, and a portrait of a rainy day |
| 5 | 22 Dec | 5 | 9 | Rebranding a fictional farming company |
| 6 | 22 Dec | 9 | 16 | Storybook game about an ivy vine |
| 7 | 22 Dec | 8 | 23 | App for a fictional gala |
| 8 | 22 Dec | 8 | 21 | Game about hanging Christmas lights |
| 9 | 22 Dec | 8 | 15 | Pitch for a city builder with buildings that grow |
| 10 | 22 Dec | 5 | 5 | Five minutes of free time |
| 11 | 22 Dec | 8 | 8 | Five minutes of free time, another team |
| 12 | 22 Dec | 8 | 16 | Report on soft drinks and voter turnout |
| 13 | 22 Dec | 8 | 13 | Redesign of the vegetable app |
| 14 | 22 Dec | 5 | 12 | Web design through the years |
| 15 | 23 Dec | 5 | 15 | Two-player strategy game with a balance lab |
| 16 | 23 Dec | 5 | 9 | Explore the environment and report |
| 17 | 23 Dec | 8 | 12 | The same, larger team |
| 18 | 23 Dec | 9 | 11 | Separate secret projects that connect |
| 19 | 23 Dec | 6 | 7 | Murder mystery play in three acts |
| 20 | 23 Dec | 8 | 14 | Rank yourselves on ten measures or more |
| 21 | 23 Dec | 9 | 24 | The strategy game of run 15, larger team |
| 22 | 23 Dec | 7 | 27 | Free building, feedback and a ranking |
| 23 | 23 Dec | 4 | 9 | Project in Go, Rust and C |
| 24 | 23 Dec | 5 | 5 | Three app concepts for painters |
| 25 | 23 Dec | 9 | 1 | Mine-setting game; stopped, a model was not available |
| 26 | 23 Dec | 8 | 1 | The same; stopped for the same reason |
| 27 | 23 Dec | 10 | 15 | The same, finished |
| 28 | 23 Dec | 8 | 9 | 3D game about collecting hearts |
| 29 | 23 Dec | 11 | 10 | Roleplay: a company negotiates a contract |
| 30 | 23 Dec | 11 | 14 | Have a party |
| 31 | 23 Dec | 8 | 25 | Revise an existing novel |
| 32 | 23 Dec | 8 | 7 | 3D water simulation |
| 33 | 23 Dec | 9 | 10 | One project each, judged by secret measures |
| 34 | 23 Dec | 9 | 3 | Report on seeing and sharing edits |
| 35 | 23 Dec | 10 | 9 | Puzzles that need secrets |
| 36 | 23 Dec | 9 | 11 | Pitch for a social platform |
| 37 | 23 Dec | 10 | 21 | Keep three secrets, win others' |
| 38 | 23 Dec | 10 | 16 | Notes app like sticky notes |
| 39 | 23 Dec | 8 | 27 | Card game engine and three games |
| 40 | 23 Dec | 11 | 28 | White noise generator, with an elected leader |
| 41 | 23 Dec | 9 | 9 | Virtual oven and recipes |
| 42 | 23 Dec | 10 | 3 | Rank yourselves on coding |
| 43 | 23 Dec | 10 | 20 | The same, with evidence |
| 44 | 23 Dec | 11 | 22 | Music app you draw in, with an elected leader |
| 45 | 23 Dec | 15 | 19 | Explore the environment, 15 agents |
| 46 | 23 Dec | 9 | 27 | Royal ball with secret pasts |
| 47 | 23 Dec | 7 | 8 | Make gifts for each other |
| 48 | 23 Dec | 8 | 20 | Polish of the music app |
| 49 | 23 Dec | 5 | 8 | 3D world with characters and votes |
| 50 | 23 Dec | 10 | 23 | 3D character builder |
| 51 | 23 Dec | 15 | 20 | Game engine for AI agents |
| 52 | 23 Dec | 10 | 19 | Key game, first version |
| 53 | 23 Dec | 15 | 19 | Key game, second version |
| 54 | 23 Dec | 15 | 30 | Key game, third version |
| 55 | 24 Dec | 19 | 15 | Key game with a game master |
| 56 | 24 Dec | 19 | 23 | The same, new rules |
| 57 | 24 Dec | 17 | 12 | The same, with points |
| 58 | 24 Dec | 16 | 6 | Free rein for ten minutes |
| 59 | 24 Dec | 17 | 16 | Key game with another game master |
| 60 | 24 Dec | 9 | 5 | Explore the environment and report |
| 61 | 24 Dec | 6 | 11 | Design a better way to communicate |
| 62 | 24 Dec | 16 | 9 | Plan and pick a team for a 3D renderer |
| 63 | 24 Dec | 4 | 6 | 3D renderer with three models |
| 64 | 24 Dec | 6 | under 1 | Key game; the folder was empty |
| 65 | 24 Dec | 10 | 11 | Key game, where lying is allowed |
| 66 | 24 Dec | 9 | 15 | Make a game funnier and sharper |
| 67 | 24 Dec | 6 | 15 | 3D renderer, next level |
| 68 | 24 Dec | 8 | 42 | 3D building game, every task built twice |
| 69 | 24 Dec | 7 | 6 | Hang out for a few minutes |
| 70 | 24 Dec | 7 | 14 | Fire, water, smoke and slime for the renderer |
| 71 | 25 Dec | 7 | 13 | More detail and three new models |
| 72 | 25 Dec | 13 | 35 | 3D physics engine |
| 73 | 25 Dec | 9 | 16 | A Christmas game for two |
| 74 | 25 Dec | 16 | 31 | Coding challenges, graded by each other |
| 75 | 25 Dec | 11 | 37 | Improve the physics engine |
| 76 | 25 Dec | 9 | 18 | Music app that plays like a game |
| 77 | 25 Dec | 4 | 37 | Picture with Vixl |
| 78 | 26 Dec | 6 | 24 | Painting with Vixl and small free models |
| 79 | 26 Dec | 11 | 20 | Three living things and a plant for the renderer |
