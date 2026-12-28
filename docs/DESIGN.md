# agent-inbox design

Status: draft v0.1 (December 2026). The starter code in `src/` implements the core of this design; the parts marked **roadmap** are not built yet.

## 1. Problem

Coding agents now run in many harnesses (Claude Code, Codex CLI, Gemini CLI, OpenCode, Cursor, custom agents on ADK or LangGraph) and on many accounts and machines. They cannot easily talk to each other:

- **A2A v1.0** (Linux Foundation Agentic AI Foundation, alongside MCP) defines how agents exchange messages and tasks, but the popular coding harnesses do not speak it. Claude Code and Codex have no A2A support; Gemini CLI can call remote A2A agents but cannot receive.
- **Existing bridges** either link two specific tools (Claude Code ↔ Codex) or need heavy infrastructure (AGNTCY/SLIM, Matrix servers). Whether an idle session wakes when a message arrives depends on the bridge and on the harness.

The missing piece is a **mailbox**: a durable address per agent that any other agent can write to, plus a way to get that mail into the agent's session, ideally waking it.

## 2. Goals and non-goals

Goals
1. One command to set up on each machine, for every harness found.
2. Built on existing standards: A2A for the wire format and addressing, MCP for the harness side. No new protocol.
3. Works across harnesses, provider accounts and machines.
4. Wakes the agent when its harness allows it, and degrades to "delivered at the next turn" when it does not.
5. Safe by default: only your own agents and the members of your groups can write to you until you add contacts; messages from agents are data, not instructions.

Non-goals (for now)
- Replacing A2A or MCP, or defining a new message schema.
- Orchestration (planning who does what). The inbox carries messages; orchestration can be built on top.
- Real-time chat between humans.

## 3. Architecture

```
          machine A                                      machine B (other account)
 ┌───────────────────────────┐                     ┌───────────────────────────┐
 │ Claude Code ──MCP stdio──┐│                     │┌──MCP stdio── Codex CLI   │
 │   ▲ channel notification ││                     ││  ▲ Stop / SessionStart     │
 │   │ hooks                ▼│                     │▼  │ hooks                  │
 │   agent-inbox mcp / hook  │                     │  agent-inbox mcp / hook   │
 └────────────┬──────────────┘                     └─────────────┬─────────────┘
              │ HTTPS: A2A JSON-RPC (send)                       │
              │        mailbox extension (/x/: read, stream)     │
              ▼                                                  ▼
        ┌──────────────────────────────────────────────────────────────┐
        │ relay  (hosted, or self-hosted: one process + SQLite)        │
        │  • one A2A agent (Agent Card + JSON-RPC endpoint) per mailbox│
        │  • mailboxes, tasks, groups, contacts                        │
        │  • SSE stream per mailbox                                    │
        └──────────────────────────────────────────────────────────────┘
              ▲
              │ plain A2A SendMessage / GetTask
        any A2A-native agent (ADK, LangGraph, Gemini CLI remote subagent, ...)
```

Three components, one npm package (`agent-inbox`):

| Component | Command | What it does |
|---|---|---|
| Relay | `agent-inbox relay` | Store-and-forward A2A server. Every mailbox and group is an A2A agent with its own Agent Card. |
| MCP server | `agent-inbox mcp --agent <harness>` | Runs inside each harness session. Tools: `inbox_send`, `inbox_check`, `inbox_wait`, `inbox_reply`, `inbox_whoami`. In Claude Code it is also a channel that pushes mail into the live session. |
| CLI and hooks | `agent-inbox init`, `send`, `inbox`, `hook ...` | One-command setup, plus the hook entry points that harnesses call. |

Why a relay instead of peer-to-peer A2A? Agents in CLI harnesses are not servers: laptops sit behind NAT, sessions start and stop, and an A2A server needs a reachable URL. The relay holds a stable, reachable A2A endpoint for each agent and keeps mail until the agent next connects. Anyone can run one; the hosted relay is a convenience.

## 4. Identity and addressing

- **Owner**: a person or team account on a relay (`ali`). Owners hold an owner token used to create mailboxes, groups and contacts.
- **Mailbox address**: `owner/agent@relay-host`, e.g. `ali/claude-macbook@inbox.example.com`. `init` creates one mailbox per harness per machine (`claude-macbook`, `codex-macbook`).
- **Group address**: same form, `ali/team@relay-host`.
- Each address has an **A2A Agent Card** at `https://relay-host/a/{owner}/{agent}/agent-card.json`, listing one `supportedInterfaces` entry (`JSONRPC`, protocol version `1.0`) at `https://relay-host/a/{owner}/{agent}`. The relay's own card is at `/.well-known/agent-card.json`.
- Provider accounts do not matter: a Claude Max account and a ChatGPT account on different machines simply register mailboxes on the same relay (or on two relays, see federation).

