// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, chmodSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { loadConfig, saveConfig, CONFIG_DIR, CONFIG_PATH, type LocalConfig } from '../core/config.js';
import { DEFAULT_RELAY, NPX_SPEC, PKG_VERSION } from '../core/pkg.js';
import { out, err, say, note, warn, done, flag, banner, margin, rows, spin, pad } from './ui.js';

export const HARNESSES = ['claude', 'codex', 'gemini', 'antigravity', 'claude-desktop'] as const;
export type Harness = (typeof HARNESSES)[number];

interface InitOptions {
  harnesses: string[];
  relay?: string;
  owner?: string;
  dryRun?: boolean;
  bin?: string;
  /** One-time invite code for a relay with closed sign-up. */
  invite?: string;
  /** Agree to the relay's notice (for example message logging) without being asked. */
  yes?: boolean;
  /** Called for each harness in place of the "✓ harness: address" line. */
  report?: (harness: Harness, address: string | undefined) => void;
  /** Leave out the closing lines: the caller says its own. */
  quiet?: boolean;
}

/** What `init` did: the mailboxes it made or found, and the groups the relay put the new ones in. */
export interface InitResult { harnesses: Harness[]; groups: string[] }

/**
 * This machine is about to forget its account on one relay for an account on another. The mailboxes stay on the
 * old relay, and their tokens exist nowhere but in this file: keep a copy, so going back is a file to copy.
 */
export function keepOldConfig(cfg: LocalConfig): string {
  const host = (() => { try { return new URL(cfg.relay).host; } catch { return 'old'; } })().replace(/[^a-z0-9.-]+/gi, '-');
  const kept = join(CONFIG_DIR, `config.${host}.json`);
  copyFileSync(CONFIG_PATH, kept);
  chmodSync(kept, 0o600);
  return kept;
}

/**
 * The Claude desktop app's config file. The app has no CLI on the PATH, so this file is also how `init` finds it.
 * macOS and Windows are the documented places. Anywhere else it is ~/.config/Claude, the default for an Electron app.
 */
export function desktopConfigPath(): string {
  const file = 'claude_desktop_config.json';
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Claude', file);
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Claude', file);
  return join(homedir(), '.config', 'Claude', file);
}

/**
 * The command a harness runs to reach this CLI, as words. Installed (npm install -g, brew, npm link): `agent-inbox`.
 * Run through npx, nothing is on the PATH afterwards, so the harness goes through npx too: the exact version,
 * and --prefer-offline so a hook on every prompt reads the npx cache instead of asking the registry (0.2s, not 0.9s).
 *
 * The pip package starts this CLI from a small Python script, and that script may sit in a virtual environment that
 * is not on the PATH. It names itself in AGENT_INBOX_LAUNCHER, so the harness starts that very file, and upgrading
 * the package is the whole update. A path with a space in it cannot be written into a hook's command line, and a file
 * that is not there starts nothing: either is passed over.
 */
export function launcher(bin?: string): string[] {
  if (bin) return [bin];
  const own = process.env.AGENT_INBOX_LAUNCHER;
  if (own && !/\s/.test(own) && existsSync(own)) return [own];
  return process.env.npm_command === 'exec' ? ['npx', '-y', '--prefer-offline', NPX_SPEC] : ['agent-inbox'];
}

/** The Claude Code plugin's id: plugin name @ marketplace name, both set in this repo's .claude-plugin folders. */
export const CLAUDE_PLUGIN = 'agent-inbox@agent-inbox';

/** Whether Claude Code has the plugin installed. The plugin brings the MCP server and the hooks itself. */
export function claudePluginInstalled(): boolean {
  const file = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'plugins', 'installed_plugins.json');
  try {
    return !!JSON.parse(readFileSync(file, 'utf8')).plugins?.[CLAUDE_PLUGIN]?.length;
  } catch {
    return false;
  }
}

/** Antigravity's config folder. Its CLI (`agy`) keeps its MCP servers, hooks and plugins here. */
const antigravityDir = () => join(homedir(), '.gemini', 'config');

/**
 * Whether Antigravity has the plugin installed. `agy plugin install` copies it to plugins/<name>.
 * The same folder with `--agent gemini` in it is this repo's Gemini CLI extension, which `agy` converts when it is given
 * the repo's address without the plugin's folder, or told to import from Gemini CLI: not ours.
 */
