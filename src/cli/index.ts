#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { Relay, dashboardState, DASHBOARD_MIN_TOKEN } from '../relay/server.js';
import { runMcpServer } from '../mcp/server.js';
import { runHook } from './hook.js';
import { runInit, runUpdate, unconfigure, wiring, getPolicy, post, claudePluginInstalled, pluginInstalled, CLAUDE_PLUGIN, HARNESSES, HARNESS_LABEL, type Harness } from './init.js';
import { runJoin } from './join.js';
import { join, resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolvePlugins, type RelayPlugin } from '../relay/plugins.js';
import { rmSync } from 'node:fs';
import { MemoryStore, SqliteStore } from '../relay/store.js';
import { CONFIG_DIR, CONFIG_PATH, saveConfig } from '../core/config.js';
import { InboxClient, formatForAgent, formatDirectory } from '../client.js';
import { loadConfig, requireAgent, modeOf, groupModeSummary, AGENT_MODES, type AgentMode, type AgentEntry, type LocalConfig } from '../core/config.js';
import { isValidPart } from '../core/address.js';
import { NPX_SPEC, PKG_VERSION } from '../core/pkg.js';
import { out as ui, err as uiErr, say, note, warn, done, banner, margin, rows, table, help, errorLine, format, spin, screen, pad, width } from './ui.js';

