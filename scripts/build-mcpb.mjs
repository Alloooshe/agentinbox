#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * Builds the Claude desktop extension: dist/agent-inbox-<version>.mcpb.
 *
 * The bundle is the npm package as it would be published (npm pack), its production dependencies, and the
 * manifest from plugins/claude-desktop. The app runs it with its own Node, so nothing else is needed on the machine.
 * Run `npm run mcpb`, which builds first.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const MCPB = '@anthropic-ai/mcpb@2.1.2';
const root = resolve(import.meta.dirname, '..');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const manifest = JSON.parse(readFileSync(join(root, 'plugins/claude-desktop/manifest.json'), 'utf8'));
if (manifest.version !== pkg.version) {
  throw new Error(`manifest.json is ${manifest.version}, package.json is ${pkg.version}. Run: node scripts/sync-manifests.mjs`);
}

const shell = process.platform === 'win32';
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell });

const work = mkdtempSync(join(tmpdir(), 'agent-inbox-mcpb-'));
try {
  const tarball = run('npm', ['pack', '--silent', '--pack-destination', work], root).trim().split('\n').pop();
  run('tar', ['-xzf', join(work, tarball), '-C', work]);
  const stage = join(work, 'package');
  run('npm', ['install', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund', '--no-package-lock'], stage);
  copyFileSync(join(root, 'plugins/claude-desktop/manifest.json'), join(stage, 'manifest.json'));

  const out = join(root, 'dist', `agent-inbox-${pkg.version}.mcpb`);
  run('npx', ['-y', MCPB, 'validate', join(stage, 'manifest.json')], work);
  run('npx', ['-y', MCPB, 'pack', stage, out], work);

  // The checksum is also a second release asset. Gemini CLI installs an extension from a release's only
  // asset when there is exactly one, so a release that carried just the .mcpb would break the Gemini install.
  const sum = createHash('sha256').update(readFileSync(out)).digest('hex');
  writeFileSync(`${out}.sha256`, `${sum}  agent-inbox-${pkg.version}.mcpb\n`);
  console.log(`${out}\nsha256 ${sum}`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
