// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Relay } from '../src/relay/server.js';
import { MemoryStore, SqliteStore, type Store } from '../src/relay/store.js';
import { InboxClient } from '../src/client.js';

for (const [label, makeStore] of [
  ['memory store', () => new MemoryStore()],
  ['sqlite store', () => new SqliteStore(':memory:')],
] as [string, () => Store][]) {
describe(label, () => {
  let server: Server;
  let base: string;

  async function post(path: string, body: unknown, token?: string) {
    const res = await fetch(base + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  }

  async function mailbox(ownerToken: string, name: string, harness: string) {
    const r = await post('/x/agents', { name, harness }, ownerToken);
    assert.equal(r.status, 201);
    return { address: r.body.address as string, client: new InboxClient(base, r.body.token) };
  }

  let ali: string, bob: string;
  let claude: Awaited<ReturnType<typeof mailbox>>;
  let codex: Awaited<ReturnType<typeof mailbox>>;
  let gemini: Awaited<ReturnType<typeof mailbox>>;
  let bobAgent: Awaited<ReturnType<typeof mailbox>>;

  before(async () => {
    const relay = new Relay({ publicUrl: 'http://relay.test', openSignup: true, store: makeStore() });
    server = await relay.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    ali = (await post('/x/owners', { name: 'ali' })).body.token;
    bob = (await post('/x/owners', { name: 'bob' })).body.token;
    claude = await mailbox(ali, 'claude-mac', 'claude');
    codex = await mailbox(ali, 'codex-mac', 'codex');
    gemini = await mailbox(ali, 'gemini-mac', 'gemini');
    bobAgent = await mailbox(bob, 'claude-pc', 'claude');
  });

  after(() => {
    server.closeAllConnections();
    server.close();
  });

  test('serves an A2A Agent Card per mailbox', async () => {
    const card = (await (await fetch(`${base}/a/ali/codex-mac/agent-card.json`)).json()) as any;
    assert.equal(card.name, 'ali/codex-mac@relay.test');
    assert.equal(card.supportedInterfaces[0].protocolBinding, 'JSONRPC');
    assert.equal(card.supportedInterfaces[0].protocolVersion, '1.0');
  });

  test('send, read, reply: the reply lands in the sender inbox in the same thread', async () => {
    const sent = await claude.client.send('ali/codex-mac', 'Can you run the test suite?');
    assert.ok('task' in sent && sent.task);
    const task = sent.task!;
    assert.equal(task.status.state, 'TASK_STATE_SUBMITTED');

    const inbox = await codex.client.inbox();
    assert.equal(inbox.length, 1);
    const meta = inbox[0]!.message.metadata!;
    const env = Object.values(meta)[0] as any;
    assert.equal(env.from, 'ali/claude-mac@relay.test', 'sender comes from the token, not the client');

    const r = await codex.client.reply(inbox[0]!.taskId, 'All 42 tests pass.');
    assert.equal(r.task.status.state, 'TASK_STATE_COMPLETED');
    assert.equal(r.deliveredTo, 'ali/claude-mac@relay.test');
    assert.equal((await codex.client.inbox()).length, 0, 'replying marks the message read');

    const back = await claude.client.inbox();
    assert.equal(back.length, 1);
    assert.equal(back[0]!.contextId, task.contextId);
    assert.deepEqual(back[0]!.message.referenceTaskIds, [inbox[0]!.taskId]);
  });

  test('another owner cannot message you until you add them as a contact', async () => {
    await assert.rejects(bobAgent.client.send('ali/claude-mac', 'hi'), /does not accept/);
    const c = await post('/x/contacts', { agent: 'claude-mac', policy: 'contacts', add: ['bob/claude-pc'] }, ali);
    assert.equal(c.status, 200);
    await bobAgent.client.send('ali/claude-mac', 'hi from another account');
    const items = await claude.client.inbox();
    assert.ok(items.some((i) => i.message.parts[0]!.text === 'hi from another account'));
    for (const i of items) await claude.client.markRead(i.taskId);
  });

  test('group messages fan out to every other member in one thread', async () => {
    const g = await post('/x/groups', { name: 'team', members: ['ali/claude-mac', 'ali/codex-mac', 'ali/gemini-mac'] }, ali);
    assert.equal(g.status, 201);
    const r = await gemini.client.send('ali/team', 'Standup: what is everyone working on?');
    assert.ok('message' in r);
    const a = await claude.client.inbox();
    const b = await codex.client.inbox();
    assert.equal(a.length, 1);
    assert.equal(b.length, 1);
    assert.equal(a[0]!.contextId, b[0]!.contextId);
    assert.equal((await gemini.client.inbox()).length, 0, 'the sender does not get its own message');
  });

  test('live stream delivers new mail', async () => {
    const ac = new AbortController();
    const got = new Promise<string>((resolve) => {
      void codex.client.follow((item) => resolve(item.message.parts[0]!.text!), ac.signal);
    });
    await new Promise((r) => setTimeout(r, 100));
    await claude.client.send('ali/codex-mac', 'ping');
    const text = await got;
    ac.abort();
    assert.ok(['ping', 'Standup: what is everyone working on?'].includes(text));
  });

  test('unauthenticated A2A calls are refused', async () => {
    const res = await fetch(`${base}/a/ali/claude-mac`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { role: 'ROLE_USER', parts: [{ text: 'x' }] } } }),
    });
    const body = (await res.json()) as any;
    assert.equal(body.error.code, -32010);
  });
});
}
