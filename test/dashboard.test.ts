// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Relay, dashboardState } from '../src/relay/server.js';
import { DASHBOARD_PAGE } from '../src/relay/dashboard.js';
import { MemoryStore, SqliteStore, type Store } from '../src/relay/store.js';
import { InboxClient } from '../src/client.js';

const ADMIN = 'an-admin-token-long-enough-to-open-the-dashboard';

async function start(options: { store?: Store; adminToken?: string; openSignup?: boolean }) {
  const relay = new Relay({ publicUrl: 'http://relay.test', openSignup: false, store: new MemoryStore(), ...options });
  const server = await relay.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, token?: string, body?: unknown) => {
    const res = await fetch(base + path, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, text, body: (text.startsWith('{') ? JSON.parse(text) : {}) as any };
  };
  return { server, base, call, stop: () => { server.closeAllConnections(); server.close(); } };
}

describe('the dashboard is off unless the admin token is long enough', () => {
  test('no admin token: the page and its API are not there', async () => {
    const r = await start({ openSignup: true });
    try {
      assert.equal(dashboardState(undefined), 'no-token');
      const page = await r.call('GET', '/admin');
      assert.equal(page.status, 404);
      assert.match(page.text, /--admin-token/);
      assert.equal((await r.call('GET', '/x/admin/overview')).status, 404);
    } finally { r.stop(); }
  });

  test('a short admin token still creates invites but opens nothing else', async () => {
    const r = await start({ adminToken: 'change-me' });
    try {
      assert.equal(dashboardState('change-me'), 'short-token');
      assert.equal((await r.call('GET', '/admin')).status, 404);
      assert.equal((await r.call('GET', '/x/admin/overview', 'change-me')).status, 404);
      assert.equal((await r.call('DELETE', '/x/admin/owners/ali', 'change-me')).status, 404);
      assert.equal((await r.call('POST', '/x/invites', 'change-me', {})).status, 201);
    } finally { r.stop(); }
  });
});

