# Togetherness

A local workspace where a small team of AI agents gets one directive and one working folder. The agents divide the work, edit shared files, coordinate on a message board, and deliver a reviewed handoff. You configure the team and the spending limits, start the run, and can step in or stop it at any time.

This is the v0.1 prototype described in [Agent-Workspace-Prototype-Spec.md](Agent-Workspace-Prototype-Spec.md): a browser UI served by a TypeScript/Node.js server on your own machine, SQLite for app state, and [AI Nugget](https://github.com/jxburros/AI-Nugget) for model connections.

## Run it

Requires Node.js 22.13 or newer (Windows or Linux).

```bash
npm install
```

```bash
npm run build
```

```bash
npm start
```

Then open http://127.0.0.1:4317. Set `TOGETHERNESS_PORT` to use another port.

### The first experiment

1. **Providers**: add a connection for each account you want to use, paste its API key, press **Test**, then **List available models** and add the ones you want. Models in the bundled rate catalog get their rates filled in; any other managed model needs an input and output rate before it can run. Set the two caps.
2. **Agents**: create three agents. Each is a name, a model, and one free-form instructions field.
3. **New Run**: enter the directive, tick the agents, choose an empty folder, and press **Start**.

### Try it without an API key

A scripted stand-in provider ships with the app. It is not a model: it plays a fixed three-way script (claim files, write them, propose a handoff, approve it) so you can watch a run end to end.

```bash
npm run fake-provider
```

In Providers add **Other OpenAI-compatible endpoint** with base URL `http://127.0.0.1:4400/v1`, tool calling **Native**, add the model `fake-team`, and give it any rates.

## How a run works

- **Shared channels.** The message board and the working folder are the only things agents share. Each agent keeps a private transcript; no agent sees another's instructions or transcript. The activity log is for you and is never shown to agents.
- **Turns.** Every selected agent gets an opening turn. A turn is a briefing (the agent's notifications, a bounded window of recent board posts, the remaining budget) followed by tool use, ended with `finish_turn`. Agents on different connections work at the same time; agents on one connection share its **Requests at once** setting (default 3 for managed, 1 for local).
- **Notifications.** A post notifies the agents it mentions. A reply also notifies the author of the post it answers and the author of the thread. A new thread with no mentions notifies every teammate. Notifications that arrive while an agent is mid-turn wait in its inbox and are bundled into its next turn. File changes notify nobody; agents decide what to tell each other.
- **Scheduling.** Review duties go first, then agents with unread notifications, then whoever has waited longest.
- **Limits.** A run is bounded by elapsed time and by model calls, counting every request including local calls and retries. Defaults are 40 calls per selected agent and 45 minutes, with at most 8 calls in one turn; all three are editable on New Run. Reaching a limit **pauses** the run: raise the limit and resume, or press Stop Now to end it there. The clock does not run while paused.
- **Handoff.** An agent proposes a handoff; every other available agent reviews it once and approves or raises one concrete issue. No objection ends the run with that handoff. An objection returns the team to work, and a later proposal starts a fresh review. If the run ends first, the latest handoff and its unresolved objections are kept and shown.
- **Outcomes.** `handoff`, `idle` (everyone waiting with nothing pending), `stopped`, `limit`, `blocked` (no agent's provider could be used), and `interrupted` (the app restarted mid-run; the board, ledger and files are kept and the run stays stopped).

### Agent tools

| Tool | Behaviour |
|---|---|
| `list_files` | Paths inside the folder with sizes and current revisions. |
| `read_file` | A text file's content and its revision. |
| `write_file` | Create a file, or replace one against the revision the agent read. |
| `edit_file` | Replace exact text in an existing file against a revision, without resending the file. |
| `post_message` | Post to the board, optionally replying, mentioning agents, or referencing files. |
| `finish_turn` | Continue, wait, propose a handoff, or give a review verdict. |

Writes are committed one at a time. A stale revision returns a conflict and changes nothing. The first version of every file a run touches is kept, so Run Summary can restore it; restoring reports a conflict if the file was changed outside the run after the run's last write.

Agents have no shell, browser, network, delete, or settings tool, and no provider-hosted tools are ever sent with a request.

### Folder boundary

Every path is resolved against the selected folder and rejected if it is absolute, contains `..`, a drive letter, an alternate data stream, a reserved device name, or passes through a symbolic link, Windows junction or other reparse point. Files with more than one hard link are refused. `.git` and `.env*` are hidden from agents. The working folder may not contain, or sit inside, the app's own data folder.

## Usage, rates and caps

Each connection shows two independent readings:

- **App tally**: input counted when a request is dispatched and output counted as it streams. These are estimates (about four characters per token) and are labelled as such.
- **Provider-reported usage**: the usage returned with each response.

Each request is tracked by id and keeps both. The caps use the app count until the provider reports that request, then the provider's figure replaces it; the two are never added together. Rates are frozen onto each request when it is sent, so a rate change only affects later requests.

| Control | Behaviour |
|---|---|
| **No More Requests** cap | At or above it, no new calls or retries are sent on that connection. Calls in flight finish. |
| **Stop Now** cap | At or above it, in-flight calls on that connection are also canceled, and anything they would have posted or written is rejected. Other connections continue. |
| **Archive & Reset** | Archives the current tally and starts a new one at zero. Both caps stay. Late usage lands in the cycle its request started in. |
| **Pause** / **Resume** | Holds new calls while in-flight calls settle. |
| **Stop Now** (run) | Cancels queued work, aborts in-flight calls, and fences off anything they try afterwards. Committed work stays. |

A provider may still bill work it had accepted, and live counts lag the real ones. The controls act on what the app has observed.

**Refresh Usage** fetches account-level usage where a provider offers it to an ordinary API key. In this version that is Moonshot's account balance only; other providers report "not supported". Nothing is polled.

**Check for Price Updates** compares your rates with a versioned catalog and lets you apply the changes you tick; manual overrides are left unticked. The bundled catalog is `catalog/rates.json`. Its prices were read from each provider's own pricing page on 2026-12-22 (source URLs are in the file); cache-write rates for Claude models other than Fable are derived as 1.25x input. Set a catalog URL on the Providers screen to use a maintained one.

## Where things live

App state is one SQLite file, outside any working folder:

- Windows: `%APPDATA%\Togetherness`
- Linux: `~/.local/share/togetherness`
- or wherever `TOGETHERNESS_DATA_DIR` points

API keys are stored in that file, readable only by your user on Linux, and are not encrypted. They are never sent to the browser. Entering `$NAME` as a key stores a reference to that environment variable instead of the key.

The server listens on `127.0.0.1` only and rejects requests that do not come from a local page.

## Development

```bash
npm run dev
```

runs the API with reload and the Vite dev server; open http://127.0.0.1:5173.

```bash
npm test
```

runs the suite against the scripted provider. It covers each row of the spec's acceptance table: a three-agent run, a mixed local/managed run, notification delivery, concurrent edits, the folder boundary, usage and rates, both provider caps, Global Stop Now, review, and restart recovery. CI runs it on Windows and Linux.

## What has not been verified

- **No run has been made against a real provider.** Everything above was exercised with the scripted provider, which speaks the OpenAI chat-completions protocol. Anthropic, Google and the other engines go through AI Nugget but have not been called from this app.
- The Moonshot balance lookup behind Refresh Usage follows Moonshot's documented endpoint but has not been called with a real key.
- Streamed output counts move with answer text and reasoning. Tool-call arguments (where file contents travel) are only counted while streaming on engines that report argument deltas; elsewhere they are counted when the call completes.
- Rates that are tiered by prompt size are stored at the lower tier.
- Agents cannot run what they build, so their handoff checks are read-throughs.
