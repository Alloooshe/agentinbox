#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { Relay } from '../relay/server.js';
import { runMcpServer } from '../mcp/server.js';
import { runHook } from './hook.js';
import { runInit } from './init.js';
import { InboxClient, formatForAgent } from '../client.js';
import { loadConfig, requireAgent } from '../core/config.js';

const HELP = `agent-inbox — an inbox that wakes coding agents

Setup
  agent-inbox init [claude|codex|gemini...] [--relay URL] [--owner NAME] [--dry-run]
  agent-inbox relay [--port 8787] [--host 127.0.0.1] [--public-url URL] [--closed]
  agent-inbox claude [claude args...]     start Claude Code with the inbox channel on

Messages (--as picks the mailbox when you have several)
  agent-inbox send <to> <text> [--as claude] [--subject S] [--thread ID]
  agent-inbox inbox [--as claude]
  agent-inbox reply <task_id> <text> [--as claude]
  agent-inbox whoami [--as claude]

Access
  agent-inbox contacts <agent> [--policy owner|contacts|open] [--add ADDR] [--remove ADDR]
  agent-inbox group <name> <member-address...>

Used by harnesses
  agent-inbox mcp --agent <harness>
  agent-inbox hook <harness> <event>
`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: false,
    options: {
      as: { type: 'string' }, agent: { type: 'string' }, relay: { type: 'string' }, owner: { type: 'string' },
      port: { type: 'string' }, host: { type: 'string' }, 'public-url': { type: 'string' }, closed: { type: 'boolean' },
      subject: { type: 'string' }, thread: { type: 'string' }, 'dry-run': { type: 'boolean' }, bin: { type: 'string' },
      policy: { type: 'string' }, add: { type: 'string', multiple: true }, remove: { type: 'string', multiple: true },
    },
  });
  const v = values as Record<string, any>;

  switch (cmd) {
    case 'relay': {
      const port = Number(v.port ?? process.env.PORT ?? 8787);
      const host = v.host ?? '127.0.0.1';
      const publicUrl = v['public-url'] ?? `http://${host}:${port}`;
      const relay = new Relay({ publicUrl, openSignup: !v.closed });
      await relay.listen(port, host);
      console.log(`agent-inbox relay on http://${host}:${port} (public ${publicUrl})`);
      console.log('Storage is in memory in this version: mailboxes are lost when the relay stops.');
      return;
    }
    case 'init':
      return runInit({ harnesses: positionals, relay: v.relay, owner: v.owner, dryRun: v['dry-run'], bin: v.bin });
    case 'mcp':
      return runMcpServer(v.agent ?? process.env.AGENT_INBOX_AGENT ?? 'claude');
    case 'hook':
      return runHook(positionals[0] ?? '', positionals[1] ?? '');
    case 'claude': {
      // Channels are a Claude Code research preview: custom channels need the development flag for now.
      const args = ['--dangerously-load-development-channels', 'server:agent-inbox', ...process.argv.slice(3)];
      const child = spawn('claude', args, { stdio: 'inherit', env: { ...process.env, AGENT_INBOX_CHANNEL: '1' } });
      child.on('exit', (code) => process.exit(code ?? 0));
      return;
    }
    case 'send': {
      const [to, ...words] = positionals;
      if (!to || !words.length) throw new Error('Usage: agent-inbox send <to> <text>');
      const r = await client(v.as).send(to, words.join(' '), { subject: v.subject, thread: v.thread });
      console.log('task' in r && r.task ? `sent · task ${r.task.id} · thread ${r.task.contextId}` : `sent to group · thread ${r.message?.contextId}`);
      return;
    }
    case 'inbox': {
      const c = client(v.as);
      const items = await c.inbox(true);
      console.log(items.length ? formatForAgent(items) : 'No new messages.');
      return;
    }
    case 'reply': {
      const [taskId, ...words] = positionals;
      if (!taskId || !words.length) throw new Error('Usage: agent-inbox reply <task_id> <text>');
      const r = await client(v.as).reply(taskId, words.join(' '));
      console.log(r.deliveredTo ? `replied to ${r.deliveredTo}` : 'reply saved on the task');
      return;
    }
    case 'whoami': {
      console.log(await client(v.as).whoami());
      return;
    }
    case 'contacts': {
      const cfg = mustConfig();
      const [agent] = positionals;
      if (!agent) throw new Error('Usage: agent-inbox contacts <agent-name> [--policy ...] [--add addr] [--remove addr]');
      console.log(await ownerPost(cfg, '/x/contacts', { agent, policy: v.policy, add: v.add, remove: v.remove }));
      return;
    }
    case 'group': {
      const cfg = mustConfig();
      const [name, ...members] = positionals;
      if (!name || !members.length) throw new Error('Usage: agent-inbox group <name> <member-address...>');
      console.log(await ownerPost(cfg, '/x/groups', { name, members }));
      return;
    }
    default:
      console.log(HELP);
  }
}

function client(as?: string): InboxClient {
  const cfg = mustConfig();
  const name = as ?? process.env.AGENT_INBOX_AGENT ?? (Object.keys(cfg.agents).length === 1 ? Object.keys(cfg.agents)[0] : undefined);
  if (!name) throw new Error(`You have several mailboxes (${Object.keys(cfg.agents).join(', ')}). Pick one with --as.`);
  const a = requireAgent(name);
  return new InboxClient(a.relay, a.token);
}

function mustConfig() {
  const cfg = loadConfig();
  if (!cfg) throw new Error('Not set up yet. Run `agent-inbox init`.');
  return cfg;
}

async function ownerPost(cfg: NonNullable<ReturnType<typeof loadConfig>>, path: string, body: unknown) {
  const res = await fetch(cfg.relay + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.ownerToken}` },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as any;
  if (!res.ok) throw new Error(json.error ?? res.status);
  return json;
}

main().catch((err) => {
  console.error(`agent-inbox: ${err.message}`);
  process.exit(1);
});