describe('the page', () => {
  test('carries no data and no secret, and the browser may run only its own style and script', async () => {
    const r = await start({ adminToken: ADMIN });
    try {
      const page = await r.call('GET', '/admin');
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type')!, /text\/html/);
      assert.equal(page.headers.get('cache-control'), 'no-store');
      assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(page.headers.get('x-frame-options'), 'DENY');
      assert.ok(!page.text.includes(ADMIN));

      const csp = page.headers.get('content-security-policy')!;
      const hash = (tag: string) => {
        const inner = page.text.slice(page.text.indexOf(`<${tag}>`) + tag.length + 2, page.text.indexOf(`</${tag}>`));
        return `'sha256-${createHash('sha256').update(inner).digest('base64')}'`;
      };
      assert.ok(csp.includes(`script-src ${hash('script')}`), 'the script the page carries is the one the policy allows');
      assert.ok(csp.includes(`style-src ${hash('style')}`), 'and so is the style');
      assert.match(csp, /default-src 'none'/);
      assert.match(csp, /connect-src 'self'/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.doesNotMatch(csp, /unsafe/);
    } finally { r.stop(); }
  });

  test('writes names as text and loads nothing from another site', () => {
    // Owner, mailbox and tool names come from the relay's users.
    assert.doesNotMatch(DASHBOARD_PAGE, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(/);
    const elsewhere = [...DASHBOARD_PAGE.matchAll(/(?:src|href)="(https?:)?\/\/[^"]*"/g)].map((m) => m[0]);
    assert.deepEqual(elsewhere, []);
    assert.doesNotMatch(DASHBOARD_PAGE, /@import|url\(/);
  });
});

for (const [label, makeStore] of [
  ['memory store', () => new MemoryStore()],
  ['sqlite store', () => new SqliteStore(':memory:')],
] as [string, () => Store][]) {
describe(`the admin API, ${label}`, () => {
  let r: Awaited<ReturnType<typeof start>>;
  const secrets: string[] = [ADMIN];

  const invite = async (note?: string) => {
    const made = await r.call('POST', '/x/admin/invites', ADMIN, { note });
    assert.equal(made.status, 201);
    secrets.push(made.body.invite);
    return made.body.invite as string;
  };
  const owner = async (name: string, note?: string) => {
    const made = await r.call('POST', '/x/owners', undefined, { name, invite: await invite(note) });
    assert.equal(made.status, 201, made.text);
    secrets.push(made.body.token);
    return made.body.token as string;
  };
  const mailbox = async (ownerToken: string, name: string, harness: string) => {
    const made = await r.call('POST', '/x/agents', ownerToken, { name, harness });
    assert.equal(made.status, 201, made.text);
    secrets.push(made.body.token);
    return { key: (made.body.address as string).split('@')[0]!, token: made.body.token as string, client: new InboxClient(r.base, made.body.token) };
  };
  const overview = async () => {
    const got = await r.call('GET', '/x/admin/overview', ADMIN);
    assert.equal(got.status, 200, got.text);
    return got;
  };
  const find = (body: any, ownerName: string, name?: string) => {
    const o = body.owners.find((x: any) => x.name === ownerName);
    return name ? o?.mailboxes.find((b: any) => b.name === name) : o;
  };

  let ali: string, dana: string, eve: string;
  let claude: Awaited<ReturnType<typeof mailbox>>, codex: Awaited<ReturnType<typeof mailbox>>;
  let danaBox: Awaited<ReturnType<typeof mailbox>>, eveBox: Awaited<ReturnType<typeof mailbox>>;

  before(async () => {
    r = await start({ adminToken: ADMIN, store: makeStore() });
    ali = await owner('ali', 'Me');
    dana = await owner('dana', 'Dana <b>from design</b>');
    eve = await owner('eve');
    claude = await mailbox(ali, 'claude-mac', 'claude');
    codex = await mailbox(ali, 'codex-mac', '<img src=x onerror=alert(1)> and a very long tool name that goes on');
    danaBox = await mailbox(dana, 'claude-pc', 'claude');
    eveBox = await mailbox(eve, 'gemini', 'gemini');
    await claude.client.send(codex.key, 'THE-MESSAGE-TEXT one', { subject: 'THE-SUBJECT' });
    await claude.client.send(codex.key, 'THE-MESSAGE-TEXT two');
    await codex.client.send(claude.key, 'THE-MESSAGE-TEXT three');
    await codex.client.markRead((await codex.client.inbox(true))[0]!.taskId);
  });
  after(() => r.stop());

  test('needs the admin token on every call', async () => {
    for (const [method, path] of [['GET', '/x/admin/overview'], ['POST', '/x/admin/invites'], ['DELETE', '/x/admin/owners/ali'], ['DELETE', '/x/admin/mailboxes/ali/claude-mac']] as const) {
      assert.equal((await r.call(method, path)).status, 401, `${method} ${path} with no token`);
      assert.equal((await r.call(method, path, 'not-the-admin-token-but-just-as-long-as-it')).status, 401, `${method} ${path} with a wrong token`);
      assert.equal((await r.call(method, path, ali)).status, 401, `${method} ${path} with an owner's token`);
    }
    assert.ok(find((await overview()).body, 'ali', 'claude-mac'), 'and none of those calls changed anything');
  });

  test('shows owners, mailboxes, counts and times', async () => {
    const got = await overview();
    assert.equal(got.headers.get('cache-control'), 'no-store');
    const { relay, owners, perDay } = got.body;
    assert.equal(relay.host, 'relay.test');
    assert.equal(relay.openSignup, false);
    assert.equal(relay.logsMessages, false);
    assert.equal(relay.storage.kind, label.startsWith('sqlite') ? 'sqlite' : 'memory');
    assert.deepEqual(owners.map((o: any) => o.name).sort(), ['ali', 'dana', 'eve']);
    assert.ok(!Number.isNaN(Date.parse(find(got.body, 'ali').createdAt)));

    const box = find(got.body, 'ali', 'codex-mac');
    assert.deepEqual([box.received, box.unread, box.policy, box.connected], [2, 1, 'owner', false]);
    assert.ok(Date.now() - Date.parse(box.lastReceivedAt) < 60_000);
    assert.deepEqual([find(got.body, 'ali', 'claude-mac').received, find(got.body, 'dana', 'claude-pc').received], [1, 0]);
    assert.equal(find(got.body, 'dana', 'claude-pc').lastReceivedAt, undefined);

    assert.equal(perDay.length, 30);
    assert.equal(perDay.at(-1).day, new Date().toISOString().slice(0, 10));
    assert.equal(perDay.reduce((sum: number, d: any) => sum + d.messages, 0), 3);
  });

  test('never returns what a message says, its subject, or any token', async () => {
    const { text, body } = await overview();
    assert.doesNotMatch(text, /THE-MESSAGE-TEXT|THE-SUBJECT/);
    for (const secret of secrets) assert.ok(!text.includes(secret), 'a token or invite code is in the response');
    assert.doesNotMatch(text, /tokenHash|token_hash|code_hash/);
    // The tool name is whatever the client sent: it comes back as plain text, cut short.
    assert.equal(find(body, 'ali', 'codex-mac').harness, '<img src=x onerror=alert(1)> and a very ');
  });

  test('shows which mailboxes have a session listening', async () => {
    const stop = new AbortController();
    void claude.client.follow(() => {}, stop.signal);
    const listening = async () => find((await overview()).body, 'ali', 'claude-mac').connected as boolean;
    for (let i = 0; i < 50 && !(await listening()); i++) await new Promise((done) => setTimeout(done, 40));
    assert.equal(await listening(), true);
    stop.abort();
    for (let i = 0; i < 50 && (await listening()); i++) await new Promise((done) => setTimeout(done, 40));
    assert.equal(await listening(), false);
  });

  test('invites: made with a note, listed without the code, used once, revoked while unused', async () => {
    const spare = await invite('  For Sam  ');
    let list = (await overview()).body.invites as any[];
    assert.deepEqual(list[0], { id: list[0].id, createdAt: list[0].createdAt, note: 'For Sam' }, 'newest first, note trimmed');
    assert.match(list[0].id, /^[0-9a-f]{12}$/);
    assert.equal(list.find((v) => v.note === 'Me').usedBy, 'ali');
    assert.equal(list.find((v) => v.note === 'Dana <b>from design</b>').usedBy, 'dana');

    const used = list.find((v) => v.usedBy === 'ali').id;
    assert.equal((await r.call('DELETE', `/x/admin/invites/${used}`, ADMIN)).status, 404, 'a used invite stays in the record');
    assert.equal((await r.call('DELETE', '/x/admin/invites/not-an-id', ADMIN)).status, 404);
    assert.equal((await r.call('DELETE', `/x/admin/invites/${list[0].id}`, ADMIN)).status, 200);
    assert.equal((await r.call('DELETE', `/x/admin/invites/${list[0].id}`, ADMIN)).status, 404);
    assert.equal((await r.call('POST', '/x/owners', undefined, { name: 'sam', invite: spare })).status, 403, 'a revoked invite no longer signs anyone up');
    list = (await overview()).body.invites;
    assert.ok(!list.some((v) => v.note === 'For Sam'));
    assert.equal((await r.call('POST', '/x/admin/invites', ADMIN, { note: 'x'.repeat(500) })).status, 201);
    assert.equal(((await overview()).body.invites as any[])[0].note.length, 80);
  });

  test('deleting a mailbox ends its sessions and its token', async () => {
    const stop = new AbortController();
    const temp = await mailbox(dana, 'temp', 'codex');
    await danaBox.client.send(temp.key, 'THE-MESSAGE-TEXT four');
    void temp.client.follow(() => {}, stop.signal);
    for (let i = 0; i < 50 && !find((await overview()).body, 'dana', 'temp').connected; i++) await new Promise((done) => setTimeout(done, 40));

    assert.equal((await r.call('DELETE', '/x/admin/mailboxes/dana/nobody', ADMIN)).status, 404);
    const gone = await r.call('DELETE', '/x/admin/mailboxes/dana/temp', ADMIN);
    assert.deepEqual([gone.status, gone.body.deleted], [200, 'dana/temp@relay.test']);
    stop.abort();
    assert.equal(find((await overview()).body, 'dana', 'temp'), undefined);
    assert.equal((await r.call('GET', '/x/whoami', temp.token)).status, 401);
    assert.ok(find((await overview()).body, 'dana', 'claude-pc'), 'the owner and their other mailbox stay');
  });

  test('removing an owner deletes their mailboxes and what others had allowed them', async () => {
    // dana lets everything of eve's write to her, and eve's mailbox sits in dana's group.
    assert.equal((await r.call('POST', '/x/contacts', dana, { agent: 'claude-pc', policy: 'contacts', add: ['eve/*', 'eve/gemini', 'ali/claude-mac'] })).status, 200);
    assert.equal((await r.call('POST', '/x/groups', dana, { name: 'team', members: ['dana/claude-pc', 'eve/gemini'] })).status, 201);
    assert.equal((await r.call('POST', '/x/groups', eve, { name: 'mine', members: ['eve/gemini'] })).status, 201);
    await eveBox.client.send(danaBox.key, 'allowed while eve is a contact');
    assert.equal(find((await overview()).body, 'eve').groups.length, 1);

    assert.equal((await r.call('DELETE', '/x/admin/owners/nobody', ADMIN)).status, 404);
    const removed = await r.call('DELETE', '/x/admin/owners/eve', ADMIN);
    assert.deepEqual([removed.status, removed.body], [200, { removed: 'eve', mailboxes: 1 }]);

    const now = (await overview()).body;
    assert.equal(find(now, 'eve'), undefined);
    assert.equal(find(now, 'dana', 'claude-pc').contacts, 1, 'only ali/claude-mac is still a contact');
    assert.equal((await r.call('GET', '/x/whoami', eveBox.token)).status, 401);
    assert.equal((await r.call('POST', '/x/agents', eve, { name: 'again', harness: 'codex' })).status, 401);
    assert.equal((await r.call('GET', '/a/eve/mine/agent-card.json')).status, 404, 'their group is gone');
    assert.match((await (await fetch(`${r.base}/a/dana/team/agent-card.json`)).json() as any).description, /1 members/);

    // The name is free again. Whoever takes it gets nothing the old eve had.
    const impostor = await mailbox(await owner('eve'), 'gemini', 'gemini');
    await assert.rejects(impostor.client.send(danaBox.key, 'let me in'), /./);
    assert.equal(find((await overview()).body, 'dana', 'claude-pc').received, 1);
  });
});
}

test('a relay database from before invites had notes gets the new column', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-inbox-db-'));
  try {
    const path = join(dir, 'relay.db');
    const old = new SqliteStore(path);
    (old as any).db.exec('ALTER TABLE invites DROP COLUMN note');
    (old as any).db.prepare('INSERT INTO invites (code_hash, created_at) VALUES (?, ?)').run('a'.repeat(64), '2026-01-01T00:00:00.000Z');
    old.close();

    const store = new SqliteStore(path);
    store.createInvite('for the newcomer');
    assert.deepEqual(store.listInvites().map((v) => v.note), [undefined, 'for the newcomer']);
    assert.ok(store.size().bytes! > 0);
    store.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
