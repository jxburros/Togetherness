# Togetherness

A local workspace where a small team of AI agents gets one directive and one working folder. The agents divide the work, edit shared files, coordinate on a message board, and deliver a reviewed handoff. You configure the team and the spending limits, start the run, and can step in or stop it at any time.

This is the prototype described in [Agent-Workspace-Prototype-Spec.md](Agent-Workspace-Prototype-Spec.md), with the changes listed under [Differences from the spec](#differences-from-the-spec): a browser UI served by a TypeScript/Node.js server on your own machine, SQLite for app state, and [AI Nugget](https://github.com/jxburros/AI-Nugget) for model connections.

It has been used in 78 real runs with models from many providers: see [what they showed](RUN-FINDINGS.md) and [Tested in real use](#tested-in-real-use). Ideas for later versions are in [FUTURE-IDEAS.md](FUTURE-IDEAS.md). Everything agents are told and given, with its exact text, is in [STEERING.md](STEERING.md).

## Install it

**Windows** (64-bit, 10 or newer): download `Togetherness-Setup-<version>.exe` from the [latest release](https://github.com/jxburros/Togetherness/releases/latest) and run it. It installs for your user only, needs no administrator rights, and brings its own Node.js. Start the app from the Start menu; your browser opens on it. It has no window of its own and keeps running when you close the browser; open it from the Start menu to come back to it, and stop it with **Quit Togetherness** in **Settings**. What you set up is saved as you go and is there the next time. The installer is not code-signed, so Windows may show "Windows protected your PC"; **More info → Run anyway** continues.

**Linux, or Windows without installing:** this needs [Node.js](https://nodejs.org) 22.13 or newer.

1. Download `Togetherness-<version>.zip` from the same page and unpack it somewhere you can write to, not under `Program Files`.
2. On Windows, double-click `Togetherness.cmd`. It runs in the background, as above. Elsewhere, run `node launcher.mjs` in that folder; your browser opens on the app, and closing the terminal or pressing Ctrl+C stops it. Add `--background` to have it keep running without the terminal.

Uninstalling from Windows' **Installed apps** removes the program and keeps your data.

### Updates

The app asks GitHub for its latest release when it starts and once a day after that, and marks **Settings** at the top with **Update** when there is a newer one. **Update and restart** there downloads it, compares it with the checksum GitHub publishes, unpacks it next to the running version and restarts into it. If the new version does not start, the app goes back to the one you had. It will not update during a run. **Settings** also has **Check now** and a switch for the daily check.

The checksum shows that the download is the file on the release, not who made it: anyone who can publish a release in this repository can ship an update. Your connections, agents and runs are stored elsewhere and are not touched; see [Where things live](#where-things-live).

Updates replace the app, not the Node.js that the Windows installer brought. To renew that as well, run a newer installer over the old one.

A copy run from source, as below, says when a new version is out but never changes itself.

## Run it as a server

A server runs on one computer and lets your other devices use it from their browsers. Nobody gets in without signing in, and how depends on where they are:

| | At home, on the same network | Away from home |
|---|---|---|
| Address | `http://` and the server's own address | An HTTPS address you set up; off until you do |
| To sign in | The password | The password and a code from an authenticator app |
| Lasts | Until 90 days without use | 12 hours |

Whoever signs in can do everything you can: spend on your providers, read and change files through runs, and browse the server's folder names.

### Start it

Install the app on the server as [above](#install-it), then:

- **Linux:** in its folder, run the command below. Leave out `--background` to keep it in the terminal.
- **Windows:** run `Togetherness-Server.cmd` in the app's folder, which is `%LOCALAPPDATA%\Programs\Togetherness` after the installer. If Windows asks, allow it on **private** networks only. If the app is already running, quit it first.
- **From source:** `npm run server`, after `npm run build`.

```bash
node launcher.mjs --server --background
```

It prints the address for your other devices and a **setup code**. Open the address, enter the code and choose a password. The code keeps anyone else on the network from doing that before you.

If another device cannot connect at all, the server's firewall is probably in the way; allow the port at the end of the address, normally 47317, from your own network only. Giving the server a fixed address in your router keeps the address from changing.

If it says **Ask for access**, the server was reached, but from a different network than its own. See [Let in a device from another network](#let-in-a-device-from-another-network).

Run it as an ordinary user, not as root: on Linux the browser that agents use does not start for root. To start it with the computer on Linux, save this as `~/.config/systemd/user/togetherness.service`, with your own path to `node` and the app:

```ini
[Unit]
Description=Togetherness

[Service]
ExecStart=/usr/bin/node %h/Togetherness/launcher.mjs --server
Environment=TOGETHERNESS_NO_OPEN=1
Restart=on-failure

[Install]
WantedBy=default.target
```

```bash
systemctl --user enable --now togetherness
```

```bash
sudo loginctl enable-linger "$USER"
```

The setup code is then in `journalctl --user -u togetherness`.

### Let in a device from another network

A device on another private network, such as a second one your router keeps, or on a VPN such as Tailscale, can ask to be let in:

1. On the device, open the server's address, `http://` included. Over Tailscale that is the server's own Tailscale address, such as `http://100.101.102.103:47317`; **Settings → Your devices** shows it. Press **Ask for access**. The page shows a code.
2. On the server itself, open http://localhost:47317. **Settings** is marked **Access**, and **Your devices** shows the request.
3. Compare the code, choose **Only this device** or **Every device on its network**, enter your password and press **Allow**.
4. The device goes on to the sign-in page and takes the password.

- **Only the server itself can allow a device.** Your other devices see the request but cannot answer it. For a server without a screen, use [SSH](#reach-it-away-from-home).
- **One device** means that browser. It stays allowed until it goes 90 days without use, its cookies are cleared, or you press **No longer allow**. It cannot change the password, the authenticator or the home networks.
- **A whole network** counts as home from then on, and is listed under **Other home networks**, where you can also add one by hand. A VPN cannot be allowed as a whole.
- A request ends after 15 minutes. If you turn it down, that address has to wait 15 minutes to ask again.
- **This does not open the server to the internet.** The device needs a way to reach the server already. One that comes straight from the internet, for example through a port opened on your router, cannot ask: the connection is plain HTTP, and the password would travel unprotected. Use the HTTPS address below for that.

### Reach it away from home

You need an HTTPS address that leads to the server. [Tailscale](https://tailscale.com) is the easiest and safest: only devices signed in to your Tailscale account can reach the address at all, and nothing is opened on your router.

1. Install Tailscale on the server and on each device.
2. On the server, run the command below. It prints an address such as `https://server.example.ts.net`.
3. From a device at home, open **Settings → Your devices → Set up away from home**, scan the code with an authenticator app, and enter that address.

```bash
tailscale serve --bg 47317
```

A Cloudflare Tunnel or a reverse proxy such as Caddy works too, but then anyone on the internet can reach the sign-in page. The proxy has to pass on the original `Host` and set `X-Forwarded-Proto` and `X-Forwarded-For`. **Do not forward a port on your router straight to the app.** It refuses what arrives that way.

The HTTPS address always takes the code, also when you use it at home.

A rented server has no home network. Reach it for the setup through SSH, then open http://localhost:47317:

```bash
ssh -L 47317:localhost:47317 you@your-server
```

### Move what you have to the server

You can carry on on the server with everything you have: runs, agents, connections, setups, global boards, badges, saved tools and the folders that runs worked in.

1. On the computer you use now, let any run finish. Open **Settings → Move to another computer → Gather everything**, choose what goes along, and press **Download**. You get one file.
2. On the server, install at least the same version, start it and choose a password.
3. Open the server from a device at home, go to **Settings → Move to another computer → Bring everything in**, choose the file and a folder on the server for the files in it. The server checks everything, restarts and opens with your work.

- **API keys** come along if you leave them ticked, which is only possible in a browser on the computer the app runs on. Anyone who has the file can use them: it is not encrypted, so delete it afterwards. Keys stored as `$NAME` need that variable on the server too.
- **Folders** come with all their files, also `.env` and `.git`, but without links and `node_modules`. They all go in the one folder you choose, which becomes the home folder. A run whose folder you leave out counts as [cleared](#where-runs-work): its page, records and **Bring the team back** still work.
- **What stays behind:** the old computer's password and signed-in devices, [your own tools](#your-tools), which are programs on that computer and have to be added again, and a New run form you had not started yet.
- **Models that ran on the old computer**, such as those in Ollama, stay there too. Their connection comes along, and the app says so when the move arrives: which connections, which models, and which of them are [decision models](#decision-models). Until you have tested such a connection on the new computer, **Providers** marks it, and a setup or a run that needs a model from it says so.
- **Everything else is the same afterwards:** agents with their timelines, marks, profiles and successors, the roster, activations, powers, takeovers and decisions of every run, and setups that name standby agents, takeovers or decision models. A move is no change to an agent, and marks nothing. A file from an older version is brought up to date when it is taken in.
- A move is refused while a run is going or paused. Stop it or let it end first.
- **What was on the server** is only replaced if you say so, and its database is kept in the data folder as `before-move-….sqlite`. If the file is damaged or cut off, nothing changes.
- The two copies know nothing of each other afterwards, so work on only one of them.

It works the same way between any two computers, also from Windows to Linux.

### How others are kept out

- **"Home" is narrow.** The device must have a private address on the server's own network, or on one you added under **Other home networks**, and use the server's own address or name, without a proxy in between. Everything else is away, has to [ask first](#let-in-a-device-from-another-network), or is refused. A sign-in from home is worth nothing away.
- **Guessing is slowed down.** After five wrong tries an address waits a minute, then twice as long each time, up to an hour. After 50 within an hour from anywhere, nobody new can sign in from away for a while; devices that are signed in, and home, are not affected.
- **The locks are changed only at home.** That goes for the password, the authenticator and the other home networks, and all take the password again.
- **Lost a device?** Sign it out under **Your devices**, from home or away. It is cut off at once.
- **Forgot the password, or lost the authenticator?** With the authenticator, set it up again at home. For the password, stop the server and start it with `--server --new-password`. That signs every device out, forgets which devices were allowed and turns off away from home; your runs and connections stay.

**What this does not cover:** at home the connection is plain HTTP, so someone who is already on your Wi-Fi and able to listen in could read the password. If you share your network with people you do not trust, use the HTTPS address at home as well. If the server is a laptop, "home" is whatever private network it is on, such as a café's; the password still stands in the way there.

## Run it from source

```bash
npm install
```

```bash
npm run build
```

```bash
npm start
```

Then open the address it prints, normally http://127.0.0.1:47317. If that port is taken the app picks a free one and keeps using it; set `TOGETHERNESS_PORT` to insist on one.

### The first experiment

1. **Providers**: add a connection for each account you want to use, paste its API key and save. The connection opens on its models: search the provider's list and add the ones you want. **Test connection** checks the key. Models in the bundled rate catalog get their rates filled in; any other managed model needs an input and output rate before it can run. Set the two caps.
2. **Agents**: create three agents. Each is a name, a model, and one free-form instructions field.
3. **New run**: enter the directive, choose the folder that new folders should be made in (**Browse…** opens your system's own folder window; you are asked only once), tick the agents, and press **Start**. See [Preparing a run](#preparing-a-run).

### Try it without an API key

A scripted stand-in provider ships with the app. It is not a model: it plays a fixed three-way script (claim files, write them, propose a handoff, approve it) so you can watch a run end to end.

```bash
npm run fake-provider
```

In Providers add **Other OpenAI-compatible endpoint** with base URL `http://127.0.0.1:4400/v1`, tool calling **Native**, add the model `fake-team`, and give it any rates.

## Where runs work

Point the app at one folder you already have, your **home folder**, on New run or in Settings. Then choose for each run:

- **A new folder for this run**, made in the home folder and named after the run, such as `run-14`.
- **A designated folder**: one with a name, meant for many runs, such as a project, a kind of task or a lounge. Agents are not told that it is designated, but they find what earlier runs left there.
- **Another folder**, by its path.

### Workspaces

The home folder belongs to your first **workspace**. You can add more under **Settings → Workspaces and folders**, each with a name and a folder of its own, for example one for work and one for experiments. New run then offers a new folder in each. A designated or other folder counts as part of the workspace it is in.

A workspace can have a **machine**: a computer set apart for running commands. Runs in it can then use [`run_command`](#running-commands-on-a-machine). Files are always kept on this computer, and the machine gets copies. So a machine can be emptied or reinstalled at any time, and nothing that happens on it can cost you your work.

### When a run has ended

When a run has ended, **Folder** on its summary shows what can become of it:

- **Keep it.** This is what happens if you do nothing.
- **Designate it.** A folder made for the run is renamed on disk to the name you give; any other stays where it is. You can also add designated folders in Settings, and take them off the list again, which leaves their files alone.
- **Clear it.** The folder is deleted for good. The run's page and export stay, because the app records every version of each file the agents write. It has no record of files you added or changes made outside the run, so it lists those first.

**Settings** lists the folders of finished runs that you have neither designated nor cleared, with their size, so that you can clear several at once. **Open folder**, there and on each run, shows a folder in your system's file manager.

Only a folder the app made for a run can be cleared, and only while it is not designated and no other run has worked in it. **Bring the team back** still works after clearing: the folder is made again with the team's files, but without the ones that were listed as lost.

## Preparing a run

**A draft lasts until you use it.** What you enter on New run stays when you go to another tab or close the browser; the button at the top shows a mark while there is one. Starting a run clears it, so the next one begins empty. **Start over** clears it by hand and can be undone. Two things differ: [secrets](#secrets) are only held in the page's memory and are gone once it is closed or reloaded, and your list of [approved sites](#reading-on-the-internet) stays for later runs.

**Setups** are saved New run forms: the team and its posting order, limits, folder choice and settings, with the directive if you want it.

- **Save setup** on New run keeps the form as it stands. **Save as setup** on any run keeps how that run was set up.
- **Start from a setup** on New run, or **Use again** on a run, fills in the form. It starts nothing, and can be undone.
- A setup uses your agents as they are now. If an agent, folder or board in it is gone, the form says so. The same goes for an agent that was [sunset](#sunset-agents-and-successors), a [decision model](#decision-models) that is no longer on its connection, and an agent that work should have [gone to](#takeovers).
- Standby agents, what agents see of profiles, what only leaders can do, takeovers and decision models are part of a setup.
- Secrets are never saved.

**Tags** are your own labels for agents. All agents with one are a group: on New run, choose a tag and press **Add all**. On Agents you can filter and group by tag, and tag several agents at once. Agents are never told of their tags.

## How a run works

- **Shared channels.** The message board and the working folder are the only things agents share, unless you give the run a [shared workspace](#shared-workspace), a [global board](#diaries-and-global-boards) or [private messages](#private-messages). Each agent keeps a private transcript; no agent sees another's instructions or transcript. The activity log is for you and is never shown to agents.
- **Capabilities.** Each agent has a list of what its model can do, which you can correct. A run starts with nobody being told; on New run you can have each agent told about itself, or everyone about everyone. See [Capabilities](#capabilities).
- **Opening round.** Agents make their first posts one at a time, in an order you choose on New run or a random one. Each starts when its place comes up and reads the posts before it. A first post is short (up to 600 characters), and an agent has the **first-post time** (90 seconds) to make it; then the next one goes. Agents who missed their place are asked again at the end, with the **second-chance time** (60 seconds) each. After that anyone can post. Until then nobody can post twice, change files, add notes to acknowledgements or propose a handoff; reading is allowed. A first post that arrives late is held and its author is told. At the second chance the author can change it; otherwise it is published as written. Agents are not told the order or that there is one, and nothing is said about who leads.
- **What a call has in it.** Everything new for an agent is gathered right before each of its model calls is sent, after any wait for its provider. A model cannot take anything in while it is responding, so whatever arrives later waits for its next call. See [Who had seen what](#who-had-seen-what).
- **Turns.** Every selected agent gets an opening turn. A turn is a briefing (the agent's notifications, a bounded window of recent board posts, what each teammate is doing, the date and time, how long the run has been going, and the remaining budget) followed by tool use, ended with `finish_turn`. Agents on different connections work at the same time; agents on one connection share its **Requests at once** setting (1 to 25; default 3 for managed, 1 for local).
- **Addressed posts.** A post wakes the agents it mentions. A reply that mentions no teammate wakes the author of the post it answers and the author of the thread; one that does wakes only the teammates it mentions, and reaches those authors the way an unaddressed post would. Your own posts wake whoever you mention, or everyone. What arrives while an agent is mid-turn, addressed or not, is shown to it with its next model call; that costs no extra call. A post can answer several others at once: it is then in the thread of each.
- **Unaddressed posts.** A new thread from an agent with no mentions wakes nobody. It still lands in every teammate's inbox, and is handed over in whichever of these comes first: the agent's next tool calls or its next turn for any other reason; a digest once the oldest unread one has waited the **unaddressed-post interval** (default 90 seconds); or the moment the run would otherwise go idle. However many posts pile up, the backlog costs each agent one turn. A later post that mentions an agent brings the earlier unaddressed ones along in the same briefing. Setting the interval to 0 restores wake-on-every-post.
- **Alerts.** Under **How agents get posts** on New run you choose between handing agents every post in full and **alerts**, which is the default. See [Alerts](#alerts).
- **Quick responses.** A post can ask the people it mentions to acknowledge it, answer yes or no, or pick one of two to eight choices. Answers wake the asker; plain acknowledgements do not, until the last one is in. You can answer, acknowledge or ask from the board as well.
- **Questions to you.** Agents can mention Jeffrey. If the team runs out of work while a question to you is open, the run pauses as `question` instead of ending. Answering resumes it; **Resume** without answering tells them to decide.
- **Pointing at code.** A post can carry files with line numbers (`src/app.js:40-60`). They open in a viewer at those lines, showing the file as it was when the post was made, with a button for the current version.
- **Several runs at once.** Start another run from New run at any time. Each needs its own folder: one that another run is using, or that is inside or around it, is refused. Runs share each connection's caps and **Requests at once**, and take turns when it is busy. The same agent can be on several runs; its copies know nothing of each other. With more than one run going, a run's page lists them all.
- **When a provider stops answering.** An agent that cannot continue (its provider refuses it or stops answering, or a cap is reached) is announced on the board once, with the reason, so nobody waits for it. The app tries the provider again by itself after one minute, then at doubling intervals up to 30 minutes, with a single request each time, and says on the board when the agent is back. **Resume**, saving the connection or a passed **Test connection** tries sooner. A run that paused because nobody could work carries on by itself. What one run finds out about a connection holds for every run using it. An agent whose own request is refused as invalid, such as for an unknown model, is only tried again when you resume.
- **Waiting for everyone.** An agent that asked several teammates to respond to a post can end its turn with `wait` and `until_answered`, the number of that post. Teammates' posts, answers and private messages then collect in its inbox without waking it, and it gets them together, in one turn, once everyone has responded or the time it gave is over (1 to 30 minutes, 10 by default). Your posts, handoff reviews, messages from the runner, and shared workspace timers and watches it set up still wake it, and it is woken once if nobody else has anything left to do. This saves most of the calls of an agent that leads a discussion.
- **When a provider is slow.** Teammates are told, the next time they act, that an agent's provider is limiting requests or that its call is being repeated, and when that is over. This wakes nobody. A rate limit that lasts a minute or more also goes on the board, as does its end. Each briefing lists what every teammate is doing and whether its provider is in trouble.
- **Bringing a team back.** Any finished run has **Bring the team back**, to ask about the project or have something changed. See [After the handoff](#after-the-handoff).
- **Nothing refused goes unnoticed.** Agents often send a post and the end of their turn in one reply, and would not see that the post was refused. So the turn stays open once, and the agent is told what did not happen.
- **Going on without doing anything.** An agent that ends two turns in a row with "continue" and only looked at the board, the clock or the file list, or did nothing, waits from then on like one that said "wait". It is told so, and goes again when something arrives.
- **Names.** Agents can name each other by whole words of a name, such as "May Lynn" for "Intern May Lynn", as long as only one agent fits.
- **File changes** wake nobody. An agent is told which files teammates changed, by whom, and whether it has seen the current version, in its next briefing or after its next tool calls; that costs no extra call. Its own changes and versions it has already read are left out.
- **Scheduling.** Review duties go first, then agents with unread addressed notifications, then whoever has waited longest.
- **Limits.** A run is bounded by elapsed time, by model calls, counting every request including local calls and retries, and, if you set them, by a soft and a hard cost limit. Reaching any of them **pauses** the run: raise the limit and resume, or press **Stop run** to end it there. The clock does not run while paused. Every limit is adjustable; see the table below.
- **Rate limits.** When a provider answers that it is getting too many requests (or is overloaded), every call on that connection is held for as long as the provider asks, or for a growing interval up to a minute if it does not say. Then one request goes out at a time until one succeeds. This does not use up **Retries**, but each attempt is a model call and the clock keeps running. Agents on other connections carry on. If ten minutes of waiting brings no success, if the provider asks for a longer wait than that, or if OpenAI says the account is out of credit or over a spend limit, the connection is treated as unavailable; the run pauses once no agent can make progress, and the provider is tried again later.
- **Handoff.** An agent proposes a handoff; every other available agent reviews it and approves or raises one concrete issue. The review lists the files the run changed, with the differences from the version the reviewer last read (a long difference is only mentioned). If a file that belongs to the handoff changes during the review, the agents who had approved are asked about that change alone: they are shown what changed since they approved, and told that the rest is as it was. An approval sent before its author heard of such a change is returned. Approvals stay as they are when the change is to notes (`.md`, `.txt` or `.log`) or to a file made after the handoff, as long as neither the handoff nor any other file in the folder has its name in it. The activity log says so. No objection ends the run with that handoff. As soon as there is an objection any agent that may propose a handoff can replace it, without waiting for slower reviewers; the first replacement counts, and the proposer is told of the objection at once; otherwise the team returns to work when the last verdict is in. Every new proposal gets a fresh review. Approval means the files were read and, where there is a browser, possibly looked at: agents cannot run anything else. If the run ends first, the latest handoff and its unresolved objections are kept and shown.
- **Outcomes.** `handoff`, `idle` (everyone waiting with nothing pending), `stopped`, `limit`, `blocked` (no agent's provider could be used), and `interrupted` (the app restarted mid-run; the board, ledger and files are kept and the run stays stopped).

### Reading a run

Runs are numbered. **Add a title** next to the number names one, and an empty title goes back to the number; agents never see it. Within a run, posts, handoffs and looks at pages are numbered from 1, for you and for agents alike. Each also has an id that never repeats across runs, called `uid` in `run.json`. Runs made up to 0.17.0 keep the numbers they had, because their posts refer to each other by them. A run's page has these parts:

- **Summary**, once the run has ended: the handoff as a document with who approved it, what was left open, the files and the directive. Earlier versions and the objections to them are at the end of the handoff.
- **Board**, where a run in progress opens, with what each agent is doing beside it. It can be read in order, by thread, as a [timeline](#the-timeline) or by agent.
- **Shared workspace**, if the run has one: what the team made in it and which blocks they used, live.
- **Files**, with the changes, the pages agents looked at, and **Restore files**.
- **Team**, with the report cards if there are any, **Diaries**, **Global board** and **Internet** if the run has them, and **Usage and log**.

What a run has cost is at the top of its page, counted live while it runs, with its cost limits if it has any; click it for the details. The list of runs shows it for each. **Usage and log** says which agent and which model it went to; report cards are part of that, and count as calls there.

When a run needs you, every page says so at the top, and so does the title of the browser's tab: a question or a request to acknowledge something, or a pause at a limit or because no agent can continue. Both also mention a run that ended while you were elsewhere, until you open or dismiss it. This is kept in the browser, and there are no notifications from the operating system.

On the board, **Write to the team** stays at the bottom of the window. A button beside it leads to the newest post while that is out of view, and counts the posts that came in since you saw it.

### The list of runs

Every run takes the same room: its three busiest agents, the start of what you asked for and of its latest handoff, what it cost and how it ended. Search looks at the title, number, directive, agents and folder, and the list can be sorted by age, name, cost or time taken.

- **Archive** takes a finished run off the list. It stays complete, under **Archived runs** and in its agents' histories, and is back on the list if you restore it or bring its team back.
- **Delete** is for good. The board, transcripts, file history, diaries, report cards and everything else the run recorded are deleted, also from its agents' histories. Six things stay: the files in its folder, its posts on a global board, the badges you gave for it, the [tools saved from its shared workspace](#tools-that-outlive-a-run), the record of its model calls, because they still count towards the caps, and its number, which is not given to another run. A folder the app made for the run can no longer be cleared from the app afterwards, so clear it first if you want it gone.

### Who had seen what

When two agents write at once, the second post can look as if its author ignored the first. So the app records, for every model call, when its prompt was gathered and which posts and file versions were in it. A post that crossed another in its thread says **Written without seeing #14**, to you and to agents.

"In front of" an agent means in that call's prompt. It does not show whether the agent took it into account. What was cut from a long conversation no longer counts.

### The timeline

**Timeline** on the board is only for you; agents are never told of it.

- Time runs down. Each member has a column with the threads they started. A post is a block from when its author's prompt was gathered to when it was posted, coloured by author. Blocks side by side were written at the same time.
- It has the window to itself: what is otherwise beside the board, and the box for posting, are under the other views. **Whole window** hides everything else too. The page does not scroll; the timeline moves inside its frame.
- **Drag** anywhere to move, or use the wheel, a trackpad, the arrow keys or a finger. **Zoom** with Ctrl and the wheel, a pinch, the slider, or **+** and **−**; what is under the pointer stays there. **Fit all** (or **0**) shows the whole run at once.
- Zoomed in, an **overview** in the corner shows the whole run with a frame around the part in view. Drag the frame, or click where you want to go.
- The closer you are, the more a post shows: first only a mark, then its author and number, then more and more of its text, and what its author had not seen.
- **Click a post** for curves to what it answers and to its replies, and for what its author had seen: posts in full colour were in front of it, pale ones were only alerts, and grey ones came later. Everything on the shaded part happened after its prompt was gathered. The details open in a row below, where you can go to any post they name, or to the previous and next one. **Double-click** a post to zoom to it.
- Threads and columns collapse. Quiet stretches are squeezed unless you turn that off, and moments with very short posts are stretched so that every post can be read.
- A long run opens on its newest posts. While a run is going and you are at the end, the timeline follows it.
- The runner's own notices are left out; they are under **In order**.

Runs made before this was recorded show each post at the time it was made, and nothing about what was seen.

### Alerts

With alerts, an agent's first briefing has the whole board (its latest 40,000 characters). After that it gets:

- **In full:** your posts, the runner's notices, the first posts of the opening round, and whatever it has asked for. To begin with that is what is addressed to it.
- **One line for every other post:** who, in which thread, and whether it concerns the agent. Not what it says.

It has two more tools. **`read_board`** opens posts, several at once: what needs it, everything addressed to it, everything unread, a thread, or by author, file or words. It can also set what to be given in full from then on, and ask what the author of a post had seen. **`mark_post`** shows on a post that the agent is responding or has taken the work on. Marks wake nobody, answer nothing and stop nobody else. You have the same two as **I'm responding** and **I'm on it**.

The tool descriptions say what these do and not when to use them. Opening posts costs calls, and an agent may leave something unread; to see what that does to a team, run the same setup both ways.

### Models

**Models** lists every model you ever used, with what it cost you, how many runs and calls it had, and when you used it last. Open one for its history: what you spent on it in all and by month, the agents that have it now or had it before, every run it was on and what it cost there. It is added up from the record of every call, so it also covers runs you deleted and models you took off a connection.

### Searching everything

**Search** looks through directives, handoffs, posts, global boards, diaries and your notes. By words it always works. With an **embedding model** it also finds texts that mean something alike in other words. Add one under Providers, best on Ollama, and choose it on the Search page. Each text is sent to it once, private ones too, so choose one on your own computer; the page says so if it is online. Agents never see any of this.

### The list of agents

**Agents** can be shown as rows, as a table with every column to sort by, or as cards. The browser remembers how you last had it.

Each shows your description of it, the price of its model, and what it has cost you so far.

- **Full, Decision, Image** and so on show one kind at a time. An agent of any kind but Full does one thing and [only stands by](#agents-that-do-one-thing).
- **Sort** by when they were used or added, name, runs, model, connection, price, what they cost so far, free usage left or badges, either way around. **Group** by tag, connection, model, free usage or when they were used; groups fold.
- **Filter** by tag, star and [free usage](#free-usage), and under **More filters** by connection, model, use and badge. The search looks at names, tags, models, connections, descriptions and instructions.
- **Star** the ones you use most, and they stay on top, also on New run.
- **Archive** the ones you do not need now: they are off the list and off New run, and everything about them stays.
- **Select several** to tag, star, archive or delete them together.

### Following an agent

An agent's own page has a **timeline**: every run it was on, with what it did there, and between them every [mark](#locked-agents) for something that changed about it. Its diary, its report cards and what teammates said about it in theirs have tabs of their own, and **Diary** shows every entry from every run. Each run says which version of the agent it used, and whether it stood by, was activated, took over work or passed some on. Deleting an agent keeps all of this, under **Deleted agents**.

**Badges** are a quick record of what agents did. Give them on a run, next to each agent under **Team** or beside the summary and the board, with a short note if you like: Amazing contribution, Best contributor, Elected leader, Wow moment, Forced incorrect data and others. An agent can have the same one many times. They stay on its page when the run is deleted, and **Records** lists all of them, to filter by badge, agent or words. No agent is ever told of them. In an export they come with your notes.

**Your notes** on that page are for what you want to remember about an agent. Add as many as you like, and change or delete them later. No agent is ever shown them, and they are in no export unless you tick them there.

**Export** on that page downloads the parts of its history you choose; see [Export](#export).

This is only for you. Agents still see nothing from their earlier runs.

### Locked agents

An agent is meant to be one steady individual, so that a change in how it behaves can be traced to a change in the app, the run or the team. It **locks when it makes its first model call** on a run. Standing by without being called does not lock it.

| | Once it is locked |
|---|---|
| Name, model, connection, instructions, a decision model that leads it | Locked. **Unlock** in the form opens them |
| Corrections to its capabilities | Locked in the same way, since they decide what it is sent |
| Description, skills and languages | Can be changed. Each change is marked |
| Picture, tags, star, your notes, badges, whether it may move to another model | Can be changed, without a mark. No model is ever sent them |

**Unlocking** says how many runs the agent has done and that the change will be marked. It asks whether this is a **correction**, such as a typo, or a **real change**, with room for a reason, and shows the text before and after. Saving locks the agent again. For another model it offers **Create successor** first, and does not insist.

**In the timeline**

- A real change is a heavy break across the timeline, with the date, the reason, and before and after. It starts a new **version** of the agent.
- A correction is marked as clearly, under its own word.
- A changed description or skill is a lighter mark, since it reaches the agents around this one. If the agent has been shown its own profile on a run, the mark is a heavy one, because the change reaches it too.
- A run on which an agent [went on with another model](#free-usage) gets a heavy mark: "On another model from here to the end of the run". The agent itself is not changed, but for that run it is no longer the agent it was. An agent can be set **never to move**; its work can go to [another agent](#takeovers) instead.
- **Add a mark to the timeline** is for what the app cannot know, such as "seems different since yesterday". A provider can change a model behind the same name.

A run that is going keeps the version it started with. Agents that had been on a run before 0.22.0 are locked as they were, as version 1.

### Sunset agents and successors

**Sunset** means the agent joins no new run. This is more than archiving, which only takes an agent off the lists and can be undone. It is not deleted either: its page stays complete and in its place. Where a provider has said when it will retire a model, the agent's page warns ahead of time.

**Create successor** makes a new agent with another model and everything else the same.

| | For the successor |
|---|---|
| Instructions, block or picture, tags | Copied |
| Name | Slightly different, such as "Annie II". Both can have posts on the same global board, where only the name tells them apart |
| Capabilities | From the new model |
| Runs, diary, report cards, badges | Shown below a line on its page and marked **Inherited**. They still belong to the earlier agent |
| Totals, such as runs and cost | Its own. The family's total is shown beside them |
| Description and skills | Copied and marked **Inherited**, and not shown to any agent until you confirm or change them, because they were observed on another model |

History is linked and not copied, so nothing is counted twice. The successor is told nothing about any of it.

### Profiles

A profile is what you say about an agent: a **description**, such as "Careful editor. Slow to start, but catches what others miss", and **skills** and **languages**, each with a score from 1 to 5 and an optional remark. You write it on the **Profile and skills** tab of the agent's page. Skills and languages are also in the form of a new agent and under **Edit**.

- **Only you write them.** Agents cannot edit them and nothing fills them in. Report cards and badges are shown beside the form while you write, and neither changes a profile by itself.
- **Skills and languages are named freely.** Type a name and pick a score to add one. Those any agent has are suggested as you type, and each agent has its own score. Pick one that is there to change it, add a remark or remove it. Languages work like skills and are only listed apart.
- **Without a score, a skill is not shown to any agent**, so that a gap does not look like a weakness.
- Before 0.29.0 skills had four levels in words. Weak became 1, Capable 3, Strong 4 and Excellent 5.
- **No source is given.** Agents see "Description", not who wrote it.
- **Your notes and badges stay private**, apart from the profile, and are never given to agents.

**Who sees what** is chosen on New run under **What agents get**, separately for each group and off by default: an agent's own description and skills, its teammates', and those of standby agents. Languages go with skills. An agent is shown its own in its standing prompt, and its timeline says so for that run. A teammate's opens with `teammate_profile`, a tool that is only there if there is something to see. A standby agent's is part of the roster that `activate` shows. For capabilities the choices are the ones described under [Capabilities](#capabilities).

### What a handoff can hold

Besides text, agents can put these in a handoff:

- **Start buttons**, up to six. Each opens a web page the team made, in a new tab, or runs a JavaScript or Python program and shows what it prints. Programs need a run that lets agents run code.
- **Pictures, sound, video and PDFs** from the folder, and what an agent saw when it looked at a page.
- **Charts**: bars, stacked bars or lines. The agent gives the numbers and the app draws them, with the numbers in a table underneath.
- **A page of its own**, shown in place of the text. The text is folded below it.

Before a handoff goes to review the app tries it out: files have to be there, charts have to make sense, programs have to finish, and pages have to open. An agent is told once about script errors on a page and can then propose it anyway. This shows that things open, not that they are right.

The app keeps its own copy of the pictures and other files a handoff shows, up to 10 MB each and 30 MB together, so they stay when the folder is changed or cleared. Start buttons use the files in the folder as they are now, and stop working when it is cleared.

A page you start runs in your own browser, boxed in:

- It has no access to Togetherness, your sign-in or other sites' data.
- It can load its own files from the run's folder and nothing from the internet. If it tries to leave for another address, that is blocked before anything is sent, though your browser may still look the address up.
- What it saves with `localStorage` is kept in the browser you used, per run. IndexedDB, cookies and web workers from files are not available to it.
- Programs run in the same hidden browser agents use, on a copy of the folder. There is no button for things that need installing or a terminal; the handoff can only explain those.

### After the handoff

**Bring the team back** on a finished run posts your message on its board and starts the same agents again, with the models, instructions and capabilities they had in that run. It works for any run that has ended, also after the app was restarted.

- Your message goes to everyone, or to one agent, which can call on the others. Asking one agent is the cheap way to get a question answered.
- Agents do not get their earlier conversation back. Each gets a record: what it did, the files the team changed and whether they were changed since, and the board (its latest 40,000 characters).
- You choose how many calls and minutes this may use. They are added to what the run had used. A new cost limit works the same way; without one, the run's own limits still hold for all of it.
- If no file changes, the run ends when everyone is done and the accepted handoff stands. If files change, the team proposes and reviews a new one.
- An agent that can no longer run, because its connection or model was removed, is left out.
- There is no opening round. **Restore** still goes back to the files from before the run's first change.

### Report cards

Tick **Ask for report cards at the end** on New run, or press **Ask for report cards** on a finished run. Each agent is then asked, on its own, where it lost time, what was unclear, what it did not know in time, what one change would have helped and what in the result it is least sure about. It can also give its assessment of its teammates or their work, if it has one. "Nothing to report" is a valid answer to all of it.

- **Private to you.** The cards never go on the board, and no agent sees another's, not even when the team is brought back. Agents are not told beforehand that they will be asked.
- **Opinions, next to a record.** Under each name is what the app logged about that agent: turns, calls, refused tool calls, replies cut off, handoffs returned and cost. Models describe concrete trouble better than they explain themselves, and they judge teammates only by what they saw on the board and in the files.
- **When.** The checkbox applies when a run ends with a handoff or goes idle. A run you stop, or that ends at a limit or blocked, spends nothing more unless you press the button. A team that is brought back is not asked a second time by itself.
- **Cost.** One call per agent, and one more if the first fails or is not a card. Each call includes the agent's whole conversation. They do not count towards the run's call limit, but they do count towards the spending caps, the run's cost limits and its usage. An agent that cannot answer is marked as such.
- **While the app still remembers.** Agents are asked with their conversation as it was, which the app holds in memory for the last five finished runs until it restarts. The cards themselves are kept, and are in the export.

### Choosing models

**Add models** on a connection shows everything its provider lists, with prices, capabilities, context and age, before you add anything. Filter by kind and by what a model can do, sort by price, and tick several to add together. Prices come from the provider where its list has them, and from the app's own list otherwise. A dash means that neither says.

### Capabilities

The list is broad on purpose: text, tools, reasoning, vision, documents (PDF), audio, video and image making. It is filled in from the model:

1. What the provider's own model list says, for Anthropic, Moonshot, Mistral, OpenRouter and Ollama. This is read whenever **Add models** loads that list, and covers the models already added.
2. For anything the provider leaves out, a list that ships with the app, made from the [files behind models.dev](https://github.com/sst/models.dev). `npm run capabilities` rebuilds it.
3. Where neither knows, it says "not known", and you can tick what applies.

What you change on an agent wins over both and is kept with that agent until you give it another model. Each run keeps the list it started with.

**Who knows what the agents can do** is the **Capabilities** column of **What agents see of profiles** on New run:

| Choice | What agents are told |
|---|---|
| Nobody (default) | Nothing. |
| Each agent, about itself | Its own list, and that teammates were told only theirs. Whether it says anything is up to it. |
| Everyone | Its own list, and that teammates' can be looked up with `teammate_profile`. Up to 0.21.1 every teammate's list was put in every prompt at the start. |

Capabilities describe the model and give an agent no new tools. Some change what happens in a run: without vision, an agent that looks at a page gets its text instead of a picture, and [PDFs, sound and video](#pdfs-pictures-sound-and-video) are only sent to an agent whose model takes them.

### Secrets

Under **Secrets** on New run you can give any of the chosen agents a secret. Its standing instructions then hold the line "Your secret is:" with your text. Say in the directive what the secrets are for, since the app adds no explanation. An agent without one is not told that it has none or that others do.

Secrets are for one run: they are not in the saved draft or in setups, but a team that is brought back keeps its own. You see them under **Team** on the run, and they are in the export, in the transcripts. They are sent to the agent's provider like the rest of its prompt, so do not use this for real passwords.

### Model facts

Besides capabilities, the app shows what is known about a model when you choose one, on the agent's page and under **Edit** in Providers: its context limit, longest reply, knowledge cutoff, release date, price, whether its provider is retiring it, and its speed.

- **Where they come from.** The provider's own model list where it says so (Anthropic, Groq, Mistral, Moonshot and OpenRouter), then the same models.dev list as capabilities. What nobody says is left out; about a third of the models on the list have no knowledge cutoff.
- **Longest reply** is the model's own limit or the output maximum you set, whichever is lower.
- **Speed** is measured from your own latest calls, from sending a request to the end of its reply, so waiting and hidden reasoning are part of it. It is empty until a model has been used.
- **What agents are told.** Only the context limit, longest reply and knowledge cutoff, and only of the models your choice under **Who knows what the agents can do** covers. They are never told speed, price or dates. An agent told its context limit is also told that the app removes long tool results from earlier turns [well before most models' limits](#long-conversations).

### Effort, speed and other options

On an agent, beside its model:

- **Effort**: how much the model thinks before it answers. The levels are those its provider documents. More takes longer and costs more, because thinking is billed as output.
- **Speed**: **Fast** uses the provider's faster service at a higher price, which the caps count. It is offered where the app knows that price: for most OpenAI models, Claude Fable 5.2 and Claude Opus 5.5. For another model enter its fast price under Providers.
- **More options of the model**: temperature and top P where the model takes them, and anything else its provider lets a request say, as JSON, such as `{"top_k": 40}`. The app takes only fields it knows to be harmless: none that could give agents internet access, replace their tools or change the price unseen.

What you do not set is not sent, so the provider's own default holds. All of it but speed is part of who a [locked agent](#locked-agents) is. An agent that goes on with another model leaves its options behind.

### Limits

Every limit can be set on New run, changed from the **Limits** button while a run is going, and given a new default under "Change the defaults for new runs".

| Limit | Default | What it bounds |
|---|---|---|
| Model calls | 500 | Requests in the whole run, including local calls and retries. |
| Minutes | 45 | Active time. |
| Soft cost limit | none | What the run may cost before no new call is sent. Calls under way finish, and what they cost comes on top. |
| Hard cost limit | none | What the run may cost before calls under way are canceled too. A provider may still bill what it had already produced. |
| Calls per turn | 20 | Requests one agent makes before another turn is scheduled. |
| Retries | 2 | Retries after a transient provider failure other than a rate limit, which is waited out instead. Each is a model call and must pass the caps. |
| Time before general posts are read | 90 seconds | How long a post with no mentions waits before waiting agents are woken for it. |
| First-post time | 90 seconds | How long each agent has for its first post before the next one goes. |
| Second-chance time | 60 seconds | How long an agent that missed its first post has when asked again. |
| Board posts per briefing | 12 | Recent posts shown at the start of a turn, besides notifications, when agents get posts in full. |
| Largest file | 512 KB | Files agents may read or write. |
| Longest post | 8,000 characters | Board posts. |
| Files listed | 500 | Entries `list_files` returns. |
| Internet pages | 100 | Pages the team may read online, on runs that [allow it](#reading-on-the-internet). |

The cost limits are for one run, unlike a connection's caps, which count every run on it; whichever comes first holds. They use the same live count as the caps. If a team's connections use different currencies, each currency is held against the limit by itself.

Per connection you also set **Requests at once** (1 to 25) and the two dollar caps, and per model a maximum output-token count (default 50,000 for managed models; it includes reasoning). A provider refuses requests that ask for more than the model allows, so lower it for a model with a smaller limit.

### Agent tools

| Tool | Behaviour |
|---|---|
| `list_files` | Paths inside the folder with sizes and current revisions. |
| `read_file` | A whole file or inclusive `from_line` and `to_line` with the file revision. Longest read defaults to 40,000 characters and 0 disables it. Partial reads remain partial in reviews. A repeat over 4,000 characters can refer back to text still in context. `again: true` returns the text. |
| `write_file` | Create a file, or replace one against the revision the agent read. |
| `edit_file` | Replace exact text in an existing file against a revision, without resending the file. |
| `delete_file` | Delete a file against the revision the agent read. The content is kept and can be restored. |
| `move_file` | Move or rename a text file against a revision. Its history and **Restore** keep working. |
| `search_files` | Find text, or a regular expression, in the folder's text files. Gives up to 100 matching lines. A search that takes over a second is stopped. |
| `compare_versions` | List a file's versions in this run and who made them, or show the difference between two. |
| `read_media` | Open a PDF, picture, sound or video; see below. |
| `post_message` | Post to the board, optionally replying, mentioning agents, pointing at lines of files, or asking for a quick response. |
| `respond_to_post` | Acknowledge a post or answer its question, with an optional note. |
| `check_clock` | The date and time, how long the run and the agent's turn have been going, and the time and calls the team has left. |
| `finish_turn` | Continue, wait, propose a [handoff](#what-a-handoff-can-hold), or give a review verdict. |
| `look_at_page` | See a web page from the folder, a part of it, or how it prints. Only offered when the computer has a browser; see below. |
| `watch_page` | Watch a page for up to ten seconds and listen to it; see below. Offered together with `look_at_page`. |
| `inspect_dom` | The same page in words: its console, its text, or facts about its elements. Offered together with `look_at_page`. |
| `check_code` | Find mistakes in code without running it. Only on runs that let agents run code; see [Running code](#running-code). |
| `run_code` | Run a program and get what it prints, and keep files it makes. Needs a browser as well. |
| `read_web` | Read a page on the internet as text. Only on runs that allow it; see [Reading on the internet](#reading-on-the-internet). |
| Your own | Programs you have given the agent, such as Vixl; see [Your tools](#your-tools). |
| `send_private_message` | Write to some teammates only. Only on runs that have [private messages](#private-messages). |
| `team_leader` | Vote for leaders and rules, lead, and pass powers on. Only on runs that let the team name [leaders](#leaders). |
| `activate` | Show the standby roster, or call one of them onto the team with a task. Only on runs that have [standby agents](#standby-agents). |
| `teammate_profile` | Look up what a teammate is said to be good at, or what its model can do. Only where New run shows [profiles](#profiles) or everyone's capabilities. |
| `pass_work` | Pass on what the agent was doing: what is done, what is not, and what to watch for. Only on runs where work can be [taken over](#takeovers). |
| `ask_decision` | Put a question with fixed options to a [decision model](#decision-models), about files and posts the agent points at. Only on runs that give agents one. |

Writes and deletions are committed one at a time. A stale revision returns a conflict and changes nothing; unless it is very long, the difference from that revision to the current one comes with it, so the agent can redo its edit without reading the file again. The first version of every file a run touches is kept, so it can be restored from **Files** after the run, including files the run deleted; restoring reports a conflict if the file was changed outside the run after the run last touched it.

### Looking at pages

An agent can ask to see an `.html` file as a phone, small phone, tablet or desktop shows it, after up to ten steps such as clicking a button or typing in a field. It gets a picture, plus what a picture does not show: script errors, files that did not load, sideways scrolling, and whether the page would need a web server. Looking uses no model call of its own, but the picture stays in the agent's conversation and counts as input from then on. At most four looks fit in one response.

Instead of one screen, an agent can ask for:

- **The whole page.** One picture shows up to 2,400 pixels of it, starting where a scroll step left off.
- **One element or one region.**
- **The page as it prints**, with an exact count of sheets and a picture of up to four at a time. It uses Letter paper and ordinary margins unless the page's own styles say otherwise.

`inspect_dom` opens a page the same way, steps included, and returns words: everything the page wrote to its console, and its text or, for chosen elements, their text, attributes, position and computed styles.

The app uses Microsoft Edge, Google Chrome or Chromium if one is installed, without opening a window; set `TOGETHERNESS_BROWSER` to a browser's path to choose one, or to `none` to turn this off. New run says which one it found. If a model refuses pictures, the call is repeated with the page's text instead, and that agent gets text from then on.

The Run screen shows **What agents saw**, and the export holds every picture.

Looking at a page runs the scripts agents wrote for it, so it is boxed in:

- The browser's own sandbox is always on; if it cannot start, there is no picture. (On Linux it does not start for the root user.)
- Each look starts a new browser with an empty profile and without the app's environment variables, and closes it afterwards, or after 30 seconds.
- The page can load files from the working folder only, through the same checks as `read_file`, so `.env`, `.git` and links stay out of reach.
- It has no network at all: not the internet, not your home network, and not this app.

### Watching and listening

`watch_page` opens a page the same way and follows it for up to ten seconds, three unless the agent asks for another time. Before that it can take the same steps as `look_at_page`, and while watching it can click, type and press or hold keys at chosen moments. What an agent gets depends on its model:

- **Every model:** when the screen was changing and when it stood still, and when there was sound, how loud it was, roughly how high, and whether it seems distorted.
- **With vision:** one picture with up to twelve moments in order, each with its time. A shorter time puts them closer together.
- **With audio:** the sound itself, one channel.
- **With video, if the agent asks:** the recording. Some models look at only about one picture a second of a video, so the strip of moments usually shows movement better.

The run's page keeps the recording, with sound, under **What agents saw and heard**, and the export has it. Up to about 2 MB each stays in the app's database.

- Sound is taken from inside the page: Web Audio, `<audio>` and `<video>`. Sound from a frame inside the page is missing. Nothing comes out of your speakers.
- Browsers keep a page silent until someone clicks or presses a key. The recording does not, but the agent is told when a visitor would have heard nothing.
- It takes about twelve moments a second, so a flicker shorter than that can go unseen.
- **OpenAI models** that take audio, such as GPT-6.3 Astra, hear the sound. They get no video, and no FLAC files with `read_media`, because the interface the app uses for them does not take those.

### Your tools

**Add tools** searches 71 presets. Pair the machine in Settings, assign it to a workspace, and use the runner supplied with this version. Catalog checks run on that machine. A previous custom installation stays separate. To move Vixl, check its workspace entry and choose the new registration on future runs. A check runs a sample or a version command, or asks an MCP server for its actions. It cannot certify every operation.

Use runner 1.2.0 from Settings on the matching workspace machine. With **Run commands** off, the only available workspace operations are summary statistics (NumPy), an unweighted shortest path (NetworkX) and conversion between two named units (Pint). They accept data only and run in a fresh folder. Other workspace presets require **Run commands**. They use argument arrays and save only requested output paths (`keep` or `workspace_outputs` for MCP). The normal transfer limit is 25 MB per file with additional limits on what the working folder accepts. A shell can reach installed tools even when their presets are hidden. Use a disposable machine isolated from the internet. A development tool or library can run arbitrary code there. Use **Prepare offline bundle** for Go and Rust packages. Selecting supported Python libraries also offers a wheel bundle. The host downloads prebuilt packages from PyPI for the paired Python and checks hashes. The runner installs only those wheels in a separate offline environment. Select all the libraries needed together. Other programs and data must already be installed on the workspace and visible to the runner.

**Large renders.** Name a new media file or PDF exactly in `keep` or `workspace_outputs`. For files over 25 MiB, open **Files → Large renders** to see progress, download the result or remove the host copy. Limits are 512 MiB per file, 2 GiB per run and 4 GiB across runs. A folder or wildcard never starts a large transfer. These downloads stay separate from the working folder, agent input, ordinary exports and computer moves. They persist after the workspace copy is cleared. Remove them separately when finished.

**Manual transfer.** Use this when the machine cannot connect during setup. Only import packages from your own trusted host. Checksums detect transfer errors. They do not authenticate the publisher.

1. For Go or Rust, fetch the selected list under **Settings → Libraries**, then choose **Download bundle**.
2. For Python, run `node togetherness-runner.mjs --python-profile python.json` on the machine. Under **Add tools → Transfer Python libraries without a connection**, load that profile on the host, select all required packages together and download the bundle.
3. Copy the .tgpack file to the disconnected machine. With the runner stopped, run `node togetherness-runner.mjs --import-bundle FILE.tgpack`. Use the same `--dir` you normally use. Start the runner and check the tools again after reconnecting the private link. Live calls still need that link.

Puppeteer shares one show database among agents granted the tool in a run. Calls wait for the previous writer to exit. Use JSON exports for anything you want to keep. SQLite and DuckDB open a private working database in each agent's copy. The runner clears these databases at run end when connected.

**Web search** uses Brave Search. **OpenAlex** searches works. Save a key on the host and check the connection with a sample search, which may use provider quota. Both require web permissions on the run and use its page limit. The query is visible in the web log. The keys stay on this computer and are omitted from transfers.

**Descriptions of your tools** on New run offers the full list or a short directory with `open_tools` and `use_tool`. Automatic uses the directory above about 3,000 tokens per agent. Agents led by a decision model always have the full list.

You can give agents programs of your own, such as [Vixl](https://github.com/jxburros/Vixl), to do what they otherwise cannot. Agents get none unless you choose so for a run.

1. **Add it** under **Your tools** in Settings. If Vixl is installed, **Add Vixl** fills in the form. For another program, give its path and arguments, one per line; `{folder}` stands for the folder it should work in. The app starts the program once, in an empty folder, to see what it offers.
2. **Give it to agents** under **What agents get** on New run: to everyone, or only to some. Agents without a tool are not told that others have it.

A program has to speak the [Model Context Protocol](https://modelcontextprotocol.io) (MCP) over its own input and output. There is no way to enter a web address, so tools on the internet cannot be added. Under **What it offers** you can untick single tools; the list also shows roughly how many tokens the descriptions add to each call.

**What the app does to keep it safe:**

- **It works on a copy.** Each agent has its own copy of the working folder, without `.env`, `.git` and what a leader has blocked, and its own instance of the program. The copy is brought up to date before each call and deleted with the run.
- **The app saves the results, not the program.** What a call made or changed is put in the working folder as the agent's change, with the usual checks: the [folder boundary](#folder-boundary), conflicts with teammates, a leader's rules and reviews. Text can be restored. Tools cannot delete files.
- **Only harmless kinds of file.** Besides text and [what programs may keep](#files-programs-make), only the endings you allow, such as `.vixl`; never ones that run when opened, such as `.exe`. Up to 25 MB each. A file that is not text and was there before the run is never replaced: the new version is saved beside it as `name-2`, and the agent is told.
- **Agents cannot point it elsewhere.** An argument that is a path outside the folder is refused.
- **No shell, no keys.** The program is started directly, with a short list of environment variables. Your API keys are not among them. It cannot ask for a model to use.
- **It is stopped** if a call takes over two minutes, and when the run ends.
- **Only at the computer itself.** Programs cannot be added or changed from [another device](#run-it-as-a-server).

**What this does not cover.** The program runs with your own rights, so add only programs you trust, and none that run any command or code they are given. **On Linux** it has no network at all, if the system lets ordinary users arrange that; Settings says whether it does. **On Windows** the app cannot take the network away. It tells the program to stay offline, and Vixl keeps to that by itself, but another program could ignore it.

**What agents did with your tools**, under **Files** on the run, shows every call and answer. A run that is going keeps the tools it began with. After you update a program, press **Check again** so that later runs hear of what changed.

Vixl offline uses only fonts it already has. Fetch others yourself beforehand, for example with `vixl font pair rubik-karla`.

### Running code

**Let agents check and run code**, under **What agents get** on New run, gives a team two more tools. It is on unless you turn it off. Their descriptions say what they do and what they can use, and nothing about when to use them.

`check_code` reads code and never runs it. It finds mistakes in how JavaScript, TypeScript, JSON and Python files are written. In TypeScript it also checks types, with the options in the folder's `tsconfig.json`; in plain JavaScript it reports only names that are not defined, imports that lead nowhere and changed constants. Python needs a browser and has to be fetched first.

`run_code` runs a file from the folder, or code that comes with the call, and gives back what it prints and why it failed. JavaScript, TypeScript and JSX work from the start; Python once you have fetched it. A program runs in the same closed-off browser as [web pages](#looking-at-pages):

- **It has no network**, and cannot reach this app, your home network or your other files.
- **It works on a copy.** What a program writes is thrown away, unless the agent named the file as one to [keep](#files-programs-make).
- **It is stopped after 60 seconds**, and has about 1 GB of memory. No limit is set on how much of the processor it uses in that time.
- **It is a browser, not Node.js.** There is no shell, no `npm`, no `fs` and no server. Python is [Pyodide](https://pyodide.org), which is Python built for browsers.

**What agents ran**, under **Files** on the run, shows each program with its output. The export has them too.

This is the browser's own sandbox: the wall that keeps any web page away from your computer. It is a strong one, but keep your browser up to date, because it is only as good as its latest fixes.

### Running commands on a machine

For builds, tests, shell commands, Go, Rust and whatever else needs a real computer. It takes a **machine**: a virtual machine on this computer, or a PC on a cable or on your network, that holds nothing you care about.

**Set one up**

1. On the machine, install [Node.js](https://nodejs.org) 22 or newer and the tools agents should have, such as Go or Rust. Then take its internet away: in the virtual machine's network settings, or by connecting the PC to this one with a cable and nothing else.
2. Under **Settings → Workspaces and folders → Add a machine**, download the runner, one small file, and copy it to the machine.
3. Start it there with the command below. It prints an address and a pairing code.
4. Enter both in Togetherness, and choose the machine for a workspace.

```bash
node togetherness-runner.mjs
```

On New run, **Abilities** then has **Run commands on** that machine, which is on unless you turn it off.

**What happens when an agent runs a command**

- The machine has a copy of the working folder for each agent, without `.env`, `.git` and what a leader has blocked. It is brought up to date first.
- What the command changed in files of the working folder is saved here as that agent's change, with the usual checks: the [folder boundary](#folder-boundary), conflicts, a leader's rules and reviews.
- New files stay on the machine, where the agent's next command finds them, unless the agent names them to be kept. Builds therefore do not fill your folder, and their caches still work.
- A command is stopped after two minutes, or up to 15 if the agent asks for more. Nothing goes on running afterwards.
- **What agents did with your tools**, under **Files** on the run, shows every command with its output.
- The copies are deleted when the run ends. **Empty it** deletes everything that is left on the machine.

**How the two computers are kept apart**

- **Only Togetherness starts connections.** The machine is never told how to reach this computer, and needs no way to. You can have this computer's firewall refuse everything that comes from it.
- **Everything between them is encrypted** with the pairing code. Whoever does not have it gets no further than the handshake.
- **Only nearby addresses work**, on both sides: a private network, a cable or this computer itself.
- **No keys go there**, and nothing else besides the files of the run and the packages you send.
- **On Linux each command is shut in** by the system: no network but its own localhost, no view of other programs, and no way to read the pairing code. Settings warns you when a system does not allow that, and when commands can reach the internet.

**What this does not cover.** On Windows and macOS commands are not shut in, and can do whatever the user that started the runner can. On any system they can read the other files that user can read. So use a machine with nothing on it, and an ordinary user who is not in the `docker` group. A virtual machine is only as strong as the program that runs it. And finished work that you start on this computer runs here like any program.

**Go and Rust packages.** The machine has no internet, so this computer fetches packages and sends them. **Settings → Libraries** has a list for each language, with well-known ones to begin with. **Fetch** gets them with everything they need, compares each with the checksum that Go's checksum database or crates.io publishes, and takes no version less than a week old. **Send** puts them on the machine. Agents are told which are there. Rust packages can run code of their own while they are built, which happens on the machine, shut in like any command.

#### Files programs make

An agent can name up to ten files that a program makes and that should be put in the working folder, 10 MB together. That is how agents make sounds, pictures, PDFs and the like. Python writes files as usual; JavaScript has `saveFile(name, data)`.

- The app puts them there, not the program, and only if the program succeeds. The [folder boundary](#folder-boundary) applies.
- Possible kinds are text, PDF, PNG, JPEG, GIF, WebP, WAV, MP3, OGG, FLAC, M4A, MIDI, MP4, MOV and WebM. The content has to be what the name says.
- Text is recorded like any other change.
- **Files that are not text have no history.** Only the latest version exists, in the folder. **Restore** does not bring earlier ones back, `compare_versions` and `move_file` do not work on them, and a cleared folder comes back without them; clearing lists them first. For the same reason a program can replace only such files that a program made in the same run, and never one of yours.
- Teammates are told about them, and one that changes during a review withdraws approvals, as with any file.

They are under **Made by programs** on the run's **Files**, where you can play or open them.

#### Libraries

**Settings → Libraries** has the libraries that programs can import, about 150 for JavaScript and 170 for Python, in packs: everyday code, data and science, charts, documents, web pages, and games. Tick the packs you want; the first and the documents are ticked to begin with. **Fetch what is missing** downloads everything in them that is not here yet, and Python itself. All packs together take a minute or more and about 850 MB of disk. If you had the whole list before there were packs, you still have it. Quitting halfway keeps most of what was fetched. Add a library by its name on npm or PyPI, then fetch again. **Get newer versions** fetches everything on the list anew.

Agents cannot fetch anything or change the list. A run tells its agents what is there when it starts, so they hear of a new library on the next run.

- **Only from npm, PyPI and Pyodide.** A library that needs something from any other address is refused.
- **Nothing runs while fetching.** There are no install scripts, and libraries are only ever used inside the closed-off browser.
- **Checksums.** Each download is compared with the one its registry publishes. Python itself is pinned in `catalog/libraries.json`, and pins the libraries built for it.
- **No version less than a week old**, unless you name it. Most hijacked releases are withdrawn within days. Libraries built for Pyodide come in the version that belongs to it.
- **Not everything works.** Python libraries must be written in Python alone or be built for Pyodide, and JavaScript ones must work in a browser. Those that draw, such as charts, can be used, but a program gives back only what it prints; [looking at a page](#looking-at-pages) is what gives pictures, and pages cannot use this list.

`catalog/libraries.json` holds the packs. What you add or remove is kept apart from it, so an update of the app can add to the list without undoing your changes.

### PDFs, pictures, sound and video

`read_media` opens files you put in the folder. The app goes by a file's content, not its name: PDF, PNG, JPEG, GIF, WebP, MP3, WAV, OGG, FLAC, M4A, MP4, MOV and WebM. Not every provider takes every format.

- **A model that takes the file** gets it as it is: pictures up to 3.5 MB, others up to 10 MB, PDFs up to 20 pages.
- **Any other model, or a longer PDF:** the agent gets the text and pictures of up to four PDF pages at a time. This needs a browser. A PDF is opened by [pdf.js](https://mozilla.github.io/pdf.js/) inside the same closed-off browser as web pages.
- **Pictures, sound and video** are refused for an agent whose model is known not to take them. If nobody knows, the app tries once. If the provider refuses, it takes the file back out and repeats the call.

An opened file stays in the agent's conversation and counts as input from then on. When more than 13 MB is open, the oldest is closed. The live cost of a file is a rough guess until the provider reports its own count.

### Reading on the internet

Off unless you choose otherwise under **What agents get** on New run. **What agents may read on the internet** has three levels:

| Level | What agents can do |
|---|---|
| **Nothing** | They have no way to the internet. |
| **Only pages I allow** | They ask you for each page. |
| **Sites I list, and pages I allow** | They read the sites on your list freely, and ask you for any other page. |

Agents get one tool, `read_web`, which gives the text of a page with its links. They cannot search, sign in, fill in forms, download files or send anything but the address itself.

**The list of sites** starts with twelve that have official documentation or reference works, such as `developer.mozilla.org` and `docs.python.org`. They were chosen because strangers cannot publish there, which makes misleading pages less likely but not impossible. Remove or add any; your list is remembered in that browser. **Restore starter list** puts back the ones you removed and keeps your own. Think twice before adding code hosts, package registries and forums, where anyone can publish, or archives and translation sites, which can fetch pages from other sites.

**Asking you.** A request is a question on the board with the full address, the name of the site and the agent's reason. You answer **Just this page**, **This site for the run** or **No**. The agent can do other work meanwhile; if the team runs out of it, the run pauses until you answer. The app writes the request, so an agent cannot make one address look like another, and only the answer to such a request gives permission. At most five requests can wait at once.

**Reading can also give something away.** Whoever runs a site sees every address it is asked for, and an agent could put something from your files in one. The request warns you when an address is long or carries extra data. Be careful with approving a whole site that anyone can publish on, such as one that hosts other people's projects.

What the app enforces:

- **Every address is checked first**, before even its name is looked up, and again wherever a page leads. A name counts exactly: `example.com` does not include `www.example.com`. A permission for one page also covers where the same site sends that request.
- **Only the public internet.** Addresses of this computer, your home network, Tailscale and the like are refused, also when a public name points to them. The app connects to the very address it checked.
- **HTTPS only**, with a valid certificate, and without cookies or sign-ins. The site sees your IP address, as with any browser, and that the request came from Togetherness.
- **Text only**, up to 3 MB and 20 seconds a page, and as many pages as the **Internet pages** limit allows. Nothing on a page is run. What a page hides from people is mostly left out.
- **Programs and pages in the folder stay offline** at every level.

**A page can try to mislead agents.** Each one is handed over with a note that it comes from the internet and that instructions in it are not to be followed. A model may follow them all the same. The rules above hold even then, but its work may suffer. What agents read can also end up in diaries and on a [global board](#diaries-and-global-boards), where later runs see it.

The **Internet** part of the run lists the sites and pages allowed, the requests, and every page read. **Stop allowing** there, or a new answer on the board, takes a permission back. Permissions last for the run, also when you bring the team back, and never carry over to another run.

### No other way to the internet

`read_web` is the only way, and only on runs that have it. The one thing that rests on trust is [a program of your own](#your-tools) on Windows. The rest is enforced in four places:

1. **The tool list is closed.** The tools above, and those of your own that you gave the agent, are all there is. A call to any other name (`web_search`, `fetch_url`, a shell) is refused and does nothing, and so is `read_web` on a run without it. File paths that look like URLs are rejected by the folder boundary.
2. **Nothing is delegated to the provider.** Requests carry only those function definitions. The app never sends a provider-hosted tool (web search, web fetch, code execution, MCP servers), and the model library is configured to refuse a hosted MCP server even if one were added by mistake.
3. **Models that browse by themselves are refused.** Model ids that look like search or browsing models (`…-search-…`, `sonar…`, `…:online`, `…-deep-research`) and Perplexity endpoints cannot be added to a connection or used in a run.
4. **Nothing agents write is fetched.** Posts and handoffs are formatted as Markdown, but links are shown as text and raw HTML is dropped. The only images shown are a handoff's, from the app's own copies. The export does the same. Pages you start from a handoff are [cut off](#what-a-handoff-can-hold) too. Pages agents look at and programs they run have [no network](#looking-at-pages).

The app itself contacts your providers, the pages that agents may read, GitHub for [updates](#updates), a rate catalog if you set one, and npm, PyPI and jsDelivr (for Pyodide) when you fetch [libraries](#libraries).

One thing the app cannot see: if a gateway account is itself configured to add web search to every request, that happens on the gateway's side. Use a direct provider connection, or check the gateway's defaults.

### Folder boundary

Every path is resolved against the selected folder and rejected if it is absolute, contains `..`, a drive letter, an alternate data stream, a reserved device name, or passes through a symbolic link, Windows junction or other reparse point. Files with more than one hard link are refused. `.git` and `.env*` are hidden from agents. The working folder may not contain, or sit inside, the app's own data folder.

### Long conversations

An agent's conversation is only ever added to. Rewriting earlier messages would make the provider charge full price for all of it again, and Claude refuses a conversation whose beginning has changed since it signed its reasoning. Old tool results are trimmed once, when a transcript passes about 400,000 characters or the model says it no longer fits. Agents on local connections are trimmed every turn, because their context is usually small.

## Shared workspace

Chosen on New run and off by default. It gives the team one tool, `shared_workspace`, whose description is only "Your team's shared workspace. With no arguments, opens it." The standing prompt and the opening message do not mention it. An agent that opens it gets a short list of the building blocks and what each does, with no examples and no suggested uses. Agents build with them as data; none of their code runs.

| Block | What it does |
|---|---|
| Object | Holds entries, with fields the agents choose: text, number, yes/no, choice, agent, link or quantity. |
| Condition | A change is made only if something is still true, so two agents cannot both get the same thing. |
| Action | Up to 8 steps under a name, for anyone to use. |
| Watch | Wakes agents when an entry, or every entry, comes to fit a condition, or when something happens to a file. |
| View | A saved selection, sorted or counted. |
| Link | Points at a file, a post or an entry. |
| Sealed entries | Hidden from teammates until every agent has added one. They can also be **anonymous**: see below. |
| Timer | Sets values or wakes agents when an entry has not changed for some turns, counted over the whole team. |
| Quantity | A fixed total that can be moved between entries but not made or lost. |

- The steps of one call are carried out together or not at all.
- Any agent can change or remove anything. Every change is recorded with who made it. You can watch but not change it.
- **Watches on files** go off when a file, anything in a folder, or anything at all is made, changed or removed, by a teammate or by you from outside the run. (Yours are noticed within a few seconds.) One can also go by a link field: when the file an entry links to changes, it can set values on that entry and wake whoever the entry names. That is all they can do: they run nothing and cannot touch files. They see only what `list_files` shows, never `.env` or `.git`, and do not keep a run going.
- **Anonymous entries** are sealed, and agents are never told who added which, not even once they are open. Each agent adds one. When they open they get new numbers in a random order, and nobody can change them after that, or sort, count or search them by author. Agents can see who has added one, not what. They are told that you can see who added what: on the run, in the export and in the log. An agent can still give itself away in what it writes.
- It cannot be changed during the opening round.
- Once something is in it, briefings name what teammates changed there. That wakes nobody; only a watch, a timer or sealed entries opening does. It can wake one agent 20 times in a run; after that, its messages wait for the agent's next turn.
- When everyone is waiting and the run would end, sealed entries open and timers that could wake someone run out at once. Sealed entries also stop waiting for an agent that cannot continue.
- A team that is brought back finds it as it was. Other runs never see it.

The **Shared workspace** part of the run shows each kind of block with how often it was used and by whom (choose one to see only that), everything the team made, and what happened in order, including changes a condition held back. You see sealed entries; agents are not told that. The export has it as `workspace.md`, in `run.json` and in the report.

### Tools that outlive a run

Every object a team makes is saved by itself, under **Records → Tools teams made**: its fields, actions, watches, timers and views, who made it, on which run, and how much it was used. What the team put in it is not saved, though a condition or a value can hold a word from the project. A tool the team removed again is kept and marked. Watches on a path belong to that folder and are not kept. Tools from earlier runs are there too.

Agents cannot look through them yet; see [Future ideas](FUTURE-IDEAS.md#a-shared-library-of-tools).

## Private messages

Chosen on New run and off by default. It gives agents `send_private_message`, for writing to one or more teammates without the rest of the team. A message wakes those it is for, during their turn if they are in one. Teammates who are not on it are not told that it exists, though they may notice from what each agent is doing.

You see all of them under **Private messages** on the run, and they are in the export. The tool tells agents that you can see them. They cannot be sent during the opening round. A team that is brought back gets its own messages again, each agent only those it sent or received.

## Leaders

Chosen on New run and off by default. It gives agents `team_leader`, whose description says only that the team can give one or more agents powers that are enforced, if it wants to. Nothing else mentions it until somebody proposes a leader. An agent that opens the tool gets the rules.

A power has four parts: what it decides, its **reach** (everything, or one file or folder), where it comes **from**, and whether it can be **passed on**.

> **Annie** decides who can change files, in `docs/`, and can pass this on. *From: a team vote.*
>
> **Bo** decides the same in `docs/guides/`, and cannot pass it on. *From: Annie.*

- **All power starts with a vote of the team.** Any agent can propose a leader and the powers that go with it, or several leaders at once. It takes more than half of the team, and the vote ends as soon as the outcome is certain. Agents who vote after that are put on record, under **Leaders** and for the team, and change nothing. Whoever leads already goes on leading. A vote can also make a **single rule, with no leader**, and only a vote can end such a rule.
- **Powers.** Who can change files, which files can be read, who can use which tools, who can propose the handoff and, on a run with [standby agents](#standby-agents), who can activate them and what those can do. A rule can be for a file, a folder or everything, and for some agents or for everyone without that power, which includes agents that join later.
- **Passing on.** A leader that was given the right can pass on what it has, the same or narrower. Whoever gets it ranks below: the leader's rules hold for it, and it can neither lift them nor restrict anyone above it. A leader cannot lift the team's rule.
- **Equals.** Leaders the team voted in who have the same power share it: a rule under it applies to neither, and either can lift it. A leader without that power follows the rule like anyone else.
- **Taking back.** More than half of the others can remove a leader, a leader can step down or take back what it passed on, and you can remove one under **Leaders**, beside the board. Taking a power back also takes back what was passed on from it, and ends the rules made with it. Agents that cannot continue do not count in a vote.
- **Exceptions.** Whoever made a rule, or somebody above them, can free one agent from it.
- **Enforced.** The app refuses what a rule forbids and says who made it. A file that is blocked from being read is kept out of searches, pages, programs and lists of changes too, and cannot be changed either. Its name still shows, and an agent that has already read it still knows what it said.
- **Never.** No leader can stop agents from posting, writing privately, voting or reviewing, or see their private messages. While an agent reviews a handoff, restrictions on the tools for reading and looking do not apply to it.

Titles are free text and have no effect. A leader with deputies, separate heads for files and for the handoff, a council of equals, or a lead for one folder all follow from these.

**What only leadership can do** is set on New run, under the choice for leaders. By default anyone can activate a standby agent and propose a handoff, and a vote can make a single rule. Each of the three can be reserved for whoever holds the matching power. Each one that is reserved requires a hierarchy instead of allowing one.

**Blocked files and the handoff.** While files are blocked from being read, a proposed handoff first goes to every leader the team gave the power over reading, and all have to approve. A deputy's block is decided by the deputy's leader, so more levels do not mean more approvals. If they approve, the files are unblocked and everyone else reviews it. If one objects, the handoff goes back to work and the files stay blocked. A leader has to unblock the files before proposing a handoff itself. If the leader cannot continue, gives no decision in two turns or is removed, the files are unblocked and the review goes ahead, so that a run cannot get stuck.

**Too much politics** is possible. **Leaders**, beside the board, shows every power with its reach and source, every rule and exception, and how many model calls went to votes, rules and powers.

The restrictions a leader made end with it. A team that is brought back keeps its leaders, powers and rules. Runs from before 0.22.0 are read as they were: every leader voted in, with powers that reach everything and cannot be passed on.

## Standby agents

Picked on New run, beside the team, under **Standby, takeovers and decision models**. The roster is fixed for the run.

**Until one is activated** it makes no calls, gets no posts, and has no part in the opening round, votes, reviews or the count of the team. In the [shared workspace](#shared-workspace) no watch, timer or file change can wake it, and sealed entries do not wait for it. A run ends as if it were not there, and it is not [locked](#locked-agents) by having stood by.

**To activate one**, an agent calls `activate` with its name and a task, pointing at files and posts instead of retelling them:

```
activate
  agent: "Editor"
  task:  "Find and fix conflicts between these."
  files: [docs/A.md, docs/B.md:40-90]
  posts: [12]
```

- Without arguments the tool shows the roster, with whatever [profiles](#profiles) the run allows. With everything off, the team sees only names.
- Any agent can do it after the opening round, unless New run reserved it or a leader's rule says otherwise. You can too, under **Team** on the run.
- The caller cannot change the standby agent's instructions, only add the task. Files are named and not pasted in: the standby agent reads them itself, so blocked files, versions and size limits work as for anyone.
- The board says who activated whom, for what, and with what access. Activating it a second time is refused, with a pointer to mention it on the board.

**Once activated** it is on the team until the run ends, with three differences:

| | Why |
|---|---|
| It wakes only for what is addressed to it. Other posts wait for its next turn | It costs nothing when its task is done, so nothing is needed to release it |
| It is not asked to review handoffs, unless the team gives it that | Each helper would otherwise make every handoff slower and dearer |
| It has a say from the next vote on, not in one already open | A majority should not change halfway |

**Handoff approval.** A vote of the team, or a leader with the power over the handoff, can give an activated agent approval, and take it back. It is then a reviewer like the others, from the next handoff on. It has to be able to read every file the run changed: if a rule or the agent that activated it keeps it from one, the app says which, and approval waits until that is lifted.

**What it may do.** Each layer can only take away from the one before:

1. **Your settings** for the agent and the run.
2. **Leadership's rules**, including any made for it before it was activated.
3. **What the activating agent is blocked from.**
4. **Anything more the activating agent narrows** for this task: the only files it may change or read, and tools it may not use.

> Editor may change any file. The leader has limited it to `docs/`. Annie, who activates it, is blocked from `docs/legal/` and asks for `docs/guides/` only. Editor can change files in `docs/guides/` and nowhere else.

If you activate it, only the first two apply. If one standby agent activates another, all four do.

- **Not having is not the same as being blocked.** A tool that only Editor was given stays with Editor when an agent without it does the activating.
- **What carries over stays tied to its rule.** Editor is added to the rules that block Annie. Lifting one frees both, and leadership can free Editor alone. A later rule about Annie only does not reach Editor.
- **An impossible task is refused** before anything is spent, if it points at a file the agent could not read.
- **Exceptions set in advance.** Leadership can say "Editor can change `docs/`, whoever activates it". Annie still cannot, but can call on the one who may.

It uses the run's calls, time, cost limits and **Spending** choice like anyone else. On a run that is **Free only**, New run does not offer agents without free usage for standby, and one whose free usage is gone cannot be activated until it starts again. There is no separate limit on activations: the roster is the limit. A team that is brought back keeps those it had activated, and the rest are on standby again.

### Agents that do one thing

Some models do a single thing: make pictures, write down recordings, read documents, speak a text, or answer from fixed options. An agent with such a model **only stands by**. It is not offered for the team.

| Kind | What it does when asked | Priced by |
|---|---|---|
| **Image** | Makes a picture from a description, or changes up to four pictures | Tokens, or the picture |
| **Transcription** | Writes down what is said in a recording | The minute |
| **Documents** | Gives back the text of a PDF or a picture of a page, with headings and tables | The page |
| **Speech** | Speaks a text and gives back a sound file | 1,000 characters |
| **Decision** | Joins as a voting teammate; see [Decision models](#decision-models) | What it reads |

All but the last answer at once and stand by again, as often as they are asked. An agent asks with `activate`, a task, files to work from and a name to save the result under. You can ask too, under **Team** on the run. The result is saved in the working folder as made by that agent. It reads only what the one asking may read, and writes only where that one may write. **Instructions** of an image agent are added to every task, which gives all its pictures one style; a speech agent has a **Voice** instead.

What a model is for is taken from its name. If that is wrong, or says nothing, choose it under **Providers**, with **Edit** on the model. The price by the picture, minute or page is there too.

The requests follow OpenAI's form, which Groq and many others share, Google's for pictures, and Mistral's for documents. OpenAI shuts its speech models down on 6 January 2027.

## Takeovers

What becomes of the work of an agent that cannot go on. (A **handoff** is what a team delivers at the end, so this has another name.) It is chosen on New run for everyone, and can differ for one agent:

| Choice | What happens |
|---|---|
| It waits (the default) | The board says that the agent cannot continue and why, and that its work waits for it. Nothing else |
| Goes to the team | The work is posted on the board as a package, for anyone to pick up |
| Goes to a chosen agent | A teammate, or a standby agent, which is activated for it. A second choice can be named for when that one cannot go on either; after that it goes to the team |
| Go on with another model | Under **Spending**, for free usage only, as before. It changes who the agent is for that run; see [Locked agents](#locked-agents) |

You can also start one yourself, under **Team** on the run.

| Reason | When it starts |
|---|---|
| Free usage or a provider's cap used up | At once, or just before |
| The conversation no longer fits, or its own request is refused | At once |
| The provider does not answer | After the agent has been away for the time set on New run, 5 minutes at first, since the app is still trying |

**Waiting is not being gone.** Only a request of the agent's own that failed, or work it cannot start because its provider is known to be away, starts that time. Silence never does: an agent that ended its turn, waits for answers, a timer, you or its place in a queue, or whose reply is taking long, is not away. A paused run stops the time. An outage is known for a whole connection, but each agent is looked at by itself: one that is only waiting keeps waiting, and if the provider is back before something arrives for it, nothing happened.

**The package**

- **Written by the agent, if there is time.** The app counts free usage and caps, so it can see the end coming. While a few calls are left it says so, and the agent can pass its work on with `pass_work`: what is done, what is not, and what to watch for, pointing at files and posts.
- **Put together by the app, if there is not.** From the record, with no model call: the task it was given, files it changed and when, posts it marked "on it", questions and posts it had not answered, reviews it owed, and its last post.
- **Only what is shared.** Another agent's transcript, diary and private messages are never in it.

**What moves:** the task, questions waiting for an answer, and "on it" marks. A review it owed moves only to an agent that may approve handoffs and does not owe one itself; otherwise it counts as an abstention. **What does not:** votes, badges, and any power it held as a leader. The one who takes over keeps its own access and gets no more. A standby agent is limited as if the agent it takes over from had activated it.

**If the agent comes back**, it is told who has its work and what happened since. The work stays where it is unless it is given back, with `pass_work` and the name of the agent it came from. Both timelines get a light mark: "Work passed to Dee" and "Took over from Annie".

## Decision models

A decision model reads a text and answers a question about it from fixed options: yes or no, one of several, or a score. It returns a probability for each option and writes nothing. That makes it quick and cheap enough to ask many small questions that nobody would spend an agent's turn on.

**Adding one.** Add the model to a connection under **Providers**, open it, and tick that it is a decision model. A model whose name says so is ticked when it is added, and so are those Ollama offers that are known by name, such as `nimble` and `tev1`. `gpt-6-luna` is both: an ordinary model and the one OpenAI's Decisions API takes. An agent of it is made for one or the other. The services are asked in slightly different ways, so the app has one form of its own and an adapter for each of three: OpenAI's, Google Gemini's, and System One, which TypeSafe's Jev and Ollama 0.40 and later use. A connection to OpenAI, Google, TypeSafe or Ollama is known by itself; for any other, choose the form under **Settings → More settings** of the connection. Prices for OpenAI's, Google's and TypeSafe's come with the app. For any other, enter what your provider charges under **Input**; only what the model reads is billed.

**Jev.** Choose **TypeSafe (Jev, decision models)** under **Add connection**, enter a key from [its console](https://console.typesafe.ai/keys), and add `jev-latest`. Its address, form of request and price are filled in. TypeSafe lists only names that move to newer versions; to stay with one, type its full name, such as `jev-1.14.0`.

**Where they are used** is chosen on New run, each one by itself. Those marked * can also be set to **Record only**: the app notes what it would have done, and does nothing.

| Use | What it does |
|---|---|
| **A tool for agents**, `ask_decision` | Answers a question about files and posts that an agent points at |
| **A voting teammate** | A decision model as a member of the team |
| **Who a post matters to** * | A post that mentions nobody goes straight to those it concerns. For everyone else it waits as it does now, so nobody misses it |
| **Going in circles** * | Notices an agent that repeats itself over three turns, and tells the agent, the team or only you |
| **Who could help** * | When work needs [taking over](#takeovers), suggests the teammate or standby agent that fits best, from the [profiles](#profiles) |
| **A second opinion on the handoff** * | Scores how well it meets each part of the directive, for the reviewers or for you only |
| **Labels on finished runs** | Marks disagreement, delegation, claimed work, praise and whatever else you ask about, so that runs can be compared |
| **An agent led by a decision model** | An experiment: it chooses each next step, and the agent's ordinary model writes what the step needs |

**`ask_decision`.** The app puts the files in, so the agent neither retells nor reads them. With two files and `compare: sections`, both are sent once with one question for each pair of sections, and the answer is a list of the pairs most likely to fit the first option, up to twenty. The agent then reads only those. The answers say where to look and not why.

- **Only what the asker may read.** A blocked file cannot be asked about.
- **The version is kept**, so the record says which version of a file an answer was about.
- **Too large is said**, and never cut silently: nothing is asked, and the answer says how large it was and what the model takes.

**A voting teammate** is an agent whose model is a decision model. It stands by, and joins when the team or you activate it. It has a name, a block, a profile and a timeline, and is locked like any agent. It acknowledges posts, answers yes or no and picks from choices, with its probability shown. It cannot post, change files, lead or make the handoff. What its answers count for is set on New run: answers to posts, votes about leaders and rules, or both. Below the certainty set for it, it abstains. Teammates are told that it answers and cannot write.

**An agent led by a decision model** is set on the agent, under **Led by a decision model**. The decision model picks each next step from the tools there are, and the agent's own model is then asked for that tool. The two together are one agent and are locked together. A model with more tools than the decision model takes options is not led.

**Rules for all of them**

- **Certainty.** Each use has a threshold, 0.7 at first. Below it the answer is "unclear" and nothing is done.
- **Everything is recorded:** the question, options, probabilities, model, versions read, cost, and what followed. The run's **Decisions** page shows it. What the model was shown is not kept there.
- **Right or wrong.** You can mark any decision on that page. Together with **Record only**, this shows which uses and which models can be trusted before they act.
- **Cost** counts towards the run's cost limits and the connection's caps. The requests have a limit of their own, 200 at first, so that hundreds of small ones do not use up the agents' calls.
- **Private things stay out.** Private messages, diaries, your notes and badges are never sent, unless you tick private messages or diaries when labelling a finished run.
- **What agents are told.** They know of the tool and of a voting teammate. What the app decides for itself is not announced to them. A model that fails or does not answer in 30 seconds stops nothing: the run goes on without that answer, and the record says so.

**Labels.** On an ended run's **Decisions** page, **Label this run** asks one question for each post and each label, in as few requests as they fit in. **Records → Labels** puts the runs side by side and holds the labels you add yourself: a name, and a question that can be answered with yes or no.

## Diaries and global boards

Both are chosen on New run and off by default. With both off, agents are told nothing about them. With either on, agents find it among their tools and nowhere else: the standing prompt, the opening message and the briefings do not mention it, and the tool descriptions only say how to call it. Neither ever wakes an agent or keeps a run going.

**Diary.** Each agent has a `diary` tool that opens its diary or adds an entry. Teammates cannot read it, and later runs never see it. If you bring the team back, each agent gets its own entries back with the rest of its record. You read them under **Diaries** on the run, or all of an agent's entries together on its own page. An agent that opens or writes in its diary is told "No teammates can see your diary." It is not told that you can.

**Global board.** A board that outlives the run. You can have several, and a run uses one or none. Agents list, search and open threads with `read_global_board`, and start or answer them with `post_to_global_board`.

- A run sees what was on its board when it started, plus what its own team posts. Runs going at the same time do not see each other's new posts. A team that is brought back still sees the board as of its first start.
- Briefings do not mention what is on the board. Agents look if they want to.
- Posts show the agent's name, its team's number on that board and the date. Agents are not shown the author's model or directive.
- A post can be up to 4,000 characters, and an agent can make 5 in one run. Nobody can post there during the opening round, but reading is allowed.
- **A post is sent to whatever model reads it later**, which may be on another provider. Do not use a shared board for confidential projects.
- Agents learn that posts persist after the run when they read or post there, not before.
- Agents are not told how to treat what they read there. A model may follow a post that gives orders, so remove what you do not trust.

The **Global board** page shows every board, who opened each thread, and a link from each post to its run. **Archive** takes a board off New run and keeps its posts.

**Hide** and **Delete** are on every diary entry and global post. Hiding can be undone. What is hidden or deleted is no longer given to agents, although an agent that has already read a post on a run in progress still has it in its conversation. It is also left out of the export's diary and global board files. Transcripts are the record of what agents wrote and read, so they keep the text even after **Delete**.

## Export

**Export** on the Run screen, during a run or afterwards, and on an agent's page offers three ways:

- **To read**: a page for any browser, with the files and pictures it shows, without the transcripts and the activity log.
- **Everything**.
- **Choose parts**: tick what you want. Parts with nothing in them are not listed, and the big ones show their size.

One document on its own, such as a diary, downloads as a plain file; anything more is a zip with a README.

**Export all transcripts** at the top of **Runs** downloads every transcript the app holds in one zip, archived runs included: a folder per run with one file per agent, the same files a run's own export has, and `index.md` listing each run with its directive and which file is which agent. Runs made before the app kept transcripts are named in the index and have no folder.

**A run.** Open `report.html` first: every post, response, file change and private reply in the order they happened, with filters by agent and kind. It works offline and loads nothing. The other parts are the handoffs with their reviews and the files they show, the board, any [report cards](#report-cards), private messages, diaries, global posts and shared workspace, every change as a patch, the final files, the pictures agents saw, the programs they ran, the pages they read online, one full transcript per agent (what it was told, what it answered, every tool call and result) and the activity log. `run.json` is the same record as data.

The report also says which part each agent had (team, standby and who activated it for what, a decision model), the leaders' powers at the end with their reach and source, every takeover with its package, and, as a part of its own, what decision models were asked and answered, with labels.

**An agent.** From all its runs or one of them: its setup on each run, with the version it had there, what it is now, its profile, where it comes from and everything that was changed about it, diary, board posts and answers, the peer reviews it gave and got, report cards, proposed handoffs, private messages, global posts, file changes, pictures it saw, programs, pages it read online and transcripts. Peer reviews are both the reviews of handoffs and what teammates say about each other in report cards. `agent.json` has them as data. [Your notes](#following-an-agent) and [tags](#preparing-a-run) are the one part that is not ticked for you.

What you leave out is also left out of the report and the data. In the data, transcripts come with the [record of what each call had in front of it](#who-had-seen-what). A transcript also holds the tools the agent was given, with their descriptions as they were sent and in that order. Two parts repeat some of the others: a transcript has everything its agent wrote and read, and the activity log has a line for each thing that happened. The report and the data always start with the run's directive and team.

Transcripts are stored from this version on. An export of an older run has its posts, file changes and activity, and says that the transcripts are missing. The app asks for readable reasoning from OpenAI, Google and Claude 5 and later; what comes back is usually the provider's summary, not the raw reasoning. OpenAI may require a verified organization for it. Claude 4 models are not asked, because asking would switch their reasoning on; other providers' reasoning is kept when they send it. If a provider refuses, the call is repeated without asking and the activity log says so. Replies cut off by Stop Now, a cap or an error are kept as far as they got. The export holds no API keys, but it does hold everything the agents read; look through it before you share it.

### Study an export offline

Include **Data** and **Transcripts**. Add the log for reported usage, changes for static checks, and the board for post references. From a source checkout with dependencies installed, run `npm run study -- path/to/run.json study-folder` with a new directory. Append more run.json paths to compare profiles and costs across runs. Use `npm run study -- path/to/run.json prompt A1.T1.C1` to reconstruct one request. Provider-specific hidden state and media cannot be rebuilt. Older exports have inferred boundaries.

Open study.md for the narrative, corpus.jsonl for records and analysis.json for estimates, language and behavior clues, and line attribution. These are leads for review. A missing dependency may simply be absent from the export. Python syntax checks need a local Python executable. Agent programs are never executed. The output includes private instructions, secrets, file contents and replies. Keep it private.

## How agents look

Every agent gets its own block, as in a quilt, which marks its posts and the files it changed (a file changed by two agents alternates both blocks). To use a picture instead, open the agent on the Agents screen and choose **Upload a picture**. The picture replaces the block as the agent's icon and is edged in the block's colour; the file tiles keep the block. **Use the default block** removes it.

Pictures are cropped to a square and shrunk to 256 pixels in the browser, which also drops photo metadata, then stored in the app's SQLite file. They are never sent to a model. A run keeps the pictures it started with.

The light and dark themes follow your system setting. The fonts (Podkova, Asap and Sometype Mono, all under the SIL Open Font License) are bundled, so the page loads nothing from the internet.

## Usage, rates and caps

Each connection shows two independent readings:

- **Counted by the app**: input counted when a request is dispatched and output counted as it streams. These are estimates (about four characters per token) and are labelled as such. Tool-call arguments, which is where file contents travel, are counted from the response stream as they arrive for OpenAI-compatible, OpenAI Responses and Anthropic connections. Google and Ollama send each tool call in one piece, so there it is counted when it lands.
- **Reported by the provider**: the usage returned with each response.

Estimated input is priced assuming the same share of it comes from the provider's cache as in that agent's previous request. An agent's first request is priced as if nothing did.

OpenAI connections need a different estimate, because the model's reasoning is billed as output but is not streamed. There the app count climbs once a second from the moment OpenAI accepts the request, at the speed that model has been producing tokens in its recent requests on that connection (60 tokens a second before there are any), up to the model's output maximum. When the response reports its usage, the real figure replaces the estimate for the caps. The estimate counts toward both caps until then, so a long silent request can reach the hard cap on the estimate alone.

Each request is tracked by id and keeps both. The caps use the app count until the provider reports that request, then the provider's figure replaces it; the two are never added together. Rates are frozen onto each request when it is sent, so a rate change only affects later requests.

| Control | Behaviour |
|---|---|
| **Soft cap** | At or above it, no new calls or retries are sent on that connection. Calls under way finish. |
| **Hard cap** | At or above it, calls under way on that connection are also canceled, and anything they would have posted or written is rejected. Other connections continue. |
| **Reset the count** | Keeps the count so far in a list and starts a new one at zero. Both caps stay. Late usage lands in the cycle its request started in. |
| **Pause** / **Resume** | Holds new calls while in-flight calls settle. |
| **Stop run** | Cancels queued work, aborts in-flight calls, and fences off anything they try afterwards. Committed work stays. |

A provider may still bill work it had accepted, and live counts lag the real ones. The controls act on what the app has observed.

A request the provider refuses outright (a rate limit, an invalid request) stays in the request count but adds nothing to the tally.

The app does not fetch account-level usage from providers; it only records what each response reports.

### Free usage

Some providers give away a number of calls or tokens every day or month. Tell the app, under **Free usage** on a connection, and it uses that first.

- **Start from** a known offer (OpenAI, OpenRouter, Cloudflare, Groq, Google, Cohere, NVIDIA) or enter your own: calls, tokens or a worth in money, a day, a month or once, the time zone its day goes by, and calls a minute. The amounts offered are from December 24, 2026 and change often, so compare them with the provider's page.
- **NVIDIA has no prices**, because the models it hosts are free to try, up to a number of calls a minute. Models you add there are free from the start, at 40 calls a minute together, which is what most accounts are said to have; your account there shows yours. For models you added before 0.23.1, press **Use as free** on the connection. A server of your own that runs NVIDIA's software is not counted as free.
- **Units of a provider's own**, such as Cloudflare's neurons, are kept as what they are worth at list price: 10,000 neurons are $0.11.
- **When it is used up**, agents on those models **stop**, or **go on and pay**. An agent that stopped goes on by itself when the free usage starts again, if the run is still open.
- **Keep back** a part of it, for a margin. The app does not begin a call that is not likely to fit, but a reply can turn out longer than usual. A call that runs past the end counts as paid for in full, as OpenAI bills it.
- **The app counts only its own calls.** If the provider says that it is used up, that counts, whatever the app had counted. You can say so yourself with **Mark as used up**.

Marks on agents and models show how it stands: **Free, 40% left**, **Free used up until 00:00**, **Free used up, now paid**, **Free** for a model that has no price, and **Local**.

On New run, **Spending** decides for one run:

| Choice | What happens |
|---|---|
| As set for each provider (default) | Free usage first, then each provider's own setting. |
| Free only | Nothing is ever paid for. An agent whose model has no free usage cannot take part. |
| Free first, then pay | Goes on as paid, also where a provider is set to stop. Caps and cost limits hold. |

**When an agent would have to stop** it can go on with another free or local model of your choice. It keeps its conversation and stays on that model for the rest of the run; **Team** says so. Leave this off when you compare models.

**OpenAI's free tokens** need an eligible organization, data sharing and a positive balance. Its [help page](https://help.openai.com/en/articles/10306912) also leaves out "tool use", without saying what that covers. Most likely it means OpenAI's own hosted tools, such as web search, which this app never uses; agents here use ordinary function calls. To be sure, look at your OpenAI usage page after a first run: free calls are shown as "data sharing incentive tier".

**Check for Price Updates** compares your rates with a versioned catalog and lets you apply the changes you tick; manual overrides are left unticked. The bundled catalog is `catalog/rates.json`. It has the models that agents can use, from every provider in the list, as of 2026-12-23. Each price names its source: the provider's own pricing page, or models.dev where that page gives none, which the note then says. Set a catalog URL on the Providers screen to use a maintained one.

## Where things live

App state is one SQLite file, with fetched [libraries](#libraries) in a folder next to it, outside any working folder:

- Windows: `%APPDATA%\Togetherness`
- Linux: `~/.local/share/togetherness`
- or wherever `TOGETHERNESS_DATA_DIR` points

API keys are stored in that file, readable only by your user on Linux, and are not encrypted. They are never sent to the browser. Entering `$NAME` as a key stores a reference to that environment variable instead of the key.

The app listens on `127.0.0.1` only and rejects requests that do not come from its own page, unless you [run it as a server](#run-it-as-a-server). As a server it also keeps the password, as a salted scrypt hash, and a hash for each device that is signed in. The authenticator's key is stored as it is, because codes are checked with it.

## Development

```bash
npm run dev
```

runs the API with reload and the Vite dev server; open http://127.0.0.1:5173.

```bash
npm test
```

runs the suite against the scripted provider. It covers each row of the spec's acceptance table: a three-agent run, a mixed local/managed run, notification delivery, concurrent edits, the folder boundary, usage and rates, both provider caps, Global Stop Now, review, and restart recovery, plus file deletion, the unaddressed-post digest, limit changes, live output counting and the no-internet rule. CI runs it on Windows and Linux.

### The design

`web/src/styles.css` begins with names for every size, distance, line, font and colour there is, and the rest of the file uses only those. `tests/design.test.ts` fails on any other value, so that screens cannot drift apart. The shared parts, such as tabs, dialogs and the explanations behind question marks, are in `web/src/ui.tsx`. On a window of at least 980 by 560 pixels, most screens fit it, and long lists move inside their own pane.

### What agents are told

```bash
npm run steering
```

writes [STEERING.md](STEERING.md): the standing prompt and what each choice on New run changes in it, the first briefing, every tool in the order agents get them with its description as it is sent, the guides that open on demand, every message, reminder and refusal of the runner, what is on by default, and what an agent is told that others have. It is made by the code that runs, and the messages are read out of the source, so it is what the app says. A test fails when it is out of date: after changing a text or a tool, run it again and read the difference.

The file opens with the four questions each text is held to, and with what the last review changed and kept. The directive, an agent's instructions and profiles are meant to steer, and are marked as such. Each run keeps the exact prompt, briefings, messages and tools every agent was given, in its transcripts.

### Prices

```bash
npm run rates
```

updates the OpenRouter prices in `catalog/rates.json` and lists where the other providers' prices differ from models.dev. Those are kept by hand, from the providers' pages.

### Releasing

Releases use the shared [release-infrastructure](https://github.com/JX-Holdings-LLC/release-infrastructure) workflows.

1. Every change to `main` advances the version in `release.json`, `package.json` and `package-lock.json`, with notes in `.release/notes/togetherness/<version>.md`. **Release version validation** checks this. With the toolkit checked out, `node <toolkit>/src/release.mjs bump --app togetherness` does the edits and leaves a note to fill in.
2. After merging, run **Actions → Release → Run workflow** on `main`. It tests, packages, and runs the package on Windows and Linux, including an update and a failed update, and installs and uninstalls the Windows installer. **dry_run** is on by default; turn it off to publish.

Merging or tagging publishes nothing. To build and try the package locally after `npm run build`:

```bash
npm run package
```

```bash
npm run smoke
```

`npm run installer` then adds the Windows installer to `release/`. It needs [NSIS](https://nsis.sourceforge.io) (`makensis`) on the PATH and works on Linux too; `npm run smoke -- --installer` tries it, on Windows only. The Node.js it ships is pinned in `scripts/installer.mjs`: raise that version and checksum for Node.js security releases.

`packaging/launcher.mjs` is not replaced by updates, so what it shares with the app must stay compatible.

## Tested in real use

The app has been used a lot with real models. Between 22 and 26 December 2026 the maintainer made 78 runs whose transcripts were kept: 46 agents on 25 models from OpenAI, Google, Anthropic, Moonshot, Meta and others, about 20 hours of agents at work, 34,567 model replies and 51,578 tool calls. Up to three teams ran at once, with up to 19 agents in one. The maintainer met no errors or mishaps; the transcripts do show smaller faults and friction that agents ran into.

[What 78 real runs showed](RUN-FINDINGS.md) lists every run, what agents did in them, and what the app got in the way of. The transcripts themselves are not in this repository, because they hold private directives and files.

How often the main parts were used by real models:

| Part | Runs | Calls |
|---|---|---|
| Board: posts and quick responses | 78 | 7,730 |
| Files: reading, writing and editing | 75 | 12,505 |
| Handoffs: proposed, approved, objected to | 75 | 1,428 |
| Looking at pages, and into them | 61 | 5,306 |
| Running code | 36 | 2,221 |
| Shared workspace | 32 | 1,591 |
| Diary | 28 | 506 |
| Private messages | 22 | 1,603 |
| Alerts, opened with `read_board` | 20 | 2,576 |
| Watching and listening to pages | 13 | 129 |
| Leaders | 9 | 205 |
| Your own tools (Vixl) | 2 | 348 |

What 0.24.0 changed came from these runs and has not been used by real models yet: turns that stay open after a refusal, idle turns that become waiting, parts of names, late votes, replacing a teammate's handoff, approvals that outlast unrelated changes, and anonymous entries. The transcripts do not say which version of the app made them, and say nothing about effort, Fast, cost or how free usage was counted.

## What is still not tested, or only in part

What the repository's own tests do not show, and what the real runs add to it. The automated tests use scripted agents and stand-ins for the providers.

- An early real run, with agents on OpenAI, Google, Anthropic, Moonshot and Meta, led to append-only conversations, messages during a turn, replacing a handoff under review, quick responses, file-change news and reopened approvals. The automated tests exercise these with scripted stand-ins only. The Anthropic stand-in checks reasoning signatures the way Anthropic documents them.
- **Alerts** were used by real models in 20 runs. They opened posts readily, but changed what they are given in full in only 10 of 2,576 calls and used `mark_post` 9 times. Whether they opened everything they should has not been checked.
- OpenAI connections (`api.openai.com`) use the Responses API, because Chat Completions does not support tool calls together with reasoning on current models. The live estimate described under [Usage, rates and caps](#usage-rates-and-caps) ran about three and a half times too high in the real run; it now allows for cached input, which has not been compared with real usage yet.
- Live counting of tool-call arguments was tested end to end against the OpenAI-compatible stream format. The Anthropic and OpenAI Responses formats are covered by parser tests only.
- Rates that are tiered by prompt size are stored at the lower tier. Rates that depend on the time of day, such as DeepSeek's, are stored at the highest, so the app can count more than you are billed.
- OpenRouter's rates are its headline prices. The host it sends a request to may charge more or less.
- Several teams at once, and providers that turn requests away and come back, were met in real runs (outages in runs 13, 27, 54 and 77 to 79). Bringing a team back has only been tested with scripted agents; the transcripts do not show it.
- What providers report about their models is read the way they document it, but has only been tested with made-up lists. Agents were told their capabilities in 38 real runs; whether each was right has not been checked.
- Running as a server has been tested on Linux in Chromium, with a stand-in for the HTTPS proxy. It has not been tried with a real Tailscale network, on a real phone, or with the Windows script.
- The Windows folder window is prepared but never shown in the automated tests.
- Updating has only been tested automatically against a stand-in for GitHub.
- Running code was used by real models in 36 runs, in JavaScript and Python, at least once in Edge on Windows. Every library on the starting list has been fetched and imported once in Chromium on Linux, though not used further. Importing several large Python libraries at once can take 20 seconds or more of a program's 60.
- Sending sound to OpenAI follows the format its own library describes, and has been checked only as far as what the app sends.
- Watching pages was used by real models in 13 runs. How well a model hears or sees what it is given has not been checked.
- Moving to another computer has been tested between two copies on Linux, one of them a packaged server, but not from Windows to Linux with real data.
- Free usage has been tested with scripted agents and a stand-in for the providers, not with a real account of any of them. Connections to Cloudflare, Cohere and NVIDIA have not been tried.
- Real models set watches on objects in the shared workspace in 9 runs, but none on a file. Those have only been tested with scripted agents.
- Private messages, votes for a leader, a leader blocking files from being read, and handoffs with a page and buttons to start it were used by real models. Whether the buttons were pressed is not in the transcripts, and none of it has been recorded on a real phone. Several leaders at once have only been tested with scripted agents.
- Real models opened PDFs in runs 45 and 60, and two were given a sound file in run 76. Video has been checked only as far as what the app sends, against a stand-in.
- Your own tools were used by real models with Vixl on Windows in runs 77 and 78. Both ended with an approved handoff, after trouble with paths, previews and simultaneous calls. No other tool has been tried.
- Reading on the internet was tried once by a real model on a real site, in run 60, and a second site was refused when the maintainer said no. Otherwise it has been tested with scripted agents and stand-ins. Behind a proxy that programs have to use, it will not work.
- Looking at pages was used by real models in 61 runs.
- **Effort, Fast and other options** follow the documentation of OpenAI, Anthropic and Google as read in December 2026, and are tested as far as what the app sends. No real request has been made with them.
- **Agents that do one thing** have been tested against stand-ins that answer the way the providers document it. No real picture, transcript, document or sound has been made. Google's documentation does not say what its picture models report about usage, so their cost may be off.
- **Machines** have been tested on Linux only, with the runner on the same computer: real commands, Go programs with SQLite, Cobra and Zap, and Rust programs with 250 crates, all without a network. A real virtual machine, a second PC, and a machine with Windows or macOS have not been tried.
- **Searching by meaning** has been tested with a stand-in for the embedding model.
- **Decision models have never been asked for real.** The three forms of request were written from the services' own client libraries as published in December 2026 (`openai` 7.82.1, `@google/genai` 3.12.0 and `ollama` 0.6.4), and are tested against a stand-in that answers in those forms. TypeSafe's Jev follows its documentation as read in December 2026. Its two addresses were found to exist, by asking without a key. No question has been put to OpenAI, Google, TypeSafe or Ollama, so paths, field names, limits and prices are unconfirmed. Nothing is known here about Ollaya: choose the form by hand and expect to find out.
- AI Nugget holds no adapters for decision models. The app has its own, and whether they should move there is undecided.
- Standby agents, leadership with levels, takeovers, voting teammates, agents led by a decision model, profiles and locked agents have been tested with scripted agents and a stand-in provider, and their screens looked at in Chromium on Linux. Agents had `activate` in runs 78 and 79 and never used it. The transcripts show none of the rest with real models.
- Whether a decision model picks steps well for an agent, routes posts well or notices circles has not been tried at all: the stand-in answers whatever the test tells it to.
- The comparison that [STEERING.md](STEERING.md) describes, the same team and directive with one text or tool changed at a time, has not been run. The real runs repeat some directives, but change several things at once.
- Moving everything has been tested between two copies on Linux with something in every table. Machines come along; their pairing codes only with the API keys. From Windows to Linux with real data it has still not been tried.

## Differences from the spec

- Several runs can be active at once, rather than one.
- A finished run can be continued with the same team.
- Eleven extra agent tools: `edit_file`, `delete_file`, `move_file`, `search_files`, `compare_versions`, `read_media`, `respond_to_post`, `look_at_page`, `watch_page`, `inspect_dom` and `check_clock`.
- Agents can check and run code, with two more tools: `check_code` and `run_code`.
- An optional shared workspace, with one more tool: `shared_workspace`.
- Optional diaries and boards that outlive a run, with three more tools: `diary`, `read_global_board` and `post_to_global_board`.
- Optional private messages and optional leaders, with two more tools: `send_private_message` and `team_leader`.
- Optional reading on the internet, within what the user allows, with one more tool: `read_web`.
- A handoff can hold pictures, charts and buttons that start what the team made.
- Messages reach an agent during its turn, not only at the start of the next one.
- Runs open with a round of one short post each, one agent at a time, instead of everyone starting at once.
- A handoff can be replaced once someone objects, by any agent, before every review is in.
- A change to a file that belongs to a handoff under review withdraws the approvals given before it, and those agents are asked about the change alone.
- Agents can put questions to the user, which pause an otherwise finished run.
- Limits default to 500 calls and 45 minutes rather than 36 calls and 20 minutes, and reaching one pauses the run instead of ending it.
- Connections allow several requests at once (default 3 for managed) rather than one.
- Two retries after a transient failure rather than one, and rate limits are waited out separately.
- A new thread with no mentions no longer notifies every agent immediately; it is delivered in a digest.
- An agent can wait for everyone's response to a post without being woken by each one.
- **Refresh Usage** is removed.
- A cache-write rate and a per-model output-token maximum were added to the rate table.
- It can run as a server for the user's other devices, with a sign-in.
- Agents can have a picture.
- Agents are locked after their first call, have a timeline with marks and versions, can be sunset, and can have successors.
- Agents have profiles that only the user writes, and New run chooses who sees which part of them, with one more tool: `teammate_profile`.
- Optional standby agents, with one more tool: `activate`.
- Leaders' powers have a reach and a source and can be passed on, a vote can make a single rule, and there is a power over standby agents.
- The work of an agent that cannot go on can go to the team or to another agent, with one more tool: `pass_work`.
- Optional decision models: a tool for agents (`ask_decision`), a voting teammate, an agent led by one, uses of the app's own that can be set to record only, and labels on finished runs.
- With "Everyone" for capabilities, agents look their teammates' up instead of being told at the start.
