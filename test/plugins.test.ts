// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { resolvePlugins, type Delivery, type RelayApi, type RelayPlugin } from '../src/relay/plugins.js';
import { InboxClient } from '../src/client.js';

/** A plugin that records what the relay tells it and does whatever the message text asks for. */
function recorder() {
  const seen = {
    after: [] as { to: string; live: boolean; held?: string }[],
    reads: [] as string[],
    held: [] as Delivery[],
    api: undefined as RelayApi | undefined,
    closed: false,
  };
  const plugin: RelayPlugin = {
    name: 'test-guard',
    setup(api) {
      seen.api = api;
    },
    beforeDeliver(d) {
      const text = d.message.parts.map((p) => p.text ?? '').join(' ');
      if (text.includes('REJECT')) return { reject: 'refused by test-guard', status: 422 };
      if (text.includes('HOLD')) {
        seen.held.push(d);
        return { hold: 'waiting for a person' };
      }
      if (text.includes('SECRET')) return { parts: [{ text: text.replace('SECRET', '[redacted]') }], metadata: { 'x-test': { redacted: 1 } } };
    },
    afterDeliver(d, outcome) {
      seen.after.push({ to: d.recipient, ...outcome });
    },
    afterRead(e) {
      seen.reads.push(e.taskId);
    },
    sendsPerMinute(sender) {
      return sender.owner === 'slow' ? 1 : undefined;
    },
    beforeCreateAgent(owner) {
      if (owner.name === 'full') return 'Your plan allows no more mailboxes.';
    },
    handle(req, res, url, api) {
      if (url.pathname !== '/x/test-guard/held') return false;
      const owner = api.ownerFromRequest(req);
      if (!owner) {
        api.json(res, 401, { error: 'owner token needed' });
        return true;
      }
      api.json(res, 200, { held: seen.held.length });
      return true;
    },
    policy() {
      return { testGuard: { version: 1 } };
    },
    close() {
      seen.closed = true;
    },
  };
  return { plugin, seen };
}

