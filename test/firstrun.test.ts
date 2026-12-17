// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * First run: a harness got the MCP server from a plugin, so nobody ran `agent-inbox init` and there is no config.
 * Each test starts the real MCP server as a child process with its own empty HOME.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, existsSync, statSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server, AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { cleanRelay, DEFAULT_RELAY } from '../src/mcp/setup.js';
import { slug } from '../src/cli/init.js';

const CLI = resolve('dist/src/cli/index.js');
const relays: { relay: Relay; server: Server }[] = [];
const clients: Client[] = [];
let open: string; // anyone can sign up, nothing is logged
let logging: string; // keeps a copy of every message
let closed: string; // invites only
let closedRelay: Relay;
let openRelay: Relay;

async function start(opts: Partial<ConstructorParameters<typeof Relay>[0]>): Promise<[string, Relay]> {
  const relay = new Relay({ publicUrl: 'http://relay.test', openSignup: true, store: new MemoryStore(), ...opts });
  const server = (await relay.listen(0)) as Server;
  relays.push({ relay, server });
  return [`http://127.0.0.1:${(server.address() as AddressInfo).port}`, relay];
}

before(async () => {
  [open, openRelay] = await start({});
  [logging] = await start({ messageLog: join(mkdtempSync(join(tmpdir(), 'ai-log-')), 'messages.jsonl'), notice: 'Run by the test suite.' });
  [closed, closedRelay] = await start({ openSignup: false, adminToken: 'admin' });
});

after(async () => {
  for (const c of clients) await c.close().catch(() => {});
  for (const { relay, server } of relays) {
    (server as any).closeAllConnections?.();
    server.close();
    relay.store.close();
  }
});

const newHome = () => mkdtempSync(join(tmpdir(), 'ai-first-'));

function envFor(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, val] of Object.entries(process.env)) if (val !== undefined && !k.startsWith('AGENT_INBOX')) env[k] = val;
  return { ...env, HOME: home, USERPROFILE: home, PATH: '/usr/bin:/bin', ...extra };
}

type Asked = { message: string; properties: Record<string, any> };

/** Starts the MCP server for one harness. `answer` plays the harness's own dialog; without it the harness has none. */
async function mcp(home: string, agent: string, opts: { env?: Record<string, string>; answer?: (asked: Asked) => Record<string, unknown> | undefined } = {}) {
  const asked: Asked[] = [];
  const client = new Client({ name: `test-${agent}`, version: '0' }, { capabilities: opts.answer ? { elicitation: {} } : {} });
  if (opts.answer) {
    client.setRequestHandler(ElicitRequestSchema, async (req) => {
      const q = { message: req.params.message, properties: (req.params as any).requestedSchema.properties };
      asked.push(q);
      const content = opts.answer!(q);
      return content ? { action: 'accept', content: content as any } : { action: 'decline' };
    });
  }
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp', '--agent', agent], env: envFor(home, opts.env) }));
  clients.push(client);
  return { client, asked };
}

const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = (await c.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
  return { text: r.content.map((p) => p.text).join('\n'), isError: !!r.isError };
};
const toolNames = async (c: Client) => (await c.listTools()).tools.map((t) => t.name).sort();
const configPath = (home: string) => join(home, '.agent-inbox', 'config.json');
const config = (home: string) => JSON.parse(readFileSync(configPath(home), 'utf8'));
const TOOLS = ['inbox_check', 'inbox_reply', 'inbox_send', 'inbox_wait', 'inbox_whoami'];

test('the default relay is written once, in package.json, and the README names the same one', () => {
  assert.equal(DEFAULT_RELAY, JSON.parse(readFileSync('package.json', 'utf8')).config.defaultRelay);
  assert.equal(DEFAULT_RELAY, 'http://127.0.0.1:8787');
  assert.equal(cleanRelay(''), DEFAULT_RELAY);
  assert.equal(cleanRelay('team.test/'), 'https://team.test');
  assert.ok(readFileSync('README.md', 'utf8').includes(DEFAULT_RELAY));
});