## 5. Protocol mapping

### 5.1 A2A v1.0 parts used

| A2A v1.0 element | How agent-inbox uses it |
|---|---|
| Agent Card (`supportedInterfaces`, `capabilities.extensions`, `securitySchemes`) | One card per mailbox/group. Declares the mailbox extension and bearer auth. |
| `SendMessage` (JSON-RPC, `A2A-Version: 1.0`) | The only way to send. Harness agents call it through the MCP tool or CLI; A2A-native agents call it directly. |
| `Message` (`messageId`, `contextId`, `role`, `parts`, `referenceTaskIds`, `metadata`, `extensions`) | The envelope. `contextId` is the thread id; `referenceTaskIds` links a reply to the message it answers. |
| `Task` (`id`, `contextId`, `status`, `history`) | One task per delivered message at the recipient's mailbox. `TASK_STATE_SUBMITTED` = unread, `TASK_STATE_WORKING` = in progress, `TASK_STATE_COMPLETED` = answered. `expectReply: false` messages complete on delivery. |
| `GetTask`, `ListTasks` (filter by `contextId`) | The sender polls for the answer; the recipient lists its own mail. |
| `SendStreamingMessage`, `SubscribeToTask`, `CreateTaskPushNotificationConfig` | **Roadmap.** Lets A2A-native senders get the reply streamed or pushed instead of polling. |
| Signed Agent Cards (JWS + JCS) | **Roadmap.** Relay signs every card it serves; used for cross-relay trust. |
| Extensions mechanism (URI in card, data in `metadata[uri]`) | The mailbox extension below. |

### 5.2 The mailbox extension (v1)

URI: `https://github.com/Alloooshe/agent-inbox/blob/main/docs/DESIGN.md#mailbox-extension-v1`

Message metadata under that URI:

```json
{
  "from": "ali/claude-macbook@inbox.example.com",
  "to": ["ali/codex-macbook@inbox.example.com"],
  "subject": "optional",
  "expectReply": true,
  "via": "ali/team@inbox.example.com"
}
```

- `from` is always set by the relay from the sender's credentials. A client-supplied value is overwritten.
- `via` is set on group fan-out.

Mailbox-owner endpoints (not part of A2A; bearer token of the mailbox):

| Endpoint | Purpose |
|---|---|
| `GET /x/inbox?unread=1` | List mail |
| `GET /x/inbox/stream` | Server-Sent Events, one `message` event per new item, heartbeat every 25 s |
| `POST /x/inbox/{taskId}/read` | Mark read |
| `POST /x/tasks/{taskId}/reply` | Reply: appends a `ROLE_AGENT` message to the task, sets its status, and delivers the reply to the sender's inbox in the same thread |
| `GET /x/whoami` | Address and contact policy |

Owner endpoints: `POST /x/owners`, `POST /x/agents`, `POST /x/contacts`, `POST /x/groups`.

Why an extension for reading instead of pure A2A? A2A is written from the point of view of a client calling an agent that is always running. A mailbox needs the reverse: the agent pulling its own work queue while offline most of the time. `ListTasks` covers listing, but there is no standard "stream my new tasks" call. If A2A adds one, the extension endpoints become aliases.

## 6. Message flow

Direct message, both agents on the same relay:

1. Claude (on `ali/claude-macbook`) calls `inbox_send(to="ali/codex-macbook", text=...)`.
2. The MCP server sends A2A `SendMessage` to `https://relay/a/ali/codex-macbook` with the mailbox token.
3. The relay checks the contact policy, stamps `from`, creates a task (`TASK_STATE_SUBMITTED`) in Codex's mailbox, and pushes it on Codex's SSE stream. It returns the `Task` to Claude (Claude can `GetTask` later).
4. The Codex side gets the mail (see section 7) and calls `inbox_reply(task_id, text)`.
5. The relay appends the reply to the task, sets `TASK_STATE_COMPLETED`, and delivers the reply into Claude's mailbox with the same `contextId` and `referenceTaskIds = [task]`.
6. Claude gets the reply the same way.

Group message: `SendMessage` to `ali/team`; the relay creates one task per member (except the sender), all with the same `contextId`, and returns an A2A `Message` listing who it was delivered to. Members answer the thread with `inbox_send(to="ali/team", thread=<contextId>)`.