describe('relay plugins', () => {
  let server: Server;
  let base: string;
  const { plugin, seen } = recorder();

  async function call(method: string, path: string, body?: unknown, token?: string) {
    const res = await fetch(base + path, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  }
  async function owner(name: string) {
    const r = await call('POST', '/x/owners', { name });
    assert.equal(r.status, 201);
    return r.body.token as string;
  }
  async function mailbox(ownerToken: string, name: string) {
    const r = await call('POST', '/x/agents', { name, harness: 'claude' }, ownerToken);
    assert.equal(r.status, 201, JSON.stringify(r.body));
    return r.body as { address: string; token: string };
  }
  async function send(fromToken: string, to: string, text: string) {
    const key = to.split('@')[0]!;
    return call('POST', `/a/${key}`, {
      jsonrpc: '2.0', id: 1, method: 'SendMessage',
      params: { message: { messageId: crypto.randomUUID(), role: 'ROLE_USER', parts: [{ text }] } },
    }, fromToken);
  }

  let aliOwner: string;
  let a: { address: string; token: string };
  let b: { address: string; token: string };

  before(async () => {
    const relay = new Relay({ publicUrl: 'http://relay.test', store: new MemoryStore(), openSignup: true, plugins: [plugin] });
    server = await relay.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    aliOwner = await owner('ali');
    a = await mailbox(aliOwner, 'one');
    b = await mailbox(aliOwner, 'two');
  });
  after(() => server.close());

  test('setup runs before the relay listens, and the policy names the plugin', async () => {
    assert.ok(seen.api);
    const policy = (await call('GET', '/x/policy')).body;
    assert.deepEqual(policy.features, ['test-guard']);
    assert.deepEqual(policy.testGuard, { version: 1 });
  });

  test('a plain message is delivered and afterDeliver hears about it', async () => {
    const r = await send(a.token, b.address, 'hello');
    assert.ok(r.body.result.task);
    assert.deepEqual(seen.after.at(-1), { to: 'ali/two', live: false });
  });

  test('a rejection stops the send and nothing is stored', async () => {
    const before = (await new InboxClient(base, b.token).inbox(false)).length;
    const r = await send(a.token, b.address, 'please REJECT this');
    assert.equal(r.body.error.code, -32602);
    assert.equal(r.body.error.data, 'refused by test-guard');
    assert.equal((await new InboxClient(base, b.token).inbox(false)).length, before);
  });

  test('a plugin can rewrite parts and add metadata', async () => {
    await send(a.token, b.address, 'my SECRET key');
    const items = await new InboxClient(base, b.token).inbox(true);
    const last = items.at(-1)!;
    assert.equal(last.message.parts[0]!.text, 'my [redacted] key');
    assert.deepEqual((last.message.metadata as any)['x-test'], { redacted: 1 });
  });

  test('a held message stays out of the inbox until the plugin delivers it', async () => {
    const r = await send(a.token, b.address, 'HOLD me');
    const task = r.body.result.task;
    assert.equal(Object.values(task.metadata ?? {}).some((m: any) => m?.held === 'waiting for a person'), true);
    assert.deepEqual(seen.after.at(-1), { to: 'ali/two', live: false, held: 'waiting for a person' });
    const inbox = new InboxClient(base, b.token);
    assert.equal((await inbox.inbox(true)).some((i) => i.taskId === task.id), false);

    seen.api!.deliver(seen.held.at(-1)!);
    assert.equal((await inbox.inbox(true)).some((i) => i.taskId === task.id), true);
    assert.deepEqual(seen.after.at(-1), { to: 'ali/two', live: false });
  });

  test('afterRead runs once per message, for a read and for a reply', async () => {
    const r1 = await send(a.token, b.address, 'read me');
    const r2 = await send(a.token, b.address, 'reply to me');
    const inbox = new InboxClient(base, b.token);
    await inbox.markRead(r1.body.result.task.id);
    await inbox.markRead(r1.body.result.task.id);
    await call('POST', `/x/tasks/${r2.body.result.task.id}/reply`, { text: 'done' }, b.token);
    assert.equal(seen.reads.filter((t) => t === r1.body.result.task.id).length, 1);
    assert.ok(seen.reads.includes(r2.body.result.task.id));
  });

  test('a plugin can set the rate limit per sender', async () => {
    const slow = await owner('slow');
    const s1 = await mailbox(slow, 'one');
    const s2 = await mailbox(slow, 'two');
    assert.ok((await send(s1.token, s2.address, 'first')).body.result);
    assert.equal((await send(s1.token, s2.address, 'second')).body.error.code, -32011);
  });

  test('a plugin can refuse a new mailbox', async () => {
    const full = await owner('full');
    const r = await call('POST', '/x/agents', { name: 'x', harness: 'codex' }, full);
    assert.equal(r.status, 403);
    assert.match(r.body.error, /no more mailboxes/);
  });

  test('a plugin can answer its own endpoints, and unknown paths still 404', async () => {
    assert.equal((await call('GET', '/x/test-guard/held')).status, 401);
    const r = await call('GET', '/x/test-guard/held', undefined, aliOwner);
    assert.equal(r.status, 200);
    assert.equal(r.body.held, 1);
    assert.equal((await call('GET', '/x/nothing-here')).status, 404);
  });

  test('live is true when the recipient has the stream open', async () => {
    const ctrl = new AbortController();
    const got: string[] = [];
    void new InboxClient(base, b.token).follow((i) => { got.push(i.taskId); }, ctrl.signal);
    await new Promise((r) => setTimeout(r, 200));
    await send(a.token, b.address, 'live one');
    assert.deepEqual(seen.after.at(-1), { to: 'ali/two', live: true });
    ctrl.abort();
  });
});

describe('client stream', () => {
  test('frames with another event name are not treated as mail', async () => {
    const extra: RelayPlugin = {
      name: 'extra-events',
      handle() {
        return false;
      },
    };
    // A relay whose stream also carries a non-mail event, as a plugin might send.
    const relay = new Relay({ publicUrl: 'http://relay.test', store: new MemoryStore(), openSignup: true, plugins: [extra] });
    const server = await relay.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = async (path: string, body: unknown, token?: string) =>
      (await (await fetch(base + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
      })).json()) as any;
    const own = (await post('/x/owners', { name: 'ali' })).token;
    const b = await post('/x/agents', { name: 'b', harness: 'claude' }, own);
    const got: unknown[] = [];
    const ctrl = new AbortController();
    void new InboxClient(base, b.token).follow((i) => { got.push(i); }, ctrl.signal);
    await new Promise((r) => setTimeout(r, 200));
    // Write a foreign event straight onto the open stream.
    const subs = (relay as unknown as { subscribers: Map<string, Set<ServerResponse>> }).subscribers.get('ali/b')!;
    for (const res of subs) res.write(`event: receipt\ndata: ${JSON.stringify({ taskId: 'x', status: 'read' })}\n\n`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(got.length, 0);
    ctrl.abort();
    server.close();
  });
});

describe('resolvePlugins', () => {
  test('takes an object, an array or a factory', async () => {
    assert.equal((await resolvePlugins({ name: 'a' })).length, 1);
    assert.equal((await resolvePlugins([{ name: 'a' }, { name: 'b' }])).length, 2);
    assert.equal((await resolvePlugins((env: NodeJS.ProcessEnv) => ({ name: env.X ?? 'c' }), { X: 'from-env' }))[0]!.name, 'from-env');
    await assert.rejects(resolvePlugins({}), /must export an object with a name/);
  });
});