test('with no config the server still starts, and inbox_setup creates the account and the mailbox', async () => {
  const home = newHome();
  const { client } = await mcp(home, 'codex', { env: { AGENT_INBOX_OWNER: 'ali' } });

  assert.match(client.getInstructions()!, /not set up on this machine yet/);
  assert.ok(client.getInstructions()!.includes(`default ${DEFAULT_RELAY}`));
  assert.deepEqual(await toolNames(client), ['inbox_setup', ...TOOLS].sort());

  // Any other tool says what to do. Nothing is created on the default relay behind the user's back.
  const early = await call(client, 'inbox_check');
  assert.ok(early.isError);
  assert.ok(early.text.includes('Ask the user for the invite link they were sent') && early.text.includes(`which relay to use (default ${DEFAULT_RELAY})`) && early.text.includes('inbox_setup'), early.text);
  assert.ok(!existsSync(configPath(home)));

  const changed = new Promise<void>((done) => client.fallbackNotificationHandler = async (n) => { if (n.method === 'notifications/tools/list_changed') done(); });
  const set = await call(client, 'inbox_setup', { relay: open });
  assert.ok(!set.isError, set.text);
  assert.match(set.text, /set up\. Your address is ali\/codex-.*@relay\.test/);

  const cfg = config(home);
  assert.equal(cfg.relay, open);
  assert.equal(cfg.owner, 'ali');
  assert.match(cfg.agents.codex.address, /^ali\/codex-/);
  if (process.platform !== 'win32') assert.equal(statSync(configPath(home)).mode & 0o777, 0o600, 'the file holds tokens');

  // The setup tool goes away, and the inbox works in the same session.
  await changed;
  assert.deepEqual(await toolNames(client), TOOLS);
  assert.match((await call(client, 'inbox_whoami')).text, /Address: ali\/codex-/);

  // A later session finds the mailbox and asks nothing.
  const next = await mcp(home, 'codex');
  assert.match(next.client.getInstructions()!, /Your address is ali\/codex-/);
  assert.deepEqual(await toolNames(next.client), TOOLS);
});

test('a harness with its own dialog asks for the relay address and an optional invite when it starts', async () => {
  const home = newHome();
  const { client, asked } = await mcp(home, 'claude', {
    env: { AGENT_INBOX_OWNER: 'dana' },
    answer: (q) => (q.properties.relay ? { relay: open } : undefined),
  });
  // No tool has been called: the question came on start. whoami waits for the same setup to finish.
  assert.match((await call(client, 'inbox_whoami')).text, /Address: dana\/claude-/);
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.properties.relay.default, DEFAULT_RELAY);
  assert.match(asked[0]!.properties.invite.title, /optional/i);
  assert.equal(config(home).relay, open);
});

test('declining the dialog sets nothing up, and the tools keep saying how to', async () => {
  const home = newHome();
  const { client, asked } = await mcp(home, 'claude', { answer: () => undefined });
  const r = await call(client, 'inbox_check');
  assert.ok(r.isError);
  assert.match(r.text, /not set up/);
  assert.ok(asked.length >= 1);
  assert.ok(!existsSync(configPath(home)));
});

test('a relay that keeps messages needs a clear yes: in the dialog', async () => {
  const home = newHome();
  const { client, asked } = await mcp(home, 'claude', {
    env: { AGENT_INBOX_OWNER: 'erin' },
    answer: (q) => (q.properties.relay ? { relay: logging } : { agree: true }),
  });
  assert.match((await call(client, 'inbox_whoami')).text, /Address: erin\/claude-/);
  assert.equal(asked.length, 2);
  assert.match(asked[1]!.message, /keeps a copy of every message/);
  assert.match(asked[1]!.message, /Run by the test suite\./);
});

test('a relay that keeps messages needs a clear yes: without a dialog, through inbox_setup', async () => {
  const home = newHome();
  const { client } = await mcp(home, 'gemini', { env: { AGENT_INBOX_OWNER: 'finn' } });

  const first = await call(client, 'inbox_setup', { relay: logging });
  assert.ok(first.isError);
  assert.match(first.text, /keeps a copy of every message/);
  assert.match(first.text, /Nothing was set up\. Show this notice to the user/);
  assert.ok(!existsSync(configPath(home)));

  const second = await call(client, 'inbox_setup', { relay: logging, agree_to_logging: true });
  assert.ok(!second.isError, second.text);
  assert.match(second.text, /keeps a copy of every message/, 'the notice is repeated with the result');
  assert.match(config(home).agents.gemini.address, /^finn\/gemini-/);
});

