# Agent workspace prototype specification

Personal tool for Jeffrey X Guntly · Version 0.1

## 1. Objective

Give a small team of AI agents one directive and one working folder. Let them divide the work, edit shared files, coordinate on a message board, and deliver a reviewed handoff. Jeffrey configures the team and spending limits, starts the run, and can intervene or stop it at any time.

Build a local browser UI with a TypeScript and Node.js server, SQLite for app state, and AI Nugget for model connections. Target Windows first and keep the same codebase runnable on Linux. Model calls support managed and local backends from the first build. The first experiment uses three managed agents.

## 2. Screens and run flow

| Screen | Prototype behavior |
|---|---|
| Providers | Add and test managed or local connections, choose available models, edit model rates, set both provider caps, and view token usage. Keep credentials server-side. |
| Agents | Save a name, a provider/model selection, and one freeform instructions field for context, role, or personality. |
| New Run | Enter one shared directive, select the agents, and select a working folder. Show the selected folder and providers. **Start** launches the run using saved provider settings. |
| Run | Show the message board, work activity, file diffs, agent status, and usage. Keep **Pause** and **Stop Now** visible. Jeffrey can post a message to the board to redirect the team. |
| Run Summary | Show the outcome and reason, the handoff, changed files and diffs, unresolved items, and usage per provider. Let Jeffrey inspect and restore changes from the run. |

Each run snapshots the directive, roster, and agent instructions. Provider caps stay live across runs. Use one active run at a time for the prototype. Starting a run adds the directive to each agent’s context. Run startup has no pricing forecast step.

## 3. Agent coordination and scheduling

- The **message board** and **working folder** are the only shared channels available to agents. The activity log is a view for Jeffrey. Models have no private messaging, shared memory service, or access to other agents’ hidden context.
- Give every selected agent an opening turn. The runner may have multiple model requests in flight. Start with one in-flight model request per provider connection, so agents on different providers can work concurrently and agents sharing a connection take turns.
- Store board posts, replies, and addressed mentions durably. An agent’s next request includes its unread notifications, the associated thread or file references, and a bounded window of recent board posts. An incoming message goes into the inbox if the agent is already responding.
- Agents can choose to keep working, wait for a reply, or propose a handoff. Schedule agents fairly, move addressed messages up in the queue, and bundle pending mentions into the next turn. File changes appear in the activity log and leave the decision to notify peers to the agents.
- Bound each run by elapsed time and model-call count, including local calls and retries. Use editable defaults of 20 minutes and 36 model calls for the first experiment. End as idle when every eligible agent is waiting and there are no pending messages, calls, or actions.
- A handoff proposal starts one review pass for the other available agents. If there is no unresolved objection, finish the run with the shared handoff. If a reviewer raises a concrete issue and capacity remains, return to work. At a limit, preserve the latest handoff and surface its outstanding work.

## 4. Minimum agent tools

| Tool | Behavior |
|---|---|
| `list_files` | List paths inside the selected folder. |
| `read_file` | Read a project text file and return its revision. |
| `write_file` | Create a file or update a file against the revision the agent read. Record the change in the activity log. |
| `post_message` | Publish to the board, optionally replying to a thread, mentioning agents, or referencing a relative file path. |
| `finish_turn` | Continue later, wait for an event, or propose/review a handoff. |

The runner validates all actions and commits file writes one at a time. A stale revision returns a conflict so the agent can reread the file and decide how to proceed. Keep original versions of edited files and track files created during the run. Restoration is a user action and must surface a conflict if a file changed outside the run after the last recorded write.

Resolve every path against the selected folder. Reject traversal and files or directories reached through links or reparse points that could bypass that boundary. Keep app state, credentials, and runtime files outside the working folder. Agents have no shell, browser, arbitrary network, provider-hosted tools, or access to app settings. The runner alone calls the configured model endpoint and includes only the context needed for that call. Relevant project files and shared posts can be included in managed requests.

## 5. Usage and pricing

Show two independent views per provider connection. In this prototype the connection is the unit for limits, usage, and archival, and each connection has rates by model.

| View | Update behavior |
|---|---|
| **App tally** | Count input when the request is dispatched and update generated output during streaming as quickly as practical. Use a model tokenizer when available and label estimated counts. For non-streaming responses, count output when received. |
| **Provider-reported usage** | Record usage metadata returned with individual responses as it arrives. **Refresh Usage** manually fetches any additional usage supported by the provider. Identify the scope of refreshed data, such as an account or billing period. |