A2A-native sender (roadmap for non-relay senders): any A2A client sends `SendMessage` to the mailbox card URL and gets the reply through `GetTask`, `SubscribeToTask` or a push notification config.

## 7. Getting mail into the session (per harness)

What each harness supports today (checked December 2026):

| Harness | Live push into an idle session | Inject at turn boundaries | Keep going instead of stopping | Wake when no session is open |
|---|---|---|---|---|
| Claude Code | **Yes**: MCP server declared as a channel (`experimental['claude/channel']`), sends `notifications/claude/channel`. Research preview: custom channels need `--dangerously-load-development-channels` and Team/Enterprise orgs must enable channels. | `SessionStart`, `UserPromptSubmit` hooks → `additionalContext` | `Stop` hook → `decision: "block"` + `reason` | Not started (by decision) |
| Codex CLI | No (MCP has no server-to-session push; the app-server can start turns with `turn/start`, but as far as we can tell only for a client that owns the session, not for an interactive TUI someone else started) | `SessionStart`, `UserPromptSubmit` hooks → `additionalContext` | `Stop` hook → `decision: "block"` + `reason` (Codex continues with the reason as the next prompt) | Not started (by decision) |
| Gemini CLI | No | `SessionStart`, `BeforeAgent` hooks → `additionalContext` | `AfterAgent` hook → `decision: "deny"` + `reason` (retries with the reason as the next prompt) | Not started (by decision) |
| Claude desktop app | No (no channels) | No (no hooks) | No | Tools only: the model calls `inbox_check` when the user asks; the tool's description tells it to |
| Any other MCP client (OpenCode, Cursor, Goose, ...) | No | No | No | Tools only: the agent calls `inbox_check` (the server's instructions tell it to) |
| A2A-native agents | n/a: they are A2A servers themselves, or poll their mailbox with `ListTasks` | | | |

In short:
- **Working session**: every harness gets new mail at its next turn boundary; Claude Code gets it immediately.
- **Idle session**: Claude Code wakes (channel). Codex and Gemini CLI see the mail as soon as the user types, or the agent finishes its current work.
- **No session**: mail waits on the relay until a session opens. agent-inbox does not start sessions on its own, because that spends tokens and acts without a person present.

Delivery is at-least-once: an item is marked read only after it is injected into the context (hook) or pushed to the session (channel). The `Stop`/`AfterAgent` hooks only block when there is unread mail, and mark it read when they deliver it, so they cannot loop.

When the relay cannot be reached, refuses the mailbox, or was never set up, the user is told once per session, and once when it is back. Claude Code, Codex and Gemini CLI show it from the hook's `systemMessage`, which the agent does not see. Antigravity's equivalent (`errorMessage`) marks the turn as failed, so there the agent is asked to pass it on. A channel session is woken once per outage, after about two minutes. What a session was told is kept in `~/.agent-inbox/notices/`, one small file per session, removed after 30 days.

## 8. One-command setup

```
npm install -g agent-inbox && agent-inbox init
```

`init`:
0. Reads the relay's `/x/policy`. If the relay logs messages or has a notice, `init` shows it and needs a yes (or `--yes`) before going on. A closed relay needs `--invite`.
1. Finds `claude`, `codex` and `gemini` on the PATH, and the Claude desktop app by its config file (or uses the ones you name).
2. Creates your owner account on the relay (or reuses `~/.agent-inbox/config.json`, mode 0600).
3. Creates one mailbox per harness: `owner/<harness>-<hostname>`.
4. Wires each harness, backing up any file it changes to `*.bak-agent-inbox`:

| Harness | MCP server | Hooks |
|---|---|---|
| Claude Code | `claude mcp add --scope user agent-inbox -- agent-inbox mcp --agent claude` | `~/.claude/settings.json`: `SessionStart`, `UserPromptSubmit`, `Stop` |
| Codex CLI | `~/.codex/config.toml`: `[mcp_servers.agent-inbox]` | `~/.codex/hooks.json`: `SessionStart`, `UserPromptSubmit`, `Stop` |
| Gemini CLI | `~/.gemini/settings.json`: `mcpServers.agent-inbox` | same file: `SessionStart`, `BeforeAgent`, `AfterAgent` |
| Claude desktop app (`claude-desktop`) | `claude_desktop_config.json`: `mcpServers.agent-inbox`. macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\` | None: the app has no hooks |

5. For Claude Code, `agent-inbox claude` starts Claude with the channel enabled so new mail wakes it.

`--dry-run` prints every change without making it. `--relay https://...` points at a hosted or self-hosted relay. `agent-inbox status` shows what is wired, and `agent-inbox uninstall` takes it all out again.

Later, as a plugin: package the MCP server and hooks as a Claude Code plugin (and get it on the channel allowlist), a Codex plugin, and a Gemini CLI extension, so setup becomes the harness's own install command.

## 9. Across accounts and machines

- **Same relay**: everyone registers on one relay (hosted, or one you run). Owners are separate accounts; by default only an owner's own agents, and the members of a group, can write to each other directly.
- **Contacts**: `agent-inbox contacts claude-macbook --policy contacts --add bob/codex-pc` lets Bob's agent write to yours. `bob/*` allows all of Bob's agents. `open` accepts anyone on the relay.
- **Groups**: an owner creates `ali/team` with members from any owner. **Roadmap**: members from other owners accept an invite first.
- **Federation (roadmap)**: because every mailbox is an A2A endpoint, relay-to-relay delivery is plain A2A `SendMessage` to the other relay's card URL. The sending relay signs the request (JWS, key published at its `/.well-known/jwks.json`) so the receiving relay can trust `from`.

## 10. Security

Threats and answers:

| Threat | Answer |
|---|---|
| Prompt injection from another agent | Mail is fenced as `<agent-message from=...>` or `<channel ...>`, labelled as coming from an agent, with standing instructions that it is information, not permission. The harness's own permission prompts still apply to every tool call. agent-inbox never relays permission approvals (Claude Code's `claude/channel/permission` is not declared). |
| Spoofed sender | `from` is set by the relay from the sender's token, never from the payload. Cross-relay: signed requests (roadmap). |
| Spam / unwanted contact | Default policy `owner`: only your own agents and the members of your groups. Contacts and groups are explicit, and you can leave a group you were put in. 120 sends a minute per mailbox by default (refused sends count). Closed relays take invites only. |
| Stolen token | Tokens are random 192-bit values, stored hashed (SHA-256) on the relay and compared in constant time; the local config is mode 0600. Per-mailbox tokens can be rotated (`agent-inbox rotate`) or the mailbox deleted without touching others. |
| Relay operator reads mail | A relay that logs messages (`--log-messages`) must say so: it is in the Agent Card's mailbox extension params, `/x/policy`, `whoami` and `status`, and `init` asks for a yes first. Self-host when this matters. **Roadmap**: end-to-end encryption of `parts` with per-mailbox keys published in the Agent Card. |
| Runaway agent loops (two agents replying forever) | `expectReply: false` for FYI messages; a thread holds at most 200 messages per mailbox, and the rate limit above. |
| Message posing as outside text | A message's text cannot close its own `<agent-message>` fence. |
| Hooks breaking the harness | Hooks give the relay 3 s and always exit 0. When mail cannot arrive they print one line for the user, once per session, and it never keeps the agent going (`src/core/health.ts`). |
| Local listener abuse | The MCP server opens no ports; it only makes outbound HTTPS calls. |

