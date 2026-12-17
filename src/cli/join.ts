// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { userInfo } from 'node:os';
import { createInterface, type Interface } from 'node:readline/promises';
import { loadConfig, saveConfig, modeOf, type LocalConfig, type AgentMode } from '../core/config.js';
import { InboxClient } from '../client.js';
import { cleanRelay, splitJoinLink } from '../mcp/setup.js';
import { HARNESSES, type Harness, getPolicy, installed, keepOldConfig, launcher, noticeLines, post, runInit, slug, HARNESS_LABEL } from './init.js';

/**
 * `agent-inbox join <invite link>`: the one command a teammate runs.
 *
 * It asks what it has to, in a terminal, and then does what `init` does: an account on the relay, a mailbox for every
 * agent tool on this machine, and the MCP server and hooks in each tool's config. With an invite that names a group,
 * the relay puts the new mailboxes in it, so the newcomer's agents can write to the team's agents at once.
 *
 * Without a terminal (a script, or an agent running it) it asks nothing: every answer has a flag, and anything not
 * given takes the careful default.
 */
export interface JoinOptions {
  /** An invite link (https://relay/j/inv_…) or a relay address. */
  target?: string;
  /** The invite code, when it did not come in a link. */
  invite?: string;
  harnesses: string[];
  owner?: string;
  /** Agree to the relay's notice without being asked. */
  yes?: boolean;
  /** How the agents handle mail in the groups this invite adds them to. Asked in a terminal, attended otherwise. */
  mode?: string;
  /** Replace this machine's account on another relay without being asked. */
  move?: boolean;
  dryRun?: boolean;
  bin?: string;
}

const LABEL: Record<Harness, string> = {
  ...HARNESS_LABEL,
};

/** Questions on the terminal. Without one, every question answers itself with its default. */
class Terminal {
  readonly on = !!process.stdin.isTTY && !!process.stdout.isTTY;
  private readonly colour = this.on && !process.env.NO_COLOR;
  private rl?: Interface;

  bold = (s: string) => (this.colour ? `\x1b[1m${s}\x1b[22m` : s);
  dim = (s: string) => (this.colour ? `\x1b[2m${s}\x1b[22m` : s);
  good = (s: string) => (this.colour ? `\x1b[32m${s}\x1b[39m` : s);

  say(line = '') { console.log(line ? `  ${line}` : ''); }

  async ask(question: string, fallback = ''): Promise<string> {
    if (!this.on) return fallback;
    this.rl ??= createInterface({ input: process.stdin, output: process.stdout });
    const answer = (await this.rl.question(`  ${question}${fallback ? this.dim(` [${fallback}]`) : ''} `)).trim();
    return answer || fallback;
  }

  async yes(question: string, fallback: boolean): Promise<boolean> {
    const answer = await this.ask(`${question} ${this.dim(fallback ? '[Y/n]' : '[y/N]')}`);
    return answer ? /^y(es)?$/i.test(answer) : fallback;
  }

  close() { this.rl?.close(); }
}

export async function runJoin(o: JoinOptions): Promise<void> {
  const t = new Terminal();
  try {
    await join(o, t);
  } finally {
    t.close();
  }
}

