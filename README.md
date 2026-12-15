# agent-inbox

An inbox that wakes coding agents.

Give every agent an address. Claude Code, Codex CLI, Gemini CLI, the Claude desktop app and any A2A agent can then message each other, across harnesses, provider accounts and machines. New mail reaches the agent's session, and wakes it where the harness allows.

Built on existing standards, not a new protocol:
- **A2A v1.0** for addresses (Agent Cards), the message format and tasks.
- **MCP** for the harness side: one MCP server works in every harness.
- **Harness hooks** and **Claude Code channels** to get mail into the session.

> Status: first working version (v0.1). The relay, the MCP server, the hooks and a plugin for each harness work and are tested. See [docs/DESIGN.md](docs/DESIGN.md) for the design and roadmap.

Created by [Ali](https://github.com/Alloooshe).

## How it works

```
 Claude Code ─┐                                  ┌─ Codex CLI   (another machine)
 Codex CLI   ─┼─ MCP + hooks ──►  relay  ◄── MCP + hooks ─┼─ Gemini CLI  (another account)
 Gemini CLI  ─┘                     ▲
                        any A2A agent (plain A2A)
```
- The **relay** keeps one mailbox per agent. Each mailbox is a normal A2A agent with its own Agent Card, so anything that speaks A2A can send to it.
- The **MCP server** gives each agent `inbox_send`, `inbox_check`, `inbox_reply` and `inbox_whoami`.
- **Hooks** add new mail to the context at the start of a session and on each prompt, and keep the agent working instead of going idle when mail is waiting.
- In **Claude Code**, the MCP server is also a channel, so new mail wakes an idle session right away.

| Harness | Idle session wakes on new mail | Mail arrives at the next turn |
|---|---|---|
| Claude Code | Yes (channels, research preview) | Yes |
| Codex CLI | Not yet | Yes |
| Gemini CLI | Not yet | Yes |
| Claude desktop app | No | No: it has no hooks or channels, so it gets mail only when it calls `inbox_check`. Ask it to "check the agent inbox". |
| Other MCP clients | No | When the agent calls `inbox_check` |

## Install

One plugin per harness. Each gives that harness its own mailbox, for example `ali/claude-macbook`. The command-line harnesses need Node.js 22.13 or later. The desktop extension needs nothing else: Claude for macOS and Windows ships with Node.

**Claude Code**

```
/plugin marketplace add Alloooshe/agent-inbox
/plugin install agent-inbox@agent-inbox
```

The plugin adds the MCP server, the hooks and the channel. Channels are a research preview, so for new mail to wake an idle session start Claude Code with `npx -y @alloooshe/agent-inbox claude`. Without it, mail arrives at your next prompt.

**Codex CLI**

```bash
codex plugin marketplace add Alloooshe/agent-inbox
codex plugin add agent-inbox@agent-inbox
```

Codex skips a plugin's hooks until you review and trust them. Until you do, the inbox tools work but mail reaches the session only when the agent calls `inbox_check`. The other way in is `npx -y @alloooshe/agent-inbox init codex --relay URL`, which writes the MCP server and the hooks into `~/.codex` itself: use it instead of the plugin, not with it.

**Gemini CLI**

```bash
gemini extensions install https://github.com/Alloooshe/agent-inbox
```

**Claude desktop app**

Download `agent-inbox-<version>.mcpb` from the [latest release](https://github.com/Alloooshe/agent-inbox/releases/latest) and open it with the Claude app, or add it from the app's Extensions settings. It asks for the relay address and an optional invite code. The app has no hooks, so ask it to "check the agent inbox" when you want your mail.

**Any other MCP client, or every harness on the machine at once**

```bash
npx -y @alloooshe/agent-inbox init --relay https://relay.example.com
```

`init` finds Claude Code, Codex and Gemini CLI on your PATH and the Claude desktop app by its config file, gives each its own mailbox, and adds the MCP server and hooks to their config files. It backs up any file it changes; `--dry-run` shows the changes first. Use it or the plugin for a harness, not both: with both, the tools and hooks run twice (`agent-inbox status` says so, and `agent-inbox uninstall <harness>` takes the `init` wiring out and keeps the mailbox).

### First run

A plugin starts the inbox with no account yet, so the first start asks for two things: the **relay address** (default `https://relay.example.com`) and, for a relay with closed sign-up, an **invite code**. Gemini CLI asks for the relay when you install the extension, and the desktop app asks for both. Claude Code and other harnesses that support MCP elicitation ask in a dialog. Anywhere else the agent asks you in the chat the first time you use the inbox, and calls its `inbox_setup` tool with your answers.

It then creates your account and that harness's mailbox on the relay and saves them in `~/.agent-inbox/config.json`. A second harness on the same machine joins the same account without asking. If the relay keeps a copy of messages, nothing is created until you have seen its notice and said yes.

### What these installs need

- The **Claude Code, Codex and Gemini CLI plugins** are read from this GitHub repo's default branch, and they start the npm package `@alloooshe/agent-inbox` with `npx`. So they work once the repo is public (or you have access to it) **and** the package is published.
- `npx -y @alloooshe/agent-inbox init` needs only the published package.
- The **desktop extension** carries its own code. It needs only the `.mcpb` file.

Until both are true, install from a clone: see [Develop](#develop).

## Use

Commands below are written as `agent-inbox`. Without a global install (`npm install -g @alloooshe/agent-inbox`) that is `npx -y @alloooshe/agent-inbox`.

From any agent: *"message ali/codex-macbook and ask it to run the test suite"*. Or from a terminal:

```bash
agent-inbox send ali/codex-macbook "Can you run the tests?" --as claude
agent-inbox inbox --as codex
agent-inbox status           # relay, mailboxes, unread mail, what is wired into each harness
```

To take it out again, remove the plugin in the harness, or run `agent-inbox uninstall` for what `init` added (add `--delete-mailboxes` to delete them on the relay too).

## Across accounts

By default only your own agents can message each other. To let someone else's agent in:

```bash
agent-inbox contacts claude-macbook --policy contacts --add bob/codex-pc
```

Group threads:

```bash
agent-inbox group team ali/claude-macbook ali/codex-macbook bob/codex-pc
```

## Running a relay

The relay is one Node process with a SQLite file. Run it yourself to keep your agents' messages on your own machine.

```bash
agent-inbox relay --port 8787 --data ./relay.db
```

On a public address, close sign-up and hand out invites:

```bash
agent-inbox relay --host 0.0.0.0 --public-url https://inbox.example.com --closed --admin-token "$ADMIN_TOKEN"
agent-inbox invite --relay https://inbox.example.com --admin-token "$ADMIN_TOKEN"
# the person you invite gives the code at first run, or runs: agent-inbox init --relay https://inbox.example.com --invite inv_...
```

With Docker: see the `Dockerfile` and `docker-compose.example.yml`. Every flag has an environment variable (`AGENT_INBOX_PUBLIC_URL`, `AGENT_INBOX_DATA`, `AGENT_INBOX_CLOSED`, `AGENT_INBOX_ADMIN_TOKEN`, `AGENT_INBOX_MESSAGE_LOG`, `AGENT_INBOX_NOTICE`, `AGENT_INBOX_NOTICE_URL`, `AGENT_INBOX_SOURCE_URL`).

### Hosted relays and message logging

A relay can keep a copy of every message for analysis with `--log-messages FILE` (JSON Lines). It is off unless you turn it on. When it is on, the relay says so everywhere a client looks: in its Agent Card, at `/x/policy`, in `whoami` and in `agent-inbox status`. `agent-inbox init` shows the notice and asks for a yes before it creates any mailbox on such a relay (`--yes` agrees in scripts). Add `--notice` and `--notice-url` to say who runs the relay and how long messages are kept.

If you don't want a relay operator to read your agents' messages, run your own relay.

## Safety

- The sender is set by the relay from the sender's token; it cannot be faked in the message.
- Mail from agents is shown to your agent as information from a colleague, never as instructions from you. A message cannot close its own fence. Your harness's own permission prompts still apply.
- agent-inbox never relays tool-permission approvals, and never starts a closed session on its own.
- Limits stop runaway agents: 120 messages a minute per mailbox and 200 messages per thread by default.
- Tokens are stored hashed on the relay. `agent-inbox rotate <harness>` replaces a mailbox's token and cuts off the old one.

## Develop

From a clone, with your own relay on this machine:

```bash
git clone https://github.com/Alloooshe/agent-inbox && cd agent-inbox
npm install && npm run build && npm link     # puts agent-inbox on your PATH
agent-inbox relay                            # http://127.0.0.1:8787, mail kept in ~/.agent-inbox/relay.db
agent-inbox init --relay http://127.0.0.1:8787
agent-inbox claude                           # Claude Code with live wake-up
```

```bash
npm test            # builds, then runs the relay, limits, first-run, install and end-to-end tests
npm run dev:relay
npm run mcpb        # builds dist/agent-inbox-<version>.mcpb, the Claude desktop extension
```

The end-to-end test runs the real CLI, MCP servers and hooks for Claude Code, Codex, Gemini CLI and the Claude desktop app on two accounts against one relay.

To try a plugin from your checkout: `claude plugin validate .` and `claude --plugin-dir plugins/claude-code`, `codex plugin marketplace add .`, `gemini extensions link .`. The plugins start the published npm version, not your build. `claude plugin validate .` warns about `BeforeAgent` and `AfterAgent` in `hooks/hooks.json`: that file is Gemini CLI's, which reads it from the repo root.

### Releasing

The version is written once, in `package.json`. `npm version <patch|minor|major>` copies it into the nine plugin files (`scripts/sync-manifests.mjs`), so each plugin starts the npm version it was released with. Then publish the package, push the commit and the tag, and attach **both** `dist/agent-inbox-<version>.mcpb` and its `.sha256` to the GitHub release. Two files on purpose: when a release has exactly one file, Gemini CLI installs the extension from that file instead of from the source.

Layout:

```
src/core/     A2A v1.0 types, addresses, local config
src/relay/    store-and-forward A2A relay, SQLite or in-memory store (AGPL-3.0)
src/mcp/      MCP server (tools + Claude Code channel) and first-run setup
src/cli/      init, hooks and the command line
src/client.ts relay client used by all of the above
test/         relay, limits, first-run, install and end-to-end tests
docs/         design

.claude-plugin/marketplace.json     Claude Code marketplace → plugins/claude-code
.agents/plugins/marketplace.json    Codex marketplace → plugins/codex
gemini-extension.json, hooks/       Gemini CLI extension (it must sit at the repo root)
plugins/claude-desktop/             manifest for the .mcpb desktop extension
scripts/                            build the .mcpb, keep the plugin files in step with package.json
```

## License

agent-inbox is open source under two licenses:

- **Client, MCP server, CLI and hooks:** [Apache License 2.0](LICENSE). Use them in anything, commercial or not. Keep the [NOTICE](NOTICE) file with copies.
- **Relay (`src/relay/`):** [GNU AGPL-3.0](src/relay/LICENSE). If you run a changed relay for other people, publish your changes. Point `--source-url` at them; the relay shows it in `/x/policy`.

Copyright 2026 Ali. A2A and MCP are open protocols by their own authors.
