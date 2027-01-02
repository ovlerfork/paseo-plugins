# Hidden Text

A panel for a Claude Code agent that shows what Claude Code sent the model and the chat doesn't show: the system prompt, the reminders and attachments, the tool descriptions, sub-agents' prompts and the request parameters. Texts appear word for word. Labels are in Chinese.

Open it from the **隐藏文本** pill above the message box, or from Command Center with **打开隐藏文本面板**.

| Tab            | What it holds                                                                                                       |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| 限制           | Sentences that forbid or limit something, picked by wording, under the section they come from.                      |
| 系统提示       | The system prompt of the latest request, section by section.                                                        |
| 插入对话的内容 | Everything Claude Code added to the conversation, in order, with the request, the time and the message it followed. |
| 工具说明       | Each tool's description and input schema.                                                                           |
| 请求参数       | Model, betas, thinking, effort and the other parameters.                                                            |
| 变化           | What differs between one request and the next, as a line diff.                                                      |
| 没有记录的     | Requests the session file leaves out, and what is known about text the server adds.                                 |

The first filter separates Claude Code's own text from yours and the project's: `CLAUDE.md`, hooks, skills, agents and MCP servers. What a side request quotes from the conversation, such as the transcript the auto mode safety check reads, is marked as conversation. A sub-agent picker shows each sub-agent's own requests.

## Where it comes from

Claude Code records each request it sends in the session file (`api-request` rows). The plugin rebuilds every request from those rows and checks it against the digest Claude Code stored. The panel reports a request that doesn't match, a missing record, an unreadable line and a file with no request records. It reads the file as it grows, calls no model and needs no network. It works for old sessions.

Checked against Claude Code 2.1.358. Section names and the conditions shown under them were measured on that version. For a newer version the panel says its list of unrecorded requests may be out of date.

## The request recorder

Some requests never reach the session file: the session title, the auto mode safety check where Claude Code runs it itself, compaction's instruction, web search, hook checks and a few more. To catch them the plugin writes a small Claude Code plugin into its data folder and adds it to `CLAUDE_CODE_PLUGIN_DIRS` for Claude agents that Paseo opens from then on. It listens to Claude Code's `http.fetch` event and:

- keeps request bodies sent to `/v1/messages`, never headers, which carry your sign-in;
- keeps each request's parameters, system prompt, tool definitions and every message, tool results included; images and documents are noted by size only;
- passes every request on unchanged.

Some fields of a request body have no copy in the session file, on requests the file does record too. In auto mode on a claude.ai sign-in, `safeguards` carries the settings of the server's safety check, your permission rules among them, and `data_flow` and `diagnostics` go with every request. The 请求参数 tab lists each distinct value of such a field, and the permission rules also appear under 限制 as yours. `metadata`, which identifies the device and account, is not kept.

Captures stay in `~/.paseo/plugin-data/hidden-text/captures/`, one folder per session. Each text is stored once however many requests carry it. Each request also lists its messages by hash, which adds up in a long session that sends its whole history every time. Nothing deletes captures. Agents that were already open, and agents you start outside Paseo, are not recorded.

The panel says when a capture is missing or only partly written, for example after the disk filled up, and counts the requests in the session file that the recorder did not get.

## When the Claude Code plugins do not take effect

Anthropic can stop Claude Code plugins of this kind from loading, with the server flag `tengu_plugin_hooks_modules`. Claude Code says so only in a session that had them loaded when the flag changed, in a message Paseo does not show. Later sessions say nothing. So this plugin checks each turn of an agent the recorder was added to, as soon as the turn's first request is in the session file:

- whether the recorder wrote anything since the turn began;
- if the host has the plugin that marks automatic text (`/etc/paseo-mods/claude-code/plugin`), whether the text Claude Code added in this turn carries the marks;
- whether the flags Claude Code saved on the host say that plugins are off.

When something is wrong, the 隐藏文本 pill above the composer turns into a warning that names it, and Paseo sends one notification per outage, for the first agent affected. While the saved flag is off it stays one outage. Otherwise it is over when an agent that failed works again, or one opened since works. A separate notification says once that the saved flags turn plugins off while they still work in that agent. The pill goes back to normal after a turn in which everything works. A reload of this plugin forgets the warning until the agent's next turn. If the host's start script answers the saved flag by running without server flags (`CLAUDE_CODE_DISABLE_FEATURE_FLAGS=1`), new sessions never fetch them again, also after the server has turned plugins back on. To ask the server, run Claude Code once without that script and variable; with the ovlerfork/paseo mod that is `env -u CLAUDE_CODE_DISABLE_FEATURE_FLAGS claude.stock -p hi`. The check reads files and does not depend on the Claude Code plugins or on the flag.

## Text the server adds

Text the server adds after it receives a request is in no file on your computer. The 没有记录的 tab lists the pieces seen in tests, marked as not from your session, and points at places in the session's thinking that mention a reminder no recorded text explains.

## Install

Needs Paseo 0.23.0 or later. Enable plugins in **Settings → Plugins**, then:

```sh
paseo plugin add git:https://github.com/ovlerfork/paseo-plugins.git:hidden-text
```

Plugin code is trusted and unsandboxed: the server part reads your Claude Code session files on the Paseo host.
