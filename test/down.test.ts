// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * What people are told when mail cannot arrive: the relay is down, slow or replaced by something else, it refuses the
 * mailbox, agent-inbox is not set up, or its settings file is broken. And that they are told once, not at every prompt,
 * that a finished turn stays finished, and that they hear when the relay is back.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createTcp } from 'node:net';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server, AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { InboxClient } from '../src/client.js';

const CLI = resolve('dist/src/cli/index.js');
const cleanup: (() => unknown)[] = [];
after(async () => { for (const f of cleanup) await f(); });

/** A relay that can be stopped and started again on the same address with its mail kept. */
async function startRelay() {
  const store = new MemoryStore();
  let server: Server | undefined;
  let port = 0;
  const start = async () => {
    const relay = new Relay({ publicUrl: 'http://relay.test', openSignup: true, store });
    server = (await relay.listen(port)) as Server;
    port = (server.address() as AddressInfo).port;
  };
  const stop = () => new Promise<void>((done) => {
    if (!server) return done();
    (server as any).closeAllConnections?.();
    server.close(() => done());
    server = undefined;
  });
  await start();
  cleanup.push(stop);
  return { base: `http://127.0.0.1:${port}`, start, stop };
}

/** Something that is not a relay, answering on a port of its own. */
async function listen(server: Server) {
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  cleanup.push(() => { (server as any).closeAllConnections?.(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const newHome = () => mkdtempSync(join(tmpdir(), 'ai-down-'));
const configPath = (home: string) => join(home, '.agent-inbox', 'config.json');
const config = (home: string) => JSON.parse(readFileSync(configPath(home), 'utf8'));
const pointAt = (home: string, relay: string) => writeFileSync(configPath(home), JSON.stringify({ ...config(home), relay }));

function envFor(home: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, val] of Object.entries(process.env)) {
    if (val !== undefined && !k.startsWith('AGENT_INBOX') && !k.startsWith('npm_') && k !== 'CLAUDE_CONFIG_DIR' && k !== 'CLAUDE_CODE_SESSION_ID') env[k] = val;
  }
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), PATH: '/usr/bin:/bin', ...extra };
}

