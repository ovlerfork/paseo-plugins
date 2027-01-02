Hidden Text adds a panel to Claude Code agents. It shows what Claude Code sent the model and the chat doesn't show, word for word: the system prompt, reminders and attachments, tool descriptions, sub-agents' prompts and request parameters. Labels are in Chinese. Needs Paseo 0.23.0 or later.

The plugin reads the request records in the session file on the computer running the Paseo daemon and never changes the file. It calls no model and makes no network requests.

For requests the session file leaves out, such as the session title and the auto mode safety check, it adds a small Claude Code plugin to the Claude agents Paseo opens. That plugin saves request bodies, never headers, in this plugin's data folder.

Text the server adds to a request after receiving it is in no local file, so the panel can't show it for your session.