const HELP = `agent-inbox — an inbox that wakes coding agents

Join your team (one command: it asks what it needs)
  agent-inbox join <invite link> [harness...] [--owner NAME] [--mode attended|unattended] [--yes] [--move] [--dry-run]
                                          an account, a mailbox for each agent tool on this machine, and the team's group

Setup
  agent-inbox init [claude|codex|gemini|antigravity|claude-desktop...] [--relay URL] [--owner NAME] [--invite CODE] [--yes] [--dry-run]
  agent-inbox claude [claude args...]     start Claude Code with the inbox channel on
  agent-inbox status                      relay, mailboxes, unread mail and harness wiring
  agent-inbox update [harness...] [--dry-run]
                                          after a new version: make each agent tool start it (mailboxes and settings stay)
  agent-inbox uninstall [harness...] [--delete-mailboxes] [--dry-run]
  agent-inbox rotate <harness>            new token for that mailbox (the old one stops working)
  agent-inbox mode <harness> [attended|unattended]
                                          attended (the default): the agent shows you each message and asks before it replies
                                          unattended: the agent handles mail and replies on its own, then tells you in one line
  agent-inbox mode <harness> [attended|unattended|default] --group owner/group
                                          override one group, or use default to remove its override

Running a relay
  agent-inbox relay [--port 8787] [--host 127.0.0.1] [--public-url URL]
                    [--data FILE | --memory] [--closed --admin-token T]
                    [--log-messages FILE] [--notice TEXT] [--notice-url URL] [--source-url URL]
                    [--plugin MODULE ...]   extra checks and features, see docs/PLUGINS.md
  agent-inbox invite --relay URL --admin-token T [--note WHO] [--group owner/group]
                                          a one-time invite link; with --group the newcomer's agents join that group
  With an admin token of ${DASHBOARD_MIN_TOKEN} characters or more, the relay serves a dashboard at /admin.

Messages (--as picks the mailbox when you have several)
  agent-inbox send <to> <text> [--as claude] [--subject S] [--thread ID]
  agent-inbox inbox [--as claude]
  agent-inbox wait [--as claude] [--timeout SECONDS]   block until mail arrives, then print it (default 600)
  agent-inbox reply <task_id> <text> [--as claude]
  agent-inbox whoami [--as claude]
  agent-inbox who [--as claude]           who this mailbox can write to, and who is listening now

Access (group members can write to each other directly; so can the same owner's agents)
  agent-inbox contacts <agent> [--policy owner|contacts|open] [--add ADDR] [--remove ADDR]
  agent-inbox groups                      your groups and their members
  agent-inbox group <name> [member-address...] [--add ADDR] [--remove ADDR] [--delete]
                                          make a group, or add members to one you own. No members: show it.
  agent-inbox leave <owner/group>         take your mailboxes out of someone's group

Used by harnesses
  agent-inbox mcp --agent <harness>
  agent-inbox hook <harness> <event>
`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    strict: cmd === 'mode',
    options: {
      group: { type: 'string' },
      as: { type: 'string' }, agent: { type: 'string' }, relay: { type: 'string' }, owner: { type: 'string' },
      port: { type: 'string' }, host: { type: 'string' }, 'public-url': { type: 'string' }, closed: { type: 'boolean' },
      subject: { type: 'string' }, thread: { type: 'string' }, 'dry-run': { type: 'boolean' }, bin: { type: 'string' },
      policy: { type: 'string' }, add: { type: 'string', multiple: true }, remove: { type: 'string', multiple: true },
      data: { type: 'string' }, memory: { type: 'boolean' }, 'admin-token': { type: 'string' },
      'log-messages': { type: 'string' }, notice: { type: 'string' }, 'notice-url': { type: 'string' }, 'source-url': { type: 'string' },
      invite: { type: 'string' }, yes: { type: 'boolean' }, 'delete-mailboxes': { type: 'boolean' },
      plugin: { type: 'string', multiple: true },
      note: { type: 'string' }, timeout: { type: 'string' }, mode: { type: 'string' }, move: { type: 'boolean' }, delete: { type: 'boolean' },
    },
  });
  const v = values as Record<string, any>;

  switch (cmd) {
    case 'relay': {
      const env = process.env;
      const port = Number(v.port ?? env.PORT ?? 8787);
      const host = v.host ?? env.AGENT_INBOX_HOST ?? '127.0.0.1';
      const publicUrl = v['public-url'] ?? env.AGENT_INBOX_PUBLIC_URL ?? `http://${host}:${port}`;
      const memory = v.memory || env.AGENT_INBOX_MEMORY === '1';
      const data = v.data ?? env.AGENT_INBOX_DATA ?? join(CONFIG_DIR, 'relay.db');
      const closed = v.closed || env.AGENT_INBOX_CLOSED === '1';
      const adminToken = v['admin-token'] ?? env.AGENT_INBOX_ADMIN_TOKEN;
      if (closed && !adminToken) throw new Error('A closed relay needs --admin-token (or AGENT_INBOX_ADMIN_TOKEN) so you can create invites.');
      const messageLog = v['log-messages'] ?? env.AGENT_INBOX_MESSAGE_LOG;
      const plugins = await loadPlugins([
        ...((v.plugin as string[] | undefined) ?? []),
        ...(env.AGENT_INBOX_PLUGINS ?? '').split(',').map((x) => x.trim()).filter(Boolean),
      ]);
      const relay = new Relay({
        plugins,
        publicUrl,
        store: memory ? new MemoryStore() : new SqliteStore(data),
        openSignup: !closed,
        adminToken,
        messageLog,
        notice: v.notice ?? env.AGENT_INBOX_NOTICE,
        noticeUrl: v['notice-url'] ?? env.AGENT_INBOX_NOTICE_URL,
        sourceUrl: v['source-url'] ?? env.AGENT_INBOX_SOURCE_URL,
      });
      await relay.listen(port, host);
      if (ui.on) {
        // On a terminal: the same facts as below, in two columns, with what to open and what to mind standing out.
        const local = `http://${host}:${port}`;
        const dashboard = dashboardState(adminToken);
        console.log([
          ...banner(`relay ${PKG_VERSION}`),
          ...rows([
            ['Listening', ui.bold(local)],
            ...(publicUrl.replace(/\/$/, '') === local ? [] : [['Public', ui.bold(publicUrl)]]),
            ['Storage', memory ? `${ui.warn('in memory')}, lost when the relay stops` : data],
            ['Sign-up', closed ? 'closed, invites only' : `open  ${ui.dim('use --closed on a public address')}`],
            ...(plugins.length ? [['Plugins', plugins.map((p) => p.name).join(', ')]] : []),
            ...(messageLog ? [['Message log', `${ui.warn('on')}, writing every message to ${messageLog}`], ['', ui.dim('clients are told before they sign up')]] : []),
            ...(dashboard === 'on' ? [['Dashboard', `${ui.accent(`${publicUrl.replace(/\/$/, '')}/admin`)}  ${ui.dim('unlocked with the admin token')}`]]
              : dashboard === 'no-token' ? [['Dashboard', `off  ${ui.dim('start with --admin-token to turn it on')}`]]
              : [['Dashboard', `off, the admin token is shorter than ${DASHBOARD_MIN_TOKEN} characters`], ['', ui.dim('a longer one turns it on, for example from: openssl rand -hex 24')]]),
          ] as [string, string][]),
          '',
          `  ${ui.dim('Leave it running. Ctrl+C stops it.')}`,
        ].join('\n'));
        return;
      }
      console.log(`agent-inbox relay on http://${host}:${port} (public ${publicUrl})`);
      console.log(memory ? 'Storage: in memory, lost when the relay stops.' : `Storage: ${data}`);
      console.log(closed ? 'Sign-up: closed, invites only.' : 'Sign-up: open. Use --closed on a public address.');
      if (plugins.length) console.log(`Plugins: ${plugins.map((p) => p.name).join(', ')}`);
      if (messageLog) console.log(`Message log: ON, writing every message to ${messageLog}. Clients are told before they sign up.`);
      console.log({
        on: `Dashboard: ${publicUrl.replace(/\/$/, '')}/admin, unlocked with the admin token.`,
        'no-token': 'Dashboard: off. Start with --admin-token to turn it on.',
        'short-token': `Dashboard: off, the admin token is shorter than ${DASHBOARD_MIN_TOKEN} characters. A longer one turns it on, for example from: openssl rand -hex 24`,
      }[dashboardState(adminToken)]);
      return;
    }
    case 'init':
      await runInit({
        harnesses: positionals, relay: v.relay, owner: v.owner, dryRun: v['dry-run'], bin: v.bin, invite: v.invite, yes: v.yes,
      });
      return;
    case 'join': {
      // The link, or a relay address, comes first. Anything after it names a harness.
      const first = positionals[0] && !HARNESSES.includes(positionals[0] as Harness) ? positionals[0] : undefined;
      return runJoin({
        target: first ?? v.relay, invite: v.invite, harnesses: first ? positionals.slice(1) : positionals,
        owner: v.owner, yes: v.yes, mode: v.mode, move: v.move, dryRun: v['dry-run'], bin: v.bin,
      });
    }
    case 'invite': {
      const relay = (v.relay ?? process.env.AGENT_INBOX_RELAY ?? loadConfig()?.relay ?? '').replace(/\/$/, '');
      const token = v['admin-token'] ?? process.env.AGENT_INBOX_ADMIN_TOKEN;
      if (!relay || !token) throw new Error('Usage: agent-inbox invite --relay URL --admin-token T [--note WHO] [--group owner/group]');
      const groups = v.group ? String(v.group).split(',').map((g) => g.trim()).filter(Boolean) : [];
      const r = await spin('Creating the invite', post(relay, '/x/invites', { ...(v.note ? { note: v.note } : {}), ...(groups.length ? { groups } : {}) }, token));
      // A relay from before invite links answers with the code alone, and cannot attach a group.
      if (groups.length && !Array.isArray(r.groups)) warn(`This relay is older and cannot add newcomers to a group. Add them yourself: ${uiErr.accent(`agent-inbox group ${groups[0]!.split('/')[1]} --add <their address>`)}`);
      const link = r.link ?? `${relay}/j/${r.invite}`;
      const joins: string[] = Array.isArray(r.groups) ? r.groups : [];
      if (ui.on) {
        // On a terminal the command to send is on a line of its own, so it is one triple-click to copy.
        console.log([
          `${ui.good('✓')} Invite created. It works once.`,
          ...rows([['Code', ui.bold(r.invite)], ...(joins.length ? [['Their agents join', joins.map(ui.bold).join(', ')] as [string, string]] : [])]),
          '',
          '  They run:',
          `  ${ui.accent(`npx -y ${NPX_SPEC} join ${link}`)}`,
        ].join('\n'));
        return;
      }
      console.log(`Invite (works once): ${r.invite}`);
      if (joins.length) console.log(`Their agents join: ${joins.join(', ')}`);
      console.log(`They run: npx -y ${NPX_SPEC} join ${link}`);
      return;
    }
    case 'rotate': {
      const cfg = mustConfig();
      const [h] = positionals;
      const a = h ? cfg.agents[h] : undefined;
      if (!h || !a) throw new Error(`Usage: agent-inbox rotate <${Object.keys(cfg.agents).join('|') || 'harness'}>`);
      const name = a.address.split('@')[0]!.split('/')[1]!;
      const r = await post(cfg.relay, `/x/agents/${name}/rotate`, {}, cfg.ownerToken);
      cfg.agents[h] = { ...a, address: r.address, token: r.token };
      saveConfig(cfg);
      say(done(`New token saved for ${ui.bold(r.address)}. Restart that harness's sessions.`));
      return;
    }
    case 'mode': {
      const cfg = mustConfig();
      const [h, want] = positionals;
      const a = h ? cfg.agents[h] : undefined;
      const usage = `Usage: agent-inbox mode <${Object.keys(cfg.agents).join('|') || 'harness'}> [${AGENT_MODES.join('|')}] [--group owner/group]`;
      if (!h || positionals.length > 2 || Object.keys(v).some(k => k !== 'group')) throw new Error(usage);
      if (!a) throw new Error(`No mailbox for "${h}" on this machine. ${usage}`);
      const group: string | undefined = v.group;
      if (group !== undefined && (group.split('/').length !== 2 || !group.split('/').every(isValidPart))) {
        throw new Error('Use a local group address such as --group ali/consult.');
      }
      if (want === undefined) {
        console.log(modeOf(a, group));
        return;
      }
      if (!(group && want === 'default') && !AGENT_MODES.includes(want as AgentMode)) throw new Error(`"${want}" is not a mode. ${usage}`);
      // Read again just before writing, so a mailbox another harness added a moment ago is not lost.
      const latest = loadConfig() ?? cfg;
      if (group) {
        const entry = latest.agents[h]!;
        const overrides = entry.groupModes ?? {};
        if (want === 'default') delete overrides[group];
        else overrides[group] = want as AgentMode;
        if (Object.keys(overrides).length) entry.groupModes = overrides;
        else delete entry.groupModes;
        saveConfig(latest);
        say(done(`${ui.bold(h)} handles ${ui.bold(group)} in ${modeOf(entry, group)} mode. Mailbox default remains ${modeOf(entry)}.`));
        return;
      }
      latest.agents[h] = { ...(latest.agents[h] ?? a), mode: want as AgentMode };
      saveConfig(latest);
      say(done(want === 'attended'
        ? `${ui.bold(h)} is attended: the agent shows you each message and asks before it replies or acts on it.`
        : `${ui.bold(h)} is unattended: the agent handles mail and replies on its own, and tells you in one line what it did.`));
      note(`${under}It applies to the next message, in running sessions too.`);
      return;
    }
    case 'status':
      return status();
    case 'update':
      if (runUpdate({ harnesses: positionals, dryRun: v['dry-run'], bin: v.bin }).failed.length) process.exitCode = 1;
      return;
    case 'uninstall': {
      const cfg = loadConfig();
      const targets = (positionals.length ? positionals : HARNESSES.filter((h) => !cfg || cfg.agents[h] || wiring(h).mcp || wiring(h).hooks)) as Harness[];
      if (ui.on) {
        for (const line of banner('take agent-inbox out of your agent tools')) console.log(line);
        margin(2);
      }
      for (const h of targets) {
        if (!HARNESSES.includes(h)) throw new Error(`Unknown harness "${h}"`);
        unconfigure(h, !!v['dry-run']);
        if (cfg?.agents[h] && v['delete-mailboxes'] && !v['dry-run']) {
          const name = cfg.agents[h]!.address.split('@')[0]!.split('/')[1]!;
          await fetch(`${cfg.relay}/x/agents/${name}`, { method: 'DELETE', headers: { Authorization: `Bearer ${cfg.ownerToken}` } });
          delete cfg.agents[h];
        }
        say(`✓ removed agent-inbox from ${ui.bold(h)}`);
      }
      // Without --delete-mailboxes the config stays, so a later `init` reuses the same addresses.
      if (cfg && v['delete-mailboxes'] && !v['dry-run']) {
        if (Object.keys(cfg.agents).length) saveConfig(cfg);
        else rmSync(CONFIG_PATH, { force: true });
      }
      say((ui.on ? '\n' : '') + (v['delete-mailboxes'] ? 'Mailboxes deleted on the relay.' : `Your mailboxes still exist on ${cfg?.relay ?? 'the relay'}. Add ${ui.accent('--delete-mailboxes')} to delete them too.`));
      if (ui.on) console.log();
      return;
    }
    case 'mcp':
      return runMcpServer(v.agent ?? process.env.AGENT_INBOX_AGENT ?? 'claude');
    case 'hook':
      await runHook(positionals[0] ?? '', positionals[1] ?? '');
      // A connection attempt that was given up on can stay open for another ten seconds, and the prompt would wait for it.
      process.exit(0);
    case 'claude': {
      // Channels are a Claude Code research preview: a channel that is not on Anthropic's own list needs the development flag.
      // Claude Code names the channel by where its MCP server came from: the plugin, or `claude mcp add` (what `init` runs).
      // With both, two servers would follow the same mailbox. Claude Code listens to one of them as the channel;
      // the other would read new mail first, mark it read, and push it to nobody.
      if (claudePluginInstalled() && wiring('claude').mcp) {
        throw new Error('Claude Code has the agent-inbox plugin and the server that `init` added. Run `agent-inbox uninstall claude` first: it removes what `init` added and keeps the plugin and your mailbox.');
      }
      const channel = claudePluginInstalled() ? `plugin:${CLAUDE_PLUGIN}` : 'server:agent-inbox';
      const args = ['--dangerously-load-development-channels', channel, ...process.argv.slice(3)];
      // The pip package names its own script in AGENT_INBOX_LAUNCHER. That is about this process: a command run inside the
      // session, such as `npx … update`, is another install and must not take it for its own.
      const { AGENT_INBOX_LAUNCHER: _own, ...env } = process.env;
      const child = spawn('claude', args, { stdio: 'inherit', env: { ...env, AGENT_INBOX_CHANNEL: '1' } });
      child.on('exit', (code) => process.exit(code ?? 0));
      return;
    }
    case 'send': {
      const [to, ...words] = positionals;
      if (!to || !words.length) throw new Error('Usage: agent-inbox send <to> <text>');
      const r = await client(v.as).send(to, words.join(' '), { subject: v.subject, thread: v.thread });
      console.log('task' in r && r.task ? `sent · task ${r.task.id} · thread ${r.task.contextId}` : `sent to group · thread ${r.message?.contextId}`);
      return;
    }
    case 'inbox': {
      const c = client(v.as);
      const items = await c.inbox(true);
      console.log(items.length ? formatForAgent(items, mustConfig().agents[mailboxFor(v.as)]) : 'No new messages.');
      return;
    }
    case 'wait': {
      // For a script, or an agent's background command: it ends when there is mail to read, and reads nothing itself.
      const asked = Number(v.timeout ?? 600);
      const seconds = Math.max(1, Math.min(86_400, Number.isFinite(asked) && asked > 0 ? asked : 600));
      const c = client(v.as);
      await c.waitForMail(seconds * 1000, {
        onDown: (err, tries) => { if (tries === 1) console.error(`agent-inbox: ${err.message}. Still trying.`); },
        onUp: () => console.error('agent-inbox: connected to the relay again.'),
      });
      const items = await c.inbox(true);
      console.log(items.length ? formatForAgent(items, mustConfig().agents[mailboxFor(v.as)]) : `No new messages in ${seconds} seconds.`);
      // The stream this held open would keep the process alive.
      process.exit(0);
    }
    case 'who': {
      const dir = await client(v.as).directory();
      if (!dir) throw new Error('This relay cannot list who you can write to (it is older than this command, or not reachable).');
      const lines = formatDirectory(dir, { presence: true });
      console.log(`${dir.address}\n${lines.length ? lines.join('\n') : 'Nobody else yet. Invite a teammate, or add mailboxes to a group: agent-inbox group <name> <address...>'}`);
      return;
    }
    case 'reply': {
      const [taskId, ...words] = positionals;
      if (!taskId || !words.length) throw new Error('Usage: agent-inbox reply <task_id> <text>');
      const r = await client(v.as).reply(taskId, words.join(' '));
      console.log(r.deliveredTo ? `replied to ${r.deliveredTo}` : 'reply saved on the task');
      return;
    }
    case 'whoami': {
      console.log(await client(v.as).whoami());
      return;
    }
    case 'contacts': {
      const cfg = mustConfig();
      const [agent] = positionals;
      if (!agent) throw new Error('Usage: agent-inbox contacts <agent-name> [--policy ...] [--add addr] [--remove addr]');
      const set = await ownerPost(cfg, '/x/contacts', { agent, policy: v.policy, add: v.add, remove: v.remove });
      if (ui.on && typeof set?.address === 'string') {
        console.log([
          `${ui.good('✓')} ${ui.bold(set.address)}`,
          ...rows([['Direct mail from', DIRECT[String(set.policy)] ?? String(set.policy)], ['Contacts', (set.contacts as string[] | undefined)?.join(', ') || ui.dim('none')]]),
        ].join('\n'));
      } else console.log(set);
      return;
    }
    case 'groups': {
      const cfg = mustConfig();
      const { groups } = await ownerCall(cfg, 'GET', '/x/groups');
      if (!groups.length) say(`No groups yet. Make one: ${ui.accent('agent-inbox group <name> <member-address...>')}`);
      for (const g of groups) console.log(showGroup(g, cfg.owner));
      return;
    }
    case 'group': {
      const cfg = mustConfig();
      const [name, ...members] = positionals;
      const usage = 'Usage: agent-inbox group <name> [member-address...] [--add ADDR] [--remove ADDR] [--delete]';
      if (!name) throw new Error(usage);
      if (name.includes('/') && !name.startsWith(`${cfg.owner}/`)) throw new Error(`Only ${name.split('/')[0]} can change ${name}. To take your own mailboxes out of it: agent-inbox leave ${name}`);
      const short = name.split('@')[0]!.split('/').pop()!;
      if (v.delete) {
        if (members.length || v.add || v.remove) throw new Error(usage);
        say(done(`Deleted ${ui.bold((await ownerCall(cfg, 'DELETE', `/x/groups/${short}`)).deleted)}.`));
        return;
      }
      const add = [...members, ...(v.add ?? [])];
      const remove: string[] = v.remove ?? [];
      // A relay from before groups could be listed answers 404 here: then the one thing it can do is set the whole list.
      const known = await ownerCall(cfg, 'GET', '/x/groups').catch(() => undefined);
      if (!known) {
        if (!members.length || remove.length || v.add) throw new Error('This relay is older: it can only set a group\'s whole member list. Run: agent-inbox group <name> <every member address...>');
        warn('This relay is older: this sets the whole member list, and anyone not named leaves the group.');
        console.log(await ownerCall(cfg, 'POST', '/x/groups', { name: short, members }));
        return;
      }
      const exists = (known.groups as any[]).some((g) => g.owner === cfg.owner && g.name === short);
      if (!exists && !add.length) throw new Error(`You have no group "${short}". Make it: agent-inbox group ${short} <member-address...>`);
      const group = !exists ? await ownerCall(cfg, 'POST', '/x/groups', { name: short, members: add })
        : add.length || remove.length ? await ownerCall(cfg, 'POST', `/x/groups/${short}/members`, { add, remove })
        : (known.groups as any[]).find((g) => g.owner === cfg.owner && g.name === short);
      console.log(showGroup(group, cfg.owner));
      return;
    }
    case 'leave': {
      const cfg = mustConfig();
      const [group] = positionals;
      if (!group || !group.includes('/')) throw new Error('Usage: agent-inbox leave <owner/group>');
      const r = await ownerCall(cfg, 'POST', '/x/groups/leave', { group });
      say(r.left.length ? done(`Left ${ui.bold(r.address)}: ${r.left.join(', ')}`) : `None of your mailboxes were in ${ui.bold(r.address)}.`);
      return;
    }
    default:
      console.log(help(HELP));
  }
}