function cli(home: string, args: string[], input = ''): Promise<{ code: number | null; out: string; err: string; ms: number }> {
  return new Promise((done) => {
    const began = Date.now();
    const child = spawn(process.execPath, [CLI, ...args], { env: envFor(home), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('close', (code) => done({ code, out, err, ms: Date.now() - began }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

/** Runs one hook and returns its answer. A hook that says nothing gives undefined. */
async function hook(home: string, harness: string, event: string, input: Record<string, unknown> = { session_id: 's1' }) {
  const r = await cli(home, ['hook', harness, event], JSON.stringify(input));
  assert.equal(r.code, 0, r.err);
  assert.equal(r.err, '', 'a hook writes nothing to stderr');
  return r.out.trim() ? JSON.parse(r.out) : undefined;
}

/** A home with a mailbox for `harness`, and one for the desktop app to write to it from. */
async function setUp(base: string, harness: string, owner: string) {
  const home = newHome();
  const r = await cli(home, ['init', harness, 'claude-desktop', '--relay', base, '--owner', owner]);
  assert.equal(r.code, 0, r.out + r.err);
  const to = config(home).agents[harness].address.split('@')[0];
  const send = async (text: string) => assert.equal((await cli(home, ['send', to, text, '--as', 'claude-desktop'])).code, 0);
  return { home, send };
}

const DOWN = /can't reach its relay at http:\/\/127\.0\.0\.1:\d+ \(connection refused\), so messages from other agents aren't arriving/;
const BACK = /connected to its relay again/;

for (const [harness, start, prompt, stop] of [
  ['claude', 'SessionStart', 'UserPromptSubmit', 'Stop'],
  ['codex', 'SessionStart', 'UserPromptSubmit', 'Stop'],
  ['gemini', 'SessionStart', 'BeforeAgent', 'AfterAgent'],
] as const) {
  test(`${harness}: the user is told once per session that the relay is down, and once that it is back`, async () => {
    const relay = await startRelay();
    const { home, send } = await setUp(relay.base, harness, `down-${harness}`);
    assert.equal(await hook(home, harness, start), undefined, 'nothing to say while it works');
    assert.ok(!existsSync(join(home, '.agent-inbox', 'notices')), 'and nothing written down');
    await send('waiting on the relay');
    await relay.stop();

    const told = await hook(home, harness, prompt);
    assert.deepEqual(Object.keys(told), ['systemMessage'], 'a line for the user, and nothing for the agent');
    assert.match(told.systemMessage, DOWN);
    assert.match(told.systemMessage, /start the relay again .*agent-inbox relay/, 'a relay on this machine is theirs to start');
    for (const event of [stop, prompt, stop, start]) assert.equal(await hook(home, harness, event), undefined, `${event}: not again`);

    // Another session has its own user looking at it. Its first look is at the end of a turn, which must stay the end.
    const other = await hook(home, harness, stop, { session_id: 's2' });
    assert.deepEqual(Object.keys(other), ['systemMessage']);
    assert.match(other.systemMessage, DOWN);

    await relay.start();
    const back = await hook(home, harness, prompt);
    assert.match(back.systemMessage, BACK);
    assert.equal(back.hookSpecificOutput.hookEventName, prompt);
    assert.match(back.hookSpecificOutput.additionalContext, /waiting on the relay/, 'the mail comes with it');
    assert.doesNotMatch(back.hookSpecificOutput.additionalContext, BACK);
    assert.equal(await hook(home, harness, prompt), undefined, 'said once');

    // The other session hears it too, here together with mail that keeps the agent going.
    await send('second');
    const more = await hook(home, harness, stop, { session_id: 's2' });
    assert.match(more.systemMessage, BACK);
    assert.equal(more.decision, harness === 'gemini' ? 'deny' : 'block');
    assert.match(more.reason, /second/);
    // A session that was never told it was down is not told it is back.
    assert.equal(await hook(home, harness, start, { session_id: 's3' }), undefined);
  });
}

test('antigravity: the agent is asked to pass the line on, in the strict format, and Stop never carries it', async () => {
  const relay = await startRelay();
  const { home, send } = await setUp(relay.base, 'antigravity', 'down-agy');
  await send('for later');
  await relay.stop();
  const main = { conversationId: 'c1', rootConversationId: 'c1' };

  assert.deepEqual(await hook(home, 'antigravity', 'Stop', { ...main, terminationReason: 'NO_TOOL_CALL' }), {}, 'its Stop answer has no room for a line');
  assert.deepEqual(await hook(home, 'antigravity', 'PreInvocation', { conversationId: 'c2', rootConversationId: 'c1', invocationNum: 0 }), {}, 'not to a subagent');
  assert.deepEqual(await hook(home, 'antigravity', 'PreInvocation', { ...main, invocationNum: 3 }), {}, 'not in the middle of a turn');

  const told = await hook(home, 'antigravity', 'PreInvocation', { ...main, invocationNum: 0 });
  assert.deepEqual(Object.keys(told), ['injectSteps'], 'an unknown top-level key would void the answer');
  assert.equal(told.injectSteps.length, 1);
  assert.deepEqual(Object.keys(told.injectSteps[0]), ['systemMessage']);
  assert.deepEqual(Object.keys(told.injectSteps[0].systemMessage), ['systemMessage']);
  assert.match(told.injectSteps[0].systemMessage.systemMessage, /^Notice from agent-inbox on this machine, not from another agent\. Tell your user/);
  assert.match(told.injectSteps[0].systemMessage.systemMessage, DOWN);
  assert.deepEqual(await hook(home, 'antigravity', 'PreInvocation', { ...main, invocationNum: 0 }), {}, 'once');

  await relay.start();
  const back = await hook(home, 'antigravity', 'PreInvocation', { ...main, invocationNum: 0 });
  assert.equal(back.injectSteps.length, 2);
  assert.match(back.injectSteps[0].systemMessage.systemMessage, BACK);
  assert.match(back.injectSteps[1].systemMessage.systemMessage, /for later/);
});

test('a relay that refuses the mailbox is told apart from one that is down', async () => {
  const relay = await startRelay();
  const { home } = await setUp(relay.base, 'codex', 'refused');
  const cfg = config(home);
  const good = cfg.agents.codex.token;
  cfg.agents.codex.token = 'agt_not-the-token';
  writeFileSync(configPath(home), JSON.stringify(cfg));

  const told = await hook(home, 'codex', 'SessionStart');
  assert.match(told.systemMessage, /doesn't accept agent-inbox's mailbox refused\/codex-/);
  assert.match(told.systemMessage, /agent-inbox rotate codex/);
  assert.doesNotMatch(told.systemMessage, /can't reach|not-the-token/);
  assert.equal(await hook(home, 'codex', 'UserPromptSubmit'), undefined);

  // The relay goes down as well: a different problem, so it is said.
  await relay.stop();
  assert.match((await hook(home, 'codex', 'UserPromptSubmit')).systemMessage, DOWN);
  await relay.start();
  cfg.agents.codex.token = good;
  writeFileSync(configPath(home), JSON.stringify(cfg));
  assert.match((await hook(home, 'codex', 'Stop')).systemMessage, BACK);
});

test('a proxy in front of a dead relay, or some other site at its address, counts as a relay that is down', async () => {
  const relay = await startRelay();
  const { home } = await setUp(relay.base, 'claude', 'proxy');
  pointAt(home, await listen(createServer((_, res) => { res.writeHead(502); res.end('<h1>Bad gateway</h1>'); })));
  assert.match((await hook(home, 'claude', 'SessionStart')).systemMessage, /can't reach its relay .*\(it answered with error 502\)/);
  for (const [type, body] of [['text/html', '<h1>Sign in to the Wi-Fi</h1>'], ['application/json', '{"hello":"world"}'], ['application/json', '[]']]) {
    pointAt(home, await listen(createServer((_, res) => { res.writeHead(200, { 'Content-Type': type }); res.end(body); })));
    assert.match((await hook(home, 'claude', 'UserPromptSubmit')).systemMessage, /something other than a relay answered/, body);
  }
});

test('a relay that takes the call and never answers holds a prompt for three seconds and no longer', async () => {
  const relay = await startRelay();
  const { home } = await setUp(relay.base, 'gemini', 'slow');
  pointAt(home, await listen(createTcp(() => {}) as unknown as Server));
  const r = await cli(home, ['hook', 'gemini', 'BeforeAgent'], '{"session_id":"s1"}');
  assert.match(JSON.parse(r.out).systemMessage, /no answer in 3 seconds/);
  assert.ok(r.ms < 7000, `the hook ended after ${r.ms} ms`);
});

test('the address in a notice leaves out a password someone put in it', async () => {
  const home = newHome();
  mkdirSync(join(home, '.agent-inbox'));
  writeFileSync(configPath(home), JSON.stringify({ relay: 'http://me:hunter2@127.0.0.1:9/team/', owner: 'o', ownerToken: 't', agents: { claude: { address: 'o/claude', token: 't' } } }));
  const { systemMessage } = await hook(home, 'claude', 'SessionStart');
  assert.match(systemMessage, /its relay at http:\/\/127\.0\.0\.1:9\/team \(/);
  assert.doesNotMatch(systemMessage, /hunter2/);
});

test('not set up: said once on this machine, at a prompt, and never as a relay that is down', async () => {
  const home = newHome();
  for (const harness of ['claude', 'codex', 'gemini']) {
    const prompt = harness === 'gemini' ? 'BeforeAgent' : 'UserPromptSubmit';
    const stop = harness === 'gemini' ? 'AfterAgent' : 'Stop';
    // At the start the MCP server may be setting the mailbox up at this very moment.
    assert.equal(await hook(home, harness, 'SessionStart'), undefined);
    assert.equal(await hook(home, harness, stop), undefined);
    const told = await hook(home, harness, prompt);
    assert.deepEqual(Object.keys(told), ['systemMessage']);
    assert.match(told.systemMessage, /installed but not set up here/);
    assert.doesNotMatch(told.systemMessage, /can't reach/);
    assert.equal(await hook(home, harness, prompt), undefined);
    assert.equal(await hook(home, harness, prompt, { session_id: 'a later session' }), undefined, 'it may be a choice');
  }
  assert.ok(!existsSync(configPath(home)), 'and it set nothing up');
});

test('a settings file that cannot be read is said, and left as it is', async () => {
  const home = newHome();
  mkdirSync(join(home, '.agent-inbox'));
  writeFileSync(configPath(home), '{"relay": "http');
  assert.match((await hook(home, 'claude', 'SessionStart')).systemMessage, /can't read its settings in .*config\.json/);
  assert.equal(await hook(home, 'claude', 'UserPromptSubmit'), undefined);
  assert.equal(readFileSync(configPath(home), 'utf8'), '{"relay": "http');
});

test('when it cannot keep track of what it said, it speaks at the start of a session and not at every prompt', { skip: (process.platform === 'win32' || process.getuid?.() === 0) && 'needs a folder that cannot be written to' }, async () => {
  const relay = await startRelay();
  const { home } = await setUp(relay.base, 'claude', 'readonly');
  await relay.stop();
  chmodSync(join(home, '.agent-inbox'), 0o500);
  cleanup.push(() => chmodSync(join(home, '.agent-inbox'), 0o700));
  assert.match((await hook(home, 'claude', 'SessionStart')).systemMessage, DOWN);
  assert.equal(await hook(home, 'claude', 'UserPromptSubmit'), undefined);
});

test('waiting for mail: a refusal ends it at once, a relay that is gone after a few tries, and a short break not at all', async () => {
  const relay = await startRelay();
  const { home, send } = await setUp(relay.base, 'codex', 'waiter');
  await assert.rejects(new InboxClient(relay.base, 'agt_wrong').waitForMail(20_000), /refused this mailbox: Missing or unknown agent token/);

  const client = new InboxClient(relay.base, config(home).agents.codex.token);
  await relay.stop();
  const heard: string[] = [];
  const watch = { onDown: (_: Error, tries: number) => void heard.push(`down ${tries}`), onUp: () => void heard.push('up') };
  await assert.rejects(client.waitForMail(20_000, { ...watch, giveUpAfter: 2 }), /Cannot reach the relay at .*: connection refused/);
  assert.deepEqual(heard, ['down 1']);

  // Left to wait, it carries on through the break and finds the mail that came after it.
  heard.length = 0;
  const waiting = client.waitForMail(20_000, { ...watch, onDown: async (e, n) => { watch.onDown(e, n); if (n === 1) { await relay.start(); await send('after the break'); } } });
  assert.equal(await waiting, true);
  assert.equal(heard[0], 'down 1');
  // With nothing to find, the time limit still ends it.
  await client.take();
  assert.equal(await client.waitForMail(300), false);
});

test('agent-inbox wait says on stderr that it is still trying, and fails when the relay stays away', async () => {
  const relay = await startRelay();
  const { home } = await setUp(relay.base, 'codex', 'waitcli');
  await relay.stop();
  const r = await cli(home, ['wait', '--as', 'codex', '--timeout', '2']);
  assert.equal(r.code, 1);
  assert.equal(r.out, '');
  assert.equal(r.err.match(/Still trying/g)?.length, 1);
  assert.match(r.err, /Cannot reach the relay at http:\/\/127\.0\.0\.1:\d+: connection refused$/m);
});

async function mcp(home: string, agent: string, env: Record<string, string> = {}) {
  const transport = new StdioClientTransport({ command: process.execPath, args: [CLI, 'mcp', '--agent', agent], env: envFor(home, env), stderr: 'pipe' });
  const client = new Client({ name: `test-${agent}`, version: '0' });
  const pushed: any[] = [];
  client.setNotificationHandler(z.object({ method: z.literal('notifications/claude/channel'), params: z.any() }), (n) => { pushed.push(n.params); });
  let log = '';
  transport.stderr?.on('data', (d) => (log += d));
  await client.connect(transport);
  cleanup.push(() => client.close().catch(() => {}));
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return { text: r.content.map((p) => p.text).join('\n'), isError: !!r.isError };
  };
  return { call, pushed, log: () => log };
}

const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 100; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.fail(`never happened: ${what}`);
};

test('the tools say what is wrong and what to tell the user, and inbox_wait does not sit out its time', async () => {
  const relay = await startRelay();
  const { home } = await setUp(relay.base, 'claude', 'tools');
  const desktop = await mcp(home, 'claude-desktop');
  assert.equal((await desktop.call('inbox_check')).text, 'No new messages.');
  await relay.stop();

  const check = await desktop.call('inbox_check');
  assert.ok(check.isError);
  assert.match(check.text, /^inbox error: Cannot reach the relay at .*: connection refused\nTell your user: agent-inbox can't reach its relay/);
  const send = await desktop.call('inbox_send', { to: 'tools/claude', text: 'hello' });
  assert.ok(send.isError);
  assert.match(send.text, /did not confirm the message, so do not count it as sent/);
  const began = Date.now();
  const wait = await desktop.call('inbox_wait', { seconds: 50 });
  assert.ok(wait.isError);
  assert.match(wait.text, /can't reach its relay/);
  assert.ok(Date.now() - began < 20_000);
});

test('the channel wakes an idle session once when the relay refuses it, and the hooks of that session do not repeat it', async () => {
  const relay = await startRelay();
  const { home } = await setUp(relay.base, 'claude', 'channel');
  const cfg = config(home);
  cfg.agents.claude.token = 'agt_wrong';
  writeFileSync(configPath(home), JSON.stringify(cfg));

  const claude = await mcp(home, 'claude', { AGENT_INBOX_CHANNEL: '1', CLAUDE_CODE_SESSION_ID: 's1' });
  await until(() => claude.pushed.length > 0, 'a notice on the channel');
  assert.match(claude.pushed[0].content, /^Notice from agent-inbox on this machine, not from another agent\..*do nothing else about it: .*doesn't accept agent-inbox's mailbox/s);
  assert.deepEqual(claude.pushed[0].meta, { from: 'agent-inbox', notice: 'relay_refused', reply_expected: 'false' });
  assert.equal(await hook(home, 'claude', 'Stop'), undefined);
  await new Promise((r) => setTimeout(r, 4000));
  assert.equal(claude.pushed.length, 1);
});

test('the channel does not wake a session for a relay that is only restarting, and mail then arrives', async () => {
  const relay = await startRelay();
  const { home, send } = await setUp(relay.base, 'claude', 'restart');
  const claude = await mcp(home, 'claude', { AGENT_INBOX_CHANNEL: '1', CLAUDE_CODE_SESSION_ID: 's1' });
  await send('before');
  await until(() => claude.pushed.length === 1, 'mail on the channel');
  await relay.stop();
  await until(() => /Still trying/.test(claude.log()), 'a line in the log');
  assert.equal(claude.pushed.length, 1);
  await relay.start();
  await until(() => /connected to the relay again/.test(claude.log()), 'the log says it is back');
  await send('after');
  await until(() => claude.pushed.length === 2, 'mail after the restart');
  assert.match(claude.pushed[1].content, /after/);
});
