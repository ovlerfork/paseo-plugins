<img src="https://raw.githubusercontent.com/stevecastaneda/paseo-plugins/main/progress/icon.png" alt="" width="64" height="64">

# Progress

A plugin for a Paseo host 0.23 and later, with the app from 0.18.2 on, that gives each worktree a live progress dashboard. Agents record progress with the Progress tools Paseo 0.14 hands them, or with the `paseo-progress` command. Each change adds one line to the worktree's progress file. That file lives outside the repo, so git never sees it. The **Progress** panel draws the dashboard from that file and updates by itself.

<img src="images/1-panel.png" alt="The Progress panel in Explorer" width="440">

The dashboard shows:

- the run's title, a headline ("2 of 4 tickets done, 5 questions waiting for you, 1 stuck"), a one-line "now" ticker, and when it was last updated
- a "possibly stale" warning after 15 minutes with no update while tickets remain, unless Paseo shows an agent in the workspace still running, and never once every ticket is done or skipped or the run is finished. Working items spin while an agent in the worktree is running, hold still with a dot when it stops, and switch to a pulsing amber warning after 15 minutes with no update
- percent of estimated work done, time done of time estimated (like "1h 30m of 2h"; once everything is done, how long it really took), and a bar with one segment per ticket
- **Stuck:** blocked tickets, working tickets with no update for longer than their estimate, and blockers the agent flags
- **Tickets:** estimate, status, and the working ticket's stage. A ticket that waits for another (`--waits-for T03`) shows "Waits for Ticket 03" under its title until that one is done; waiting is the order of work, so it never counts as stuck, even if the agent also marked it blocked. Press a ticket for its story in a dialog. A summary on top shows its status and stage, time worked against the estimate as a bar that turns red past it, the agent's latest status line while it's working, and the agent on it. Tabs below hold the rest, each only when it has something: the ticket's write-up when it has a `--source` file (the start of it, with the rest a press away), a timeline of its stages and statuses with how long each took, and the activity, questions and deliverables that belong to it. The agent on a ticket shows by its chat title; pressing it opens that chat. Items tagged with `--ticket` belong exactly; older, untagged ones are matched by when they happened and marked "by time"
- **Tasks and their parts:** when agents start other agents, a ticket shows the tickets below it, to any depth. A line under it says how many of them are done, what is being worked on now, and whether a question waits or something is stuck below. Press the line to open them in place. See [Tasks in other worktrees](#tasks-in-other-worktrees)
- **Questions:** each with a permanent reference (Q1, Q2, ...), lettered options, and the option the agent recommends. You pick what the agent does while you decide in Paseo's Settings (Settings, Plugins, Progress, Settings). **Stop**: it stops all work until you answer. **Work around**, the default: it holds what your answer affects and keeps working on the rest. **Keep building**: it builds its recommendation and changes course if you pick another, except for big questions, which wait. A question is big when building ahead would send something off your computer, when the answer sets something people or programs outside the repo rely on, or when most of the remaining work would be built on it. Each open question shows what the agent is doing: "Agent stopped until you answer", "Waiting for you" (with the reason when it's big), or "Building with B: <its label>". Press a question to open it in a dialog. The recommendation is picked already: press **Send** to agree, or press another option, change its text in the box if you like, and send that. **Your own answer** takes an answer that is none of the options. The line beside **Send** names the agent that gets it. See [Answers](#answers). Files and links the agent attached (`--file`) open like deliverables: images, videos, PDFs and text files preview in Paseo (with **Back** to the question), a folder lists its files there, links open in Paseo's browser, audio files open in their default app, and any other file copies its path. From the pill's popover, the preview opens over the popover, which stays open so you can go back to it. Answers stay listed under the same reference.
- **Activity**, **Answered** questions and **Deliverables** (press one to open it), sharing one card with a tab for each; the panel remembers the tab you picked. Each shows the newest 10, with **Show 10 older** below. Deliverables lists at the top what your own sessions added and what the agents they started added. What agents further down added, and what reviewers found, is folded under the report of the agent above them, or, for a review, under the work on the same ticket; the arrow of a row opens it in place. Until there is such a report, it stands in one row named after the task. Every file has a button that opens it in a Paseo tab, and so does its preview. The tab stays open beside the chat, and Paseo's own menu on it copies the path or downloads the file. Folders have no such button: open them and use the one on a file's preview. In a browser and the desktop app, hold Shift and press a file, its open button or its line in Activity to put it in a tab of the right sidebar, beside Progress, with no dialog. Press the Progress tab to come back. Activity lists every ticket with the last thing that happened on it: a status, stage or note, a question or its answer, a deliverable, or what an agent added with `activity add`. The chevron opens a ticket's history in place, where each part is again one line, and pressing the ticket opens its dialog. Press a line to open it: its ticket, the agent that wrote it, what the command changed, and the last message that agent had written to its chat, read from Paseo's database

<img src="images/2-ticket.png" alt="A ticket's story: its status, time against the estimate, the agent on it, and its timeline" width="400"> <img src="images/3-question.png" alt="A question waiting for an answer, with its options, the answer to send and the agent that gets it" width="400">

<img src="images/5-settings.png" alt="Progress settings in Paseo: Questions set to Work around, Language set to System, the Agent Skills section with View skill, and Agent tools showing Paseo tools off with how to turn them on" width="600">

The panel lives in Explorer, beside the agent chat, so you can watch both. Open it from Command Center with **Open Progress**. The cog at the top right of the panel opens the plugin's Settings. After an update, the panel shows what's new once, including any versions you skipped. When questions are waiting or something is stuck, a pill above the message box says so, for example `3 questions`. It counts what the panel shows, with the tasks that run in other worktrees, and leaves out what closed agents left stuck. With something stuck too, it shortens to `3Q · 1 stuck` to fit. Pressing it opens a popover with an open question to answer, and what is stuck, so you can answer without leaving the chat. With more than one question, the arrows beside **Question 1 of 3** step through them. After you send an answer, the popover shows the next question. **Open Progress** at the bottom opens the panel in Explorer.

<img src="images/4-pill.png" alt="The pill above the message box, showing two questions waiting" width="600">

On phones, Progress opens in Explorer too. On any phone, the pill stays above the message box while a run is open, so there's always a way in. SVG files, videos and PDFs preview on desktop and in Paseo's web app. On phones, videos and PDFs open on the daemon host, and an SVG file copies its path. A PDF opened in a Paseo tab shows on an iPhone or iPad too.

The first time a run starts in a worktree whose Progress panel has never been opened, the pill reads **Progress** instead; pressing it opens the panel. Its icon spins while an agent in the worktree is running and tickets are left, and shows a checklist otherwise. The pill above the message box on phones uses the same icon. Once the panel has been opened there, the plugin writes an empty `progress-panel-opened` file next to the progress file and the nudge never comes back, even for later runs. It doesn't open the panel by itself because Paseo switches to a workspace to open its panel, which would pull you away from whatever you're looking at.

## Install

```sh
paseo plugin add npm:@stevecastaneda/paseo-progress
```

Or from Paseo's plugin registry: `paseo plugin add stevecastaneda/progress`.

Enable plugins under **Settings → Plugins** on the Paseo host. You need Node.js 22.18 or later on the daemon host.

On Paseo 0.14 and later you can skip the command: turn on Paseo tools and agents get the Progress tools instead. See [Agent tools](#agent-tools). The command is still worth installing as a fallback, because agents in a chat that started before you turned the setting on, or in a reply that was running while the plugin reloaded, don't have the tools.

To install the `paseo-progress` command agents run, open **Progress** from Command Center and press **Install command** in the banner. It adds one file, `~/.local/bin/paseo-progress`, on the machine running the Paseo daemon, and the banner disappears once agents can run it. On Windows it also adds `paseo-progress.cmd` next to it, because PowerShell and cmd only run files with an extension like `.cmd`. The plugin writes nothing until you press it, and it never replaces a file something else put at that path.

To install from a terminal instead, or to put the command somewhere else:

```sh
dir="$(paseo plugin ls progress --json | node -pe 'JSON.parse(require("fs").readFileSync(0))[0].path')"
node "$([ -f "$dir/dist/server/cli.js" ] && echo "$dir/dist/server/cli.js" || echo "$dir/server/cli.ts")" install-launcher [path]
```

If `paseo` isn't on your `PATH`, use `/Applications/Paseo.app/Contents/Resources/bin/paseo`. The command doesn't name a plugin folder: each run reads the folder Paseo runs the plugin from in Paseo's `config.json` (in `PASEO_HOME`, or `~/.paseo`) and runs that copy, so it keeps working after updates and `npm run dev` switches. When the config doesn't lead to the plugin, it asks Paseo (`paseo plugin ls`), which takes a second or more. A command installed by an earlier version keeps asking until you install it again. The npm package carries the command as one JavaScript file in `dist/`, built with esbuild when publishing, because Node won't run TypeScript from `node_modules`. That file includes zod (MIT), so installing the plugin downloads no other packages.

The command, and **Install skill** in the panel, look for Paseo's own command in this order:

1. `PASEO_BIN`, if you set it.
2. `PASEO_CLI`, which Paseo sets for the agents it starts.
3. `paseo` on your `PATH`.
4. The app's default install: `/Applications/Paseo.app/Contents/Resources/bin/paseo` on macOS, `%LOCALAPPDATA%\Programs\Paseo\resources\bin\paseo.cmd` on Windows.

Setting `PASEO_PROGRESS_PLUGIN_DIR` to a plugin folder makes the command run that copy without asking Paseo. Use it only for testing, because an installed plugin's folder changes with every update.

## Tasks in other worktrees

An agent often works in a worktree of its own, with its own dashboard. The panel of the workspace it was started from shows those tickets too, under the ticket they are a part of. That works even when nothing was recorded in that workspace itself. Pressing such a ticket opens the same dialog, with its own deliverables and questions, and **Open workspace** goes to where the work is done. Questions from those worktrees are at the top of the panel, and you answer them there.

Nobody has to record any of this. A ticket belongs to the agent named with `--owner`. Without that, it belongs to the first agent below the one that added it to update it, or else to the one that added it. Paseo knows which agent started which, so a ticket goes under the one given to the nearest agent above its owner. A ticket an agent opens for itself goes under the one it was given.

- A task's estimate holds its parts. The total counts what the parts leave of it once, and the parts beside it.
- Tickets with a question or something stuck, on them or below, come first. Then come those being worked on, then what is next.
- Unfinished tickets fold into one line at the end when their agent and every agent above it are closed.
- A task elsewhere that ended before this dashboard's run began isn't shown.

## Every open question in one place

Agents often ask from worktrees and background workspaces you never open. **Questions** in the sidebar counts the open questions of every worktree on the host. Press it for a list of them, each with its task and the agent that asked. The first one is open to answer, with the same options, box and **Send** as in the panel, and the next one opens once you have answered it. **Open chat** goes to the agent. Questions an agent waits on come before those where it builds its own pick meanwhile. An answer that didn't reach its agent stays in the list with **Send again**. You can move or hide the sidebar entry in Paseo's **Settings → Sidebar**.

Each new question also sends a notification, and pressing it opens that question. Paseo sends none while you are looking at the agent that asks. Turn them off in **Settings → Notifications**.

## Answers

An answer goes straight to the agent that asked, as a message in its chat. When the agent is working, the answer joins the running turn, which goes on. When it is idle, the answer starts a turn. When it is archived, the answer goes to the nearest open agent above it that another agent started, and without one the asking agent is opened again. Your own chat at the top gets the answer only when the asking agent's folder is gone, so that it can't be opened. The dialog says who gets the answer before you send it.

The message says which option you picked, or that you changed its text, and in Keep building mode whether to undo work built on another option.

Progress records the answer before it sends it. If it can't be delivered, the question stays at the top of the panel with the reason and a **Send again** button. Progress also tries again when the plugin starts and when the agent opens. An answer never arrives twice.

An answer you give in chat works too: the agent records it with `question answer`.

Agents ask once. Before a question reaches you, `question ask` looks through what you have answered in the same project, in every worktree and earlier run, removed worktrees included. It prints the answers closest to the question, how many others there are, and the project's open questions, the agent's own among them. The agent can search the other answers with `question find "<words>"`, which matches words and not meaning, so it is told to try other words and languages. Only when no answer settles it does the agent ask, with `--new`. An agent with the same question runs `question follow <reference>` instead, and gets the answer as well. `paseo-progress question waiting` prints the ids of all agents that wait for an answer, for scripts.

## Language

Progress comes in English and Simplified Chinese. To pick one, open the cog in the Progress panel and choose **Display → Language**. **System** follows each device's language and falls back to English for anything other than Simplified Chinese, so Traditional Chinese stays in English for now.

The choice is saved on the Paseo host, so every device connected to it shows the same language. Progress can't follow Paseo's own language setting, because Paseo doesn't share it with plugins. Open dialogs and pills switch as soon as you change it. The **Progress** name and its **Open Progress** and **Settings** entries stay in English.

Progress translates its own labels, not what agents write. Titles, questions, choices, stages, notes, item labels like `Ticket`, file paths and release notes stay as written, and so do error messages from the host. The `paseo-progress` command and the lines Progress puts around your answer to an agent stay in English too.

## Where progress is kept

Each worktree's progress lives outside the repo, in its own folder under `~/.local/state/paseo-progress/` on the daemon host. There's nothing to set up and nothing to hide: git never sees these files, and the plugin never edits a `.gitignore` or git's exclude file. The panel's empty state shows the exact path.

### Saving run history to the repo

If you want to keep runs, at the bottom of the panel press **Save to repo…** and pick a folder (or name a new one). From then on, each run is saved as its own file there, like `history/20261001-064512-export-feature.jsonl`, and updated as the run goes. Commit them like any other file. One file per run means two branches never write the same file, so merges don't conflict. The lock and the panel marker never go there.

The choice covers every worktree of the repo and is kept in the repo's local git config (`paseo-progress.saveRuns`), which nothing commits. **Change…** picks another folder for future runs; **Stop saving** turns it off. Files already saved are never moved or deleted.

### Upgrading from 0.1.x

Versions before 0.2.0 kept progress in `.scratch/` in each worktree. From 1.14.1, Progress never reads, moves or changes the files those versions left there, so such a run no longer shows in the panel. The file stays where it is. Versions 0.2.0 to 1.14.0 moved such a run outside the repo the first time they opened the worktree.

## Agent tools

On Paseo 0.14 and later, Progress hands agents a tool for each common command, so recording progress needs nothing installed and every update names the agent that sent it. Paseo only gives plugin tools to agents while **Settings → your host → Agents → Enable Paseo tools** is on. It's off by default, and turning it on also gives agents Paseo's own tools for starting, messaging and stopping other agents. Progress never changes the setting. Once it's on, start a new chat or reload one to give it the tools.

| Tool                       | Does what this command does                                               |
| -------------------------- | ------------------------------------------------------------------------- |
| `progress_show`            | `show`                                                                    |
| `progress_start`           | `start`                                                                   |
| `progress_ticket_add`      | `ticket add`                                                              |
| `progress_ticket_update`   | `ticket update`                                                           |
| `progress_question_ask`    | `question ask`                                                            |
| `progress_question_answer` | `question answer`                                                         |
| `progress_deliverable_add` | `deliverable add`                                                         |
| `progress_activity_add`    | `activity add`                                                            |
| `progress_ticker`          | `ticker set`                                                              |
| `progress_finish`          | `finish`                                                                  |
| `paseo_progress`           | Any command, given as the list of words you'd type after `paseo-progress` |

Each tool runs the command inside the plugin, so it checks the same things and answers with the same words. Statuses and deliverable kinds are listed in the tool, so an agent can't send one the command doesn't know. Paths are relative to the agent's folder, like the command run there. Claude Code shows them as `mcp__paseo__progress_show` and so on, and holds them back until the agent searches for them. The skill tells agents to search.

In the chat, a Progress tool call shows as one line of what it recorded, like "Added T01: Export button (30m)", beside the Progress icon. While the call runs, the line says what the tool is doing, like "Adding ticket…". A failed call shows its error in red. Tap the line to see everything the tool returned, such as the dashboard text from `progress_show`.

<img src="images/6-chat-rows.png" alt="A chat with Progress tool calls as single lines: a started run, two added tickets, a failed update in red, and the dashboard text opened below Read the dashboard" width="600">

**Agent tools** in Progress settings shows whether the setting is on and, while it's off, how to turn it on. A new worktree's empty panel says the same.

<img src="images/7-empty-tools-note.png" alt="An empty Progress panel with the paseo-progress command example and a note on turning on Paseo tools" width="440">

While it's on, the banner stops asking you to install the command and only offers it as a fallback. On Paseo 0.13 the panel never mentions tools. Reloading the plugin takes the tools away from a reply that's already running. Paseo gives them back before the chat's next message, and until then the skill has agents use the command.

## Agent skill

The plugin ships an agent skill, `paseo-progress`, that tells agents when to run each command during a multi-ticket job: set up the run, move tickets through their stages, ask questions, and finish. It has agents use the Progress tools when they have them and the command otherwise, stays short, and leaves the details to `paseo-progress --help`. Press **Install skill** in the Progress panel. It links `paseo-progress` into `~/.agents/skills`, `~/.claude/skills`, and `~/.codex/skills` (the folders Paseo installs its own skills into), pointing at the copy of the plugin Paseo runs, so plugin updates reach agents. On Windows the links are junctions, which don't need admin rights or Developer Mode. Paseo puts each plugin update in a new folder, so when Progress starts it repoints the links it made to that folder. If it can't, the button changes to **Update skill**. It never replaces a skill it didn't link; that folder is skipped. To read what agents get, open **View skill** under Agent Skills in Progress settings.

From a terminal instead:

```sh
skill="$(paseo plugin ls progress --json | node -pe 'JSON.parse(require("fs").readFileSync(0))[0].path')/skills/paseo-progress"
for dir in ~/.agents/skills ~/.claude/skills ~/.codex/skills; do mkdir -p "$dir" && ln -s "$skill" "$dir/paseo-progress"; done
```

## Recording progress

Run `paseo-progress --help` for every command, and `paseo-progress <command> --help` for one. Commands find the worktree root from the current directory. A Claude Code subagent that works in its own checkout under `.claude/worktrees/` records on the dashboard of the worktree its Paseo agent runs in.

```sh
paseo-progress start "Loan Options snapshots" --subtitle "4 tickets"
paseo-progress ticket add "Ticket 01: Saved table" --estimate 120 \
  --source specs/01-saved-table.md                                     # Added T01
paseo-progress ticket update T01 --status working --stage Build
paseo-progress ticket update T01 --stage Fixes
paseo-progress ticket update T01 --status done
paseo-progress question ask "Row spacing" "Even out the card spacing?" \
  --option "A=Even it out | Cards look balanced" \
  --option "B=Leave it | No change" \
  --recommend A --raised-by "Ticket 01 design review"                   # Asked Q1
paseo-progress question answer Q1 A --words "Even it out."              # Only for an answer given in chat
paseo-progress question find "card spacing"                           # Search what the user answered in this project
paseo-progress question follow shop-1a2b3c4d/Q3                       # Get the answer to another agent's question
paseo-progress deliverable add "Browser check screenshots" .scratch/shots/ --ticket T01
paseo-progress activity add "Saved table matches the design now." --ticket T01
paseo-progress ticker set "Running the browser check"
paseo-progress stuck set "Staging is down" --ticket T01                 # Flagged S1
paseo-progress show
paseo-progress finish "Snapshots ship for all four tables"
```

- Statuses are `not_started`, `working`, `blocked`, `done`, and `skipped`. Skipped tickets leave the totals.
- `ticket add` and `ticket update` take an optional `--source <path or link>[=<label>]`: where the ticket is written up, like its spec file or issue. It shows under the ticket's status in its dialog and opens like a deliverable. `--source ""` clears it. Tickets without one are fine.
- A working ticket is stuck once it goes longer than its estimate without an update, timed from its last status, stage or note change, or activity tagged to it. One in the stage `Waiting` is not, once a note since then says what it waits for. A new status given without a stage ends the waiting. The ticket's dialog still shows total time worked against the estimate.
- `question ask` needs `--recommend`, the agent's pick. The question dialog tags that option "Recommended". Its output tells the agent the question mode and what to do until the answer. `--big "<why>"` marks a big question, which waits for the answer even in Keep building. `start` and `show` also print the mode.
- Paseo keeps the question mode in its own settings, which only the plugin's server can read, so the server copies it to `~/.local/state/paseo-progress/settings.json` for the command. Without that file, for example while the plugin is off, the command uses Work around.
- Deliverable paths are stored relative to the worktree root. Web links open in Paseo's browser. Pressing an image (PNG, JPEG, GIF, WebP, up to 10 MB) or text deliverable (Markdown, text, logs, JSON, YAML, CSV; the first 256 KB) previews it in a dialog inside Paseo, which also works from a phone. Markdown shows formatted, with links and images relative to the file's own folder; **Open** there opens the file in its default app. **Open** shows only when the computer running Paseo can open files. A Linux server with no desktop can't, so there a file Paseo can't preview copies its path and says why. A video (MP4, MOV, WebM, up to 200 MB) plays in the same dialog in the desktop app, and a PDF (up to 100 MB) shows there too. When there are several files, **Previous** and **Next** step through them, and so do the left and right arrow keys. Pressing a folder lists its files in the same dialog. Press a file to preview it, or a folder inside to list that one, and **Back** returns to the list. Pressing an audio file opens it with its default app on the machine running the Paseo daemon. Pressing an HTML page opens it in a Paseo tab with Paseo's own preview, on desktop and on phones, never in your browser. The preview runs the page's own scripts but loads nothing from the web, so a report needs its CSS and images inside the file. Progress hands no other file or folder to a default app, because a script or an app would run, so pressing one copies its path. On macOS, **Open** sends text files to your default browser. Previews and **Open** work only for recorded deliverables inside the worktree; for any other file the path is copied. An HTML page or PDF opens in a Paseo tab from the path the agent recorded. The copy icon on each row copies the path.
- Several agents can share one run. Each one updates its own tickets, the ones it added or was given, and leaves the others alone. A ticket you add yourself, say from a terminal, is picked up only when you tell an agent to take it.
- Ticket ids start at T01 on every board, so an agent in the wrong folder could write on someone else's ticket. `ticket update` and `ticket remove` change nothing when the ticket belongs to an agent the caller has nothing to do with, or to one above it while the caller has a ticket with that id on another board, finished or not. The answer says whose the ticket is and in which folder the caller's own is. When the caller holds exactly one open ticket with that id on another board, `ticket update` changes that one instead, also from a folder whose board has no such ticket. It never moves to the ticket of another agent, below it included: the answer gives the command with the folder to run it in. An agent changes the tickets it has, had or opened, and those of the agents above and below it. A reviewer changes what the agent that asked for the review can. `--owner <own id>` takes a ticket over, and `--anyway` changes it all the same. Nothing is refused to your own sessions, a terminal, or an agent Paseo doesn't know. `ticket find <id>`, for scripts, prints the one ticket the caller means: the one of the git worktree it runs in, or else the only one of the caller and the agents below it, finished or not. With several it prints them all.
- An agent that another agent started reads only its part of a shared run. `show` prints the tickets of its coordinator, an agent labelled `role=coordinator`, and of every agent below that one, the coordinator included. With no coordinator, it prints the tickets of the agent your own session started and of those below it. A ticket belongs to the agents that added or updated it. So an agent with no coordinator doesn't see a ticket that was added for it until it updates that ticket. A script that starts agents can link the two at once, by recording a first update on the ticket with the new agent's id in `PASEO_AGENT_ID`. Stuck items, questions, deliverables, activity and the ticker are cut the same way, the counts are for what is shown, and one line says how many tickets are left out. `show --all`, or `all` in `progress_show`, prints everything. Your own sessions, a terminal and the panel show the whole run, and so does `show` for an agent whose parent Paseo doesn't list. Paseo takes the record of who started an agent off it when it archives the parent, so the run notes each writer's and owner's parent, role and chat title, and those of the agents above them. A saved run carries these lines too. Progress reads the agents from Paseo's `paseo.db`, which Paseo 0.23.0 added; without it `show` prints the whole run.
- Subagents record their own progress. A Claude Code subagent can call the Progress tools too, and its updates carry its parent chat's agent id. Since Paseo 0.11, an agent waiting on background subagents shows as idle, so only the subagents' updates show the work is still going. The skill has the agent give each subagent its ticket id, and the subagent records its stages and a ticker line on the agent's dashboard.
- Finished tickets leave a run that several agents share. Once more than one agent has added tickets and work remains, a ticket goes from the dashboard as soon as it is done or skipped, along with its activity and answered questions. Its deliverables stay in the Deliverables list. A ticket with an open question, an answer that still has to reach an agent, or a flagged blocker stays. One that gets a deliverable after it is finished stays, or comes back, until the ticket is updated again. A finished ticket that is a part of another task stays until that task is finished, so the panel can count it: a task is a ticket that an agent opened for an agent that some agent started, and while it is unfinished, the tickets that agent and the agents below it opened stay, whichever worktree's board they are on. Your own sessions have no task: what they start are tasks of their own. A task also goes on counting what was finished in worktrees that have been removed since the run began. Nothing is cleared from a run where one agent added every ticket, or in a repo that saves run history. An agent can still use a cleared ticket's id: a note or activity is recorded with it, and an unfinished status puts it back on the dashboard with its history. `paseo-progress ticket restore T03` brings back a finished one until it is updated again, and `ticket restore --all` brings back all of the run's. The panel lists the cleared tickets in one row under the others, read from the file they went to when you open it. While a run has cleared tickets, the panel and `show` count what is in progress, not started and done instead of giving a share of a total.
- The run's title names the work of the agent that started it. The board of a repository's main checkout stays while tasks come and go, so there the panel shows the folder's name instead once none of the unfinished tickets, or of those listed when all are finished, was opened by that agent or one below it. A git worktree is made for one task and keeps the title. `show` always prints the title. The ticker line shows while the agent that set it has an unfinished ticket or is in a turn, and goes when that agent is archived.
- `start` begins a fresh dashboard. Earlier runs move to a file beside the progress file. A question you have not answered yet goes on into the new run: it stays in the panel, the pill and **Questions** until you answer it or an agent withdraws it. `start` prints these, so that the agent can withdraw what no longer matters. Question references stay unique across runs.
- `finish "<outcome>"` closes the run once every ticket is done or skipped, none of its own questions is open, and nothing is flagged stuck; otherwise it says what is left. The run stays on the dashboard, marked Finished with its outcome, and takes no more updates, so the next agent in the worktree starts a new run instead of adding to it.

## The progress file

The progress file, `progress.jsonl`, holds one JSON event per line, each with a version (`v`), a UTC timestamp (`ts`) from the real clock, and a `type`. Events written by a Paseo agent also carry its agent id (`by`). Commands append to it, so you can read or diff the history. Clearing finished tickets moves their lines, and those of removed tickets and notes, to `cleared-<when the run started>.jsonl` in the same folder. When a run starts, the lines of the runs before it move to `earlier-than-<when the run started>.jsonl`. What stays are open questions, answers that have not reached their agent yet, and the newest question id. Progress never deletes these files. A half-written last line is ignored. Other bad lines are skipped and listed in a small notice in the panel while the rest still renders. A lock keeps two commands from writing at once or handing out the same id.

## Limitations

- Nothing updates unless the agent records it, with a Progress tool or `paseo-progress`. Agents need the skill, and an agent that skips it leaves the dashboard behind.
- Agents get the Progress tools only on Paseo 0.14 and later, with Paseo tools turned on for the host. The setting also lets agents start, message and stop other agents, so Progress leaves it to you.
- On Paseo 0.11 and later, an agent waiting on background subagents counts as idle. If those subagents record nothing, the dashboard shows "possibly stale" after 15 minutes while they're still working.
- The command runs on the machine that hosts the Paseo daemon, and it needs Node.js 22.18 or later there.
- Each worktree keeps its own dashboard. A panel adds the tickets of other worktrees only when agents started from it work on them, and only on the same Paseo host. **Questions** in the sidebar has the questions of every worktree on the host.
- When Paseo removes a worktree it made under `~/.paseo/worktrees`, its open questions stay in **Questions**, and you can still answer them. Once none is open and every answer has reached its agent, the next command in any worktree moves its progress folder to `~/.local/state/paseo-progress/removed-worktrees/`, with the date added to its name. Progress never deletes it; to use it again, move it back under its old name. The folder of any other checkout you delete stays where it is.
- Paseo can't open a panel without switching you to its workspace. So a new run shows a "Progress" pill, and you open the panel yourself.
- Pills check busy worktrees every 5 seconds and quiet ones every 30. In a quiet worktree, a new question can take up to half a minute to show.
- Previews cover images up to 10 MB, videos up to 200 MB and PDFs up to 100 MB (desktop and web apps only), the first 256 KB of a text file, and the first 500 items in a folder. The folder list leaves out hidden files. Audio files open in their default app, and other files copy their path. A video the app can't decode shows the player's error, and **Open** still works.
- Stale warnings and overdue times use the daemon host's clock.

## Changelog

### 1.26.0

- [New] **Shift-click opens a file in the right sidebar.** In a browser and the desktop app, hold Shift and press a deliverable, its open button, an attachment or a deliverable's line in Activity. The file opens in a sidebar tab beside Progress, with no dialog.

### 1.25.0

- [New] **Reports from further down are folded.** Deliverables lists what your own sessions and the agents they started added, with the rest under the arrow of a row.
- [New] **Open a file in a Paseo tab** from its row in Deliverables or from its preview.

### 1.24.0

- [Fixed] **Deliverables stay when their ticket is cleared.** In a run that several agents share, a report left the Deliverables list as soon as its ticket was finished.
- [Improved] **A file or link added again updates its entry.** The Deliverables list holds each one once, the latest first.

### 1.23.0

- [New] **Press an Activity line to open it.** It shows the line in full, when and by which agent, its ticket, what else the command changed, what an activity note said before it was reworded, and the last message that agent had written to its chat. That message is read from Paseo's own database when you open the line, so lines recorded before Paseo kept timelines show the rest without it.
- [Improved] **Press a task in Activity to open its ticket.** The chevron beside it still opens its lines in place.

### 1.22.1

- [Fixed] **An update no longer moves to the ticket of an agent below.** With no open ticket of its own with that id, a coordinator's `--stage Done` from a scratch folder finished its worker's ticket. Now nothing is written, and the answer gives the command with the folder of that ticket.

### 1.22.0

- [Fixed] **An update from the wrong folder reaches your own ticket.** Agents run commands from scratch folders and other checkouts, where the board has no such ticket, or someone else's with that id. `ticket update` now changes the caller's own open ticket with that id on whichever board it is, and says which.
- [Improved] **`--stage Done` finishes the ticket.** So do `Finished` and `完成`. Agents used it for that and left the ticket in work. From a reviewer it stays a stage.
- [Improved] **The reason is the last line of a refusal.** `No ticket`, `The run ... is finished` and `Can't finish yet` no longer end with the usage line.
- [Improved] **Guessed commands work.** `status`, `list`, `ticket list`, `ticket show` and `question list` print the board, `ticket --help` prints the ticket commands, and `--status in_progress` means `working`.
- [Improved] **The skill starts with the command.** Only an agent without a shell loads the Progress tools.

### 1.21.2

- [Improved] **`ticket find` answers with the one ticket meant.** It prints the ticket of the git worktree it runs in, or else the only one of the calling agent and those below it. Finished runs and removed worktrees count, so an old ticket's id no longer leads to someone else's. With several it prints them all.
- [Fixed] **A finished ticket elsewhere counts too.** An agent whose own ticket was in a finished run could still change the ticket with that id of an agent above it.

### 1.21.1

- [Fixed] **`ticket find` names a ticket of a finished run.** It said nothing about a ticket on a board whose run is over, as if there were none. Now that line begins with `finished`.

### 1.21.0

- [New] **An agent in the wrong folder no longer changes someone else's ticket.** Every board counts its tickets from T01. A change to a ticket of an agent the caller has nothing to do with is now refused, and the answer says where the caller's own ticket with that id is. `--owner` takes a ticket over and `--anyway` changes it all the same. Your own sessions change any ticket as before.
- [New] **Scripts can look a ticket up.** `ticket find <id>` prints the tickets with that id the calling agent can mean, on every board.

### 1.20.2

- [Fixed] **A ticket that goes on after waiting can be stuck again.** It kept the stage Waiting when an agent set only its status, so it never turned stuck. Now a status without a stage ends the waiting.
- [Improved] **Scripts can tell runs apart.** `show` prints when the run started. Two runs can have the same title, and ticket ids start over with each.

### 1.20.1

- [Fixed] **A ticket that waits is not stuck.** A ticket in the stage Waiting, with a note that says what it waits for, no longer turns stuck past its estimate. Without such a note it still does.

### 1.20.0

- [New] **Finished tickets stay in reach.** On a run several agents share, the tickets that left the list are in one row under it. Press it to see them, the last one finished first, and press a ticket for its story.
- [Fixed] **A shared run no longer stands at 0%.** Finished tickets leave such a run, so the count and the bar only had the unfinished ones left. Once a ticket has left, the panel says how many are in progress, not started and done, and shows no percentage. A task with parts still says how many of its parts are done.
- [Fixed] **The top of the panel is about today's work.** The board of a main checkout kept the title of its first task for weeks. Once nothing listed is from the agent that started the run, the panel shows the folder's name. The line about what an agent is doing now goes when that agent is closed or has no unfinished ticket left.

### 1.19.4

- [Fixed] **No task hides behind a removed worktree.** An unfinished ticket no longer drops off the panel, or loses its agent, when the task it came from was finished in a worktree that has been removed since.
- [Fixed] **Parts of parts stay counted.** A task now keeps what was finished further down and on the boards of other worktrees, not only the tickets its own agent opened on the same board.

### 1.19.3

- [Fixed] **Your own tasks stay apart.** Tasks started by your own session no longer show as parts of a ticket that only names the session.

### 1.19.2

- [Fixed] **Tasks count their finished parts.** A task with parts showed only the unfinished ones, such as 0/3 with most of its work done. It now keeps the finished parts until the whole task is finished, and counts those done in worktrees that have been removed since.

### 1.19.1

- [Fixed] **An open question stays until you answer it.** A new run used to drop the questions still open from the run before. Now they stay in the panel, the pill and **Questions**, and the answer still reaches the agent. Those that 1.19.0 moved away come back.
- [Fixed] **A question of a removed worktree still opens after it is settled.** Its notification or an open screen showed an error once the board had moved aside.

### 1.19.0

- [Improved] **Agents see the answers that matter for their question.** `question ask` used to print every answer you ever gave in the project. Now it prints the closest ones, and `question find` searches the rest.
- [Improved] **Progress stays fast however much is recorded.** The progress file keeps only the current run. Earlier runs move to a file beside it, also on the boards you already have.
- [Fixed] **Questions of a removed worktree stay in the list.** You can answer them, and the answer still reaches the agent.
- [Fixed] **An agent no longer asks the same question twice.** When it asks again, it sees that its own question is still open.
- [Fixed] **Older answers are found again.** Boards of worktrees that were removed before 1.15 count for their project again, if Paseo still has the worktree on record.

### 1.18.2

- [Fixed] **The panel opens in older Paseo apps again.** Only the host needs Paseo 0.23. An app from 0.18.2 on works with it.

### 1.18.1

- [Fixed] **A task keeps its parts when you archive its coordinator.** Work that ran in another worktree dropped out of the task, and its agent read the whole board again.

### 1.18.0

- [Improved] **Settled questions no longer reach you.** An agent sees your earlier answers in the project before its question is asked, not after.
- [Fixed] **An answer arrives once.** A busy agent could get it twice when Paseo couldn't say whether the first try had arrived.

### 1.17.0

- [New] **Every open question in one place.** **Questions** in Paseo's sidebar counts the open questions of all worktrees and opens a list where you answer them, also those of agents in workspaces you never open.
- [New] **A notification for each new question.** Pressing it opens that question, ready to answer.
- [Fixed] **The pill and the panel count the same.** The pill above the message box now includes the tasks that run in other worktrees, and neither counts what closed agents left stuck.

### 1.16.2

- [Improved] **New picture of a question.** The README shows how you answer one now, by picking an option and sending it.

### 1.16.1

- [Fixed] **Send stays in view above the message box.** In the pill's popover, the box for your answer and **Send** stay put while a long question scrolls, on phones too, and the content no longer touches the edge.

### 1.16.0

- [New] **One dashboard for a task and everything below it.** When agents start other agents, each ticket shows the tickets below it, how many are done and what is being worked on. The panel of your workspace includes the ones that run in other worktrees.
- [New] **Activity shows what every agent did.** It used to list only what agents wrote with `activity add`. Now it also has each stage, note, question, answer and deliverable. Every task is one line that opens in place.
- [Improved] **What needs you comes first.** Tickets with a question or something stuck are at the top. Those that closed agents left unfinished fold into one line.
- [Improved] **A task and its parts aren't counted twice.** The estimate of a task holds those of its parts.

### 1.15.0

- [New] **Answer with one press, in your own words.** A question's options are one list. Press one, change its text if you like, and send. You see which agent gets the answer before you send it, and the agent sees when you changed an option. The Copy buttons are gone.
- [New] **Agents don't ask twice.** An agent that asks sees what you have answered in the same project and what is open there. It can follow another agent's question and gets the answer too.
- [Fixed] **Answers arrive.** An answer that couldn't be delivered shows at the top of the panel, with the reason and a **Send again** button. It also goes out when the plugin starts and when the agent opens. An archived agent is opened again when no open agent above it works on the task.
- [Fixed] **Agents hear how your answer changes their work.** An agent that builds ahead is told to undo what it built when you pick something else.

### 1.14.8

- [Improved] **Answers go straight to the asking agent.** Pick an option, edit its words, and send from the question dialog. Progress records the answer first, uses a stable message id, and retries failed deliveries after reloads.

### 1.14.7

- [Fixed] **Subagents record progress from their own folder.** Claude Code can give a subagent its own copy of the repo. To record progress from there, the subagent had to switch to its agent's worktree first, and Claude Code refused the command whenever it also ran git. The `paseo-progress` command now sends a subagent's progress to its agent's dashboard from the subagent's own folder, and the skill no longer tells subagents to switch folders.
- [Fixed] **A step can start in a stage.** Agents often add a step that is already under way and name its stage in the same call. Progress refused the stage, the step was never added, and every later step that waited for it failed too. `paseo-progress ticket add` and the Add ticket tool now take a stage.
- [Fixed] **An empty ticker hides it from the command too.** `paseo-progress ticker set ""` asked for text, though the ticker tool hides the line when it gets `""`. Both now hide it.

### 1.14.6

- [Fixed] **The Progress pill spins only while work is happening.** It used to show a spinner until you first opened the panel, even after every ticket was done or the agent had stopped. Now it spins while an agent in the worktree is running and tickets are left, and shows the checklist icon otherwise. On phones, the pill that stays above the message box follows the same rule.
- [Fixed] **The panel moves only while work is happening.** After the agent stopped, the line under the title, the ticket in progress and its part of the progress bar kept moving for up to 15 minutes. Now they move only while an agent in the worktree is running and hold still when it stops. After 15 minutes with no update, the amber warning appears as before. If the agent finished every ticket but never closed the run, the line under the title kept spinning for good. It now shows a check.

### 1.14.5

- [Fixed] **Agents record your answer on the first try.** In Claude Code, an agent that hadn't loaded the answer tool guessed its field names, and the call failed once before the agent retried. The skill now has agents load every Progress tool at once, and again after Claude Code compacts a long chat. Asking a question also tells the agent which fields the answer takes.

### 1.14.4

- [Improved] **Agents learn what Paseo's preview blocks.** Paseo opens an HTML deliverable in a sandboxed preview, where some common page code fails without a visible error. Saving to localStorage, sessionStorage, cookies or IndexedDB throws, so a page that loads its saved state first stops before it draws anything. `alert`, `confirm`, `prompt`, `window.open` and form submits do nothing, `navigator.clipboard` throws, and one syntax error stops a whole script. The skill and the command help now list these, with what to do instead.

### 1.14.3

- [Fixed] **Open hands only pictures, video, audio, PDFs and text to their default app.** This fixes a security issue in opening deliverables. Progress used to open any file an agent recorded with its default app, and for a script or an app that means running it. Now Open works only for images, video, audio, PDFs and text files. Pressing any other file, an SVG file or a folder copies its path, and an HTML page always opens in Paseo.
- [Fixed] **Agents can't install the paseo-progress command.** This fixes a security issue in the agent tools. You install it yourself with **Install command** in the Progress panel.
- [Fixed] **HTML reports open in Paseo's own preview.** This fixes a security issue in the HTML preview. Progress used to show a report on a screen of its own and copy the files it loaded into the page, which could hand the page a file git ignores. Now pressing an HTML report opens it in a Paseo tab, on desktop and on phones. Paseo's preview runs the page's own scripts but loads nothing from the web, and Progress no longer copies files into the page, so a report needs its CSS in the page and its images embedded in the file.
- [Fixed] **The Windows command runs the Node that installed it.** This fixes a security issue in `paseo-progress.cmd`. It now names the full path to Node, and it looks for Paseo from Node's folder. Because the command changed on every system, the panel asks you once to update it.

### 1.14.2

- [Fixed] **Links in a question open, and its text can be selected.** A web address in a question or in its background used to show as plain text, so you couldn't click it, and the question itself couldn't be selected or copied. The question dialog now draws the question and its background with Paseo's own Markdown view, so an address is a link and the question's text can be selected and copied. The text on an option, and what choosing it leads to, can be selected too. Because the text is read as Markdown now, characters like `*` and `_` format it, a line starting with `#` or `-` becomes a heading or a list, and the background takes Paseo's body size and color instead of the small, muted style it had.

### 1.14.1

- [Fixed] **Run history stays in its folder.** This fixes a security issue in saving run history. Progress now saves a run only when the dashboard can read the line that started it, and only into a folder inside the repo and outside `.git`.
- [Fixed] **HTML previews keep ignored files and `.git` out.** This fixes a security issue in the HTML preview. No preview gets files in `.git` written into it, and a page that git tracks no longer gets files git ignores, like a `.env`. A page in an ignored folder, like an agent's report in `.scratch`, still shows the files in its own folder and the folders below it. If git can't run in the repo, a preview shows the page without the files it loads from the repo.
- [Fixed] **Progress no longer reads its old files in `.scratch`.** This fixes a security issue in how Progress handled a run that version 0.1.x left in `.scratch`. Progress now keeps its files outside the repo for every worktree and never reads, moves or changes the files 0.1.x left there. A 0.1.x run that was never opened since 0.2.0 stays there and no longer shows in the panel.

### 1.14.0

- [New] **Agents can record progress with Paseo tools.** On Paseo 0.14 and later, Progress hands agents a tool for each common command, like `progress_ticket_update` and `progress_question_ask`. Nothing needs installing, and every update names the agent that sent it. Agents get them once you turn on **Settings → your host → Agents → Enable Paseo tools**, which also lets them start, message and stop other agents. **Agent tools** in Progress settings shows whether it's on and how to turn it on. The skill now uses the tools when an agent has them and the `paseo-progress` command otherwise, so Paseo 0.13 and agents without the tools work as before.
- [New] **Progress tool calls read plainly in the chat.** Instead of Paseo's generic tool row, each call shows the Progress icon and one line of what it recorded, like "Added T01: Export button (30m)". A failed call shows its error in red. Tap a row to see everything the tool returned.

### 1.13.1

- [Fixed] **Ticket tabs fit on a phone.** On a phone, a ticket's tabs used to wrap and leave Deliverables alone on a second line. They now stay in one row that you swipe sideways. When some tabs are out of sight, that edge of the row fades and shows an arrow you can tap. The tab you pick scrolls into view, and so does the one you had open when you come back to the ticket.
- [Fixed] **Open chat stays on one line.** On a phone, the Open chat link beside a ticket's agent no longer wraps. The agent's name gets shorter instead.
- [Fixed] **Larger question arrows in a phone's browser.** In the pill's popover, the arrows that step through questions and the Open Progress button now have the same finger-sized buttons in a phone's web browser as in the Paseo phone apps.
- [Fixed] **Screen readers hear which tab is selected in the desktop and web apps.** They also hear whether the finished tickets and a write-up are shown or hidden. Before, only the phone apps passed this on.

### 1.13.0

- [New] **PDF previews.** A PDF the agent records now opens in the preview in Paseo's desktop and web apps, with a loading percentage while it arrives. Any PDF you open in a Paseo tab now shows in that tab, up to 100 MB on desktop and 25 MB on a phone. A PDF deliverable also has a button beside Copy that opens it in a tab, which is how you see it on an iPhone or iPad.

### 1.12.1

- [Fixed] **Long files fill the preview on a phone.** In Paseo's web app at phone width, a long file opened from a list of several files filled only the top half of the sheet, and the bottom half stayed empty. The file now fills the sheet down to its path and buttons.

### 1.12.0

- [Improved] **Markdown deliverables show formatted.** A `.md` or `.markdown` file now opens in the preview with its headings, lists, tables, code blocks and images drawn by Paseo's own Markdown view. An image with a relative path loads from the file's own folder. A link to another file in the worktree opens that file in Paseo, except on a phone, where Paseo doesn't open file links from a plugin's dialog. MDX files still show as plain text, because Paseo would hide their components.
- [Improved] **Ticket write-ups show formatted.** A ticket's write-up is drawn the same way. Its headings stay smaller than the ticket's title, and front matter stays out of the short version.
- [Fixed] **Long previews end on a whole line.** A text file over 256 KB used to stop wherever the 256 KB ran out, sometimes in the middle of a character. Now it stops at the last whole line, above the note that says the file goes on.
- [Improved] **Needs Paseo 0.13 or later.** Progress now uses Paseo 0.13's plugin interface and its Markdown view. On an older Paseo, the version you already have keeps working.

### 1.11.0

- [Improved] **Agents can change their recommendation.** When you ask an agent about an open question and explaining it changes the agent's mind, it can now change its recommendation, and the question card shows the new one. In Keep building mode, the agent also switches the work it already built to the new recommendation.

### 1.10.0

- [Improved] **Progress opens in Explorer on phones.** On Paseo 0.13 or later, the phone app opens Progress in Explorer, as the desktop app does, and lists it in Explorer's New tab menu. If a Progress tab from an earlier version is still open on your phone, you can close it.

### 1.9.0

- [Improved] **The pill's popover shows one question at a time.** You used to scroll past every open question to reach the one you wanted. Now **Question 2 of 3** sits at the top with back and next arrows. Copy an answer and the popover opens on the next question the next time you press the pill.
- [Improved] **A long question shows there's more below.** When a question runs past the bottom of the popover, its last lines fade out until you scroll to the end. Before, it stopped at the edge and looked finished.

### 1.8.0

- [New] **HTML reports open on a server with no screen.** An HTML report on a computer that can't open it, like a Linux server, used to fail and copy the file's path. In the desktop app it now opens across Paseo's main area, with its pictures, styles and scripts. Esc or Close takes you back. Where the computer can open it, it still opens in your browser.
- [Improved] **What's new banner.** The headline gets the banner's full width, with **See what's new** under it.

### 1.7.0

- [New] **See screenshots full screen.** In an image preview, press **Full screen** or click the image to fill the window with it. Esc takes you back to the preview, still open. The arrow keys still move between images. A long screenshot also gets **Fit to width**, which fills the width so you can scroll down it.
- [Fixed] **A preview that can't load says why right away.** A missing file, one too large to preview, or one outside the worktree showed a spinner for several seconds before the reason.

### 1.6.0

- [New] **Read the skill in Settings.** Progress settings has an Agent Skills section. **View skill** shows the instructions agents get, and **Install skill** appears there when the skill isn't installed.
- [Fixed] **The skill stays linked after updates.** Paseo puts each plugin update in a new folder, so after every update Progress asked you to press **Update skill**, even when the skill hadn't changed. Progress now fixes the link itself.
- [Improved] **What's new catches you up.** If you skip an update, What's new now shows the changes from every version you missed, newest first.
- [Fixed] **Code inside lists.** A code block inside a list item in a write-up no longer shows shifted to the right.

### 1.5.1

- [Improved] **Settings screenshot.** It shows the new Language setting.

### 1.5.0

- [New] **Simplified Chinese.** Progress now comes in English and Simplified Chinese. Pick one under Display in Progress settings, or let it follow each device's language. Thanks to @xzthemeofsss for the translation.

### 1.4.0

- [New] **Choose what agents do while a question waits.** Open Settings with the cog at the top right of the Progress panel. **Stop** halts all work until you answer. **Work around**, the default, holds only what your answer affects, which is how questions already worked. **Keep building** builds the agent's pick and changes course if you choose another.
- [New] **Big questions always wait.** In Keep building, the agent still waits when building ahead would send something off your computer, set something people outside the repo rely on, or carry most of the remaining work. The question says which.
- [Improved] **Every open question shows what the agent is doing.** It reads "Agent stopped until you answer", "Waiting for you", or "Building with B" and the name of option B.
- [Improved] **A shorter agent skill.** It's about half as long, and agents get the rule for your mode each time they ask.
- [New] **What's new, once per update.** After an update, a banner in the panel shows that version's changes. Closing it hides it until the next version.
- [Fixed] **Bold text in ticket write-ups.** Words marked bold in a ticket's write-up used to show as plain text.

### 1.3.1

- Progress works on Windows (#84). Before, `paseo-progress` stopped with "The progress plugin is not installed in Paseo", and **Install skill** couldn't find the plugin. On Windows, Paseo's command is `paseo.cmd`, and Node can start a `.cmd` file only through cmd. Both now go through cmd on Windows, and both also check where Paseo installs its command.
- On Windows, **Install command** also adds `paseo-progress.cmd`, so agents in PowerShell or cmd can run `paseo-progress`, not just those in Git Bash.
- On Windows, **Install skill** makes junctions instead of symlinks, so it works without admin rights or Developer Mode.
- The banner no longer says the command's folder is missing from `PATH` on Windows when it's there.
- If you worked around this by hand, delete your own `paseo-progress.cmd`, then press **Update command**. Also remove `PASEO_PROGRESS_PLUGIN_DIR`, or the command keeps running the folder it names after the plugin updates. Skill links you made yourself keep working, and the panel offers **Update skill** once the plugin folder changes.

### 1.3.0

- The file preview has a **Copy** button beside the path. It copies the full path, so you can paste it into your message to the agent without closing the preview. Before, the path was cut off when it was long, and you had to close the preview and copy it from the list.
- The path stays in view below a tall image or long file. Before, it scrolled with the file and you had to scroll to the bottom to see it.

### 1.2.0

- A folder deliverable opens in Paseo as a list of its files. Press a file to preview it, or a folder inside to list that one; **Back** returns to the list. This works from a phone and when the worktree is on another computer. Before, Progress asked the computer running Paseo to open the folder. On a Linux server with no desktop, that failed with `spawn xdg-open ENOENT`.
- A folder attached to a question lists its files the same way.
- Every **Back** button says just **Back**. Before, it named where it went, like **Back to Q3**.
- The preview hides **Open** when the computer running Paseo can't open files, like a Linux server you reach over ssh. There, a file Paseo can't preview copies its path and says why: `Can't open files on my-server. Copied path`.
- Error messages in the panel no longer end in Paseo's `requestType=… code=…` text.

### 1.1.0

- Videos play in the preview. MP4, MOV and WebM files up to 200 MB play in Paseo's desktop app, with a loading percentage while they arrive. On a phone, a video opens on the computer running the Paseo daemon, as before.
- The left and right arrow keys move to the previous and next file in a preview. **Next** has focus when the preview opens, so Enter moves on too.
- An image too tall for the preview, like a phone screenshot, could make it flicker between two sizes until you closed it. It now opens at its real shape and holds still.

### 1.0.0

- Version 1.0. Nothing you use changes. From now on, a new first number means an update breaks something, a new middle number means a new feature, and a new last number means a fix.
- The pill above the message box fits again when questions are waiting and something is stuck. It reads `2Q · 1 stuck`. Before, Paseo cut it off at `2 questions · 1 st…`.
- A time like `(11m ago)` moves to the next line whole. It no longer splits in the middle.
- Every duration uses one style, like `2h 15m`. Before, the progress bar said `2 h 15 min` and the finished tickets said `2.3 h` for the same work. Estimates show the minutes you set, so a 90-minute ticket reads `1h 30m`, not `1.5 h`.
- New screenshots in this README.

### 0.4.0

- Needs Paseo 0.11 or later. The plugin now carries its own icon and screenshots, and Paseo 0.9 and 0.10 refuse to load a plugin that does. On an older Paseo, the version you already have keeps working.
- The plugin store now takes the icon and screenshots from each release, so they match the version you install.
- New screenshots in this README.

### 0.3.5

- The plugin's page in Paseo's plugin store now says that pressing **Open** in a preview opens the file in an app on the computer running the Paseo daemon, even from your phone.

### 0.3.4

- Installing the plugin no longer downloads any other npm packages. The `paseo-progress` command is now built into a single file that includes zod. The plugin used to install `@getpaseo/client` just for its types; it now gets them from the plugin SDK that Paseo already provides.

### 0.3.3

- The skill now has subagents record their own progress, so the dashboard stops warning "possibly stale" while they work. Since Paseo 0.11, an agent waiting on background subagents shows as idle. After 15 minutes with no update, the dashboard said the work may have stopped even though the subagents were still at it. Now the agent gives each subagent the worktree path and ticket id, and the subagent records its stages and a ticker line. If the Progress panel shows **Update skill** after you update, press it so agents get the new instructions.

### 0.3.2

- The plugin's page in Paseo's plugin store now uses the plugin's own description instead of text the store copied from paseo.cafe.

### 0.3.1

- Installs again with npm 12. Installing failed with `npm ci` asking for a `package-lock.json`, because npm 12 no longer reads the lockfile this plugin shipped ([#53](https://github.com/stevecastaneda/paseo-plugins/issues/53)). The plugin no longer runs its own install step; Paseo's npm install already brings in what it needs.
- Install from npm or Paseo's plugin registry. Installing straight from GitHub no longer works.