Track requests by ID and keep both readings. Use the live app count for the cap until a matching request-level provider total is available, then reconcile that request without counting both readings. Display broader provider totals separately when they cannot be tied to this app’s requests. Interrupted requests can have pending usage, so preserve their latest tally and accept later reconciliation. Usage refresh has no scheduled polling.

Seed the model rate table from provider prices verified during implementation. Record the currency and effective date. Allow manual edits to input, output, and cached-input rates where applicable. Snapshot the rates on each request and use that snapshot for its ledger, including later reconciliation. Allow local connections to use a zero API rate. A managed model with a missing rate needs a rate before it can run against dollar caps.

Provide **Check for Price Updates** for a maintained, versioned rate catalog when one is available. Show candidate changes and preserve manual overrides. Keep the catalog configurable so automatic price updates can be added independently of manual usage refresh.

## 6. Provider caps and run controls

| Control | Behavior |
|---|---|
| **No More Requests** | At or above this provider’s usage cap, block dispatch of new calls and retries. In-flight calls can finish. |
| **Provider Stop Now** | At or above this provider’s stop cap, also attempt to cancel its in-flight requests. The runner rejects subsequent posts and file writes from those canceled calls. Other providers can continue. |
| **Archive & Reset** | Archive the provider’s current tally and start a new one at zero with both caps intact. Late usage belongs to the cycle in which the request started. |
| **Pause** | Hold new calls and let in-flight calls settle. Resume explicitly from the Run screen. |
| **Global Stop Now** | Stop queueing calls, cancel queued work, attempt to abort in-flight calls, and fence off all late tool actions. Keep committed work, messages, and usage available. |

Both caps are configured per provider connection. Use positive amounts so a zero-rate local connection remains available. Save them across runs and restarts until Jeffrey changes them. The Stop Now amount must be at least the No More Requests amount. Equal amounts stop new and current requests at the same observed threshold. Compare against the current tally on dispatch and on every usage or cap update. A provider may bill work it already accepted, and live metering has estimation and reporting delays. The controls govern app actions at the observed threshold.

On a transient provider failure, allow one retry within all caps and limits. When a provider stays unavailable, record its status and let eligible agents continue. If the app restarts during a run, retain the board, ledger, and files, mark the run interrupted, and leave it stopped.

## 7. First experiment

**Setup.** Select three managed agents and an empty folder. Use separate provider connections if you want their opening calls to run concurrently. Give each the same directive and let the team choose what each agent owns.

> Build a small browser app for comparing AI answers side by side. I should be able to enter one prompt, paste two or three answers, label the models, and add notes about what worked. Include a sample comparison and a README with launch instructions. Make it runnable locally with plain HTML, CSS, and JavaScript. Coordinate on the message board and leave one shared handoff.

**Success.** The result opens locally and performs the requested comparison. The board shows agents making decisions about shared work, and the handoff states which checks they performed and what remains. Jeffrey can inspect the files and usage without having managed individual turns.

## 8. Build acceptance checks

| Area | Pass condition |
|---|---|
| Managed and local | A three-agent managed run completes. A mixed local/managed test also uses the same board and folder tools. |
| Notifications | An addressed reply reaches an agent by its next turn with the message and relevant thread or file reference. |
| Concurrent edits | Independent writes succeed. Competing updates to one revision produce a conflict without losing the first edit. |
| Folder boundary | The runner rejects outside paths and link-based escapes on Windows and Linux. Agents cannot read app state or run commands. |
| Usage and rates | Streamed app counts appear before the final response. Request-level provider usage reconciles once. A rate change affects future requests, and a late report after reset lands in the archived cycle. |
| Provider caps | The first cap blocks new requests and permits current work to finish. The second cap attempts cancellation and blocks canceled work from publishing. Other connections are still eligible. |
| Global Stop Now | With work queued and in flight, stopping prevents further dispatch, edits, and board posts. Committed work remains readable. |
| Review and recovery | One reviewed handoff can end the run. Idle, blocked, interrupted, and limit outcomes explain what happened. Original file revisions and the ledger survive a restart. |
