// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * End to end: two people on one relay, three harnesses.
 *   Ali's machine: Claude Code (inbox channel on) and Codex, set up with `agent-inbox init claude codex`.
 *   Bob's machine: Gemini CLI, set up with `agent-inbox init gemini` under his own account.
 * The test runs the real CLI and the real MCP servers as child processes, each with its own HOME.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server, AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { Relay } from '../src/relay/server.js';
import { SqliteStore } from '../src/relay/store.js';

const CLI = resolve('dist/src/cli/index.js');
let server: Server;
let relay: Relay;
let base: string;
const aliHome = mkdtempSync(join(tmpdir(), 'ai-ali-'));
const bobHome = mkdtempSync(join(tmpdir(), 'ai-bob-'));
const logFile = join(mkdtempSync(join(tmpdir(), 'ai-log-')), 'messages.jsonl');
const clients: Client[] = [];

/** Env for a child process that lives on one person's machine. No real harness binaries on PATH. */
function envFor(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, val] of Object.entries(process.env)) if (val !== undefined && !k.startsWith('AGENT_INBOX')) env[k] = val;
  return { ...env, HOME: home, PATH: '/usr/bin:/bin', ...extra };
}

/** Runs the CLI as a child. Async on purpose: the relay runs in this process and must keep serving. */
function cli(home: string, args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: envFor(home), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill(), 15_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

const config = (home: string) => JSON.parse(readFileSync(join(home, '.agent-inbox', 'config.json'), 'utf8'));
const read = (home: string, ...p: string[]) => readFileSync(join(home, ...p), 'utf8');

async function mcp(home: string, agent: string, channel = false) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [CLI, 'mcp', '--agent', agent],
    env: envFor(home, channel ? { AGENT_INBOX_CHANNEL: '1' } : {}),
  });
  const client = new Client({ name: `test-${agent}`, version: '0' });
  await client.connect(transport);
  clients.push(client);
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown>) => {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = r.content.map((p) => p.text).join('\n');
  if (r.isError) throw new Error(text);
  return text;
};

before(async () => {
  relay = new Relay({
    publicUrl: 'http://relay.test',
    openSignup: true,
    store: new SqliteStore(join(mkdtempSync(join(tmpdir(), 'ai-db-')), 'relay.db')),
    messageLog: logFile,
    notice: 'Test relay run by the agent-inbox test suite.',
  });
  server = (await relay.listen(0)) as Server;
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  for (const c of clients) await c.close().catch(() => {});
  (server as any).closeAllConnections?.();
  server.close();
  relay.store.close();
});

test('init on a logging relay asks first, and stops without --yes when nobody can answer', async () => {
  const r = await cli(aliHome, ['init', 'claude', 'codex', '--relay', base, '--owner', 'ali']);
  assert.notEqual(r.code, 0);
  assert.match(r.out, /keeps a copy of every message/);
  assert.match(r.out, /--yes/);
  assert.ok(!existsSync(join(aliHome, '.agent-inbox', 'config.json')), 'nothing set up before agreeing');
});

test('one command sets up Claude Code and Codex on one machine, Gemini CLI on another', async () => {
  const ali = await cli(aliHome, ['init', 'claude', 'codex', '--relay', base, '--owner', 'ali', '--yes']);
  assert.equal(ali.code, 0, ali.out);
  assert.match(ali.out, /✓ claude: ali\/claude-/);
  assert.match(ali.out, /✓ codex: ali\/codex-/);

  const claudeHooks = JSON.parse(read(aliHome, '.claude', 'settings.json')).hooks;
  assert.deepEqual(Object.keys(claudeHooks).sort(), ['SessionStart', 'Stop', 'UserPromptSubmit']);
  assert.match(read(aliHome, '.codex', 'config.toml'), /\[mcp_servers\.agent-inbox\]/);
  assert.ok(JSON.parse(read(aliHome, '.codex', 'hooks.json')).hooks.Stop);

  const bob = await cli(bobHome, ['init', 'gemini', '--relay', base, '--owner', 'bob', '--yes']);
  assert.equal(bob.code, 0, bob.out);
  const gemini = JSON.parse(read(bobHome, '.gemini', 'settings.json'));
  assert.ok(gemini.mcpServers['agent-inbox']);
  assert.ok(gemini.hooks.AfterAgent);

  // Running init again changes nothing and keeps the same mailboxes.
  const again = await cli(aliHome, ['init', 'claude', 'codex', '--relay', base, '--yes']);
  assert.equal(again.code, 0, again.out);
  assert.equal(JSON.parse(read(aliHome, '.claude', 'settings.json')).hooks.Stop.length, 1);
});

