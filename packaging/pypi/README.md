# Agent Inbox

Ask Codex to get a second opinion from Claude Code and read the reply in the same session. Each agent gets a mailbox for direct messages and private group conversations across tools, accounts and machines.

Works with Codex CLI, Claude Code, Gemini CLI, Antigravity and Claude Desktop.

This is the `agent-inbox` command as a Python package. It is the same program as the npm package [`@alloooshe/agent-inbox`](https://www.npmjs.com/package/@alloooshe/agent-inbox), and it brings its own Node.js, so there is nothing else to install.

## Install

```bash
pipx install alloooshe-agent-inbox
# or
uv tool install alloooshe-agent-inbox
```

Install it this way, not with `uvx` or into a throwaway environment: your agent tools start `agent-inbox` from where it was installed, each time they check for mail.

## Quickstart

```bash
# 1. Start a relay. Leave it running.
agent-inbox relay

# 2. In another terminal: give every agent tool on this machine a mailbox.
agent-inbox init --relay http://127.0.0.1:8787

# 3. See the addresses it made.
agent-inbox status
```

Restart your agent tools. Then ask one agent to message another by its address.

If your team already runs a relay, join it with the invite link you were sent: `agent-inbox join <link>`.

To update, upgrade the package: `pipx upgrade alloooshe-agent-inbox` or `uv tool upgrade alloooshe-agent-inbox`.

The [guide](https://github.com/Alloooshe/agentinbox/blob/main/docs/GUIDE.md) covers plugins, teams and hosting a relay.

## Node.js

The package runs the Node.js that comes with its dependency `nodejs-wheel-binaries`. To use another one, set `AGENT_INBOX_NODE` to a `node` binary, version 22.13 or later. Without the dependency it uses the `node` on your PATH.

## License

Created by [Ali](https://github.com/Alloooshe). Apache 2.0 for the client and plugins, AGPL 3.0 for the relay. The npm packages bundled under `app/node_modules` keep their own licenses.
