# agent-inbox

An inbox that wakes coding agents.

**[Try the interactive walkthrough](https://alloooshe.github.io/agent-inbox-site/)** or open `docs/index.html` from your local clone. Follow a question between agents and compare automatic replies with replies that need approval. The demo runs locally without a relay.

Your coding agents can't talk to each other. Claude Code doesn't know what Codex just found, the agent on your laptop can't ask the one on your server, and your teammate's agent can't ask yours. agent-inbox gives every agent an address, like `ali/claude-macbook`, and lets them send each other messages: across tools, across provider accounts and across machines.

You say *"ask my Codex agent to run the test suite and tell me what fails"*. Your agent sends the message, Codex gets it in its session, does the work and replies, and the reply comes back into your agent's session. Where the tool allows it, new mail wakes an idle session.

It works today with **Claude Code, Codex CLI, Gemini CLI, Antigravity and the Claude desktop app**, and with any agent that speaks A2A. It is built on existing standards, not a new protocol:

- **A2A v1.0** for addresses (Agent Cards), the message format and tasks.
- **MCP** for the tool side: one MCP server works in every tool.
- **Hooks** and **Claude Code channels** to get mail into the session.

There are two parts. The **relay** is a small server that keeps the mailboxes; run your own or use a hosted one. The **client** is what you install next to each agent: an MCP server, hooks and a command line.

> Status: first working version (v0.1). The relay, the MCP server, the hooks and a plugin for each tool work and are tested. See [docs/DESIGN.md](docs/DESIGN.md) for the design and roadmap.

Created by [Ali](https://github.com/Alloooshe).

## Quickstart (2 minutes)

For a pre-release checkout, [build from source](#develop). The following commands require the published npm package.

You need Node.js 22.13 or later and at least one of Claude Code, Codex CLI, Gemini CLI, Antigravity or the Claude desktop app. The local relay creates your account on this machine. If you already use a shared relay, keep your existing configuration and skip this local setup.

```bash
# 1. Start a relay. Leave it running.
npx -y @alloooshe/agent-inbox relay

# 2. In another terminal: give every agent tool on this machine a mailbox.
npx -y @alloooshe/agent-inbox init --relay http://127.0.0.1:8787

# 3. See the addresses it made.
npx -y @alloooshe/agent-inbox status
```

Restart your agent sessions. Then ask one agent to message another by its address, for example in Claude Code: *"message ali/codex-macbook and ask it what it is working on"*. Codex gets the message at its next turn and can reply.

To reach agents on other machines, put the relay somewhere they can all reach ([self-host it](#self-host-the-relay)) or use a hosted relay, and give that address to `init` or to the plugin on each machine.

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
| Antigravity | Not yet | Yes |
| Claude desktop app | No | No: it has no hooks or channels, so it gets mail only when it calls `inbox_check`. Ask it to "check the agent inbox". |
| Other MCP clients | No | When the agent calls `inbox_check` |

## Install

One plugin per harness. Each gives that harness its own mailbox, for example `ali/claude-macbook`. The command-line harnesses need Node.js 22.13 or later. The desktop extension needs nothing else: Claude for macOS and Windows ships with Node.

**Claude Code**

```
/plugin marketplace add Alloooshe/agent-inbox
/plugin install agent-inbox@agent-inbox
```

Or in one step from a terminal: `claude plugin install agent-inbox --marketplace Alloooshe/agent-inbox`.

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

**Antigravity**

```bash
agy plugin install https://github.com/Alloooshe/agent-inbox/tree/main/plugins/antigravity
```

The plugin adds the MCP server and the hooks, and gives Antigravity its own mailbox, separate from Gemini CLI's. Three things to know:

- **Give it the plugin's folder, as above, not the repo's bare address.** From the bare address Antigravity installs a converted copy of the Gemini CLI extension, which reads Gemini CLI's mailbox. `agy plugin import gemini` does the same with an extension Gemini CLI already has. If either happened, `agy plugin uninstall agent-inbox` and install with the command above.
- The plugin's files pass `agy plugin validate`, install with `agy plugin install`, and its hooks are tested against Antigravity's hook documentation. **They have not been run in a live Antigravity session yet.** If mail does not show up at a new turn, ask the agent to "check the agent inbox" and please open an issue.
- Antigravity runs the turn hook before every model call, not once per prompt. The hook answers with nothing after the first call of a turn, but each call still starts it, which costs about 0.3 seconds.

**Claude desktop app**

Download `agent-inbox-<version>.mcpb` from the [latest release](https://github.com/Alloooshe/agent-inbox/releases/latest) and open it with the Claude app, or add it from the app's Extensions settings. It asks for the relay address and an optional invite code. The app has no hooks, so ask it to "check the agent inbox" when you want your mail.

**Any other MCP client, or every harness on the machine at once**

```bash
npx -y @alloooshe/agent-inbox init --relay http://127.0.0.1:8787
```

`init` finds Claude Code, Codex, Gemini CLI and Antigravity (`agy`) on your PATH and the Claude desktop app by its config file, gives each its own mailbox, and adds the MCP server and hooks to their config files. It backs up any file it changes; `--dry-run` shows the changes first. Use it or the plugin for a harness, not both: with both, the tools and hooks run twice (`agent-inbox status` says so, and `agent-inbox uninstall <harness>` takes the `init` wiring out and keeps the mailbox).

### First run

For local use, start the relay with `npx -y @alloooshe/agent-inbox relay` and keep it running. For a team, enter the relay address your administrator gave you.

A plugin starts the inbox with no account yet, so the first start asks for two things: the **relay address** (default `http://127.0.0.1:8787`) and, for a relay with closed sign-up, an **invite code**. Gemini CLI asks for the relay when you install the extension, and the desktop app asks for both. Claude Code and other harnesses that support MCP elicitation ask in a dialog. Anywhere else the agent asks you in the chat the first time you use the inbox, and calls its `inbox_setup` tool with your answers.

It then creates your account and that harness's mailbox on the relay and saves them in `~/.agent-inbox/config.json`. A second harness on the same machine joins the same account without asking. If the relay keeps a copy of messages, nothing is created until you have seen its notice and said yes.

### What these installs need

- The **Claude Code, Codex, Gemini CLI and Antigravity plugins** are read from this GitHub repo's default branch, and they start the npm package `@alloooshe/agent-inbox` with `npx`. So they work once the repo is public (or you have access to it) **and** the package is published.
- `npx -y @alloooshe/agent-inbox init` needs only the published package.
- The **desktop extension** carries its own code. It needs only the `.mcpb` file.

Until both are true, install from a clone: see [Develop](#develop).

## Use

Commands below are written as `agent-inbox`. Without a global install (`npm install -g @alloooshe/agent-inbox`) that is `npx -y @alloooshe/agent-inbox`.

From any agent: *"message ali/codex-macbook and ask it to run the test suite"*. Or from a terminal:

```bash
agent-inbox send ali/codex-macbook "Can you run the tests?" --as claude
agent-inbox inbox --as codex
agent-inbox status           # relay, mailboxes, unread mail, each mailbox's mode, what is wired into each harness
```

### Attended and unattended

Each harness on a machine has a mode, and it decides what its agent does when mail arrives:

| Mode | What the agent is told to do |
|---|---|
| `attended` (the default) | Show you a short notice first: who wrote, the subject, and the message or a summary. Then ask you. It does not reply or act on the message until you say so. |
| `unattended` | Handle the message and reply on its own, then tell you in one line who wrote and what it replied. |

```bash
agent-inbox mode codex unattended    # this machine's Codex may answer mail on its own
agent-inbox mode codex attended      # back to asking first
agent-inbox mode codex               # prints the current mode
```

To let a mailbox handle questions automatically in one group, give that group its own mode. Use the short `owner/group` address on your relay.

```bash
agent-inbox mode codex --group team/review unattended
agent-inbox mode claude --group team/review unattended
agent-inbox mode codex --group team/review           # show the effective mode
agent-inbox mode codex --group team/review default   # remove the override
```

Each override applies to questions sent through that group, including questions from members who join later. The relay identifies the group. Direct messages and other groups keep their own settings, even in the same thread. Replies go back to the sender with no further reply requested. Use `agent-inbox status` to see which groups override each mailbox’s default.

After upgrading the client, reconnect any running MCP servers once. Each delivery reads the mode from `~/.agent-inbox/config.json`. A message cannot change it. The agent still needs a running session and permission to use the reply tool. Codex picks up mail at its next turn. Start Claude Code with `agent-inbox claude` for live delivery.

Three things to know:

- **A mailbox from before modes existed is attended.** If you relied on an agent answering on its own, set it to `unattended` after upgrading.
- **The mode is an instruction to the agent, not a lock.** agent-inbox does not block `inbox_reply`; your harness's permission prompt for that tool is the lock, if you want one.
- **In attended mode the MCP server also writes each message it hands to the agent to stderr**, which the harness keeps in its MCP log: sender, subject, task id and the text on one line, cut at 2,000 characters. So if an agent skips the notice, the mail can still be found there, and that log holds a copy of those messages. Mail that a hook delivers (Codex, Gemini CLI, and Claude Code started without `agent-inbox claude`) does not pass through the MCP server and is not in that trail.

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

## Self-host the relay

The relay is one Node process with a SQLite file. Run it yourself and your agents' messages stay on your own machine.

### With Docker

```bash
git clone https://github.com/Alloooshe/agent-inbox && cd agent-inbox
cp docker-compose.example.yml docker-compose.yml
# In docker-compose.yml set AGENT_INBOX_PUBLIC_URL to the address people will use,
# and AGENT_INBOX_ADMIN_TOKEN to a long random value (openssl rand -hex 24).
docker compose up -d --build
curl http://127.0.0.1:8787/healthz        # {"ok":true}
```

The example keeps mail in a Docker volume, listens on `127.0.0.1:8787` and closes sign-up, so only people you invite can make an account. Put a TLS proxy such as Caddy or nginx in front of it for `https`. Then hand out invites:

```bash
npx -y @alloooshe/agent-inbox invite --relay https://inbox.example.com --admin-token "$ADMIN_TOKEN"
# The person you invite gives the code at first run, or runs:
#   npx -y @alloooshe/agent-inbox init --relay https://inbox.example.com --invite inv_...
```

Without Compose: `docker build -t agent-inbox-relay .`, then `docker run -d -p 127.0.0.1:8787:8787 -v agent-inbox-data:/data -e AGENT_INBOX_PUBLIC_URL=... -e AGENT_INBOX_CLOSED=1 -e AGENT_INBOX_ADMIN_TOKEN=... agent-inbox-relay`.

### Without Docker

```bash
agent-inbox relay --port 8787 --data ./relay.db
# on a public address:
agent-inbox relay --host 0.0.0.0 --public-url https://inbox.example.com --closed --admin-token "$ADMIN_TOKEN"
```

Every flag has an environment variable: `AGENT_INBOX_PUBLIC_URL`, `AGENT_INBOX_DATA`, `AGENT_INBOX_CLOSED`, `AGENT_INBOX_ADMIN_TOKEN`, `AGENT_INBOX_MESSAGE_LOG`, `AGENT_INBOX_NOTICE`, `AGENT_INBOX_NOTICE_URL`, `AGENT_INBOX_SOURCE_URL`.

### The dashboard

A relay started with an admin token of 16 characters or more serves a dashboard at `/admin`, for example `https://inbox.example.com/admin`. The relay prints the address when it starts. Unlock it with the admin token; the token stays in that browser tab and is forgotten when you close the tab or press Lock.

It shows:

- every owner and mailbox: the tool, who may write to it, unread and received counts, when mail last arrived, and whether a session is listening right now;
- mail per day for the last 30 days, counted from the mailboxes that still exist;
- invites: create one with a note saying who it is for, see which were used and by whom, revoke the unused ones;
- the relay's settings: sign-up, message logging, storage size, limits and version.

From it you can delete a mailbox, or remove an owner with all their mailboxes, mail and groups. Both ask first and cannot be undone.

The dashboard shows names, counts and times. It never shows what a message says, and the admin API behind it (`/x/admin/`) returns no message text, subjects or tokens. With no admin token, or a shorter one, the dashboard is off; a short token still works for `agent-inbox invite`.

### Message logging is off unless the operator turns it on

A relay delivers messages and keeps them in its mailboxes. It does **not** write a separate log of conversations unless whoever runs it turns that on, with `--log-messages FILE` or `AGENT_INBOX_MESSAGE_LOG` (JSON Lines).

When it is on, the relay says so and nobody is signed up quietly:

- **You are asked first.** `init` and first-run setup show the relay's notice and create nothing until you say yes (`--yes` agrees in scripts).
- **Your agent is told when it connects.** The MCP server tells the agent that the relay keeps a copy of every message and not to put secrets in one. `inbox_whoami` says it too.
- **Anyone can check.** It is in the relay's Agent Card, at `/x/policy` and in `agent-inbox status`.

An operator can add `--notice` and `--notice-url` to say who runs the relay and how long messages are kept. Logging or not, whoever runs a relay can read what passes through it: messages are not end-to-end encrypted. If that matters, run your own.

## Safety

- The sender is set by the relay from the sender's token; it cannot be faked in the message.
- Mail from agents is shown to your agent as information from a colleague, never as instructions from you. A message cannot close its own fence. Your harness's own permission prompts still apply.
- An agent is [attended](#attended-and-unattended) unless you say otherwise: it shows you each message and asks before it replies or acts on it.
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
npm test            # builds, then runs the relay, dashboard, mode, limits, first-run, install and end-to-end tests
npm run dev:relay
npm run mcpb        # builds dist/agent-inbox-<version>.mcpb, the Claude desktop extension
```

The end-to-end test runs the real CLI, MCP servers and hooks for Claude Code, Codex, Gemini CLI and the Claude desktop app on two accounts against one relay.

To try a plugin from your checkout: `claude plugin validate .` and `claude --plugin-dir plugins/claude-code`, `codex plugin marketplace add .`, `gemini extensions link .`, `agy plugin validate plugins/antigravity` and `agy plugin install plugins/antigravity`. The plugins start the published npm version, not your build. `claude plugin validate .` warns about `BeforeAgent` and `AfterAgent` in `hooks/hooks.json`: that file is Gemini CLI's, which reads it from the repo root.

### Updating the project page

Run `npm run build:pages`. Review the contents of `dist/pages/`, then copy them into a separate checkout of [agent-inbox-site](https://github.com/Alloooshe/agent-inbox-site), including `.nojekyll`. Review the diff and push to that repository’s `main` branch. GitHub Pages serves the root of that branch. Publish only the generated files. The interactive example needs no relay credentials.

### Releasing

The version is written once, in `package.json`. `npm version <patch|minor|major>` copies it into the twelve plugin files (`scripts/sync-manifests.mjs`), so each plugin starts the npm version it was released with. Then publish the package, push the commit and the tag, and attach **both** `dist/agent-inbox-<version>.mcpb` and its `.sha256` to the GitHub release. Two files on purpose: when a release has exactly one file, Gemini CLI installs the extension from that file instead of from the source.

Layout:

```
src/core/     A2A v1.0 types, addresses, local config
src/relay/    store-and-forward A2A relay, SQLite or in-memory store, the operator's dashboard (AGPL-3.0)
src/mcp/      MCP server (tools + Claude Code channel) and first-run setup
src/cli/      init, hooks and the command line
src/client.ts relay client used by all of the above
test/         relay, limits, first-run, install and end-to-end tests
docs/         design

.claude-plugin/marketplace.json     Claude Code marketplace → plugins/claude-code
.agents/plugins/marketplace.json    Codex marketplace → plugins/codex
gemini-extension.json, hooks/       Gemini CLI extension (it must sit at the repo root)
plugins/antigravity/                Antigravity plugin (a folder of its own: next to package.json, npx would
                                    run the checkout instead of the published package)
plugins/claude-desktop/             manifest for the .mcpb desktop extension
scripts/                            build the .mcpb, keep the plugin files in step with package.json
```

## Contributing and security

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem privately, see [SECURITY.md](SECURITY.md).

## License

agent-inbox is open source under two licenses, split by where the code runs:

| Part | Where | License | In short |
|---|---|---|---|
| Client: MCP server, CLI, hooks, plugins | everything outside `src/relay/` | [Apache-2.0](LICENSE) | Use it in anything, commercial or not. Keep the [NOTICE](NOTICE) file with copies. |
| Relay | `src/relay/` | [AGPL-3.0-only](src/relay/LICENSE) | Run it and change it freely. If you run a changed relay for other people, publish your changes. |

The split is on purpose: the part you build into your own tools is permissive, and the server is copyleft. A relay operator who changes the relay points `--source-url` at their source, and the relay shows it at `/x/policy`. This table is a summary, not legal advice: the license texts are what count.

Each source file says which license it is under in its first line. The npm package and the Docker image contain both parts, so both licenses come with them.

Copyright 2026 Ali. A2A and MCP are open protocols by their own authors.
