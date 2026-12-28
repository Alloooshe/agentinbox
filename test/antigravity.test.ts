// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * Antigravity (Google's agent, CLI `agy`): its plugin in plugins/antigravity, its hooks, and `init`, `status`
 * and `uninstall` for the `antigravity` harness.
 *
 * Antigravity differs from the other harnesses in three ways these tests pin down:
 *   - it parses a hook's answer strictly, and one unknown key drops the whole answer;
 *   - PreInvocation runs before every model call and hooks run inside subagents;
 *   - its hooks file holds named groups that other tools share.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync, chmodSync, existsSync, cpSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Server, AddressInfo } from 'node:net';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { NPX_SPEC } from '../src/core/pkg.js';
import { HANDLING } from '../src/client.js';

const CLI = resolve('dist/src/cli/index.js');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const NPX = ['-y', '--prefer-offline', NPX_SPEC];
const json = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
const PLUGIN = 'plugins/antigravity';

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

const newHome = () => mkdtempSync(join(tmpdir(), 'ai-agy-'));
const configDir = (home: string) => join(home, '.gemini', 'config');

/** Runs the CLI in its own home. `input` is what the harness would write to a hook's stdin. */
function cli(home: string, args: string[], opts: { input?: string; env?: Record<string, string> } = {}): Promise<{ code: number | null; out: string }> {
  const env: Record<string, string> = {};
  for (const [k, val] of Object.entries(process.env)) {
    if (val !== undefined && !k.startsWith('AGENT_INBOX') && !k.startsWith('npm_') && k !== 'CLAUDE_CONFIG_DIR') env[k] = val;
  }
  return new Promise((done) => {
    const child = spawn(process.execPath, [CLI, ...args], {
      env: { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), PATH: '/usr/bin:/bin', ...opts.env },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => done({ code, out }));
    child.stdin.end(opts.input ?? '');
  });
}

const hook = async (home: string, event: string, input: Record<string, unknown> = {}) =>
  JSON.parse((await cli(home, ['hook', 'antigravity', event], { input: JSON.stringify(input) })).out);

/** A home with an Antigravity mailbox and a second mailbox to write to it from. */
async function homeWithMail(owner: string) {
  const home = newHome();
  assert.equal((await cli(home, ['init', 'antigravity', 'claude-desktop', '--relay', base, '--owner', owner])).code, 0);
  const to = json(join(home, '.agent-inbox', 'config.json')).agents.antigravity.address.split('@')[0];
  const send = async (text: string) => assert.equal((await cli(home, ['send', to, text, '--as', 'claude-desktop'])).code, 0);
  return { home, send };
}

test('the Antigravity plugin: a folder of its own with the manifest, the MCP server and the hooks', () => {
  const manifest = json(join(PLUGIN, 'plugin.json'));
  assert.equal(manifest.name, 'agent-inbox');
  assert.equal(manifest.version, pkg.version);
  // The manifest's schema allows no other fields.
  const allowed = ['$schema', 'name', 'displayName', 'description', 'version', 'logo', 'suggestedPrompts', 'skills', 'disabled', 'author', 'homepage', 'repository', 'license', 'keywords', 'extensions'];
  assert.deepEqual(Object.keys(manifest).filter((k) => !allowed.includes(k)), []);
  assert.ok(manifest.suggestedPrompts.length <= 3, 'Antigravity shows three prompts at most');

  // Its own mailbox, not Gemini CLI's.
  assert.deepEqual(json(join(PLUGIN, 'mcp_config.json')), { mcpServers: { 'agent-inbox': { command: 'npx', args: [...NPX, 'mcp', '--agent', 'antigravity'] } } });
  // Antigravity calls a plugin's tool mcp_<plugin>_<server>_<tool>, and drops one whose name is over 64 characters.
  for (const tool of json('plugins/claude-desktop/manifest.json').tools) {
    assert.ok(`mcp_${manifest.name}_agent-inbox_${tool.name}`.length <= 64, tool.name);
  }

  const hooks = json(join(PLUGIN, 'hooks.json'));
  assert.deepEqual(Object.keys(hooks), ['agent-inbox'], 'one named group');
  assert.deepEqual(Object.keys(hooks['agent-inbox']), ['SessionStart', 'PreInvocation', 'Stop']);
  for (const [event, list] of Object.entries<any[]>(hooks['agent-inbox'])) {
    assert.deepEqual(list, [{ type: 'command', command: `npx ${NPX.join(' ')} hook antigravity ${event}`, timeout: event === 'SessionStart' ? 30 : 10 }]);
  }
  assert.equal(spawnSync(process.execPath, ['scripts/sync-manifests.mjs', '--check'], { encoding: 'utf8' }).status, 0);
});

