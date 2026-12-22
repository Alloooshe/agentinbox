// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * One mailbox open in several sessions at once, such as two Claude Code windows on one machine: each message
 * goes to exactly one of them. A session marks a message seen before it shows it, the relay lets only the first
 * mark count, and a session whose mark came second leaves the message out.
 *
 * Runs the real CLI and the real MCP server as child processes with their own HOME.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server, AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { Relay } from '../src/relay/server.js';
import { MemoryStore, SqliteStore, type Store } from '../src/relay/store.js';
import { InboxClient } from '../src/client.js';

const CLI = resolve('dist/src/cli/index.js');
const home = mkdtempSync(join(tmpdir(), 'ai-sessions-'));
let server: Server;
let base: string;
let claude: InboxClient, codex: InboxClient, claudeAddress: string;
const clients: Client[] = [];

function env(extra: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, val] of Object.entries(process.env)) if (val !== undefined && !k.startsWith('AGENT_INBOX')) out[k] = val;
  return { ...out, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), PATH: '/usr/bin:/bin', ...extra };
}

function cli(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: env(), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    const timer = setTimeout(() => child.kill(), 15_000);
    child.on('close', (code) => { clearTimeout(timer); done({ code, out }); });
  });
}

async function mcp(agent: string, channel = false) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: [CLI, 'mcp', '--agent', agent], env: env(channel ? { AGENT_INBOX_CHANNEL: '1' } : {}), stderr: 'ignore',
  });
  const client = new Client({ name: `test-${agent}`, version: '0' });
  const deliveries: string[] = [];
  client.setNotificationHandler(z.object({ method: z.literal('notifications/claude/channel'), params: z.any() }), (n) => { deliveries.push(n.params.content); });
  await client.connect(transport);
  clients.push(client);
  return { client, deliveries };
}

const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  const text = r.content.map((p) => p.text).join('\n');
  if (r.isError) throw new Error(text);
  return text;
};

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function until(what: string, look: () => boolean) {
  for (let i = 0; i < 200 && !look(); i++) await wait(40);
  if (!look()) throw new Error(`timed out waiting for ${what}`);
}

/** Open live streams of the mailbox the sessions share. */
const streams = () => ((relay as any).subscribers.get(claudeAddress.split('@')[0])?.size ?? 0) as number;

/** Waits until the relay shows the mailbox with at least `n` open streams. */
async function listening(n: number) {
  await until(`${n} sessions listening`, () => streams() >= n);
}

/** Ends these sessions and waits until the relay has let go of their streams, so they take no later test's mail. */
async function close(...sessions: { client: Client }[]) {
  for (const s of sessions) await s.client.close();
  await until('the sessions to go', () => streams() === 0);
}

let relay: Relay;

before(async () => {
  relay = new Relay({ publicUrl: 'http://relay.test', openSignup: true, store: new SqliteStore(':memory:') });
  server = (await relay.listen(0)) as Server;
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const init = await cli(['init', 'claude', 'codex', '--relay', base, '--owner', 'ali']);
  assert.equal(init.code, 0, init.out);
  const cfg = JSON.parse(readFileSync(join(home, '.agent-inbox', 'config.json'), 'utf8'));
  claude = new InboxClient(base, cfg.agents.claude.token);
  codex = new InboxClient(base, cfg.agents.codex.token);
  claudeAddress = cfg.agents.claude.address;
});

after(async () => {
  for (const c of clients) await c.close().catch(() => {});
  (server as any).closeAllConnections?.();
  server.close();
});

/** Leaves the mailbox with nothing unread, so one test's mail does not reach the next. */
async function drain() {
  // A test that failed did not close its sessions.
  for (const c of clients.splice(0)) await c.close().catch(() => {});
  await until('the sessions of an earlier test to go', () => streams() === 0);
  for (const item of await claude.inbox(true)) await claude.markRead(item.taskId);
}