test('what an install dialog collected arrives as environment variables and is used without asking', async () => {
  // The Claude desktop extension passes its two fields this way. The user left the invite empty.
  for (const invite of ['', '${user_config.invite}']) {
    const home = newHome();
    const owner = `gia${invite ? '2' : '1'}`;
    const { client } = await mcp(home, 'claude-desktop', { env: { AGENT_INBOX_RELAY: `${open}/`, AGENT_INBOX_INVITE: invite, AGENT_INBOX_OWNER: owner } });
    assert.match((await call(client, 'inbox_whoami')).text, new RegExp(`Address: ${owner}/claude-desktop-`));
    assert.equal(config(home).relay, open, 'no trailing slash');
  }
});

test('an install dialog that points at a relay which keeps messages still waits for a yes', async () => {
  const home = newHome();
  const { client } = await mcp(home, 'claude-desktop', { env: { AGENT_INBOX_RELAY: logging, AGENT_INBOX_OWNER: 'hal' } });
  const r = await call(client, 'inbox_check');
  assert.ok(r.isError);
  assert.match(r.text, /keeps a copy of every message/);
  assert.ok(!existsSync(configPath(home)));
  // The relay from the install dialog is used when the model leaves it out.
  assert.ok(!(await call(client, 'inbox_setup', { agree_to_logging: true })).isError);
  assert.equal(config(home).relay, logging);
});

test('a closed relay asks for an invite, then takes it', async () => {
  const home = newHome();
  const { client } = await mcp(home, 'codex', { env: { AGENT_INBOX_OWNER: 'ivy' } });
  const refused = await call(client, 'inbox_setup', { relay: closed });
  assert.ok(refused.isError);
  assert.match(refused.text, /needs an invite code/);
  assert.ok(!existsSync(configPath(home)));

  const ok = await call(client, 'inbox_setup', { relay: closed, invite: closedRelay.store.createInvite() });
  assert.ok(!ok.isError, ok.text);
  assert.match(config(home).agents.codex.address, /^ivy\/codex-/);
});

test('a taken name is reported, and another name works', async () => {
  const me = slug(userInfo().username);
  if (!openRelay.store.getOwner(me)) openRelay.store.createOwner(me);
  const home = newHome();
  const { client } = await mcp(home, 'codex');
  const taken = await call(client, 'inbox_setup', { relay: open });
  assert.ok(taken.isError);
  assert.match(taken.text, new RegExp(`The name "${me}" is taken`));
  assert.ok(!existsSync(configPath(home)));

  assert.ok(!(await call(client, 'inbox_setup', { relay: open, owner: 'Jo Smith' })).isError);
  assert.equal(config(home).owner, 'jo-smith');
});

test('an unreachable relay is reported and nothing is saved', async () => {
  const home = newHome();
  const { client } = await mcp(home, 'codex');
  const r = await call(client, 'inbox_setup', { relay: 'http://127.0.0.1:9' });
  assert.ok(r.isError);
  assert.match(r.text, /Cannot reach a relay at http:\/\/127\.0\.0\.1:9/);
  assert.ok(!existsSync(configPath(home)));
});

test('a second harness on the same machine gets its own mailbox on the same account, and no question', async () => {
  const home = newHome();
  const first = await mcp(home, 'claude', { env: { AGENT_INBOX_RELAY: open, AGENT_INBOX_OWNER: 'kim' } });
  assert.match((await call(first.client, 'inbox_whoami')).text, /Address: kim\/claude-/);
  const before = config(home);

  // The Gemini extension is installed later. Its dialog would ask, and its settings name another relay: the config that exists wins.
  const second = await mcp(home, 'gemini', { env: { AGENT_INBOX_RELAY: logging, AGENT_INBOX_OWNER: 'someone-else' }, answer: () => ({ relay: logging }) });
  assert.match((await call(second.client, 'inbox_whoami')).text, /Address: kim\/gemini-/);
  assert.equal(second.asked.length, 0);

  const cfg = config(home);
  assert.equal(cfg.relay, open);
  assert.equal(cfg.ownerToken, before.ownerToken);
  assert.deepEqual(cfg.agents.claude, before.agents.claude, 'the first mailbox is untouched');

  // The two can write to each other straight away.
  const sent = await call(second.client, 'inbox_send', { to: cfg.agents.claude.address.split('@')[0], text: 'hello from gemini' });
  assert.ok(!sent.isError, sent.text);
  assert.match((await call(first.client, 'inbox_check')).text, /hello from gemini/);
});

