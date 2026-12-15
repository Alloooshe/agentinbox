#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * Writes the package name, the version and the default relay from package.json into every plugin file, so a
 * plugin always starts the npm version it was released with and offers the same relay as the code.
 * `npm version` runs it. With --check it changes nothing and fails if a file is out of date, which is what
 * the tests run.
 *
 * It owns the four hooks files completely. In the manifests it sets only the version, the start command
 * and the relay address.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const check = process.argv.includes('--check');
const read = (file) => JSON.parse(readFileSync(join(root, file), 'utf8'));
const pkg = read('package.json');
const relay = pkg.config.defaultRelay;

/** --prefer-offline: with an exact version the npx cache is always right, and a hook on every prompt takes 0.2s instead of 0.9s. */
const npx = ['-y', '--prefer-offline', `${pkg.name}@${pkg.version}`];
const server = (harness) => ({ command: 'npx', args: [...npx, 'mcp', '--agent', harness] });
/** `events` is [name, timeout] pairs, in the harness's own unit: seconds for Claude Code and Codex, milliseconds for Gemini CLI. */
const hooks = (harness, events) => ({
  hooks: Object.fromEntries(events.map(([event, timeout]) => [
    event,
    [{ hooks: [{ type: 'command', command: `npx ${npx.join(' ')} hook ${harness} ${event}`, timeout }] }],
  ])),
});

/** The first start of a session may have to download the package, so it gets longer than the hooks that run on every turn. */
const files = {
  '.claude-plugin/marketplace.json': (m) => { m.plugins[0].version = pkg.version; },
  'plugins/claude-code/.claude-plugin/plugin.json': (m) => {
    m.version = pkg.version;
    m.mcpServers['agent-inbox'] = server('claude');
  },
  'plugins/claude-code/hooks/hooks.json': () => hooks('claude', [['SessionStart', 30], ['UserPromptSubmit', 10], ['Stop', 10]]),

  'plugins/codex/.codex-plugin/plugin.json': (m) => { m.version = pkg.version; },
  'plugins/codex/.mcp.json': (m) => { m.mcpServers['agent-inbox'] = server('codex'); },
  'plugins/codex/hooks/hooks.json': () => hooks('codex', [['SessionStart', 30], ['UserPromptSubmit', 10], ['Stop', 10]]),

  // Gemini CLI reads these two at the repo root.
  'gemini-extension.json': (m) => {
    m.version = pkg.version;
    m.mcpServers['agent-inbox'] = server('gemini');
    m.settings[0].description = `The relay that keeps your agents' mailboxes. Start a local relay at ${relay} or enter your team’s relay address.`;
  },
  'hooks/hooks.json': () => hooks('gemini', [['SessionStart', 30_000], ['BeforeAgent', 10_000], ['AfterAgent', 10_000]]),

  // Antigravity's plugin has a folder to itself, and must: it runs a plugin's hooks from the plugin's folder, and npx
  // started next to this repo's package.json would run that folder, which has no build, instead of the published package.
  'plugins/antigravity/plugin.json': (m) => { m.version = pkg.version; },
  'plugins/antigravity/mcp_config.json': (m) => { m.mcpServers['agent-inbox'] = server('antigravity'); },
  // Named groups of plain handler lists, timeouts in seconds.
  'plugins/antigravity/hooks.json': () => ({
    'agent-inbox': Object.fromEntries([['SessionStart', 30], ['PreInvocation', 10], ['Stop', 10]].map(([event, timeout]) => [
      event,
      [{ type: 'command', command: `npx ${npx.join(' ')} hook antigravity ${event}`, timeout }],
    ])),
  }),

  // The desktop extension carries the code itself, so only its version and the relay its install dialog offers follow.
  'plugins/claude-desktop/manifest.json': (m) => {
    m.version = pkg.version;
    m.user_config.relay.default = relay;
  },
};

const stale = [];
for (const [file, edit] of Object.entries(files)) {
  const before = readFileSync(join(root, file), 'utf8');
  const json = JSON.parse(before);
  const after = JSON.stringify(edit(json) ?? json, null, 2) + '\n';
  if (after === before) continue;
  stale.push(file);
  if (!check) writeFileSync(join(root, file), after);
}

if (check && stale.length) {
  console.error(`Out of date with package.json (${pkg.name}@${pkg.version}):\n  ${stale.join('\n  ')}\nRun: node scripts/sync-manifests.mjs`);
  process.exit(1);
}
console.log(stale.length ? `Updated ${stale.length} file(s) to ${pkg.name}@${pkg.version}:\n  ${stale.join('\n  ')}` : `All plugin files are at ${pkg.name}@${pkg.version}.`);
