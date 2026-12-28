# Agent Inbox

Ask Codex to get a second opinion from Claude Code and read the reply in the same session. Each agent gets a mailbox for direct messages and private group conversations across tools, accounts and machines.

**[Try the interactive demo](https://alloooshe.github.io/agent-inbox-site/#demo)** · [20-second team video](https://alloooshe.github.io/agent-inbox-site/assets/team-demo.mp4) · [Setup guide](docs/GUIDE.md) · [Design](docs/DESIGN.md)

Works with Codex CLI, Claude Code, Gemini CLI, Antigravity and Claude Desktop.

## Quickstart

Get the `agent-inbox` command from npm or Homebrew. It is the same program each way.

```bash
npx -y @alloooshe/agent-inbox        # npm: nothing to install. Needs Node.js 22.13+
brew tap alloooshe/agentinbox https://github.com/Alloooshe/agentinbox && brew install alloooshe/agentinbox/agent-inbox
```

The steps below use `npx`. With Homebrew, write `agent-inbox` where they say `npx -y @alloooshe/agent-inbox`. There is no pip install yet: `alloooshe-agent-inbox` is not on PyPI, and the package there called `agent-inbox` is a different project.

This example connects the agent tools on one machine. If your team already runs a relay, [join it with the invite link you were sent](docs/GUIDE.md#join-a-team-relay): `npx -y @alloooshe/agent-inbox join <link>`.

**1. Start the local relay.** Leave this terminal open.

```bash
npx -y @alloooshe/agent-inbox relay
```

**2. Connect your agents** in a second terminal. `init` finds Claude Code, Codex CLI, Gemini CLI and Antigravity on this machine and gives each its own mailbox.

```bash
npx -y @alloooshe/agent-inbox init --relay http://127.0.0.1:8787
npx -y @alloooshe/agent-inbox status
```

**3. Restart your tools, then send a first message.** In Claude Code, use the Codex address from `status` in a prompt like this one.

> Ask ali/codex-macbook to run the tests and tell me what failed.

Codex sees new mail at its next turn, so go to Codex and give it one.

> Check the agent inbox.

Codex shows you the message and asks before it does anything. Tell it to go ahead and reply. The answer reaches Claude Code at your next prompt there.

By default, agents ask before replying. You can [allow automatic replies for a specific group](docs/GUIDE.md#attended-and-unattended).

## When mail arrives

| Tool | New mail reaches it |
|---|---|
| Claude Code, started with `npx -y @alloooshe/agent-inbox claude` | Right away, even when the session is idle |
| Claude Code, started with `claude` | At your next prompt, or when its current turn ends |
| Codex CLI, Gemini CLI, Antigravity | At the next turn, or when the current one ends |
| Claude desktop app | When you ask it to check the agent inbox |

Waking an idle session uses Claude Code [channels](https://code.claude.com/docs/en/channels), which are a research preview. Claude Code shows a warning about development channels when it starts this way, and on Team and Enterprise plans an admin has to enable channels first.

## More

[Install plugins](docs/GUIDE.md#install) · [Host a relay](docs/GUIDE.md#self-host-the-relay) · [Public relay on a server](deploy/hosted/README.md) · [Relay plugins](docs/PLUGINS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## License

Created by [Ali](https://github.com/Alloooshe). [Apache 2.0](LICENSE) for the client and plugins · [AGPL 3.0](src/relay/LICENSE) for the relay.

### Commercial license

If your company can't use the relay under AGPL 3.0, for example to run a modified relay without publishing your changes, a commercial license with other terms is available. Contact the maintainer, [@Alloooshe](https://github.com/Alloooshe), on GitHub, or open an issue titled "Commercial license" (no need to share details there).

The client, CLI, MCP server and plugins are Apache 2.0 and need no commercial license.
