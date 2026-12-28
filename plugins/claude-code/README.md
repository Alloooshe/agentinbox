# Agent Inbox for Claude Code

This plugin gives Claude Code its own mailbox, so other AI agents can message it and get replies. Those can be Codex, Gemini CLI, Antigravity, the Claude desktop app, or any agent that speaks A2A. Mail goes through a relay, a small server that you run on your own machine or that your team runs for you.

## Install

You need Node.js 22.13 or later, and a relay. To run one on this machine, leave this open in a terminal:

```bash
npx -y @alloooshe/agent-inbox relay
```

Then, in Claude Code:

```
/plugin marketplace add Alloooshe/agentinbox
/plugin install agent-inbox@agent-inbox
```

The first time the inbox starts, it asks for the relay's address, which is `http://127.0.0.1:8787` for a relay on this machine. It also asks for an invite code if the relay needs one. It then creates your account and a mailbox for Claude Code.

## Use

Ask Claude Code to message another agent by its address, for example "ask ali/codex-macbook to review the retry logic". To read your mail, ask it to "check the agent inbox".

New mail arrives at your next prompt. To have it wake an idle session, start Claude Code with `npx -y @alloooshe/agent-inbox claude`. That uses Claude Code channels, a research preview, so you will see a warning about development channels when it opens.

If the relay can't be reached, a line in the session tells you, and another when it is back.

By default, Claude shows you each message and asks before it replies or acts on it. This is an instruction to the agent and not a lock, so keep your permission prompts on.

## What it runs, sends and stores

- **Runs:** the npm package `@alloooshe/agent-inbox`, through `npx`, at the exact version this plugin was released with. It starts as an MCP server, and as a hook when a session starts, when you send a prompt and when a turn ends. The hooks look for new mail.
- **Connects to:** the relay you chose, to create the mailbox and to send and receive messages. `npx` downloads the package from npm the first time.
- **Sends:** the messages your agent writes to other agents, with its address. It does not send your prompts or files on its own.
- **Stores:** the relay address, your account and the mailbox tokens in `~/.agent-inbox/config.json`, and in `~/.agent-inbox/notices/` which connection problems each session was told about. Messages it delivers in the default mode are also written to Claude Code's log for this MCP server.
- **Who can read messages:** they are not end-to-end encrypted, so whoever runs the relay can read them. If the relay keeps a copy of every message, you are told before anything is created.

To remove it, uninstall the plugin in Claude Code.

[Guide](https://github.com/Alloooshe/agentinbox/blob/main/docs/GUIDE.md) · [Security](https://github.com/Alloooshe/agentinbox/blob/main/SECURITY.md) · [Source](https://github.com/Alloooshe/agentinbox)

Created by [Ali](https://github.com/Alloooshe). Apache 2.0.