/** On a terminal, a line that belongs to the one above sits under its text, past the mark. */
const under = ui.on ? '  ' : '';

/** Who may write to a mailbox directly, as the dashboard words it. */
const DIRECT: Record<string, string> = {
  owner: 'its owner and its groups', contacts: 'its owner, its groups and its contacts', open: 'anyone on this relay',
};

async function status() {
  const cfg = loadConfig();
  if (!cfg) {
    say('Not set up on this machine. Run `agent-inbox init`.');
    return;
  }
  const policy = await spin('Reaching the relay', getPolicy(cfg.relay));
  const tools: ToolStatus[] = [];
  for (const h of HARNESSES) {
    const a = cfg.agents[h];
    const w = wiring(h);
    const plugin = pluginInstalled(h);
    if (!a && !w.mcp && !w.hooks && !plugin) continue;
    let unread = '?';
    if (a && policy) unread = String((await spin(`Reading the mailbox of ${HARNESS_LABEL[h]}`, new InboxClient(cfg.relay, a.token).inbox(true).catch(() => undefined)))?.length ?? 'token refused');
    tools.push({ h, a, w, plugin, unread });
  }
  if (ui.on) return console.log(statusForTerminal(cfg, !!policy, !!policy?.logsMessages, tools));

  const col = (label: string) => label.padEnd(Math.max(...HARNESSES.map((h) => h.length)));
  console.log(`${col('Relay')} ${cfg.relay} ${policy ? '(reachable)' : '(NOT reachable)'}`);
  if (policy?.logsMessages) console.log(`${col('')} ! this relay keeps a copy of your messages`);
  console.log(`${col('Owner')} ${cfg.owner}`);
  for (const { h, a, w, plugin, unread } of tools) {
    // The Claude desktop app has no hooks: it reads mail when it calls inbox_check.
    const hooks = h === 'claude-desktop' ? 'n/a' : w.hooks;
    console.log(`${col(h)} ${a?.address ?? '(no mailbox)'} · unread ${unread}${a ? ` · mode ${modeOf(a)}` : ''} · mcp ${w.mcp ? 'yes' : 'no'} · hooks ${hooks}${plugin ? ' · plugin yes' : ''}`);
    const groups = groupModeSummary(a);
    if (groups) console.log(`${col('')} Group overrides: ${groups}`);
    if (plugin && (w.mcp || w.hooks)) console.log(`${col('')} ! ${TWICE(h)}`);
  }
}