test('the plugin folder holds only the plugin, so npx starts the published package from it', () => {
  // Antigravity runs a plugin's hooks with the plugin's folder as the working directory. npx started in a folder whose
  // package.json names the package it was asked for runs that folder instead of the published package, and an
  // installed copy of this repo has no build. So the plugin must not sit next to package.json, at the repo root.
  assert.deepEqual(readdirSync(PLUGIN).sort(), ['hooks.json', 'mcp_config.json', 'plugin.json']);
  assert.ok(!existsSync('.antigravity-plugin') && !existsSync('plugin.json'), 'no Antigravity manifest at the repo root');
});

test('the hooks answer in Antigravity\'s strict format, with nothing but {} when there is nothing to say', async () => {
  const { home, send } = await homeWithMail('ana');
  assert.deepEqual(await hook(home, 'SessionStart'), {}, 'no mail');

  await send('quarterly numbers are in');
  const start = await hook(home, 'SessionStart', { conversationId: 'c1', rootConversationId: 'c1' });
  assert.deepEqual(Object.keys(start), ['injectSteps'], 'an unknown top-level key would void the answer');
  assert.deepEqual(Object.keys(start.injectSteps[0]), ['systemMessage']);
  assert.deepEqual(Object.keys(start.injectSteps[0].systemMessage), ['systemMessage'], 'a nested object, not a plain string');
  assert.match(start.injectSteps[0].systemMessage.systemMessage, /quarterly numbers are in/);
  assert.ok(start.injectSteps[0].systemMessage.systemMessage.includes(HANDLING.attended), 'a new mailbox is attended');
  assert.deepEqual(await hook(home, 'SessionStart'), {}, 'delivered once');

  await send('second note');
  const stop = await hook(home, 'Stop', { terminationReason: 'NO_TOOL_CALL', continuationActive: false });
  assert.deepEqual(Object.keys(stop), ['decision', 'reason']);
  assert.equal(stop.decision, 'continue');
  assert.match(stop.reason, /second note/);

  assert.equal((await cli(home, ['mode', 'antigravity', 'unattended'])).code, 0);
  await send('third note');
  const turn = await hook(home, 'PreInvocation', { invocationNum: 0 });
  assert.ok(turn.injectSteps[0].systemMessage.systemMessage.includes(HANDLING.unattended), 'the mode is read at each delivery');
});

test('mail waits for the start of a turn, a finished turn and the user\'s own conversation', async () => {
  const { home, send } = await homeWithMail('ben');
  await send('only for the main conversation');

  // PreInvocation runs before every model call. Only the first one of a turn carries mail.
  assert.deepEqual(await hook(home, 'PreInvocation', { invocationNum: 1 }), {});
  assert.deepEqual(await hook(home, 'PreInvocation', { invocationNum: 7 }), {});
  // Stop also runs when the user cancels, on an error and at a limit. None of those should start the agent again.
  for (const terminationReason of ['USER_CANCELED', 'ERROR', 'MAX_INVOCATIONS', 'MAX_FORCED_INVOCATIONS', 'MAX_TOKEN_BUDGET_EXCEEDED']) {
    assert.deepEqual(await hook(home, 'Stop', { terminationReason }), {}, terminationReason);
  }
  // A subagent has its own conversation. Mail given to it would be marked read and never reach the user.
  for (const event of ['SessionStart', 'PreInvocation', 'Stop']) {
    assert.deepEqual(await hook(home, event, { conversationId: 'child', rootConversationId: 'parent', invocationNum: 0, terminationReason: 'NO_TOOL_CALL' }), {}, event);
  }
  // An event Antigravity has that we do not use.
  assert.equal((await cli(home, ['hook', 'antigravity', 'PostInvocation'], { input: '{}' })).out, '');

  const turn = await hook(home, 'PreInvocation', { conversationId: 'parent', rootConversationId: 'parent', invocationNum: 0 });
  assert.match(turn.injectSteps[0].systemMessage.systemMessage, /only for the main conversation/, 'still unread after all of the above');
});