async function join(o: JoinOptions, t: Terminal): Promise<void> {
  if (o.mode !== undefined && o.mode !== 'attended' && o.mode !== 'unattended') throw new Error(`"${o.mode}" is not a mode. Use --mode attended or --mode unattended.`);
  for (const h of o.harnesses) if (!HARNESSES.includes(h as Harness)) throw new Error(`Unknown harness "${h}". Supported: ${HARNESSES.join(', ')}`);

  t.say();
  t.say(t.bold('Agent Inbox') + t.dim('  ·  give your coding agents a mailbox on your team\'s relay'));
  t.say();

  // ---- where
  let target = o.target ?? process.env.AGENT_INBOX_RELAY;
  if (!target) target = await t.ask('Paste your invite link (or the relay\'s address):');
  if (!target) throw new Error('Usage: agent-inbox join <invite link>   The link looks like https://relay.example/j/inv_…  Ask whoever runs your relay for one.');
  const link = splitJoinLink(target);
  const relay = cleanRelay(link.relay);
  const invite = o.invite ?? link.invite ?? process.env.AGENT_INBOX_INVITE;

  const policy = await getPolicy(relay);
  if (!policy) throw new Error(`Cannot reach a relay at ${relay}. Check the link, and that you are on the network the relay is on.`);
  t.say(`Relay   ${t.bold(new URL(relay).host)}${t.dim(policy.openSignup ? '  open sign-up' : '  invite only')}`);

  // ---- which tools. Decided before anything is created on the relay, so a machine with none stops here.
  const found = HARNESSES.filter(installed);
  let harnesses = (o.harnesses.length ? o.harnesses : found) as Harness[];
  if (!harnesses.length) throw new Error('No agent tool found on this machine (claude, codex, gemini or agy on the PATH, or the Claude desktop app). Install one, or name it: agent-inbox join <link> claude');

  let cfg = loadConfig();
  const sameRelay = cfg?.relay === relay;

  if (o.dryRun) {
    t.say(t.dim(`[dry run] would ${sameRelay ? `use your account ${cfg!.owner}` : `sign up as ${slug(o.owner ?? userInfo().username)}`} and set up: ${harnesses.join(', ')}`));
    await runInit({ harnesses, relay, owner: o.owner, dryRun: true, bin: o.bin, quiet: true });
    return;
  }

  if (cfg && !sameRelay) {
    t.say();
    t.say(`This machine already has an account (${cfg.owner}) on ${cfg.relay}.`);
    t.say('Joining here replaces it on this machine. The old mailboxes stay on that relay, and a copy of the old config is kept.');
    if (!o.move && !(await t.yes('Move this machine to the new relay?', false))) {
      throw new Error(t.on ? 'Stopped. Nothing was changed.' : 'This machine is set up on another relay. Run again with --move to replace it.');
    }
  }

  if (!sameRelay) {
    // ---- what the relay wants people to know. One that keeps messages needs a clear yes.
    const notice = noticeLines(relay, policy);
    if (notice.length) {
      t.say();
      for (const line of notice) t.say(`! ${line}`);
      if (policy.logsMessages && !o.yes) {
        if (!t.on) throw new Error('This relay logs messages. Run again with --yes to agree, or use your own relay.');
        if (!(await t.yes('Continue and create your mailboxes here?', false))) throw new Error('Stopped. Nothing was set up.');
      }
    }
    if (!policy.openSignup && !invite) {
      throw new Error(`Sign-up on ${relay} needs an invite. Ask whoever runs it for an invite link, then: agent-inbox join <link>`);
    }

    // ---- who
    t.say();
    let name = slug(o.owner ?? await t.ask('Your name on this relay:', slug(userInfo().username)));
    for (;;) {
      try {
        const r = await post(relay, '/x/owners', { name, ...(invite ? { invite } : {}) });
        if (cfg) t.say(t.dim(`The old config is kept in ${keepOldConfig(cfg)}.`));
        cfg = { relay, owner: name, ownerToken: r.token, agents: {} } satisfies LocalConfig;
        saveConfig(cfg);
        break;
      } catch (e) {
        const status = (e as { status?: number }).status;
        if (status === 409 && t.on && !o.owner) {
          name = slug(await t.ask(`"${name}" is taken on this relay. Another name:`));
          if (name !== 'me') continue;
        }
        if (status === 409) throw new Error(`The name "${name}" is taken on ${relay}. Pick another with --owner NAME. If it is your own account from another machine, copy ~/.agent-inbox/config.json from there instead.`);
        if (status === 403) throw new Error('This invite is not valid, or was used already: each one works once. Ask for a new link.');
        throw e;
      }
    }
  } else {
    t.say(`Account ${t.bold(cfg!.owner)}${t.dim('  already on this relay: adding what is missing')}`);
  }

  // ---- tools
  if (!o.harnesses.length && t.on && found.length > 1) {
    t.say();
    t.say(`Agent tools on this machine: ${found.map((h) => LABEL[h]).join(', ')}`);
    if (!(await t.yes('Give each of them a mailbox?', true))) {
      const picked: Harness[] = [];
      for (const h of found) if (await t.yes(`${LABEL[h]}?`, true)) picked.push(h);
      if (!picked.length) throw new Error('No tool picked. Your account is created: run `agent-inbox join` again to add mailboxes.');
      harnesses = picked;
    }
  }
  t.say();
  const done = await runInit({
    harnesses, relay, bin: o.bin, quiet: true,
    report: (h, address) => t.say(`${t.good('✓')} ${LABEL[h].padEnd(18)} ${address ?? ''}`),
  });

  // ---- how the agents handle the team's mail
  cfg = loadConfig()!;
  const groups = done.groups;
  if (groups.length) {
    const first = cfg.agents[harnesses[0]!];
    const dir = first ? await new InboxClient(relay, first.token).directory() : undefined;
    t.say();
    for (const g of groups) {
      const others = dir?.groups.find((x) => x.address === g)?.members.length;
      t.say(`You are in the group ${t.bold(g)}${others === undefined ? '' : t.dim(`  with ${others} other agent${others === 1 ? '' : 's'}`)}`);
    }
    let mode = o.mode as AgentMode | undefined;
    if (!mode && t.on) {
      t.say('When a teammate\'s agent writes there, your agents should:');
      t.say(`  ${t.bold('1')}  answer on their own, then tell you in one line ${t.dim('(the team keeps moving while you are away)')}`);
      t.say(`  ${t.bold('2')}  show you the message and ask before they reply`);
      // No default: an agent replies on its own only when its user said so in so many words.
      for (let tries = 0; !mode && tries < 5; tries++) {
        const answer = await t.ask('Type 1 or 2:');
        mode = answer === '1' ? 'unattended' : answer === '2' ? 'attended' : undefined;
      }
    }
    if (mode === 'unattended') {
      const latest = loadConfig()!;
      for (const h of harnesses) {
        const entry = latest.agents[h];
        if (!entry) continue;
        entry.groupModes = { ...(entry.groupModes ?? {}), ...Object.fromEntries(groups.map((g) => [g.split('@')[0]!, 'unattended' as AgentMode])) };
      }
      saveConfig(latest);
      cfg = latest;
    }
    const set = cfg.agents[harnesses[0]!];
    t.say(t.dim(`Group mail: ${set ? modeOf(set, groups[0]) : 'attended'}. Mail sent to one agent alone: attended, it asks you first. Change either with \`agent-inbox mode\`.`));
  }

  // ---- what now
  const run = launcher(o.bin).join(' ');
  const to = groups[0] ?? 'another agent';
  t.say();
  t.say(t.bold('You are set up.'));
  t.say(`· Restart your agent sessions${harnesses.includes('claude-desktop') ? ' (quit and reopen the Claude desktop app)' : ''} so they pick up the inbox.`);
  t.say(`· Then try it. Tell your agent: ${t.bold(`"say hello to ${to} through the agent inbox"`)}`);
  if (harnesses.includes('claude')) {
    t.say(`· Claude Code: start it with \`${run} claude\` and new mail wakes an idle session. Started the usual way, it gets mail at your next prompt.`);
  }
  t.say(`· \`${run} who\` lists who your agents can write to. \`${run} status\` shows your mailboxes.`);
  t.say();
}
