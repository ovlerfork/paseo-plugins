---
name: paseo-progress
description: Keep the Paseo Progress dashboard live with the Progress tools or the paseo-progress command. Use when working through a spec or a set of tickets, on any job over 5 steps or 30 minutes, or when the user asks for a progress dashboard.
---

# Paseo progress

The user watches a live dashboard in Paseo for this worktree. Keep it live: record each change the moment it happens, so the dashboard is a side effect of the work. Write every line for a product manager, in plain words.

Use the Progress tools when you have them. Paseo hands them to agents when the user turns on Paseo tools. Claude Code hides their inputs until you load them, and a compacted conversation loses what you loaded. So before your first update, and again after each compaction, load them all in one `ToolSearch` call with `max_results` 11 and this query:

```text
select:mcp__paseo__progress_show,mcp__paseo__progress_start,mcp__paseo__progress_ticket_add,mcp__paseo__progress_ticket_update,mcp__paseo__progress_question_ask,mcp__paseo__progress_question_answer,mcp__paseo__progress_deliverable_add,mcp__paseo__progress_activity_add,mcp__paseo__progress_ticker,mcp__paseo__progress_finish,mcp__paseo__paseo_progress
```

Without the tools, run the `paseo-progress` command from inside the worktree. When a tool call says the tool isn't found, use the command for the rest of that reply.

The tools and the command take the same values and print the same answers. The steps below use the command's words: `--estimate` is `estimateMinutes` in the tools, `--waits-for` is `waitsFor`, and `question answer Q7 A` is `id` and `choice`. `paseo-progress --help` is the reference for every command and flag.

## 1. Set up

Run `show` and continue an open run for this job. A Finished run is closed, so `start` a new one. It prints the questions still open from before: withdraw each of yours that no longer matters with `question remove <id>`. Then add every ticket in order:

- Title each `"Ticket 01: <title>"`. The dashboard shortens titles to that prefix.
- Give each an `--estimate`, plus `--waits-for` when it can't start before another and `--source` when a spec file or issue describes it.
- For a job without tickets, add its steps and pass `--item-label Step` to `start`.

If another agent started you, `show` prints only your part of the run: the tickets of your coordinator and the agents below it, or your own when you have no coordinator. A line counts the ones left out. `show --all` prints them, for when you need a ticket outside your part.

Done when `show` lists each of your tickets with an estimate.

## 2. Work

Move each ticket through `--status working --stage Build`, then the stages `Review`, `Fixes` and `Verify`, then `--status done`. Along the way, record what the user would want to see: `deliverable add` for anything reviewable, `activity add` for milestones, `ticker set` for what you are doing right now. Tag each with `--ticket` unless it covers the whole run.

- An HTML deliverable opens in Paseo's preview, a sandboxed frame. Write the page for it:
  - Keep it self-contained, with its CSS in the page and images embedded as data URIs. The preview blocks every script, style and image from the web.
  - Keep the page's state in variables. localStorage, sessionStorage, cookies and IndexedDB throw an error.
  - Show messages in the page. `alert`, `confirm`, `prompt` and `window.open` do nothing. `confirm` returns false and `prompt` returns null.
  - Handle form input in a script. A form never submits.
  - To copy text, select a hidden textarea and call `document.execCommand("copy")`. `navigator.clipboard` throws an error.
  - Check that each script parses before you add the page. One syntax error stops that whole script, and the page can open blank.
- A ticket past its estimate with no update turns stuck. Keep its stage current, or raise its `--estimate`.
- A run can hold other agents' tickets. Update your own, the ones you added or were given, and leave the others as they are.
- `--status blocked` and `stuck set` are for things outside the run, like a service that's down or missing access.
- Put this in a subagent's prompt, with the ticket id filled in. While you wait on it, its updates are the dashboard's only sign the work is moving:

  ```text
  Record progress on the Paseo dashboard as you work. Use the Progress tools if you
  have them (search your tools for progress_), otherwise the paseo-progress command.
  If a tool call says the tool isn't found, use the command for the rest of that reply.
  - at each new stage: progress_ticket_update with id T03 and stage <stage>,
    or: paseo-progress ticket update T03 --stage <stage>
  - between stages:    progress_ticker with "<what you are doing now>",
    or: paseo-progress ticker set "<what you are doing now>"
  ```

Done when each of your tickets is done or skipped, or waits on a question.

## 3. Ask

When a decision belongs to the user, ask it with `question ask`, lettered `--option`s and your `--recommend`. Read the `progress_question_ask` description or `paseo-progress question ask --help` before your first question. Both define a big question, which you mark with `--big "<the test it meets>"`.

The user picks the question mode in Paseo's Settings, and `question ask` prints what that mode means for this question. Do what it prints. When the project has other questions, the first `question ask` asks nothing. It lists the user's answers closest to your question, how many others there are, and the open questions. If an answer settles yours, go by it. If your own question is still open, wait for its answer. If another agent's open question is the same, run `question follow <reference>`. Before you ask anyway, search the other answers with `question find "<words>"`: use names and terms the earlier question could have used, then other words, and the other language when the project's questions are in two. If none settles yours, run the same `question ask` again with `--new`.

The user answers on Progress, and the answer comes to you as a message that says what to do. Ask there yourself, once: no reply repeats the question, and it doesn't go up through other agents. When the user answers in chat instead ("Q7 A", or their own words), record it with `question answer Q7 A --words "<their words>"`, and do what that prints.

- When the question is about how something looks, attach the screenshot or link with `--file`.
- When the user asks about a question, answer in chat and add the explanation with `question update Q7 --background`. If explaining it changes your mind, also pass `--recommend` with the new option, say in `--background` what changed, and do what it prints.

## 4. Finish

Your job is over when each of your tickets is done or skipped and each of your questions is answered. While questions wait on the user, leave the run open. Then `finish` with a one-line outcome. `finish` closes the whole run: if it refuses, settle what is yours, and if it lists other agents' tickets, questions or blockers, leave them and the run open.

Done when `show` says Finished with the right outcome.