test('a hook that cannot deliver still prints {}, so Antigravity never logs a broken hook', async () => {
  // No mailbox on this machine. A new turn says so, once: see down.test.ts.
  for (const event of ['SessionStart', 'Stop']) {
    const r = await cli(newHome(), ['hook', 'antigravity', event], { input: '{}' });
    assert.deepEqual([r.code, r.out.trim()], [0, '{}'], event);
  }
  // The relay is down, and Antigravity's Stop answer has no room to say so.
  const { home } = await homeWithMail('cal');
  const file = join(home, '.agent-inbox', 'config.json');
  writeFileSync(file, JSON.stringify({ ...json(file), relay: 'http://127.0.0.1:9' }));
  const down = await cli(home, ['hook', 'antigravity', 'Stop'], { input: 'not json' });
  assert.deepEqual([down.code, down.out.trim()], [0, '{}']);
});

test('init writes its own group into Antigravity\'s shared hooks file, and uninstall takes only that group out', async () => {
  const home = newHome();
  const dir = configDir(home);
  mkdirSync(dir, { recursive: true });
  // What a real install looks like: Antigravity creates mcp_config.json empty, and another tool has hooks there.
  writeFileSync(join(dir, 'mcp_config.json'), '\n');
  const others = { cmux: { Stop: [{ command: 'echo {}' }], PreInvocation: [{ command: 'echo {}' }] } };
  writeFileSync(join(dir, 'hooks.json'), JSON.stringify(others));

  const init = await cli(home, ['init', 'antigravity', '--relay', base, '--owner', 'dov']);
  assert.equal(init.code, 0, init.out);
  assert.match(init.out, /✓ antigravity: dov\/antigravity-/);
  assert.deepEqual(json(join(dir, 'mcp_config.json')), { mcpServers: { 'agent-inbox': { command: 'agent-inbox', args: ['mcp', '--agent', 'antigravity'] } } });
  const hooks = json(join(dir, 'hooks.json'));
  assert.deepEqual(hooks.cmux, others.cmux, 'the other tool\'s group is untouched');
  // Named groups of plain handler lists, timeout in seconds: not the { hooks: [{ hooks: [...] }] } shape of the other harnesses.
  assert.deepEqual(hooks['agent-inbox'], {
    SessionStart: [{ type: 'command', command: 'agent-inbox hook antigravity SessionStart', timeout: 10 }],
    PreInvocation: [{ type: 'command', command: 'agent-inbox hook antigravity PreInvocation', timeout: 10 }],
    Stop: [{ type: 'command', command: 'agent-inbox hook antigravity Stop', timeout: 10 }],
  });
  assert.equal(hooks.hooks, undefined);
  assert.match((await cli(home, ['status'])).out, /antigravity +dov\/antigravity-\S+ · unread 0 · mode attended · mcp yes · hooks 3/);

  // Safe to run again.
  const once = readFileSync(join(dir, 'hooks.json'), 'utf8') + readFileSync(join(dir, 'mcp_config.json'), 'utf8');
  assert.equal((await cli(home, ['init', 'antigravity', '--relay', base])).code, 0);
  assert.equal(readFileSync(join(dir, 'hooks.json'), 'utf8') + readFileSync(join(dir, 'mcp_config.json'), 'utf8'), once);

  assert.equal((await cli(home, ['uninstall', 'antigravity'])).code, 0);
  assert.deepEqual(json(join(dir, 'hooks.json')), others);
  assert.deepEqual(json(join(dir, 'mcp_config.json')), { mcpServers: {} });
  assert.match((await cli(home, ['status'])).out, /mcp no · hooks 0/);
});

