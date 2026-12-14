// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * The ways people install agent-inbox without a clone: through npx, and as a plugin for each harness.
 * The plugin files are plain JSON that each harness reads, so these tests check what they start and that
 * they all name the same package and version as package.json.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server, AddressInfo } from 'node:net';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { NPX_SPEC, PKG_NAME, PKG_VERSION } from '../src/core/pkg.js';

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

  // Without the plugin it is the server that `init` added.
  const without = await cli(home, ['claude'], { PATH: env.PATH });
  assert.match(without.out, /args: --dangerously-load-development-channels server:agent-inbox/);
});