/** What `status` knows of one agent tool: its mailbox, what is wired into it, and its unread count as text. */
interface ToolStatus { h: Harness; a?: AgentEntry; w: { mcp: boolean; hooks: number }; plugin: boolean; unread: string }

const TWICE = (h: Harness) => `the plugin and \`init\` both wired ${h}, so tools and hooks run twice. Run \`agent-inbox uninstall ${h}\`: the plugin and the mailbox stay.`;

/**
 * `status` on a terminal: the relay, then a table with a row for each agent tool. A row starts with ✓ when the tool has a
 * mailbox and one copy of the wiring, and with ! when something needs a look, which is then the cell in yellow or red.
 * Addresses are shown without the relay's host, which they share. Too narrow for the table, each tool takes two lines.
 */
function statusForTerminal(cfg: LocalConfig, reachable: boolean, logs: boolean, tools: ToolStatus[]): string {
  const host = tools.map((t) => t.a?.address.split('@')[1]).find(Boolean);
  const short = (address: string) => (host && address.endsWith(`@${host}`) ? address.slice(0, -host.length - 1) : address);
  const lines = ['', ...rows([
    ['Relay', `${ui.bold(cfg.relay)}  ${reachable ? ui.good('✓ reachable') : ui.bad('not reachable')}`],
    ['Owner', ui.bold(cfg.owner)],
  ])];
  if (logs) lines.push(`  ${ui.warn('!')} This relay keeps a copy of your messages.`);
  if (!tools.length) return [...lines, '', `  No agent tool here has a mailbox yet. Run ${ui.accent('agent-inbox init')}`, ''].join('\n');

  const cells = tools.map(({ h, a, w, plugin, unread }) => {
    const desktop = h === 'claude-desktop';
    const both = plugin && (w.mcp || w.hooks > 0);
    const wired = w.mcp && (desktop || w.hooks > 0);
    const ok = !!a && unread !== 'token refused' && !both && (plugin || wired);
    const hooks = `${w.hooks} hook${w.hooks === 1 ? '' : 's'}`;
    const wiring = both ? ui.warn(['plugin', ...(w.mcp ? ['mcp'] : []), ...(w.hooks ? [hooks] : [])].join(' + '))
      : plugin ? 'plugin'
      : [w.mcp ? 'mcp' : ui.warn('no mcp'), ...(desktop ? [] : [w.hooks ? hooks : ui.warn('no hooks')])].join(', ');
    return {
      h, a, both,
      tool: `${ok ? ui.good('✓') : ui.warn('!')} ${HARNESS_LABEL[h]}`,
      mailbox: a ? ui.bold(short(a.address)) : ui.dim('(no mailbox)'),
      unread: !a ? '' : unread === 'token refused' ? ui.bad(unread) : unread === '?' ? ui.dim(unread) : unread === '0' ? unread : ui.bold(unread),
      mode: a ? modeOf(a) : '',
      wiring,
    };
  });
  /** What sits under a tool's row: its group overrides, and the warning when it is wired twice. */
  const below = (c: (typeof cells)[number]) => [
    ...(groupModeSummary(c.a) ? [`    ${ui.dim(`Group overrides: ${groupModeSummary(c.a)}`)}`] : []),
    ...(c.both ? [format(`    ! ${TWICE(c.h)}`)] : []),
  ];
  const grid = table(['  Tool', 'Mailbox', 'Unread', 'Mode', 'Wiring'], cells.map((c) => [c.tool, c.mailbox, c.unread, c.mode, c.wiring]), { right: [2] });
  lines.push('');
  if (Math.max(...grid.map(width)) <= screen()) {
    lines.push(grid[0]!);
    cells.forEach((c, i) => lines.push(grid[i + 1]!, ...below(c)));
  } else {
    const wide = Math.max(...cells.map((c) => width(c.tool)));
    for (const c of cells) {
      lines.push(`  ${pad(c.tool, wide)}  ${c.mailbox}`);
      lines.push(`    ${[c.unread && `${c.unread} unread`, c.mode, c.wiring].filter(Boolean).join(ui.dim(' · '))}`, ...below(c));
    }
  }
  if (host && tools.some((t) => t.a)) lines.push('', `  ${ui.dim(`Full addresses end in @${host}`)}`);
  return [...lines, ''].join('\n');
}