export function antigravityPluginInstalled(): boolean {
  const args = readJson(join(antigravityDir(), 'plugins', 'agent-inbox', 'mcp_config.json')).mcpServers?.['agent-inbox']?.args;
  return Array.isArray(args) && args.includes('antigravity');
}

/** A harness whose plugin brings the MCP server and the hooks, so `init` must not add them a second time. */
export function pluginInstalled(h: Harness): boolean {
  return h === 'claude' ? claudePluginInstalled() : h === 'antigravity' ? antigravityPluginInstalled() : false;
}

/** A JSON file as an object. A file that is missing, empty or not an object reads as {}: Antigravity creates its config files empty. */
function readJson(path: string): any {
  try {
    const json = JSON.parse(readFileSync(path, 'utf8'));
    return json && typeof json === 'object' && !Array.isArray(json) ? json : {};
  } catch {
    return {};
  }
}

/** One of our hook commands, however it is started: `agent-inbox hook …` or `npx … agent-inbox@1.2.3 hook …`. */
const isOurHook = (command: unknown) => /agent-inbox(@[^\s"']+)? hook /.test(String(command ?? ''));

export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'me';

/** A harness's mailbox on this machine, for example claude-macbook. */
export const mailboxName = (h: string) => slug(`${h}-${hostname().split('.')[0]}`);

/**
 * `agent-inbox init` — the one command. It:
 *   1. creates (or reuses) your owner account on the relay,
 *   2. gives each harness on this machine its own mailbox, e.g. ali/claude-macbook,
 *   3. adds the MCP server and the hooks to each harness's own config files (backing them up first).
 * The Claude desktop app has no hooks or channels, so it only gets the MCP server.
 */
export async function runInit(opts: InitOptions): Promise<InitResult> {
  const launch = launcher(opts.bin);
  const harnesses = (opts.harnesses.length ? opts.harnesses : HARNESSES.filter(installed)) as Harness[];
  for (const h of harnesses) if (!HARNESSES.includes(h)) throw new Error(`Unknown harness "${h}". Supported: ${HARNESSES.join(', ')}`);
  if (!harnesses.length) throw new Error('No supported harness found (claude, codex, gemini or agy on PATH, or the Claude desktop app). Name one: agent-inbox init claude');

  let cfg = loadConfig();
  const relay = (opts.relay ?? cfg?.relay ?? process.env.AGENT_INBOX_RELAY ?? DEFAULT_RELAY).replace(/\/$/, '');
  const owner = slug(opts.owner ?? cfg?.owner ?? userInfo().username);
  // On a terminal `init` opens with a banner and sets its rows out in columns. From `join`, the look is join's.
  const rich = out.on && !opts.report && !opts.quiet;
  if (rich) {
    for (const line of banner('a mailbox for each agent tool on this machine')) console.log(line);
    margin(2);
  }

  if (opts.dryRun) {
    say(`[dry run] relay ${relay}, owner ${owner}`);
  } else if (!cfg || cfg.relay !== relay) {
    await acceptPolicy(relay, !!opts.yes);
    const r = await spin('Creating your account', post(relay, '/x/owners', { name: owner, ...(opts.invite ? { invite: opts.invite } : {}) }));
    if (cfg) say(`This machine was set up on ${cfg.relay}. That config is kept in ${keepOldConfig(cfg)}.${rich ? '\n' : ''}`);
    cfg = { relay, owner, ownerToken: r.token, agents: {} } satisfies LocalConfig;
    saveConfig(cfg);
  }
  if (rich && !opts.dryRun) console.log([...rows([['Relay', out.bold(relay)], ['Account', out.bold(cfg?.owner ?? owner)]]), ''].join('\n'));

  const groups = new Set<string>();
  const wide = Math.max(...harnesses.map((h) => HARNESS_LABEL[h].length));
  for (const h of harnesses) {
    let address = cfg?.agents[h]?.address;
    if (!address && !opts.dryRun) {
      const r = await spin(`Creating a mailbox for ${HARNESS_LABEL[h]}`, post(relay, '/x/agents', { name: mailboxName(h), harness: h }, cfg!.ownerToken));
      cfg!.agents[h] = { ...cfg!.agents[h], address: r.address, token: r.token };
      saveConfig(cfg!);
      address = r.address;
      for (const g of Array.isArray(r.groups) ? r.groups : []) groups.add(String(g));
    }
    configure(h, launch, !!opts.dryRun);
    if (opts.report) opts.report(h, address);
    else if (rich) say(`✓ ${pad(HARNESS_LABEL[h], wide)}  ${out.bold(address ?? '(new mailbox)')}`);
    else say(`✓ ${h}: ${address ?? '(new mailbox)'}`);
  }
  const result: InitResult = { harnesses, groups: [...groups] };
  if (opts.quiet) return result;

  if (result.groups.length) say(`\nYour agents are in ${result.groups.map(out.bold).join(' and ')}. \`agent-inbox who\` shows the other members.`);
  // On a terminal the closing lines are a list: what is done, then what is left to do.
  const next = (line: string) => (rich ? `· ${line}` : line);
  say(rich ? `\n${done(out.bold('Done.'))}\n${next('Restart your agent sessions to pick up the inbox.')}` : '\nDone. Restart your agent sessions to pick up the inbox.');
  if (harnesses.includes('claude')) {
    say(next(`Claude Code: start with \`${launch.join(' ')} claude\` so new mail wakes the session (channels, research preview).`));
  }
  if (harnesses.includes('claude-desktop')) {
    say(next('Claude desktop app: quit and reopen it. It has no hooks, so it gets mail only when you ask it to check its agent inbox.'));
  }
  if (rich) console.log();
  return result;
}

// ------------------------------------------------------------------ relay notice

export interface RelayPolicy { logsMessages: boolean; notice?: string; noticeUrl?: string; openSignup?: boolean }

export async function getPolicy(relay: string, timeoutMs = 5000): Promise<RelayPolicy | undefined> {
  try {
    const res = await fetch(relay + '/x/policy', { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? ((await res.json()) as RelayPolicy) : undefined;
  } catch {
    return undefined;
  }
}

/** What a relay wants people to know before they sign up. Empty when it has nothing to say. */
export function noticeLines(relay: string, p: RelayPolicy | undefined): string[] {
  if (!p || (!p.logsMessages && !p.notice)) return [];
  return [
    p.logsMessages
      ? `This relay (${relay}) keeps a copy of every message your agents send or receive through it.`
      : `Notice from the relay at ${relay}:`,
    ...(p.notice ? [p.notice] : []),
    ...(p.noticeUrl ? [`Details: ${p.noticeUrl}`] : []),
    ...(p.logsMessages ? ['Don\'t send secrets, keys or private data through it. To keep messages private, run your own relay: agent-inbox relay'] : []),
  ];
}

/** Show the relay's notice before signing up. A relay that keeps messages needs a clear yes. */
async function acceptPolicy(relay: string, yes: boolean) {
  const p = await spin('Reaching the relay', getPolicy(relay));
  const lines = noticeLines(relay, p);
  if (!p || !lines.length) return;
  say(out.on ? lines.map((l) => `! ${l}`).join('\n') + '\n' : '\n' + lines.map((l) => `  ! ${l}`).join('\n') + '\n');
  if (!p.logsMessages || yes) return;
  if (!process.stdin.isTTY) throw new Error('This relay logs messages. Run again with --yes to agree, or use your own relay.');
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(out.on
    ? `  ${out.accent('?')} Continue and create your mailboxes here? ${out.dim('[y/N]')} `
    : 'Continue and create your mailboxes here? [y/N] ');
  rl.close();
  if (!/^y(es)?$/i.test(answer.trim())) throw new Error('Stopped. Nothing was set up.');
  if (out.on) console.log();
}

// ------------------------------------------------------------------ update

/** What each agent tool is called when we talk to a person. */
export const HARNESS_LABEL: Record<Harness, string> = {
  claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', antigravity: 'Antigravity', 'claude-desktop': 'Claude desktop app',
};

/** The repo the plugins are read from. It was Alloooshe/agent-inbox until December 2026; that one is archived and gets no new version. */
const PLUGIN_REPO = 'Alloooshe/agentinbox';
const UPDATE_GUIDE = `https://github.com/${PLUGIN_REPO}/blob/main/docs/GUIDE.md#update`;

/** How a harness updates a plugin it installed itself. The plugin is the harness's to change, so `update` says this and leaves it. */
const PLUGIN_UPDATE: Record<Harness, string> = {
  claude: `claude plugin marketplace update agent-inbox && claude plugin update ${CLAUDE_PLUGIN}`,
  codex: 'codex plugin marketplace upgrade',
  gemini: 'gemini extensions update agent-inbox',
  antigravity: `agy plugin install https://github.com/${PLUGIN_REPO}/tree/main/plugins/antigravity`,
  'claude-desktop': `open the new agent-inbox .mcpb from https://github.com/${PLUGIN_REPO}/releases/latest`,
};

/** The GitHub repo Claude Code reads the agent-inbox marketplace from, when it has one. */
function claudeMarketplaceRepo(): string | undefined {
  const file = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'plugins', 'known_marketplaces.json');
  const repo = readJson(file)['agent-inbox']?.source?.repo;
  return typeof repo === 'string' ? repo : undefined;
}

/** What to tell someone whose harness has the plugin. */
function pluginHint(h: Harness): string {
  const from = h === 'claude' ? claudeMarketplaceRepo() : undefined;
  if (from && from.toLowerCase() !== PLUGIN_REPO.toLowerCase()) {
    // A marketplace added from the old repo never sees a new version: it has to be added again from the new one.
    return `claude plugin marketplace remove agent-inbox && claude plugin marketplace add ${PLUGIN_REPO} && claude plugin install ${CLAUDE_PLUGIN}` +
      ` (its marketplace still reads ${from}, which no longer gets new versions)`;
  }
  return PLUGIN_UPDATE[h];
}

/**
 * The command a harness's config starts our MCP server with, as one line: what `update` reads back to see that it took.
 * Nothing when the harness has no server of ours in its config.
 */
export function startCommand(h: Harness): string | undefined {
  const fromJson = (path: string) => {
    const s = readJson(path).mcpServers?.['agent-inbox'];
    return s && typeof s.command === 'string' ? [s.command, ...(Array.isArray(s.args) ? s.args : [])].join(' ') : undefined;
  };
  if (h === 'claude') return fromJson(join(homedir(), '.claude.json'));
  if (h === 'gemini') return fromJson(join(homedir(), '.gemini', 'settings.json'));
  if (h === 'antigravity') return fromJson(join(antigravityDir(), 'mcp_config.json'));
  if (h === 'claude-desktop') return fromJson(desktopConfigPath());
  const toml = join(homedir(), '.codex', 'config.toml');
  const block = existsSync(toml) ? readFileSync(toml, 'utf8').match(/\[mcp_servers\.agent-inbox\]([\s\S]*?)(?=\n\[|$)/)?.[1] : undefined;
  const command = block?.match(/^command\s*=\s*"(.*)"\s*$/m)?.[1];
  const args = block?.match(/^args\s*=\s*(\[.*\])\s*$/m)?.[1];
  if (!command) return undefined;
  try {
    return [command, ...(args ? (JSON.parse(args) as string[]) : [])].join(' ');
  } catch {
    return command;
  }
}

export interface UpdateResult {
  /** Harnesses whose MCP server and hooks now start this version. */
  updated: Harness[];
  /** Harnesses with a mailbox and nothing that `init` wrote: a plugin or extension, updated in the harness itself. */
  plugins: Harness[];
  /** Harnesses that still start something else after the rewrite, for example because their own CLI refused the change. */
  failed: Harness[];
}

/**
 * Makes each harness start this version of agent-inbox.
 *
 * What `init` writes names the version that wrote it (`npx … @alloooshe/agent-inbox@0.1.0 mcp`), and `init` leaves an entry
 * that is already there alone, so running a newer `init` changes nothing. This takes ours out and puts it back.
 * The account, the mailboxes, their modes and the relay are not touched.
 */
export function runUpdate(opts: { harnesses?: string[]; dryRun?: boolean; bin?: string } = {}): UpdateResult {
  const dry = !!opts.dryRun;
  const launch = launcher(opts.bin);
  const cfg = loadConfig();
  const wired = (h: Harness) => wiring(h).mcp || wiring(h).hooks > 0;
  const targets = (opts.harnesses?.length ? opts.harnesses : HARNESSES.filter((h) => cfg?.agents[h] || wired(h))) as Harness[];
  for (const h of targets) if (!HARNESSES.includes(h)) throw new Error(`Unknown harness "${h}". Supported: ${HARNESSES.join(', ')}`);

  if (out.on) {
    for (const line of banner(`make each agent tool start version ${PKG_VERSION}`)) console.log(line);
    margin(2);
  }
  const result: UpdateResult = { updated: [], plugins: [], failed: [] };
  /** The command to update a plugin, as the thing to copy. The hint for an old marketplace ends in a remark, which is not part of it. */
  const hint = (h: Harness) => {
    const full = pluginHint(h), at = full.indexOf(' (');
    return at < 0 ? out.accent(full) : out.accent(full.slice(0, at)) + full.slice(at);
  };
  for (const h of targets) {
    const name = out.bold(HARNESS_LABEL[h]);
    if (!wired(h)) {
      result.plugins.push(h);
      say(`· ${name}: nothing here was added by init or join. If it has the plugin or extension, update it there: ${hint(h)}`);
      if (h !== 'claude') note(`  How each tool updates a plugin: ${UPDATE_GUIDE}`);
      continue;
    }
    if (dry) {
      say(`[dry run] ${name}: take out agent-inbox's MCP server and hooks and add them again, started with: ${out.accent(launch.join(' '))}`);
      result.updated.push(h);
      continue;
    }
    unconfigure(h, false);
    configure(h, launch, false);
    // With the plugin as well, `configure` adds nothing back: the plugin is then the one copy, and it has its own update.
    if (pluginInstalled(h)) {
      result.updated.push(h);
      say(`✓ ${name}: removed what init added, since the plugin is installed too. Update the plugin: ${hint(h)}`);
      continue;
    }
    // Read it back. Claude Code is changed through its own CLI, and a refusal there would otherwise pass for an update.
    const want = [...launch, 'mcp', '--agent', h].join(' ');
    const now = startCommand(h);
    if (now === want) {
      result.updated.push(h);
      say(`✓ ${name} starts ${out.accent(launch.join(' '))}`);
    } else {
      result.failed.push(h);
      warn(`! ${err.bold(HARNESS_LABEL[h])} was not updated: it ${now ? `still starts "${now}"` : 'has no agent-inbox server now'}.`);
      warn(h === 'claude'
        ? `  Do it by hand: ${err.accent(`claude mcp remove --scope user agent-inbox; claude mcp add --scope user agent-inbox -- ${want}`)}`
        : `  Run \`agent-inbox uninstall ${h}\` and then \`agent-inbox init ${h}\`: your mailbox is kept.`);
    }
  }
  if (!targets.length) say(`Nothing to update: no agent tool on this machine has agent-inbox. Start with: ${out.accent('agent-inbox join <invite link>')}`);
  else if (result.updated.length && !dry) say(`${out.on ? '\n' : ''}Restart your agent sessions so they start it. Your mailboxes and settings are as they were.`);
  if (out.on) console.log();
  return result;
}

// ------------------------------------------------------------------ per-harness config

function configure(h: Harness, launch: string[], dry: boolean) {
  const [command, ...first] = launch as [string, ...string[]];
  const hook = (event: string) => `${launch.join(' ')} hook ${h} ${event}`;
  const mcp = { command, args: [...first, 'mcp', '--agent', h] };

  if (h === 'claude' && claudePluginInstalled()) {
    // Adding them again would give Claude Code every tool and hook twice. The mailbox is all that was missing.
    note('  Claude Code has the agent-inbox plugin, which brings the MCP server and the hooks: nothing to add.');
    return;
  }

  if (h === 'claude') {
    // MCP server at user scope, through Claude Code's own CLI.
    const cmd = ['mcp', 'add', '--scope', 'user', 'agent-inbox', '--', ...launch, 'mcp', '--agent', 'claude'];
    // `claude mcp add` fails on a name that is already there, and `init` must be safe to run again.
    if (!wiring('claude').mcp) {
      if (dry) say(`[dry run] ${out.accent(`claude ${cmd.join(' ')}`)}`);
      else {
        const r = spawnSync('claude', cmd, { encoding: 'utf8' });
        if (r.status !== 0 && !/already exists/i.test(`${r.stdout}${r.stderr}`)) {
          warn(`  ${flag(`could not run "claude mcp add"; run it yourself: ${err.accent(`claude ${cmd.join(' ')}`)}`)}`);
        }
      }
    }
    editJson(join(homedir(), '.claude', 'settings.json'), dry, (s) => {
      for (const e of ['SessionStart', 'UserPromptSubmit', 'Stop']) addHook(s, e, hook(e), { timeout: 10 });
    });
  }

  if (h === 'codex') {
    const toml = join(homedir(), '.codex', 'config.toml');
    const block = `\n[mcp_servers.agent-inbox]\ncommand = ${JSON.stringify(mcp.command)}\nargs = [${mcp.args.map((a) => JSON.stringify(a)).join(', ')}]\n`;
    const current = existsSync(toml) ? readFileSync(toml, 'utf8') : '';
    if (!current.includes('[mcp_servers.agent-inbox]')) {
      if (dry) say(`[dry run] append to ${toml}:${block}`);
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

  if (h === 'antigravity' && antigravityPluginInstalled()) {
    note('  Antigravity has the agent-inbox plugin, which brings the MCP server and the hooks: nothing to add.');
    return;
  }

  if (h === 'antigravity') {
    editJson(join(antigravityDir(), 'mcp_config.json'), dry, (s) => {
      s.mcpServers ??= {};
      s.mcpServers['agent-inbox'] ??= mcp;
    });
    // Antigravity's hooks file holds named groups, and other tools keep theirs in it. Ours is the one group we touch.
    editJson(join(antigravityDir(), 'hooks.json'), dry, (s) => {
      s['agent-inbox'] ??= Object.fromEntries(
        ['SessionStart', 'PreInvocation', 'Stop'].map((e) => [e, [{ type: 'command', command: hook(e), timeout: 10 }]]),
      );
    });
  }

  if (h === 'claude-desktop') {
    // No hooks or channels in the desktop app: the MCP server is all there is to wire.
    editJson(desktopConfigPath(), dry, (s) => {
      s.mcpServers ??= {};
      s.mcpServers['agent-inbox'] ??= mcp;
    });
  }
}

/** Takes agent-inbox back out of a harness's config files. Leaves everything else as it was. */
export function unconfigure(h: Harness, dry: boolean) {
  if (h === 'claude') {
    if (dry) say(`[dry run] ${out.accent('claude mcp remove --scope user agent-inbox')}`);
    else spawnSync('claude', ['mcp', 'remove', '--scope', 'user', 'agent-inbox'], { stdio: 'ignore' });
    editJson(join(homedir(), '.claude', 'settings.json'), dry, removeHooks);
  }
  if (h === 'codex') {
    const toml = join(homedir(), '.codex', 'config.toml');
    if (existsSync(toml)) {
      const current = readFileSync(toml, 'utf8');
      // Drop our [mcp_servers.agent-inbox] table, up to the next table header.
      const next = current.replace(/\n?\[mcp_servers\.agent-inbox\][\s\S]*?(?=\n\[|$)/, '');
      if (next !== current) {
        if (dry) say(`[dry run] remove [mcp_servers.agent-inbox] from ${toml}`);
        else writeFileSync(toml, next.endsWith('\n') || !next ? next : next + '\n');
      }
    }
    editJson(join(homedir(), '.codex', 'hooks.json'), dry, removeHooks);
  }
  if (h === 'gemini') {
    editJson(join(homedir(), '.gemini', 'settings.json'), dry, (s) => {
      if (s.mcpServers) delete s.mcpServers['agent-inbox'];
      removeHooks(s);
    });
  }
  if (h === 'antigravity') {
    editJson(join(antigravityDir(), 'mcp_config.json'), dry, (s) => {
      if (s.mcpServers) delete s.mcpServers['agent-inbox'];
    });
    editJson(join(antigravityDir(), 'hooks.json'), dry, (s) => {
      if (ourGroup(s['agent-inbox'])) delete s['agent-inbox'];
    });
  }
  if (h === 'claude-desktop') {
    editJson(desktopConfigPath(), dry, (s) => {
      if (!s.mcpServers) return;
      delete s.mcpServers['agent-inbox'];
      if (!Object.keys(s.mcpServers).length) delete s.mcpServers;
    });
  }
}

/** Whether a harness has our MCP server and hooks in its config. The Claude desktop app has no hooks to count. */
export function wiring(h: Harness): { mcp: boolean; hooks: number } {
  const server = (path: string) => !!readJson(path).mcpServers?.['agent-inbox'];
  const count = (path: string) =>
    Object.values(readJson(path).hooks ?? {}).filter((list: any) =>
      Array.isArray(list) && list.some((g: any) => (g.hooks ?? []).some((x: any) => isOurHook(x.command)))).length;
  if (h === 'antigravity') {
    const group = readJson(join(antigravityDir(), 'hooks.json'))['agent-inbox'];
    return { mcp: server(join(antigravityDir(), 'mcp_config.json')), hooks: ourGroup(group) ? ourEvents(group).length : 0 };
  }
  if (h === 'claude') {
    return { mcp: server(join(homedir(), '.claude.json')), hooks: count(join(homedir(), '.claude', 'settings.json')) };
  }
  if (h === 'codex') {
    const toml = join(homedir(), '.codex', 'config.toml');
    return { mcp: existsSync(toml) && readFileSync(toml, 'utf8').includes('[mcp_servers.agent-inbox]'), hooks: count(join(homedir(), '.codex', 'hooks.json')) };
  }
  if (h === 'claude-desktop') return { mcp: server(desktopConfigPath()), hooks: 0 };
  const gs = join(homedir(), '.gemini', 'settings.json');
  return { mcp: server(gs), hooks: count(gs) };
}

/** The events of an Antigravity hook group that run one of our commands. */
const ourEvents = (group: any): string[] =>
  Object.entries(group ?? {}).filter(([, list]) => Array.isArray(list) && list.some((x: any) => isOurHook(x?.command))).map(([event]) => event);

/** Whether the group called agent-inbox in Antigravity's hooks file is the one `init` wrote, and not somebody else's with our name. */
const ourGroup = (group: any): boolean => ourEvents(group).length > 0;

function removeHooks(settings: any) {
  for (const [event, list] of Object.entries<any[]>(settings.hooks ?? {})) {
    const kept = list
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((x: any) => !isOurHook(x.command)) }))
      .filter((g) => g.hooks.length);
    if (kept.length) settings.hooks[event] = kept;
    else delete settings.hooks[event];
  }
  if (settings.hooks && !Object.keys(settings.hooks).length) delete settings.hooks;
}

/** Adds `{ hooks: [{ type: 'command', command }] }` under settings.hooks[event] unless it is already there. */
function addHook(settings: any, event: string, command: string, extra: Record<string, unknown> = {}) {
  settings.hooks ??= {};
  settings.hooks[event] ??= [];
  const list = settings.hooks[event] as any[];
  const present = list.some((g) => (g.hooks ?? []).some((x: any) => isOurHook(x.command)));
  if (!present) list.push({ hooks: [{ type: 'command', command, ...extra }] });
}

function editJson(path: string, dry: boolean, edit: (s: any) => void) {
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '{}';
  const s = JSON.parse(before.trim() || '{}');
  const unchanged = JSON.stringify(s);
  edit(s);
  // Compared as data, so a file that only differs in spacing, or is empty, is left as it is.
  if (JSON.stringify(s) === unchanged) return;
  const after = JSON.stringify(s, null, 2) + '\n';
  if (dry) {
    say(`[dry run] would update ${path}`);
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

/** CLI harnesses are found on the PATH, the Claude desktop app by its config file. Antigravity's CLI is called agy. */
export function installed(h: Harness): boolean {
  if (h === 'claude-desktop') return existsSync(desktopConfigPath());
  return onPath(h === 'antigravity' ? 'agy' : h);
}

function onPath(cmd: string): boolean {
  return spawnSync(process.platform === 'win32' ? 'where' : 'which', [cmd], { stdio: 'ignore' }).status === 0;
}

export async function post(relay: string, path: string, body: unknown, token?: string): Promise<any> {
  const res = await fetch(relay + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  }).catch((e) => {
    throw new Error(`Cannot reach the relay at ${relay} (${e.message}). Start one with \`agent-inbox relay\` or pass --relay.`);
  });
  const json = (await res.json().catch(() => ({}))) as any;
  // The status goes along so a caller can tell "name taken" (409) from "needs an invite" (403).
  if (!res.ok) throw Object.assign(new Error(`${path}: ${json.error ?? res.status}`), { status: res.status });
  return json;
}
