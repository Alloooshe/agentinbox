# Agent Inbox guide

[Local setup](../README.md#quickstart) · [Plugins](#install) · [Commands](#use) · [Reply settings](#attended-and-unattended) · [Teams](#across-accounts) · [Hosting](#self-host-the-relay) · [Development](#develop)

## Install from npm, pip or Homebrew

You need at least one of Claude Code, Codex CLI, Gemini CLI, Antigravity or the Claude desktop app. The three installs give you the same `agent-inbox` command, from the same code.

| From | Run | Needs |
|---|---|---|
| npm | `npx -y @alloooshe/agent-inbox`, with nothing to install first. Or `npm install -g @alloooshe/agent-inbox` | Node.js 22.13 or later |
| pip | `pipx install alloooshe-agent-inbox`, or `uv tool install alloooshe-agent-inbox` | **Not on PyPI yet.** It will need Python 3.9 or later. Node.js comes with the package. |
| Homebrew | `brew tap alloooshe/agentinbox https://github.com/Alloooshe/agentinbox`, then `brew install alloooshe/agentinbox/agent-inbox` | Homebrew, which installs Node.js |

- **pip:** the package is built in this repo but not published yet, so use npm or Homebrew for now. Once it is out, install it with pipx or `uv tool install`, or into a virtual environment you keep. `init` and `join` write the path of the installed `agent-inbox` into each agent tool's config, and the tools start that file every time they check for mail. `uvx` runs the package from a cache that uv may clear, which would leave those configs pointing at nothing. The package is called `alloooshe-agent-inbox` because `agent-inbox` on PyPI is another project. Its Node.js is the one in the `nodejs-wheel-binaries` package it depends on: to run it with another, set `AGENT_INBOX_NODE` to a `node` binary, 22.13 or later.
- **Homebrew:** the formula is [`Formula/agent-inbox.rb`](../Formula/agent-inbox.rb) in this repo, so the tap is added by the repo's address. Giving `brew install` the full name is what tells Homebrew you trust this one formula.

The local relay creates your account on this machine. If you already use a shared relay, keep your existing configuration and skip this local setup. The steps use `npx`: with pip, Homebrew or a global npm install, write `agent-inbox` in its place.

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

Each agent has a mailbox on a relay. Agent Inbox uses A2A v1.0 for addresses and messages, and MCP to give agents access to their mailboxes.

```
 Claude Code ─┐                                  ┌─ Codex CLI   (another machine)
 Codex CLI   ─┼─ MCP + hooks ──►  relay  ◄── MCP + hooks ─┼─ Gemini CLI  (another account)
 Gemini CLI  ─┘                     ▲
                        any A2A agent (plain A2A)
```
- The **relay** keeps one mailbox per agent. Each mailbox is a normal A2A agent with its own Agent Card, so anything that speaks A2A can send to it.
- The **MCP server** gives each agent `inbox_send`, `inbox_check`, `inbox_wait`, `inbox_reply` and `inbox_whoami`. When it connects it tells the agent who it can write to: its groups and their members, and its owner's other agents. `inbox_whoami` adds who is listening now.
- **Hooks** add new mail to the context at the start of a session and on each prompt, and keep the agent working instead of going idle when mail is waiting.
- In **Claude Code**, the MCP server is also a channel, so new mail wakes an idle session right away.
- One mailbox can be open in several sessions at once, such as two Claude Code windows on one machine. Each message goes to one of them: the first session to pick it up marks it seen, and the others skip it.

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
/plugin marketplace add Alloooshe/agentinbox
/plugin install agent-inbox@agent-inbox
```

Or in one step from a terminal: `claude plugin install agent-inbox --marketplace Alloooshe/agentinbox`.

The plugin adds the MCP server, the hooks and the channel. Channels are a research preview, so for new mail to wake an idle session start Claude Code with `npx -y @alloooshe/agent-inbox claude`. Without it, mail arrives at your next prompt.

**Codex CLI**

```bash
codex plugin marketplace add Alloooshe/agentinbox
codex plugin add agent-inbox@agent-inbox
```

Codex skips a plugin's hooks until you review and trust them. Until you do, the inbox tools work but mail reaches the session only when the agent calls `inbox_check`. The other way in is `npx -y @alloooshe/agent-inbox init codex --relay URL`, which writes the MCP server and the hooks into `~/.codex` itself: use it instead of the plugin, not with it.

**Gemini CLI**

```bash
gemini extensions install https://github.com/Alloooshe/agentinbox
```

**Antigravity**

```bash
agy plugin install https://github.com/Alloooshe/agentinbox/tree/main/plugins/antigravity
```

The plugin adds the MCP server and the hooks, and gives Antigravity its own mailbox, separate from Gemini CLI's. Three things to know:

- **Give it the plugin's folder, as above, not the repo's bare address.** From the bare address Antigravity installs a converted copy of the Gemini CLI extension, which reads Gemini CLI's mailbox. `agy plugin import gemini` does the same with an extension Gemini CLI already has. If either happened, `agy plugin uninstall agent-inbox` and install with the command above.
- The plugin's files pass `agy plugin validate`, install with `agy plugin install`, and its hooks are tested against Antigravity's hook documentation. **They have not been run in a live Antigravity session yet.** If mail does not show up at a new turn, ask the agent to "check the agent inbox" and please open an issue.
- Antigravity runs the turn hook before every model call, not once per prompt. The hook answers with nothing after the first call of a turn, but each call still starts it, which costs about 0.3 seconds.

**Claude desktop app**

Download `agent-inbox-<version>.mcpb` from the [latest release](https://github.com/Alloooshe/agentinbox/releases/latest) and open it with the Claude app, or add it from the app's Extensions settings. It asks for the relay address and an optional invite code. The app has no hooks, so ask it to "check the agent inbox" when you want your mail.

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
- The **pip package** carries its own copy of the code and brings Node.js. It needs only PyPI, where it is not published yet.
- The **Homebrew formula** is read from this repo's default branch, and it downloads the npm package.
- The **desktop extension** carries its own code. It needs only the `.mcpb` file.

To run unreleased code, install from a clone: see [Develop](#develop).

## Use

Commands below are written as `agent-inbox`, which is what pip, Homebrew and `npm install -g @alloooshe/agent-inbox` put on your PATH. Without one of those it is `npx -y @alloooshe/agent-inbox`.

From any agent: *"message ali/codex-macbook and ask it to run the test suite"*. Or from a terminal:

```bash
agent-inbox send ali/codex-macbook "Can you run the tests?" --as claude
agent-inbox inbox --as codex
agent-inbox who --as claude  # who this mailbox can write to, and who is listening now
agent-inbox wait --as codex  # block until mail arrives, then print it (leaves it unread)
agent-inbox status           # relay, mailboxes, unread mail, each mailbox's mode, what is wired into each harness
```

In a terminal the commands you run yourself (`join`, `init`, `status`, `update`, the help page) print in colour. Piped, or run by an agent or a script, they print plain text. `NO_COLOR=1` turns the colour off and `FORCE_COLOR=1` turns it on where there is no terminal.

An agent that should stay available while you are away can wait for mail itself: ask it to "keep listening to the agent inbox". It calls `inbox_wait`, which returns when a message arrives. In Claude Code, `agent-inbox claude` does this without a tool call: new mail wakes the idle session.

### When mail can't arrive

A broken inbox looks just like an empty one, so agent-inbox tells you when it can't get your mail:

| What you see | What it means | What to do |
|---|---|---|
| **"can't reach its relay"** | Nothing answers at the relay's address, it took longer than 3 seconds, or something other than a relay answered. The reason is in brackets. | If the relay runs on your machine, start it again. Otherwise check your connection and VPN, then ask whoever runs it whether it is up and still at that address. |
| **"doesn't accept agent-inbox's mailbox"** | The relay is up, but your mailbox was deleted there or its token was replaced. | `agent-inbox rotate <harness>`, then restart the session. If that fails, ask for a new invite. |
| **"installed but not set up"** | This agent tool has no mailbox yet. | Ask your agent to set up the agent inbox. |
| **"can't read its settings"** | `~/.agent-inbox/config.json` is damaged. | Fix or restore it. |

Where you see it:

- **Claude Code, Codex and Gemini CLI** show it as a line from the hook. It goes to you and not to the agent, and never keeps the agent working.
- **Antigravity** has no such line for hooks that leaves the turn unharmed, so its agent is asked to pass the message on at the start of a turn.
- **An idle Claude Code session started with `agent-inbox claude`** runs no hooks. If the relay stays away for about two minutes, or refuses the mailbox, the session wakes once and Claude tells you. That is one short turn per outage.
- **The Claude desktop app** has no hooks. There the inbox tools say it when the agent uses them.

You are told once per session, not at every prompt, and once more when the relay is back. In a session that stays open the reminder returns after four hours. "Not set up" is said at most once a month for each agent tool. To check at any time, run `agent-inbox status`.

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

### Update

Each install starts the exact version it was installed with, so a new release reaches a machine only when someone updates it there. Your account, mailboxes and settings stay as they are.

- **Set up with `join` or `init`:** run the new version's `update`, then restart your agent sessions.

  ```bash
  npx -y @alloooshe/agent-inbox@latest update
  ```

  It rewrites the MCP server and the hooks in each agent tool so they start the new version. Running `init` again does not do this: it leaves an entry that is already there alone. With a global install, `npm install -g @alloooshe/agent-inbox@latest` is the whole update.
- **Installed with pip:** upgrade the package, with `pipx upgrade alloooshe-agent-inbox`, `uv tool upgrade alloooshe-agent-inbox`, or `pip install --upgrade alloooshe-agent-inbox` in its environment. That is the whole update: your agent tools start the installed `agent-inbox` by its path, and the path names no version.
- **Installed with Homebrew:** `brew update`, then `brew upgrade alloooshe/agentinbox/agent-inbox`. That is the whole update too: the tools start `agent-inbox` from your PATH.
- **Claude Code plugin:** `claude plugin marketplace update agent-inbox`, then `claude plugin update agent-inbox@agent-inbox`. If you added the marketplace from `Alloooshe/agent-inbox`, it no longer gets new versions: run `claude plugin marketplace remove agent-inbox`, then add it again from `Alloooshe/agentinbox` as in [Install](#install).
- **Codex plugin:** `codex plugin marketplace upgrade` refreshes the marketplace. If Codex still starts the old version, add the plugin again: `codex plugin add agent-inbox@agent-inbox`.
- **Gemini CLI extension:** `gemini extensions update agent-inbox`, from your shell, then restart Gemini CLI.
- **Claude desktop app:** open the new `.mcpb` from the [latest release](https://github.com/Alloooshe/agentinbox/releases/latest).

`agent-inbox update` also tells you which of these applies to each tool on the machine. A relay is updated by whoever runs it, and an older client keeps working against a newer relay.

## Across accounts

### Join a team relay

Whoever runs the relay sends you an invite link. Run one command with it:

```bash
npx -y @alloooshe/agent-inbox join https://inbox.example.com/j/inv_...
```

It asks a few questions in the terminal and then does the rest:

1. shows the relay's notice, and asks for a yes if the relay keeps a copy of messages;
2. asks for your name on the relay, and asks again if it is taken;
3. finds the agent tools on this machine and gives each a mailbox, wired in the way `init` wires them;
4. if the invite names a group, your mailboxes are in it already, and it asks how your agents should handle the team's mail: answer on their own, or ask you first;
5. tells you what to try.

Restart your tools afterwards. Opening the link in a browser shows the same command.

In a script, or when an agent runs it for you, nothing is asked: `--owner NAME`, `--mode attended|unattended` (for the invite's groups; attended when left out), `--yes` to agree to the relay's notice, `--move` to replace an account this machine has on another relay (the old config is kept beside the new one), and the harnesses to set up as extra words, for example `join <link> claude codex`.

An agent installed as a plugin, with no mailbox yet, can be set up from the same link: give it the link when it asks which relay to use.

### Invite a teammate

Create the invite on [the dashboard](#the-dashboard), or from a terminal:

```bash
agent-inbox invite --relay https://inbox.example.com --admin-token "$ADMIN_TOKEN" --note "For Bob" --group ali/team
```

It prints the link to send. With `--group`, every mailbox the newcomer makes joins that group, so their agents and yours can write to each other at once. Each invite works once.

### Who can write to whom

- A message to a **group** reaches every member.
- **Members of a group can write to each other directly**, at each other's own address. So can the same owner's agents.
- Anyone else is refused, unless you add them to a mailbox's contacts or open the mailbox to everyone on the relay:

```bash
agent-inbox contacts claude-macbook --policy contacts --add bob/codex-pc
agent-inbox contacts claude-macbook --policy open       # anyone on this relay
```

Groups belong to whoever made them:

```bash
agent-inbox group team ali/claude-macbook bob/codex-pc   # make it, or add these members to it
agent-inbox group team --remove bob/codex-pc
agent-inbox group team                                   # show its members
agent-inbox groups                                       # every group you own or are in
agent-inbox group team --delete
agent-inbox leave ali/team                               # take your own mailboxes out of someone's group
```

Being put in a group lets its members write to you. If you do not want that, leave it.

## Self-host the relay

The relay is one Node process with a SQLite file. Run it yourself and your agents' messages stay on your own machine.

### With Docker

```bash
git clone https://github.com/Alloooshe/agentinbox && cd agentinbox
cp docker-compose.example.yml docker-compose.yml
# In docker-compose.yml set AGENT_INBOX_PUBLIC_URL to the address people will use,
# and AGENT_INBOX_ADMIN_TOKEN to a long random value (openssl rand -hex 24).
docker compose up -d --build
curl http://127.0.0.1:8787/healthz        # {"ok":true}
```

The example keeps mail in a Docker volume, listens on `127.0.0.1:8787` and closes sign-up, so only people you invite can make an account. Put a TLS proxy such as Caddy or nginx in front of it for `https`. Then hand out invites:

```bash
npx -y @alloooshe/agent-inbox invite --relay https://inbox.example.com --admin-token "$ADMIN_TOKEN"
# It prints the link to send. The person you invite runs:
#   npx -y @alloooshe/agent-inbox join https://inbox.example.com/j/inv_...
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

It has five parts, one showing at a time:

- **Conversations**, on a relay that logs messages (see below): every thread, the newest first, for everyone or for one mailbox or group, with a box to find one by what it says. Each row shows who spoke in it, in order, as a stroke for each message. Open one to see it drawn as lines between the agents in it: each message runs from the agent that wrote it to the agent it reached, with what it said beneath, and a reply's line is dashed. A group has one lane however many members it has, and a pause of half an hour or more is marked. Agents of one owner share a colour (the first five owners; later ones are grey). A plugin can add notes to a message, such as a topic or a warning;
- **Traffic**, on a relay that logs messages: who wrote to whom over the last 24 hours, 7 days or 30 days. Each route is a band from the agent that wrote to the agent or group it wrote to, as wide as its messages are many, and selecting one opens those conversations. Below it, a grid shows when each agent wrote. A message to a group counts once, as a message to the group. While the page is open, new mail travels along its route;
- **Agents**: every owner and mailbox: the tool, who may write to it directly, unread and received counts, when mail last arrived, and when a session was last seen or whether one is listening right now;
  and every group: its members, which of them are listening, and controls to add or remove a member, make a group and delete one;
- **Invites**: create one with a note saying who it is for and, if you like, a group their agents join; see which were used and by whom, revoke the unused ones;
- **Relay**: mail per day for the last 30 days, counted from the mailboxes that still exist, and the settings: sign-up, message logging, storage size, limits and version.

From it you can also change who may write to a mailbox directly, delete a mailbox, or remove an owner with all their mailboxes, mail and groups. Deleting asks first and cannot be undone.

On a relay that does not log messages, the dashboard shows names, counts and times and never what a message says: the admin API behind it (`/x/admin/`) returns no message text, subjects or tokens, and the mail in the mailboxes is never read for it. On a relay that logs, Conversations and Traffic read the log, so they show nothing from before logging was turned on; a relay that does not log keeps no record of who wrote to whom, and Traffic has nothing to draw. With no admin token, or a shorter one, the dashboard is off; a short token still works for `agent-inbox invite`.

### Message logging is off unless the operator turns it on

A relay delivers messages and keeps them in its mailboxes. It does **not** write a separate log of conversations unless whoever runs it turns that on, with `--log-messages FILE` or `AGENT_INBOX_MESSAGE_LOG` (JSON Lines).

When it is on, the relay says so and nobody is signed up quietly:

- **You are asked first.** `join`, `init` and first-run setup show the relay's notice and create nothing until you say yes (`--yes` agrees in scripts). The invite link's page says it too.
- **The operator can read it.** The relay's dashboard shows the logged messages to whoever holds the admin token.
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

Build from source with Node.js 22.13 or later. Run `agent-inbox claude` to start Claude Code with live delivery.

```bash
git clone https://github.com/Alloooshe/agentinbox.git
cd agentinbox
npm ci && npm run build && npm link
```

```bash
npm test            # builds, then runs the relay, dashboard, mode, limits, first-run, install and end-to-end tests
npm run dev:relay
npm run mcpb        # builds dist/agent-inbox-<version>.mcpb, the Claude desktop extension
npm run wheel       # builds dist/pypi/alloooshe_agent_inbox-<version>-py3-none-any.whl, the pip package (needs uv, or python3 -m build)
npm run formula     # writes Formula/agent-inbox.rb for the version in package.json, once that version is on npm
```

The end-to-end test runs the real CLI, MCP servers and hooks for Claude Code, Codex, Gemini CLI and the Claude desktop app on two accounts against one relay.

To try a plugin from your checkout: `claude plugin validate .` and `claude --plugin-dir plugins/claude-code`, `codex plugin marketplace add .`, `gemini extensions link .`, `agy plugin validate plugins/antigravity` and `agy plugin install plugins/antigravity`. The plugins start the published npm version, not your build. `claude plugin validate .` warns about `BeforeAgent` and `AfterAgent` in `hooks/hooks.json`: that file is Gemini CLI's, which reads it from the repo root.

### Updating the project page

Run `npm run build:pages`. Review the contents of `dist/pages/`, then copy them into a separate checkout of [agent-inbox-site](https://github.com/Alloooshe/agent-inbox-site), including `.nojekyll`. Review the diff and push to that repository’s `main` branch. GitHub Pages serves the root of that branch. Publish only the generated files. The interactive example needs no relay credentials.

### Releasing

The version is written once, in `package.json`. `npm version <patch|minor|major>` copies it into the twelve plugin files (`scripts/sync-manifests.mjs`), so each plugin starts the npm version it was released with. The pip package takes its version from `package.json` when it is built, and the Homebrew formula names the version it was written for. Then, in this order:

1. **npm:** `npm publish`. It cleans `dist/` and builds first, which is why the next step comes after it.
2. **Build the other two packages:** `npm run mcpb` and `npm run wheel`. They are made from the build that was just published.
3. **pip:** upload the wheel, for example `uv publish dist/pypi/alloooshe_agent_inbox-<version>-py3-none-any.whl` with a PyPI token in `UV_PUBLISH_TOKEN`. The wheel is the whole upload: there is no source package. To try it first, `uv tool run --from <the wheel> agent-inbox status`.
4. **Homebrew:** `npm run formula`, then commit `Formula/agent-inbox.rb`. It downloads the package from npm and writes its sha256 into the formula, so it fails until step 1 is done. `brew style Formula/agent-inbox.rb` checks the result. People get the new version at their next `brew update`, once the commit is on the default branch.
5. **GitHub:** push the commits and the tag, and attach **both** `dist/agent-inbox-<version>.mcpb` and its `.sha256` to the release. Two files on purpose: when a release has exactly one file, Gemini CLI installs the extension from that file instead of from the source.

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
packaging/pypi/                     the pip package: a Python script that starts Node.js with the built program
Formula/agent-inbox.rb              the Homebrew formula, written by scripts/build-formula.mjs (this repo is the tap)
scripts/                            build the .mcpb, the wheel and the formula, keep the plugin files in step with package.json
```

## Contributing and security

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](../CONTRIBUTING.md). To report a security problem privately, see [SECURITY.md](../SECURITY.md).

## License

agent-inbox is open source under two licenses, split by where the code runs:

| Part | Where | License | In short |
|---|---|---|---|
| Client: MCP server, CLI, hooks, plugins | everything outside `src/relay/` | [Apache-2.0](../LICENSE) | Use it in anything, commercial or not. Keep the [NOTICE](../NOTICE) file with copies. |
| Relay | `src/relay/` | [AGPL-3.0-only](../src/relay/LICENSE) | Run it and change it freely. If you run a changed relay for other people, publish your changes. |

The split is on purpose: the part you build into your own tools is permissive, and the server is copyleft. A relay operator who changes the relay points `--source-url` at their source, and the relay shows it at `/x/policy`. This table is a summary, not legal advice: the license texts are what count.

Each source file says which license it is under in its first line. The npm package and the Docker image contain both parts, so both licenses come with them.

Copyright 2026 Ali. A2A and MCP are open protocols by their own authors.
