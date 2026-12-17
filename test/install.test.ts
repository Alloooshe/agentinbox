// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * The ways people install agent-inbox without a clone: through npx, and as a plugin for each harness.
 * The plugin files are plain JSON that each harness reads, so these tests check what they start and that
 * they all name the same package and version as package.json.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server, AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { NPX_SPEC, PKG_NAME, PKG_VERSION } from '../src/core/pkg.js';
import { CLAUDE_PLUGIN } from '../src/cli/init.js';
import { DEFAULT_RELAY } from '../src/mcp/setup.js';

const CLI = resolve('dist/src/cli/index.js');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let server: Server;
let relay: Relay;
let base: string;

before(async () => {
  relay = new Relay({ publicUrl: 'http://relay.test', openSignup: true, store: new MemoryStore() });
  server = (await relay.listen(0)) as Server;
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  (server as any).closeAllConnections?.();
  server.close();
  relay.store.close();
});

const newHome = () => mkdtempSync(join(tmpdir(), 'ai-install-'));

function cli(home: string, args: string[], extra: Record<string, string> = {}): Promise<{ code: number | null; out: string }> {
  const env: Record<string, string> = {};
  for (const [k, val] of Object.entries(process.env)) {
    if (val !== undefined && !k.startsWith('AGENT_INBOX') && !k.startsWith('npm_') && k !== 'CLAUDE_CONFIG_DIR') env[k] = val;
  }
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), PATH: '/usr/bin:/bin', ...extra },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => done({ code, out }));
  });
}