for (const [label, makeStore] of [
  ['memory store', () => new MemoryStore()],
  ['sqlite store', () => new SqliteStore(':memory:')],
] as [string, () => Store][]) {
  test(`two sessions taking the same mail at once: each message goes to one of them, ${label}`, async () => {
    const r = new Relay({ publicUrl: 'http://relay.test', openSignup: true, store: makeStore() });
    const s = (await r.listen(0)) as Server;
    try {
      const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
      const owner = await (await fetch(`${url}/x/owners`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'ali' }) })).json() as any;
      const made = async (name: string) => (await (await fetch(`${url}/x/agents`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner.token}` }, body: JSON.stringify({ name, harness: 'claude' }),
      })).json()) as any;
      const mine = await made('claude-mac'), other = await made('codex-mac');
      const one = new InboxClient(url, mine.token), two = new InboxClient(url, mine.token);
      for (let i = 0; i < 5; i++) await new InboxClient(url, other.token).send(mine.address, `note ${i}`);

      const [a, b] = await Promise.all([one.take(), two.take()]);
      const texts = (items: typeof a) => items.map((i) => i.message.parts[0]!.text);
      assert.deepEqual([...texts(a), ...texts(b)].sort(), ['note 0', 'note 1', 'note 2', 'note 3', 'note 4']);
      assert.deepEqual(await one.take(), [], 'what was taken is seen: nobody takes it again');
      assert.deepEqual(await one.claim(a), [], 'claiming a message again does not win it again');
    } finally {
      (s as any).closeAllConnections?.();
      s.close();
    }
  });
}

test('two Claude Code sessions with the channel on: each message wakes one of them', async () => {
  const one = await mcp('claude', true), two = await mcp('claude', true);
  await listening(2);
  const sent = ['first', 'second', 'third', 'fourth'];
  for (const text of sent) await codex.send(claudeAddress, text);
  await until('every message delivered', () => one.deliveries.length + two.deliveries.length >= sent.length);
  await wait(300); // a second delivery of any of them would come in this time
  assert.deepEqual([...one.deliveries, ...two.deliveries].sort(), [...sent].sort());
  assert.deepEqual(await claude.inbox(true), [], 'what the channel delivered is seen');
  await close(one, two);
});

test('two sessions\' hooks run at once: only one of them shows the message', async () => {
  await drain();
  await codex.send(claudeAddress, 'for one hook only');
  const runs = await Promise.all([1, 2, 3].map(() => cli(['hook', 'claude', 'UserPromptSubmit'])));
  for (const run of runs) assert.equal(run.code, 0, run.out);
  const shown = runs.map((r) => r.out.trim()).filter(Boolean);
  assert.equal(shown.length, 1, `exactly one hook shows it: ${JSON.stringify(runs.map((r) => r.out))}`);
  assert.match(JSON.parse(shown[0]!).hookSpecificOutput.additionalContext, /for one hook only/);
});

test('two sessions call inbox_check at once: only one of them gets the message', async () => {
  await drain();
  const one = await mcp('claude'), two = await mcp('claude');
  await codex.send(claudeAddress, 'for one check only');
  const [a, b] = await Promise.all([call(one.client, 'inbox_check'), call(two.client, 'inbox_check')]);
  const got = [a, b].filter((t) => t.includes('for one check only'));
  assert.equal(got.length, 1, `exactly one check gets it: ${JSON.stringify([a, b])}`);
  assert.ok([a, b].includes('No new messages.'), 'the other one finds nothing new');
  await close(one, two);
});

test('inbox_wait keeps waiting when another session took the mail it woke for', async () => {
  await drain();
  const waiter = await mcp('claude'), channel = await mcp('claude', true);
  await listening(1);
  const waiting = call(waiter.client, 'inbox_wait', { seconds: 3 });
  await listening(2);
  await codex.send(claudeAddress, 'the channel takes this');
  await until('the channel delivery', () => channel.deliveries.length === 1);
  const said = await waiting;
  assert.doesNotMatch(said, /the channel takes this/);
  assert.doesNotMatch(said, /delivered to this session/, 'it was another session that got it');
  assert.match(said, /No new messages in 3 seconds/);
  await close(waiter, channel);
});

test('inbox_wait in a session whose own channel took the mail says so at once', async () => {
  await drain();
  const session = await mcp('claude', true);
  await listening(1);
  const began = Date.now();
  const waiting = call(session.client, 'inbox_wait', { seconds: 20 });
  await listening(2);
  await codex.send(claudeAddress, 'woke this session');
  const said = await waiting;
  await close(session);
  if (said.includes('woke this session')) return; // inbox_wait took it before the channel did: also one delivery
  assert.match(said, /delivered to this session already/);
  assert.deepEqual(session.deliveries, ['woke this session']);
  assert.ok(Date.now() - began < 10_000, 'it did not wait out the time');
});
