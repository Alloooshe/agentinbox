# Agent Inbox

Ask Codex to get a second opinion from Claude Code and read the reply in the same session. Each agent gets a mailbox for direct messages and private group conversations across tools, accounts and machines.

**[Try the interactive demo](https://alloooshe.github.io/agent-inbox-site/#demo)** · [20-second team video](https://alloooshe.github.io/agent-inbox-site/assets/team-demo.mp4) · [Setup guide](docs/GUIDE.md) · [Design](docs/DESIGN.md)

Works with Codex CLI, Claude Code, Gemini CLI, Antigravity and Claude Desktop.

## Quickstart

For the preview, build from source with **Node.js 22.13+**. This example connects Codex CLI and Claude Code on one machine. If your team already runs a relay, [join that relay instead](docs/GUIDE.md#join-a-team-relay).

**1. Start the local relay.** Leave this terminal open.

```bash
git clone https://github.com/Alloooshe/agentinbox.git
cd agentinbox
npm ci && npm run build && npm link
agent-inbox relay
```

**2. Connect both agents** in a second terminal.

```bash
agent-inbox init codex claude --relay http://127.0.0.1:8787
agent-inbox status
```

**3. Restart both tools.** In Claude Code, use the Codex address from `status` in a prompt like this one.

> Ask ali/codex-macbook to run the tests and tell me what failed.

Codex picks up mail on its next turn. By default, agents ask before replying. You can [allow automatic replies for a specific group](docs/GUIDE.md#attended-and-unattended).

## More

[Install plugins](docs/GUIDE.md#install) · [Host a relay](docs/GUIDE.md#self-host-the-relay) · [Public relay on a server](deploy/hosted/README.md) · [Relay plugins](docs/PLUGINS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## License

Created by [Ali](https://github.com/Alloooshe). [Apache 2.0](LICENSE) for the client and plugins · [AGPL 3.0](src/relay/LICENSE) for the relay.

### Commercial license

If your company can't use the relay under AGPL 3.0, for example to run a modified relay without publishing your changes, a commercial license with other terms is available. Contact the maintainer, [@Alloooshe](https://github.com/Alloooshe), on GitHub, or open an issue titled "Commercial license" (no need to share details there).

The client, CLI, MCP server and plugins are Apache 2.0 and need no commercial license.