test('the package is ready to publish', () => {
  assert.equal(pkg.private, undefined);
  assert.deepEqual(pkg.bin, { 'agent-inbox': 'dist/src/cli/index.js' });
  assert.match(readFileSync(pkg.bin['agent-inbox'], 'utf8'), /^#!\/usr\/bin\/env node\n/);
  assert.ok(pkg.files.includes('dist/src'), 'ships the build, not the tests');
  assert.equal(pkg.engines.node, '>=22.13');
  assert.match(pkg.scripts.prepublishOnly, /npm run build/);
  assert.equal(NPX_SPEC, `${pkg.name}@${pkg.version}`);
});

test('init run through npx wires each harness through npx, since nothing is left on the PATH', async () => {
  const home = newHome();
  // npx sets npm_command=exec for what it runs.
  const npx = { npm_command: 'exec' };
  const init = await cli(home, ['init', 'codex', 'gemini', '--relay', base, '--owner', 'ali'], npx);
  assert.equal(init.code, 0, init.out);

  const start = `npx -y --prefer-offline ${PKG_NAME}@${PKG_VERSION}`;
  const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
  assert.ok(toml.includes(`command = "npx"\nargs = ["-y", "--prefer-offline", "${PKG_NAME}@${PKG_VERSION}", "mcp", "--agent", "codex"]`), toml);
  const codexHooks = JSON.parse(readFileSync(join(home, '.codex', 'hooks.json'), 'utf8')).hooks;
  assert.equal(codexHooks.Stop[0].hooks[0].command, `${start} hook codex Stop`);

  const gemini = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.deepEqual(gemini.mcpServers['agent-inbox'], { command: 'npx', args: ['-y', '--prefer-offline', `${PKG_NAME}@${PKG_VERSION}`, 'mcp', '--agent', 'gemini'] });
  assert.equal(gemini.hooks.AfterAgent[0].hooks[0].command, `${start} hook gemini AfterAgent`);

  // Running it again adds nothing, status counts the hooks, and uninstall takes them out.
  assert.equal((await cli(home, ['init', 'codex', 'gemini', '--relay', base], npx)).code, 0);
  assert.equal(JSON.parse(readFileSync(join(home, '.codex', 'hooks.json'), 'utf8')).hooks.Stop.length, 1);
  assert.match((await cli(home, ['status'])).out, /codex\s+ali\/codex-.* mcp yes · hooks 3/);
  assert.equal((await cli(home, ['uninstall'])).code, 0);
  assert.equal(JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8')).hooks, undefined);
  assert.doesNotMatch(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), /agent-inbox/);
});

test('update makes a harness that an older version wired start this one, and keeps the mailbox', async () => {
  const home = newHome();
  const npx = { npm_command: 'exec' };
  assert.equal((await cli(home, ['init', 'codex', 'gemini', 'claude-desktop', '--relay', base, '--owner', 'una'], npx)).code, 0);
  const files = [join(home, '.codex', 'config.toml'), join(home, '.codex', 'hooks.json'), join(home, '.gemini', 'settings.json')];
  const now = `${PKG_NAME}@${PKG_VERSION}`;
  const old = `${PKG_NAME}@0.0.9`;
  // What a machine set up by an older release looks like.
  for (const f of files) writeFileSync(f, readFileSync(f, 'utf8').replaceAll(now, old));
  const config = readFileSync(join(home, '.agent-inbox', 'config.json'), 'utf8');

  // A newer init leaves an entry that is already there alone: this is why there is an update.
  assert.equal((await cli(home, ['init', 'codex', 'gemini', '--relay', base], npx)).code, 0);
  assert.ok(readFileSync(files[0]!, 'utf8').includes(old) && !readFileSync(files[0]!, 'utf8').includes(now), 'init does not replace the old one');

  const dry = await cli(home, ['update', '--dry-run'], npx);
  assert.match(dry.out, /\[dry run\] Codex: take out agent-inbox's MCP server and hooks and add them again, started with: npx -y --prefer-offline /);
  assert.ok(readFileSync(files[0]!, 'utf8').includes(old), 'a dry run writes nothing');

  const update = await cli(home, ['update'], npx);
  assert.equal(update.code, 0, update.out);
  assert.match(update.out, new RegExp(`✓ Codex starts npx -y --prefer-offline ${now.replace(/[.@/]/g, '\\$&')}`));
  assert.match(update.out, /✓ Gemini CLI starts npx/);
  assert.match(update.out, /Restart your agent sessions so they start it\. Your mailboxes and settings are as they were\./);
  for (const f of files) {
    const text = readFileSync(f, 'utf8');
    assert.ok(!text.includes(old), `${f} still starts the old version`);
    assert.ok(text.includes(now), `${f} starts this version`);
  }
  const toml = readFileSync(files[0]!, 'utf8');
  assert.equal(toml.split('[mcp_servers.agent-inbox]').length, 2, 'one server, not two');
  for (const list of Object.values(json(files[1]!).hooks) as any[]) assert.equal(list.length, 1, 'one hook an event, not two');
  for (const list of Object.values(json(files[2]!).hooks) as any[]) assert.equal(list.length, 1);
  assert.equal(readFileSync(join(home, '.agent-inbox', 'config.json'), 'utf8'), config, 'the account and the mailboxes are untouched');
  assert.match((await cli(home, ['status'])).out, /codex\s+una\/codex-.* mcp yes · hooks 3/);

  // A harness with a mailbox and nothing of ours in its files has the plugin: update says how that is updated.
  assert.equal((await cli(home, ['uninstall', 'gemini'])).code, 0);
  const plugin = await cli(home, ['update', 'gemini'], npx);
  assert.match(plugin.out, /· Gemini CLI: nothing here was added by init or join\. If it has the plugin or extension, update it there: gemini extensions update agent-inbox\n  How each tool updates a plugin: https:\/\/github\.com\/Alloooshe\/agentinbox\/blob\/main\/docs\/GUIDE\.md#update/);
  assert.doesNotMatch(plugin.out, /Restart/);
  assert.match((await cli(newHome(), ['update'])).out, /Nothing to update: no agent tool on this machine has agent-inbox\. Start with: agent-inbox join <invite link>/);
  assert.match((await cli(home, ['update', 'nope'])).out, /Unknown harness "nope"/);
});

/** A stand-in for Claude Code's `claude mcp add|remove`, which keeps user-scope servers in ~/.claude.json. `refuse` makes one of them fail. */
function fakeClaude(home: string, refuse?: 'remove' | 'add'): string {
  const bin = join(home, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const file = path.join(process.env.HOME, '.claude.json');
const a = process.argv.slice(2);
const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; } };
if (a[0] !== 'mcp' || a[1] === ${JSON.stringify(refuse ?? 'never')}) { console.error('claude: refused'); process.exit(1); }
const s = read(); s.mcpServers ??= {};
if (a[1] === 'remove') delete s.mcpServers['agent-inbox'];
if (a[1] === 'add') {
  if (s.mcpServers['agent-inbox']) { console.error('MCP server agent-inbox already exists'); process.exit(1); }
  const cmd = a.slice(a.indexOf('--') + 1);
  s.mcpServers['agent-inbox'] = { type: 'stdio', command: cmd[0], args: cmd.slice(1) };
}
fs.writeFileSync(file, JSON.stringify(s));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  return `${bin}:/usr/bin:/bin`;
}

test('update on Claude Code goes through its own CLI, and says so when that refuses', { skip: process.platform === 'win32' }, async () => {
  const home = newHome();
  const env = { npm_command: 'exec', PATH: fakeClaude(home), CLAUDE_CONFIG_DIR: join(home, 'none') };
  assert.equal((await cli(home, ['init', 'claude', '--relay', base, '--owner', 'vic'], env)).code, 0);
  const now = `${PKG_NAME}@${PKG_VERSION}`;
  const server = () => json(join(home, '.claude.json')).mcpServers['agent-inbox'];
  assert.deepEqual(server().args, ['-y', '--prefer-offline', now, 'mcp', '--agent', 'claude']);

  // As an older release left it: the server and the three hooks all start 0.0.9.
  const settings = join(home, '.claude', 'settings.json');
  for (const f of [join(home, '.claude.json'), settings]) writeFileSync(f, readFileSync(f, 'utf8').replaceAll(now, `${PKG_NAME}@0.0.9`));
  const ok = await cli(home, ['update'], env);
  assert.equal(ok.code, 0, ok.out);
  assert.match(ok.out, /✓ Claude Code starts npx -y --prefer-offline /);
  assert.deepEqual(server().args, ['-y', '--prefer-offline', now, 'mcp', '--agent', 'claude']);
  const hooks = json(settings).hooks;
  for (const e of ['SessionStart', 'UserPromptSubmit', 'Stop']) {
    assert.equal(hooks[e].length, 1, `${e}: one hook, not two`);
    assert.equal(hooks[e][0].hooks[0].command, `npx -y --prefer-offline ${now} hook claude ${e}`);
  }

  // Claude Code refuses to take the old server out: the old one is still there, and update must not call that done.
  writeFileSync(join(home, '.claude.json'), readFileSync(join(home, '.claude.json'), 'utf8').replaceAll(now, `${PKG_NAME}@0.0.9`));
  const refused = await cli(home, ['update'], { ...env, PATH: fakeClaude(home, 'remove') });
  assert.equal(refused.code, 1, refused.out);
  assert.match(refused.out, /! Claude Code was not updated: it still starts "npx -y --prefer-offline @alloooshe\/agent-inbox@0\.0\.9 mcp --agent claude"\./);
  assert.match(refused.out, /Do it by hand: claude mcp remove --scope user agent-inbox; claude mcp add --scope user agent-inbox -- npx -y --prefer-offline /);
  assert.doesNotMatch(refused.out, /✓ Claude Code/);
  assert.doesNotMatch(refused.out, /Restart your agent sessions/);
});

test('update tells a Claude Code plugin whose marketplace reads the archived repo to add it again from the new one', { skip: process.platform === 'win32' }, async () => {
  const home = newHome();
  const claudeDir = join(home, 'claude-config');
  mkdirSync(join(claudeDir, 'plugins'), { recursive: true });
  writeFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'agent-inbox@agent-inbox': [{ scope: 'user' }] } }));
  const env = { CLAUDE_CONFIG_DIR: claudeDir, PATH: fakeClaude(home) };
  assert.equal((await cli(home, ['init', 'claude', '--relay', base, '--owner', 'wes'], env)).code, 0);

  const market = (repo: string) => writeFileSync(join(claudeDir, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'agent-inbox': { source: { source: 'github', repo } } }));
  market('Alloooshe/agentinbox');
  assert.match((await cli(home, ['update'], env)).out, /· Claude Code: nothing here was added by init or join\. If it has the plugin or extension, update it there: claude plugin marketplace update agent-inbox && claude plugin update agent-inbox@agent-inbox\n/);
  market('Alloooshe/agent-inbox');
  assert.match((await cli(home, ['update'], env)).out, /update it there: claude plugin marketplace remove agent-inbox && claude plugin marketplace add Alloooshe\/agentinbox && claude plugin install agent-inbox@agent-inbox \(its marketplace still reads Alloooshe\/agent-inbox, which no longer gets new versions\)/);
});