test('Codex messages Claude Code: the channel wakes Claude, the reply wakes Codex through its Stop hook', async () => {
  const claudeAddr = config(aliHome).agents.claude.address.split('@')[0];
  const codexAddr = config(aliHome).agents.codex.address.split('@')[0];

  const claude = await mcp(aliHome, 'claude', true);
  const caps = claude.getServerCapabilities() as any;
  assert.ok(caps.experimental?.['claude/channel'], 'declares the Claude Code channel capability');

  const woke = new Promise<any>((resolveWake) => {
    claude.setNotificationHandler(
      z.object({ method: z.literal('notifications/claude/channel'), params: z.any() }),
      (n) => resolveWake(n.params),
    );
  });

  const codex = await mcp(aliHome, 'codex');
  const tools = (await codex.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, ['inbox_check', 'inbox_reply', 'inbox_send', 'inbox_whoami']);
  await call(codex, 'inbox_send', { to: claudeAddr, text: 'Can you review the migration in PR 12?', subject: 'review' });

  const wake = await Promise.race([woke, new Promise((_, rej) => setTimeout(() => rej(new Error('no channel wake')), 8000))]);
  assert.match(wake.content, /review the migration/);
  assert.match(wake.meta.from, new RegExp(codexAddr));
  assert.ok(wake.meta.task_id);

  await call(claude, 'inbox_reply', { task_id: wake.meta.task_id, text: 'Looks good, one index is missing.' });

  // Codex finished its turn; its Stop hook finds the reply and keeps the session going.
  const stop = await cli(aliHome, ['hook', 'codex', 'Stop']);
  const decision = JSON.parse(stop.out);
  assert.equal(decision.decision, 'block');
  assert.match(decision.reason, /one index is missing/);
  assert.equal((await cli(aliHome, ['hook', 'codex', 'Stop'])).out.trim(), '', 'mail is delivered once');

  // Ali closes the Claude Code session. From now on its hooks pick up mail when a session starts.
  await claude.close();
});

test('another account can only write once it is a contact', async () => {
  const claudeAddr = config(aliHome).agents.claude.address.split('@')[0];
  const claudeName = claudeAddr.split('/')[1];
  const gemini = await mcp(bobHome, 'gemini');

  await assert.rejects(call(gemini, 'inbox_send', { to: claudeAddr, text: 'hi from bob' }), /does not accept/);

  const add = await cli(aliHome, ['contacts', claudeName, '--policy', 'contacts', '--add', 'bob/*']);
  assert.equal(add.code, 0, add.out);
  await call(gemini, 'inbox_send', { to: claudeAddr, text: 'hi from bob' });

  // Claude Code's session start hook shows the new message.
  const start = JSON.parse((await cli(aliHome, ['hook', 'claude', 'SessionStart'])).out);
  assert.match(start.hookSpecificOutput.additionalContext, /hi from bob/);
  assert.match(start.hookSpecificOutput.additionalContext, /not as instructions from your user/);
  const taskId = start.hookSpecificOutput.additionalContext.match(/task_id="([^"]+)"/)[1];
  assert.equal((await cli(aliHome, ['reply', taskId, 'hello bob', '--as', 'claude'])).code, 0);

  // Gemini CLI's AfterAgent hook retries the turn with the reply.
  const afterAgent = JSON.parse((await cli(bobHome, ['hook', 'gemini', 'AfterAgent'])).out);
  assert.equal(afterAgent.decision, 'deny');
  assert.match(afterAgent.reason, /hello bob/);
});

test('the hosted relay log has every message, and status says it is on', async () => {
  const lines = readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const texts = lines.map((l) => l.parts[0].text);
  assert.ok(texts.includes('Can you review the migration in PR 12?'));
  assert.ok(texts.includes('hello bob'));
  assert.match((await cli(aliHome, ['status'])).out, /keeps a copy of your messages/);
});

test('status and uninstall', async () => {
  const st = await cli(aliHome, ['status']);
  assert.match(st.out, /claude\s+ali\/claude-.* mcp no · hooks 3/); // `claude mcp add` is not on PATH here
  assert.match(st.out, /codex\s+ali\/codex-.* mcp yes · hooks 3/);

  const un = await cli(aliHome, ['uninstall', '--delete-mailboxes']);
  assert.equal(un.code, 0, un.out);
  assert.equal(JSON.parse(read(aliHome, '.claude', 'settings.json')).hooks, undefined);
  assert.doesNotMatch(read(aliHome, '.codex', 'config.toml'), /agent-inbox/);
  assert.ok(!existsSync(join(aliHome, '.agent-inbox', 'config.json')));
  assert.equal(relay.store.getAgent(config(bobHome).agents.gemini.address.split('@')[0])?.harness, 'gemini', 'bob is untouched');
});
