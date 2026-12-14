// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { Relay, type RelayOptions } from '../src/relay/server.js';
import { SqliteStore } from '../src/relay/store.js';
import { InboxClient } from '../src/client.js';

async function start(opts: Partial<RelayOptions> = {}) {
  const relay = new Relay({ publicUrl: 'http://relay.test', openSignup: true, ...opts });
  const server = await relay.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body: unknown, token?: string, method = 'POST') => {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: method === 'DELETE' ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    server.closeAllConnections();
    server.close();
    relay.store.close();
  };
  after(stop); // also runs when a test fails part way
  return { relay, base, post, stop };
}

test('mail survives a relay restart (SQLite)', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'agent-inbox-')), 'relay.db');
  const a = await start({ store: new SqliteStore(file) });
  const owner = (await a.post('/x/owners', { name: 'ali' })).body.token;
  const x = (await a.post('/x/agents', { name: 'x', harness: 'claude' }, owner)).body;
  const y = (await a.post('/x/agents', { name: 'y', harness: 'codex' }, owner)).body;
  await new InboxClient(a.base, x.token).send('ali/y', 'kept on disk');
  a.stop();

  const b = await start({ store: new SqliteStore(file) });
  const items = await new InboxClient(b.base, y.token).inbox();
  assert.equal(items.length, 1);
  assert.equal(items[0]!.message.parts[0]!.text, 'kept on disk');
  b.stop();
});

test('closed sign-up needs a one-time invite from the admin', async () => {
  const r = await start({ openSignup: false, adminToken: 'admin-secret' });
  assert.equal((await r.post('/x/owners', { name: 'bob' })).status, 403);
  assert.equal((await r.post('/x/invites', {}, 'wrong')).status, 401);
  const invite = (await r.post('/x/invites', {}, 'admin-secret')).body.invite;
  assert.equal((await r.post('/x/owners', { name: 'bob', invite })).status, 201);
  assert.equal((await r.post('/x/owners', { name: 'eve', invite })).status, 403, 'invites work once');
  r.stop();
});

test('rotating a token cuts off the old one', async () => {
  const r = await start();
  const owner = (await r.post('/x/owners', { name: 'ali' })).body.token;
  const old = (await r.post('/x/agents', { name: 'x', harness: 'claude' }, owner)).body.token;
  const fresh = (await r.post('/x/agents/x/rotate', {}, owner)).body.token;
  await assert.rejects(new InboxClient(r.base, old).inbox(), /token/);
  assert.deepEqual(await new InboxClient(r.base, fresh).inbox(), []);
  assert.equal((await r.post('/x/agents/x', {}, owner, 'DELETE')).status, 200);
  await assert.rejects(new InboxClient(r.base, fresh).inbox(), /token/);
  r.stop();
});

test('rate limit and thread limit stop runaway agents', async () => {
  const r = await start({ sendsPerMinute: 4, maxThreadLength: 2 });
  const owner = (await r.post('/x/owners', { name: 'ali' })).body.token;
  const x = new InboxClient(r.base, (await r.post('/x/agents', { name: 'x', harness: 'claude' }, owner)).body.token);
  await r.post('/x/agents', { name: 'y', harness: 'codex' }, owner);

  const first = await x.send('ali/y', 'one');
  const thread = 'task' in first ? first.task!.contextId : '';
  await x.send('ali/y', 'two', { thread });
  await assert.rejects(x.send('ali/y', 'three', { thread }), /reached 2 messages/);
  await x.send('ali/y', 'new thread');
  await assert.rejects(x.send('ali/y', 'too many'), /Rate limit/); // refused sends count too, so a looping agent stays capped
  r.stop();
});