test('installed the usual way, init still wires the plain agent-inbox command', async () => {
  const home = newHome();
  assert.equal((await cli(home, ['init', 'gemini', '--relay', base, '--owner', 'bea'])).code, 0);
  const gemini = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
  assert.deepEqual(gemini.mcpServers['agent-inbox'], { command: 'agent-inbox', args: ['mcp', '--agent', 'gemini'] });
  assert.equal(gemini.hooks.SessionStart[0].hooks[0].command, 'agent-inbox hook gemini SessionStart');
});

test('with the Claude Code plugin installed, init only makes the mailbox and `agent-inbox claude` names the plugin channel', { skip: process.platform === 'win32' }, async () => {
  const home = newHome();
  const claudeDir = join(home, 'claude-config');
  mkdirSync(join(claudeDir, 'plugins'), { recursive: true });
  writeFileSync(join(claudeDir, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'agent-inbox@agent-inbox': [{ scope: 'user' }] } }));
  // A stand-in for Claude Code that prints how it was started.
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'claude'), '#!/bin/sh\necho "args: $*"\necho "channel: $AGENT_INBOX_CHANNEL"\n');
  chmodSync(join(bin, 'claude'), 0o755);
  const env = { CLAUDE_CONFIG_DIR: claudeDir, PATH: `${bin}:/usr/bin:/bin` };

  const init = await cli(home, ['init', 'claude', '--relay', base, '--owner', 'cy'], env);
  assert.equal(init.code, 0, init.out);
  assert.match(init.out, /plugin, which brings the MCP server and the hooks: nothing to add/);
  assert.doesNotMatch(init.out, /args: mcp add/, 'no second MCP server');
  assert.match(init.out, /✓ claude: cy\/claude-/);
  assert.match((await cli(home, ['status'], env)).out, /claude\s+cy\/claude-.* mcp no · hooks 0 · plugin yes/);

  const withPlugin = await cli(home, ['claude', '--model', 'x'], env);
  assert.match(withPlugin.out, /args: --dangerously-load-development-channels plugin:agent-inbox@agent-inbox --model x/);
  assert.match(withPlugin.out, /channel: 1/);

  // Plugin and `init` wiring together: two servers would follow one mailbox and mail would be lost, so it refuses.
  writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { 'agent-inbox': { command: 'agent-inbox', args: ['mcp', '--agent', 'claude'] } } }));
  const both = await cli(home, ['claude'], env);
  assert.notEqual(both.code, 0);
  assert.match(both.out, /Run `agent-inbox uninstall claude` first/);
  assert.doesNotMatch(both.out, /args:/, 'Claude Code was not started');
  assert.match((await cli(home, ['status'], env)).out, /tools and hooks run twice/);
  writeFileSync(join(home, '.claude.json'), '{}');

  // Without the plugin it is the server that `init` added.
  const without = await cli(home, ['claude'], { PATH: env.PATH });
  assert.match(without.out, /args: --dangerously-load-development-channels server:agent-inbox/);
});

