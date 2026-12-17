// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * End to end: two people on one relay, four harnesses.
 *   Ali's machine: Claude Code (inbox channel on) and Codex, set up with `agent-inbox init claude codex`,
 *   and the Claude desktop app, which a plain `agent-inbox init` finds by its config file.
 *   Bob's machine: Gemini CLI, set up with `agent-inbox init gemini` under his own account.
 * The test runs the real CLI and the real MCP servers as child processes, each with its own HOME.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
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
  return { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), PATH: '/usr/bin:/bin', ...extra };
}

/** The Claude desktop app's config file on a test machine. */
const desktopConfig = (home: string) =>
  process.platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  : process.platform === 'win32' ? join(home, 'AppData', 'Roaming', 'Claude', 'claude_desktop_config.json')
  : join(home, '.config', 'Claude', 'claude_desktop_config.json');
/** What Ali already has in that file: his own settings and another MCP server. */
const desktopBefore = JSON.stringify({ preferences: { sidebarMode: 'chat' }, mcpServers: { files: { command: 'files-server', args: ['--ro'] } } }, null, 2);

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

test('init does not add the Claude Code MCP server a second time', async () => {
  // What `claude mcp add --scope user` leaves behind after the first init.
  const home = mkdtempSync(join(tmpdir(), 'ai-again-'));
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'agent-inbox': { command: 'agent-inbox', args: ['mcp', '--agent', 'claude'] } } }));
  const again = await cli(home, ['init', 'claude', '--relay', base, '--dry-run']);
  assert.equal(again.code, 0, again.out);
  assert.doesNotMatch(again.out, /claude mcp add/);

  const first = await cli(mkdtempSync(join(tmpdir(), 'ai-first-')), ['init', 'claude', '--relay', base, '--dry-run']);
  assert.match(first.out, /\[dry run\] claude mcp add --scope user agent-inbox/);
});

