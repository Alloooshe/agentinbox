// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * The pip package and the Homebrew formula. Both carry the npm package, so what is tested here is where they meet
 * this code: the command `init` writes into an agent tool's config when the pip package started it, and the formula
 * the generator writes. Building the wheel needs Python and the network, so `npm run wheel` checks its own result.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Server, AddressInfo } from 'node:net';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { launcher } from '../src/cli/init.js';
import { NPX_SPEC } from '../src/core/pkg.js';

const CLI = resolve('dist/src/cli/index.js');
const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const tmp = () => mkdtempSync(join(tmpdir(), 'ai-packaging-'));

/** A file that stands for the script pip installs, e.g. ~/.local/bin/agent-inbox. */
function script(dir = tmp()): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, 'agent-inbox');
  writeFileSync(file, '#!/bin/sh\n', { mode: 0o755 });
  return file;
}

/** Runs `fn` with these variables and puts the old ones back. undefined takes a variable away. */
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => T): T {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  const set = (all: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(all)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  set(vars);
  try { return fn(); } finally { set(old); }
}

describe('the command a harness is told to start', () => {
  const npx = ['npx', '-y', '--prefer-offline', NPX_SPEC];

  test('is the pip package\'s own script when that started the CLI', () => {
    const own = script();
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: own, npm_command: undefined }, () => launcher()), [own]);
    // It is what is running, so it goes before npx even inside something npx started.
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: own, npm_command: 'exec' }, () => launcher()), [own]);
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: own, npm_command: undefined }, () => launcher('/opt/bin/agent-inbox')), ['/opt/bin/agent-inbox'], '--bin still decides');
  });

  test('is not a path with a space in it, which a hook\'s command line cannot hold', () => {
    const spaced = script(join(tmp(), 'my tools'));
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: spaced, npm_command: undefined }, () => launcher()), ['agent-inbox']);
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: spaced, npm_command: 'exec' }, () => launcher()), npx);
  });

  test('is not a file that is not there', () => {
    const gone = join(tmp(), 'agent-inbox');
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: gone, npm_command: undefined }, () => launcher()), ['agent-inbox']);
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: gone, npm_command: 'exec' }, () => launcher()), npx);
    assert.deepEqual(withEnv({ AGENT_INBOX_LAUNCHER: '', npm_command: undefined }, () => launcher()), ['agent-inbox']);
  });
});

describe('set up from the pip package', () => {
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

  function cli(home: string, args: string[], extra: Record<string, string>): Promise<{ code: number | null; out: string }> {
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

  test('init wires each harness to that script, and update finds nothing to change', async () => {
    const home = tmp();
    const own = script();
    const pip = { AGENT_INBOX_LAUNCHER: own };
    const init = await cli(home, ['init', 'codex', 'gemini', '--relay', base, '--owner', 'pia'], pip);
    assert.equal(init.code, 0, init.out);

    const toml = readFileSync(join(home, '.codex', 'config.toml'), 'utf8');
    assert.ok(toml.includes(`command = ${JSON.stringify(own)}\nargs = ["mcp", "--agent", "codex"]`), toml);
    assert.equal(JSON.parse(readFileSync(join(home, '.codex', 'hooks.json'), 'utf8')).hooks.Stop[0].hooks[0].command, `${own} hook codex Stop`);
    const gemini = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8'));
    assert.deepEqual(gemini.mcpServers['agent-inbox'], { command: own, args: ['mcp', '--agent', 'gemini'] });

    // The path names no version, so after `pip install --upgrade` the harness already starts the new one.
    const update = await cli(home, ['update'], pip);
    assert.equal(update.code, 0, update.out);
    assert.equal(readFileSync(join(home, '.codex', 'config.toml'), 'utf8'), toml);
  });
});

describe('the pip package', () => {
  const pyproject = readFileSync('packaging/pypi/pyproject.toml', 'utf8');
  const field = (name: string) => pyproject.match(new RegExp(`^${name} = "(.*)"$`, 'm'))?.[1];

  test('has the npm package\'s license and description, and no version of its own', () => {
    assert.equal(field('license'), pkg.license);
    assert.equal(field('description'), pkg.description);
    assert.match(pyproject, /^dynamic = \["version"\]$/m);
    assert.doesNotMatch(pyproject, /^version\s*=/m);
    assert.equal(field('agent-inbox'), 'alloooshe_agent_inbox:main');
  });

  test('is named in one place, and the docs use that name', () => {
    const name = field('name')!;
    assert.match(name, /^[a-z0-9-]+$/);
    for (const doc of ['README.md', 'docs/GUIDE.md', 'packaging/pypi/README.md']) {
      assert.ok(readFileSync(doc, 'utf8').includes(name), `${doc} names ${name}`);
    }
  });

  test('asks for a Node.js at least as new as the program needs', () => {
    const [, major, minor] = pkg.engines.node.match(/^>=(\d+)\.(\d+)$/)!;
    const [, nodeMajor, nodeMinor] = pyproject.match(/"nodejs-wheel-binaries>=(\d+)\.(\d+)\.\d+"/)!;
    assert.ok(Number(nodeMajor) > Number(major) || (nodeMajor === major && Number(nodeMinor) >= Number(minor)), 'the Node.js that pip brings is new enough');
    // The check a too-old Node.js meets reads the number from package.json, so it has none to keep in step.
    assert.match(readFileSync('packaging/pypi/alloooshe_agent_inbox/boot.cjs', 'utf8'), /package\.json'\)\)\.engines\.node/);
  });
});

describe('the Homebrew formula', () => {
  const generator = resolve('scripts/build-formula.mjs');

  test('names the registry\'s file for a version and the sha256 of its bytes', () => {
    const dir = tmp();
    const tarball = join(dir, 'pretend.tgz');
    const out = join(dir, 'agent-inbox.rb');
    writeFileSync(tarball, 'not really a tarball');
    const run = spawnSync(process.execPath, [generator, '--version', '9.8.7', '--tarball', tarball, '--out', out], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);

    const rb = readFileSync(out, 'utf8');
    assert.match(rb, /^class AgentInbox < Formula$/m);
    assert.ok(rb.includes(`url "https://registry.npmjs.org/${pkg.name}/-/agent-inbox-9.8.7.tgz"`), rb);
    assert.ok(rb.includes(`sha256 "${createHash('sha256').update('not really a tarball').digest('hex')}"`), rb);
    assert.ok(rb.includes('license all_of: ["Apache-2.0", "AGPL-3.0-only"]'));
    assert.ok(rb.includes('depends_on "node"') && rb.includes('system "npm", "install", *std_npm_args'));
  });

  test('refuses something that is not a version', () => {
    const run = spawnSync(process.execPath, [generator, '--version', 'latest', '--out', join(tmp(), 'x.rb')], { encoding: 'utf8' });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /not a version/);
  });

  test('in the repo is what the generator writes, for a version that was published', async () => {
    const rb = readFileSync('Formula/agent-inbox.rb', 'utf8');
    const version = rb.match(/agent-inbox-(\d+\.\d+\.\d+)\.tgz"/)?.[1];
    const sha256 = rb.match(/^ {2}sha256 "([0-9a-f]{64})"$/m)?.[1];
    assert.ok(version && sha256, 'the formula names a version and its sha256');
    const { formula } = await import(pathToFileURL(generator).href);
    assert.equal(rb, formula(version, sha256), 'edited by hand: run `npm run formula`');
  });
});