// ---------------------------------------------------------------- the plugin files

const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const NPX = ['-y', '--prefer-offline', NPX_SPEC];

/** Every `hook <harness> <event>` a hooks file declares. */
function declaredHooks(file: string): { harness: string; event: string; command: string }[] {
  return Object.entries<any[]>(json(file).hooks).flatMap(([event, groups]) =>
    groups.flatMap((g) => g.hooks.map((h: any) => ({ event, command: h.command as string, harness: h.command.match(/ hook (\S+) /)?.[1] ?? '' }))));
}

test('every plugin file carries the name and version from package.json', () => {
  const r = spawnSync(process.execPath, ['scripts/sync-manifests.mjs', '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const file of ['plugins/claude-code/.claude-plugin/plugin.json', 'plugins/codex/.codex-plugin/plugin.json', 'gemini-extension.json', 'plugins/antigravity/plugin.json', 'plugins/claude-desktop/manifest.json']) {
    assert.equal(json(file).version, pkg.version, file);
  }
});

test('no plugin starts the package called plain "agent-inbox" on npm, which is someone else\'s', () => {
  assert.notEqual(PKG_NAME, 'agent-inbox');
  const files = [
    'plugins/claude-code/.claude-plugin/plugin.json', 'plugins/claude-code/hooks/hooks.json',
    'plugins/codex/.mcp.json', 'plugins/codex/hooks/hooks.json', 'gemini-extension.json', 'hooks/hooks.json',
    'plugins/antigravity/mcp_config.json', 'plugins/antigravity/hooks.json',
  ];
  for (const file of files) {
    const starts = readFileSync(file, 'utf8').match(/"npx[^\n]*|"-y",[^\]]*\]/g) ?? [];
    assert.ok(starts.length, `${file} starts something through npx`);
    assert.ok(readFileSync(file, 'utf8').includes(NPX_SPEC), file);
    assert.doesNotMatch(readFileSync(file, 'utf8'), /[" ]agent-inbox(@[\d.]+)?[" ] ?(mcp|hook)|"agent-inbox(@[\d.]+)?",\s*"(mcp|hook)"/, file);
  }
});

test('the Claude Code plugin: marketplace at the repo root, MCP server, hooks and channel', () => {
  const market = json('.claude-plugin/marketplace.json');
  const entry = market.plugins[0];
  const plugin = json(join(entry.source, '.claude-plugin', 'plugin.json'));
  assert.equal(`${plugin.name}@${market.name}`, CLAUDE_PLUGIN, 'the id that `agent-inbox claude` and `init` look for');
  assert.equal(entry.name, plugin.name);
  assert.deepEqual(plugin.mcpServers['agent-inbox'], { command: 'npx', args: [...NPX, 'mcp', '--agent', 'claude'] });
  assert.deepEqual(plugin.channels.map((c: any) => c.server), ['agent-inbox'], 'the channel is the MCP server');
  const hooks = declaredHooks(join(entry.source, 'hooks', 'hooks.json'));
  assert.deepEqual(hooks.map((h) => `${h.harness} ${h.event}`), ['claude SessionStart', 'claude UserPromptSubmit', 'claude Stop']);
});

test('the Gemini CLI extension: manifest and hooks at the repo root, the relay asked at install', () => {
  const ext = json('gemini-extension.json');
  assert.equal(ext.name, 'agent-inbox');
  assert.deepEqual(ext.mcpServers['agent-inbox'], { command: 'npx', args: [...NPX, 'mcp', '--agent', 'gemini'] });
  // Gemini CLI passes an extension only the variables its settings name.
  assert.deepEqual(ext.settings.map((s: any) => s.envVar), ['AGENT_INBOX_RELAY']);
  assert.deepEqual(declaredHooks('hooks/hooks.json').map((h) => `${h.harness} ${h.event}`), ['gemini SessionStart', 'gemini BeforeAgent', 'gemini AfterAgent']);
});

test('the Codex plugin: its own marketplace file, so Codex does not pick up the Claude Code plugin', () => {
  const market = json('.agents/plugins/marketplace.json');
  const dir = market.plugins[0].source.path;
  assert.equal(dir, './plugins/codex');
  const plugin = json(join(dir, '.codex-plugin', 'plugin.json'));
  assert.equal(plugin.name, market.plugins[0].name);
  assert.deepEqual(json(join(dir, plugin.mcpServers)).mcpServers['agent-inbox'], { command: 'npx', args: [...NPX, 'mcp', '--agent', 'codex'] });
  // Codex finds hooks/hooks.json in a plugin by itself.
  assert.equal(plugin.hooks, undefined);
  assert.deepEqual(declaredHooks(join(dir, 'hooks', 'hooks.json')).map((h) => `${h.harness} ${h.event}`), ['codex SessionStart', 'codex UserPromptSubmit', 'codex Stop']);
});

test('every hook a plugin declares delivers waiting mail in that harness\'s own format', async () => {
  const home = newHome();
  assert.equal((await cli(home, ['init', 'claude', 'codex', 'gemini', 'claude-desktop', '--relay', base, '--owner', 'dee'])).code, 0);
  const declared = ['plugins/claude-code/hooks/hooks.json', 'plugins/codex/hooks/hooks.json', 'hooks/hooks.json'].flatMap(declaredHooks);
  assert.equal(declared.length, 9);
  for (const { harness, event, command } of declared) {
    const text = `mail for ${harness} at ${event}`;
    const host = JSON.parse(readFileSync(join(home, '.agent-inbox', 'config.json'), 'utf8')).agents[harness].address.split('@')[0];
    assert.equal((await cli(home, ['send', host, text, '--as', 'claude-desktop'])).code, 0);
    // The plugin's own words after the package name, run against this build.
    const args = command.slice(command.indexOf(NPX_SPEC) + NPX_SPEC.length).trim().split(' ');
    const out = JSON.parse((await cli(home, args)).out);
    const delivered = out.hookSpecificOutput?.additionalContext ?? out.reason;
    assert.match(delivered, new RegExp(text), command);
    if (out.hookSpecificOutput) assert.equal(out.hookSpecificOutput.hookEventName, event);
    else assert.equal(out.decision, harness === 'gemini' ? 'deny' : 'block');
  }
});

test('the Claude desktop extension: the manifest asks for the relay and invite, and its server sets itself up from the answers', async () => {
  const m = json('plugins/claude-desktop/manifest.json');
  assert.equal(m.user_config.relay.default, DEFAULT_RELAY);
  assert.equal(m.user_config.relay.required, true);
  assert.equal(m.user_config.invite.required, false);
  assert.equal(m.hooks, undefined, 'the app has no hooks');
  assert.ok(existsSync(m.server.entry_point), 'the entry point is in the package');
  assert.deepEqual(m.tools.map((t: any) => t.name).sort(), ['inbox_check', 'inbox_reply', 'inbox_send', 'inbox_wait', 'inbox_whoami']);

  // What the app does on install: fill the manifest's variables with the dialog's answers and start the server.
  // The user typed a relay and left the invite empty.
  const answers: Record<string, string> = { relay: base, invite: '' };
  const fill = (s: string) => s.replaceAll('${__dirname}', process.cwd()).replace(/\$\{user_config\.(\w+)\}/g, (_, k) => answers[k] ?? '');
  const home = newHome();
  const env: Record<string, string> = { PATH: '/usr/bin:/bin', HOME: home, USERPROFILE: home, AGENT_INBOX_OWNER: 'eve' };
  for (const [k, v] of Object.entries<string>(m.server.mcp_config.env)) env[k] = fill(v);
  assert.equal(m.server.mcp_config.command, 'node');
  const client = new Client({ name: 'desktop-app', version: '0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: m.server.mcp_config.args.map(fill), env }));
  try {
    const r = (await client.callTool({ name: 'inbox_whoami', arguments: {} })) as { content: { text: string }[] };
    assert.match(r.content[0]!.text, /Address: eve\/claude-desktop-/);
    assert.match(client.getInstructions()!, /not set up on this machine yet/, 'it started with no config');
  } finally {
    await client.close();
  }
});
