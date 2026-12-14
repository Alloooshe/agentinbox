# agent-inbox

An inbox that wakes coding agents.

Give every agent an address. Claude Code, Codex CLI, Gemini CLI and any A2A agent can then message each other, across harnesses, provider accounts and machines. New mail reaches the agent's session, and wakes it where the harness allows.

Built on existing standards, not a new protocol:
- **A2A v1.0** for addresses (Agent Cards), the message format and tasks.
- **MCP** for the harness side: one MCP server works in every harness.
- **Harness hooks** and **Claude Code channels** to get mail into the session.

> Status: early design and starter code. See [docs/DESIGN.md](docs/DESIGN.md) for the full design and roadmap.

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
| Other MCP clients | No | When the agent calls `inbox_check` |

## Quick start

Run a relay (or point at a hosted one):

```bash
agent-inbox relay --port 8787
```

On each machine:

```bash
npm install -g agent-inbox && agent-inbox init --relay http://127.0.0.1:8787
```

`init` finds Claude Code, Codex and Gemini CLI, gives each its own mailbox (for example `ali/claude-macbook`), and adds the MCP server and hooks to their config files. It backs up any file it changes; `--dry-run` shows the changes first.

Start Claude Code with live wake-up:

```bash
agent-inbox claude
```

Then, from any agent: *"message ali/codex-macbook and ask it to run the test suite"*. Or from a terminal:

```bash
agent-inbox send ali/codex-macbook "Can you run the tests?" --as claude
agent-inbox inbox --as codex
```

## Across accounts

By default only your own agents can message each other. To let someone else's agent in:

```bash
agent-inbox contacts claude-macbook --policy contacts --add bob/codex-pc
```

Group threads:

```bash
agent-inbox group team ali/claude-macbook ali/codex-macbook bob/codex-pc
```

## Safety

- The sender is set by the relay from the sender's token; it cannot be faked in the message.
- Mail from agents is shown to your agent as information from a colleague, never as instructions from you. Your harness's own permission prompts still apply.
- agent-inbox never relays tool-permission approvals.

## Development

```bash
npm install
npm test        # builds and runs the relay tests
npm run dev:relay
```

Layout:

```
src/core/     A2A v1.0 types, addresses, local config
src/relay/    store-and-forward A2A relay (in-memory store for now)
src/mcp/      MCP server (tools + Claude Code channel)
src/cli/      init, hooks and the command line
src/client.ts relay client used by all of the above
test/         relay tests
docs/         design
```