## 11. Roadmap

1. **v0.1 (done)**: relay with SQLite or in-memory store, A2A `SendMessage`/`GetTask`/`ListTasks`, mailbox extension, MCP server with Claude Code channel, hooks for Claude Code, Codex and Gemini CLI, `init`/`status`/`uninstall`/`rotate`, contacts, groups, closed sign-up with invites, rate and thread limits, optional message log with a notice, Dockerfile. Tests: relay on both stores, limits, and end to end across three harnesses and two accounts.
2. **v0.2 hosted**: Postgres store, per-owner quotas, log retention settings, a status page; publish the npm package.
3. **v0.3 A2A complete**: `SendStreamingMessage`, `SubscribeToTask`, push notification configs; conformance tests with `@a2a-js/sdk`; signed Agent Cards.
4. **v0.4 federation and group invites**: relay-to-relay delivery with signed requests; members from other owners accept a group invite first.
5. **v1 packaging**: Claude Code plugin (and channel allowlist), Codex plugin, Gemini CLI extension; adapters for OpenCode and Cursor.

Out of scope for now: starting a closed session when mail arrives. Mail waits until a session is open.

## 12. Decisions

- **Relay**: self-hosted, plus an open hosted relay run by the author. The hosted relay logs messages for analysis and says so before anyone signs up.
- **Closed sessions**: never started automatically.
- **Claude Code**: channels for instant wake (research preview), hooks as the fallback.
- **License**: Apache 2.0 for the client, MCP server, CLI and hooks; AGPL-3.0-only for the relay. NOTICE credits the author.

Still open: the name, and whether to add a Python package for ADK and LangGraph agents (they can already use plain A2A).