test('uninstall leaves a group called agent-inbox alone when it is not the one init wrote', async () => {
  const home = newHome();
  mkdirSync(configDir(home), { recursive: true });
  const theirs = { 'agent-inbox': { Stop: [{ command: 'some-other-tool --stop' }] } };
  writeFileSync(join(configDir(home), 'hooks.json'), JSON.stringify(theirs));
  assert.equal((await cli(home, ['uninstall', 'antigravity'])).code, 0);
  assert.deepEqual(json(join(configDir(home), 'hooks.json')), theirs);
});

test('with the plugin installed, init adds the mailbox and nothing else', async () => {
  const home = newHome();
  // What `agy plugin install` leaves behind: the plugin's files under plugins/<name>.
  cpSync(PLUGIN, join(configDir(home), 'plugins', 'agent-inbox'), { recursive: true });

  const init = await cli(home, ['init', 'antigravity', '--relay', base, '--owner', 'eli']);
  assert.equal(init.code, 0, init.out);
  assert.match(init.out, /Antigravity has the agent-inbox plugin/);
  assert.ok(!existsSync(join(configDir(home), 'hooks.json')), 'no second set of hooks');
  assert.ok(!existsSync(join(configDir(home), 'mcp_config.json')), 'no second server');
  assert.match((await cli(home, ['status'])).out, /antigravity +eli\/antigravity-\S+ .* mcp no · hooks 0 · plugin yes/);
});

test('the Gemini CLI extension that agy converted is not taken for the Antigravity plugin', async () => {
  const home = newHome();
  const plugin = join(configDir(home), 'plugins', 'agent-inbox');
  mkdirSync(plugin, { recursive: true });
  // `agy plugin install <repo>` without the plugin's folder, and `agy plugin import gemini`, turn gemini-extension.json
  // into this: Gemini CLI's mailbox, not Antigravity's.
  writeFileSync(join(plugin, 'mcp_config.json'), JSON.stringify({ mcpServers: { 'agent-inbox': { command: 'npx', args: [...NPX, 'mcp', '--agent', 'gemini'] } } }));
  const init = await cli(home, ['init', 'antigravity', '--relay', base, '--owner', 'fay']);
  assert.equal(init.code, 0, init.out);
  assert.doesNotMatch(init.out, /has the agent-inbox plugin/);
  assert.ok(json(join(configDir(home), 'mcp_config.json')).mcpServers['agent-inbox'].args.includes('antigravity'));
});

test('init with no harness named finds Antigravity by its CLI, agy', async () => {
  const home = newHome();
  const bin = join(home, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'agy'), '#!/bin/sh\nexit 0\n');
  chmodSync(join(bin, 'agy'), 0o755);
  const init = await cli(home, ['init', '--relay', base, '--owner', 'gus'], { env: { PATH: `${bin}:/usr/bin:/bin` } });
  assert.equal(init.code, 0, init.out);
  assert.match(init.out, /✓ antigravity: gus\/antigravity-/);
  assert.deepEqual(Object.keys(json(join(home, '.agent-inbox', 'config.json')).agents), ['antigravity']);
});

/** The real CLI, where this machine has it. It only reads the folder: nothing is installed. */
const agy = spawnSync('which', ['agy'], { encoding: 'utf8' }).stdout.trim();

test('Antigravity\'s own validator reads the folder as a native plugin with one MCP server and one hook group', { skip: !agy && 'agy is not installed' }, () => {
  const r = spawnSync(agy, ['plugin', 'validate', '--json', resolve(PLUGIN)], { encoding: 'utf8', env: { ...process.env, HOME: newHome() } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(r.stdout);
  assert.equal(report.manifest, 'plugin.json');
  assert.equal(report.name, 'agent-inbox');
  assert.equal(report.components.mcpServers, 1);
  assert.equal(report.components.hooks, 1);
  // agy updates itself and may add notes of its own, so this asks only that it finds nothing wrong.
  assert.deepEqual(report.findings.filter((f: any) => f.severity === 'error' || f.severity === 'warning'), []);
});
