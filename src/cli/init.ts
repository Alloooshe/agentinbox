import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { loadConfig, saveConfig, type LocalConfig } from '../core/config.js';

export const HARNESSES = ['claude', 'codex', 'gemini'] as const;
export type Harness = (typeof HARNESSES)[number];

interface InitOptions {
  harnesses: string[];
  relay?: string;
  owner?: string;
  dryRun?: boolean;
  bin?: string;
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'me';

/**
 * `agent-inbox init` — the one command. It:
 *   1. creates (or reuses) your owner account on the relay,
 *   2. gives each harness on this machine its own mailbox, e.g. ali/claude-macbook,
 *   3. adds the MCP server and the hooks to each harness's own config files (backing them up first).
 */
export async function runInit(opts: InitOptions): Promise<void> {
  const bin = opts.bin ?? 'agent-inbox';
  const harnesses = (opts.harnesses.length ? opts.harnesses : HARNESSES.filter(onPath)) as Harness[];
  for (const h of harnesses) if (!HARNESSES.includes(h)) throw new Error(`Unknown harness "${h}". Supported: ${HARNESSES.join(', ')}`);
  if (!harnesses.length) throw new Error('No supported harness found on PATH (claude, codex, gemini). Name one: agent-inbox init claude');

  let cfg = loadConfig();
  const relay = (opts.relay ?? cfg?.relay ?? process.env.AGENT_INBOX_RELAY ?? 'http://127.0.0.1:8787').replace(/\/$/, '');
  const owner = slug(opts.owner ?? cfg?.owner ?? userInfo().username);

  if (opts.dryRun) {
    console.log(`[dry run] relay ${relay}, owner ${owner}`);
  } else if (!cfg || cfg.relay !== relay) {
    const r = await post(relay, '/x/owners', { name: owner });
    cfg = { relay, owner, ownerToken: r.token, agents: {} } satisfies LocalConfig;
    saveConfig(cfg);
  }

  for (const h of harnesses) {
    let address = cfg?.agents[h]?.address;
    if (!address && !opts.dryRun) {
      const r = await post(relay, '/x/agents', { name: slug(`${h}-${hostname().split('.')[0]}`), harness: h }, cfg!.ownerToken);
      cfg!.agents[h] = { address: r.address, token: r.token };
      saveConfig(cfg!);
      address = r.address;
    }
    configure(h, bin, !!opts.dryRun);
    console.log(`✓ ${h}: ${address ?? '(new mailbox)'}`);
  }

  console.log('\nDone. Restart your agent sessions to pick up the inbox.');
  if (harnesses.includes('claude')) {
    console.log('Claude Code: start with `agent-inbox claude` so new mail wakes the session (channels, research preview).');
  }
}

// ------------------------------------------------------------------ per-harness config

function configure(h: Harness, bin: string, dry: boolean) {
  const hook = (event: string) => `${bin} hook ${h} ${event}`;
  const mcp = { command: bin, args: ['mcp', '--agent', h] };

  if (h === 'claude') {
    // MCP server at user scope, through Claude Code's own CLI.
    const cmd = ['mcp', 'add', '--scope', 'user', 'agent-inbox', '--', bin, 'mcp', '--agent', 'claude'];
    if (dry) console.log(`[dry run] claude ${cmd.join(' ')}`);
    else if (spawnSync('claude', cmd, { stdio: 'ignore' }).status !== 0) {
      console.warn(`  could not run "claude mcp add"; run it yourself: claude ${cmd.join(' ')}`);
    }
    editJson(join(homedir(), '.claude', 'settings.json'), dry, (s) => {
      for (const e of ['SessionStart', 'UserPromptSubmit', 'Stop']) addHook(s, e, hook(e), { timeout: 10 });
    });
  }

  if (h === 'codex') {
    const toml = join(homedir(), '.codex', 'config.toml');
    const block = `\n[mcp_servers.agent-inbox]\ncommand = "${bin}"\nargs = ["mcp", "--agent", "codex"]\n`;
    const current = existsSync(toml) ? readFileSync(toml, 'utf8') : '';
    if (!current.includes('[mcp_servers.agent-inbox]')) {
      if (dry) console.log(`[dry run] append to ${toml}:${block}`);
      else {
        backup(toml);
        mkdirSync(dirname(toml), { recursive: true });
        writeFileSync(toml, current + block);
      }
    }
    // TODO: confirm hooks.json matches Codex's schema on the current release.
    editJson(join(homedir(), '.codex', 'hooks.json'), dry, (s) => {
      for (const e of ['SessionStart', 'UserPromptSubmit', 'Stop']) addHook(s, e, hook(e));
    });
  }

  if (h === 'gemini') {
    editJson(join(homedir(), '.gemini', 'settings.json'), dry, (s) => {
      s.mcpServers ??= {};
      s.mcpServers['agent-inbox'] ??= mcp;
      for (const e of ['SessionStart', 'BeforeAgent', 'AfterAgent']) addHook(s, e, hook(e), { timeout: 10_000 });
    });
  }
}

/** Adds `{ hooks: [{ type: 'command', command }] }` under settings.hooks[event] unless it is already there. */
function addHook(settings: any, event: string, command: string, extra: Record<string, unknown> = {}) {
  settings.hooks ??= {};
  settings.hooks[event] ??= [];
  const list = settings.hooks[event] as any[];
  const present = list.some((g) => (g.hooks ?? []).some((x: any) => typeof x.command === 'string' && x.command.includes('agent-inbox hook')));
  if (!present) list.push({ hooks: [{ type: 'command', command, ...extra }] });
}

function editJson(path: string, dry: boolean, edit: (s: any) => void) {
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '{}';
  const s = JSON.parse(before || '{}');
  edit(s);
  const after = JSON.stringify(s, null, 2) + '\n';
  if (after.trim() === before.trim()) return;
  if (dry) {
    console.log(`[dry run] would update ${path}`);
    return;
  }
  backup(path);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, after);
}

function backup(path: string) {
  const bak = `${path}.bak-agent-inbox`;
  if (existsSync(path) && !existsSync(bak)) copyFileSync(path, bak);
}

function onPath(cmd: string): boolean {
  return spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' }).status === 0;
}

async function post(relay: string, path: string, body: unknown, token?: string): Promise<any> {
  const res = await fetch(relay + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }).catch((e) => {
    throw new Error(`Cannot reach the relay at ${relay} (${e.message}). Start one with \`agent-inbox relay\` or pass --relay.`);
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(`${path}: ${json.error ?? res.status}`);
  return json;
}