test('Codex messages Claude Code: the channel wakes Claude, the reply wakes Codex through its Stop hook', async () => {
  const claudeAddr = config(aliHome).agents.claude.address.split('@')[0];
  const codexAddr = config(aliHome).agents.codex.address.split('@')[0];

  const claude = await mcp(aliHome, 'claude', true);
  const caps = claude.getServerCapabilities() as any;
  assert.ok(caps.experimental?.['claude/channel'], 'declares the Claude Code channel capability');

  function nextDelivery() {
    return new Promise<any>((resolveWake, reject) => {
      const timer = setTimeout(() => reject(new Error('no channel wake')), 8000);
      claude.setNotificationHandler(
        z.object({ method: z.literal('notifications/claude/channel'), params: z.any() }),
        (n) => {
          clearTimeout(timer);
          resolveWake(n.params);
        },
      );
    });
  }

  const woke = nextDelivery();
  const codex = await mcp(aliHome, 'codex');
  const tools = (await codex.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, ['inbox_check', 'inbox_reply', 'inbox_send', 'inbox_wait', 'inbox_whoami']);
  const receipt = await call(codex, 'inbox_send', { to: claudeAddr, text: 'Can you review the migration in PR 12?', subject: 'review' });

  const wake = await woke;
  assert.match(wake.content, /review the migration/);
  assert.match(wake.meta.from, new RegExp(codexAddr));
  assert.ok(wake.meta.task_id);
  assert.equal(wake.meta.reply_expected, 'true');
  assert.match(receipt, /inbox_check once before finishing/);
  assert.match(claude.getInstructions()!, /inbox_reply with that task_id/);

  const fyi = nextDelivery();
  const sent = await call(codex, 'inbox_send', { to: claudeAddr, text: 'Context only', expect_reply: false });
  assert.doesNotMatch(sent, /inbox_check/);
  assert.equal((await fyi).meta.reply_expected, 'false');

  await call(claude, 'inbox_reply', { task_id: wake.meta.task_id, text: 'Looks good, one index is missing.' });

  // Codex finished its turn; its Stop hook finds the reply and keeps the session going.
  const stop = await cli(aliHome, ['hook', 'codex', 'Stop']);
  const decision = JSON.parse(stop.out);
  assert.equal(decision.decision, 'block');
  assert.match(decision.reason, /one index is missing/);
  assert.match(decision.reason, /<agent-message [^>]*reply_expected="false">/);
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

test('init finds the Claude desktop app by its config file and adds the MCP server, no hooks', async () => {
  // Bob has no desktop app and no CLI on PATH: nothing to set up.
  const none = await cli(mkdtempSync(join(tmpdir(), 'ai-none-')), ['init', '--relay', base, '--dry-run']);
  assert.notEqual(none.code, 0);
  assert.match(none.out, /No supported harness found/);

  const file = desktopConfig(aliHome);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, desktopBefore);

  // No harness named and no CLI on PATH: the config file is what `init` finds.
  const init = await cli(aliHome, ['init', '--relay', base, '--yes']);
  assert.equal(init.code, 0, init.out);
  assert.match(init.out, /✓ claude-desktop: ali\/claude-desktop-/);
  assert.doesNotMatch(init.out, /✓ (claude|codex|gemini):/);
  assert.match(init.out, /quit and reopen/);

  const after = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(after.mcpServers['agent-inbox'], { command: 'agent-inbox', args: ['mcp', '--agent', 'claude-desktop'] });
  assert.deepEqual(after.mcpServers.files, { command: 'files-server', args: ['--ro'] }, 'other MCP servers are left alone');
  assert.deepEqual(after.preferences, { sidebarMode: 'chat' }, 'the rest of the file is left alone');
  assert.equal(after.hooks, undefined, 'the desktop app has no hooks to wire');
  assert.equal(readFileSync(`${file}.bak-agent-inbox`, 'utf8'), desktopBefore, 'backed up first');
  assert.match(config(aliHome).agents['claude-desktop'].address, /^ali\/claude-desktop-/);

  // Running init again changes nothing.
  const wired = readFileSync(file, 'utf8');
  assert.equal((await cli(aliHome, ['init', '--relay', base, '--yes'])).code, 0);
  assert.equal(readFileSync(file, 'utf8'), wired);
});

test('the Claude desktop app messages Claude Code and Codex, and gets mail only when it calls inbox_check', async () => {
  const claudeAddr = config(aliHome).agents.claude.address.split('@')[0];
  const codexAddr = config(aliHome).agents.codex.address.split('@')[0];
  const desktopAddr = config(aliHome).agents['claude-desktop'].address.split('@')[0];

  const desktop = await mcp(aliHome, 'claude-desktop');
  const check = (await desktop.listTools()).tools.find((t) => t.name === 'inbox_check')!;
  assert.match(check.description!, /when the user asks you to check the agent inbox/);
  assert.match(check.description!, /not the user's email/, 'not mistaken for an email connector');
  assert.match(desktop.getInstructions()!, /call inbox_check when the user asks/);
  assert.match(desktop.getInstructions()!, /inbox_check on the first turn/);
  assert.match(desktop.getInstructions()!, /start of a collaborative task/);
  assert.match(check.description!, /before finishing if still awaiting a reply/);

  // Desktop app → Claude Code: Claude Code sees it at its next prompt and answers.
  await call(desktop, 'inbox_send', { to: claudeAddr, text: 'Is the release note ready?', subject: 'release' });
  const prompt = JSON.parse((await cli(aliHome, ['hook', 'claude', 'UserPromptSubmit'])).out);
  assert.match(prompt.hookSpecificOutput.additionalContext, /Is the release note ready\?/);
  assert.match(prompt.hookSpecificOutput.additionalContext, new RegExp(`from="${desktopAddr}`));
  const taskId = prompt.hookSpecificOutput.additionalContext.match(/task_id="([^"]+)"/)[1];
  assert.equal((await cli(aliHome, ['reply', taskId, 'Yes, it is in the docs folder.', '--as', 'claude'])).code, 0);

  // Nothing pushes the reply into the desktop app: it has no hooks, so these do nothing and the mail stays unread.
  for (const event of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    assert.equal((await cli(aliHome, ['hook', 'claude-desktop', event])).out.trim(), '');
  }
  // The user asks the app to check its mail.
  assert.match(await call(desktop, 'inbox_check', {}), /Yes, it is in the docs folder\./);
  assert.equal(await call(desktop, 'inbox_check', {}), 'No new messages.', 'mail is delivered once');

  // Desktop app → Codex, and Codex → desktop app.
  await call(desktop, 'inbox_send', { to: codexAddr, text: 'Please run the test suite.' });
  const start = JSON.parse((await cli(aliHome, ['hook', 'codex', 'SessionStart'])).out);
  assert.match(start.hookSpecificOutput.additionalContext, /Please run the test suite\./);
  assert.equal((await cli(aliHome, ['send', desktopAddr, 'All tests pass.', '--as', 'codex'])).code, 0);
  assert.match(await call(desktop, 'inbox_check', {}), /All tests pass\./);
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
  assert.match(st.out, /claude-desktop\s+ali\/claude-desktop-.* mcp yes · hooks n\/a/);

  const un = await cli(aliHome, ['uninstall', '--delete-mailboxes']);
  assert.equal(un.code, 0, un.out);
  assert.equal(JSON.parse(read(aliHome, '.claude', 'settings.json')).hooks, undefined);
  assert.doesNotMatch(read(aliHome, '.codex', 'config.toml'), /agent-inbox/);
  assert.equal(readFileSync(desktopConfig(aliHome), 'utf8').trim(), desktopBefore, 'the desktop app config is as it was');
  assert.ok(!existsSync(join(aliHome, '.agent-inbox', 'config.json')));
  assert.equal(relay.store.getAgent(config(bobHome).agents.gemini.address.split('@')[0])?.harness, 'gemini', 'bob is untouched');
});