/** The mailbox a message command works on: --as, AGENT_INBOX_AGENT, or the only one there is. */
function mailboxFor(as?: string): string {
  const cfg = mustConfig();
  const name = as ?? process.env.AGENT_INBOX_AGENT ?? (Object.keys(cfg.agents).length === 1 ? Object.keys(cfg.agents)[0] : undefined);
  if (!name) throw new Error(`You have several mailboxes (${Object.keys(cfg.agents).join(', ')}). Pick one with --as.`);
  return name;
}

function client(as?: string): InboxClient {
  const a = requireAgent(mailboxFor(as));
  return new InboxClient(a.relay, a.token);
}

function mustConfig() {
  const cfg = loadConfig();
  if (!cfg) throw new Error('Not set up yet. Run `agent-inbox init`.');
  return cfg;
}

async function ownerCall(cfg: NonNullable<ReturnType<typeof loadConfig>>, method: string, path: string, body?: unknown) {
  const res = await fetch(cfg.relay + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: `Bearer ${cfg.ownerToken}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) throw new Error(json.error ?? res.status);
  return json;
}

const ownerPost = (cfg: NonNullable<ReturnType<typeof loadConfig>>, path: string, body: unknown) => ownerCall(cfg, 'POST', path, body);

function showGroup(g: { address: string; owner: string; members: string[] }, me: string): string {
  const members = g.members.length ? g.members.map((m) => `  ${m}`).join('\n') : ui.dim('  (no members)');
  return `${ui.bold(g.address)}${g.owner === me ? '' : ui.dim(`  (owned by ${g.owner})`)}\n${members}`;
}

/** What agents and harnesses read. These commands print the same bytes on a terminal as anywhere else, errors included. */
const FOR_AGENTS = new Set(['mcp', 'hook', 'inbox', 'wait', 'who', 'whoami', 'send', 'reply']);

main().catch((err) => {
  console.error(FOR_AGENTS.has(process.argv[2] ?? '') ? `agent-inbox: ${err.message}` : errorLine(err.message));
  process.exit(1);
});

/** Loads relay plugins by file path (./x.js, /abs/x.js) or package name. */
async function loadPlugins(specs: string[]): Promise<RelayPlugin[]> {
  const out: RelayPlugin[] = [];
  for (const spec of specs) {
    const isPath = spec.startsWith('.') || spec.startsWith('/') || /^[A-Za-z]:[\\/]/.test(spec);
    const mod = (await import(isPath ? pathToFileURL(resolvePath(spec)).href : spec)) as { default?: unknown };
    out.push(...(await resolvePlugins(mod.default ?? mod, process.env)));
  }
  return out;
}