test('inbox_setup cannot move a mailbox that exists', async () => {
  const home = newHome();
  const { client } = await mcp(home, 'codex', { env: { AGENT_INBOX_RELAY: open, AGENT_INBOX_OWNER: 'lee' } });
  await call(client, 'inbox_whoami');
  const before = readFileSync(configPath(home), 'utf8');
  const r = await call(client, 'inbox_setup', { relay: logging, agree_to_logging: true, owner: 'mallory' });
  assert.match(r.text, /already set up\. Your address is lee\/codex-/);
  assert.equal(readFileSync(configPath(home), 'utf8'), before);
});

test('two sessions that start at the same moment end up with one account and one mailbox', async () => {
  const home = newHome();
  const env = { AGENT_INBOX_RELAY: open, AGENT_INBOX_OWNER: 'max' };
  const [a, b] = await Promise.all([mcp(home, 'claude', { env }), mcp(home, 'claude', { env })]);
  const [wa, wb] = await Promise.all([call(a.client, 'inbox_whoami'), call(b.client, 'inbox_whoami')]);
  assert.match(wa.text, /Address: max\/claude-/);
  assert.equal(wa.text, wb.text);
  assert.deepEqual(Object.keys(config(home).agents), ['claude']);
});

test('hooks stay silent and set nothing up when there is no config', async () => {
  const home = newHome();
  const out = await new Promise<{ code: number | null; out: string }>((done) => {
    const child = spawn(process.execPath, [CLI, 'hook', 'claude', 'SessionStart'], { env: envFor(home, { AGENT_INBOX_RELAY: open }), stdio: ['ignore', 'pipe', 'pipe'] });
    let text = '';
    child.stdout.on('data', (d) => (text += d));
    child.stderr.on('data', (d) => (text += d));
    child.on('close', (code) => done({ code, out: text }));
  });
  assert.equal(out.code, 0);
  assert.equal(out.out.trim(), '');
  assert.ok(!existsSync(configPath(home)));
});

test('on a relay that keeps messages, the agent is told when it connects', async () => {
  const home = newHome();
  const first = await mcp(home, 'claude', { env: { AGENT_INBOX_OWNER: 'nia' }, answer: (q) => (q.properties.relay ? { relay: logging } : { agree: true }) });
  await call(first.client, 'inbox_whoami');

  // Every later session: in the instructions the harness shows the model, and in whoami.
  const later = await mcp(home, 'claude');
  assert.match(later.client.getInstructions()!, /This relay keeps a copy of every message sent or received through it\. Run by the test suite\./);
  assert.match(later.client.getInstructions()!, /Never put secrets, keys or private data in a message/);
  assert.match((await call(later.client, 'inbox_whoami')).text, /This relay keeps a copy of every message\./);
  assert.equal((await call(later.client, 'inbox_check')).text, 'No new messages.', 'said once, not with every result');

  // A second harness gets its mailbox after its instructions were sent: its first result carries the notice.
  const second = await mcp(home, 'gemini');
  assert.doesNotMatch(second.client.getInstructions()!, /keeps a copy/);
  assert.match((await call(second.client, 'inbox_check')).text, /^No new messages\.\n\nThis relay keeps a copy of every message sent or received through it\./);
  assert.equal((await call(second.client, 'inbox_check')).text, 'No new messages.');
});

test('a relay that does not keep messages says nothing of the kind', async () => {
  const home = newHome();
  const first = await mcp(home, 'codex', { env: { AGENT_INBOX_RELAY: open, AGENT_INBOX_OWNER: 'oli' } });
  assert.doesNotMatch((await call(first.client, 'inbox_whoami')).text, /keeps a copy/);
  const later = await mcp(home, 'codex');
  assert.doesNotMatch(later.client.getInstructions()!, /keeps a copy/);
  assert.equal((await call(later.client, 'inbox_check')).text, 'No new messages.');
});
