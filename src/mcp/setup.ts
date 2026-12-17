// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { userInfo } from 'node:os';
import { loadConfig, saveConfig, type LocalConfig } from '../core/config.js';
import { getPolicy, mailboxName, noticeLines, post, slug } from '../cli/init.js';
import { DEFAULT_RELAY } from '../core/pkg.js';

/**
 * First-run setup for a harness that was installed as a plugin, so nobody ran `agent-inbox init`.
 * The MCP server calls this when it has no mailbox. It only adds what is missing:
 *   - no config at all: an owner account on the relay the user chose, then this harness's mailbox;
 *   - a config from another harness on this machine: this harness's mailbox, on the same relay and owner.
 * It never replaces a config that exists. Moving to another relay stays a job for `agent-inbox init --relay`.
 */

export { DEFAULT_RELAY };

export interface SetupAnswers {
  relay?: string;
  invite?: string;
  /** Account name on the relay. Defaults to the login name on this machine. */
  owner?: string;
  /** The user agreed to a relay that keeps a copy of messages. */
  agree?: boolean;
}

export type Blocker = 'consent' | 'owner-taken' | 'invite' | 'unreachable' | 'failed';

/** Setup stopped on something the user has to answer or fix. `message` is written for them. */
export class SetupBlocked extends Error {
  constructor(public kind: Blocker, message: string, public relay: string) {
    super(message);
  }
}

export interface Mailbox { relay: string; address: string; token: string }

/**
 * An invite link is the relay's address and the invite code in one line: https://relay.example/j/inv_…
 * Anything else is taken as a relay address.
 */
export function splitJoinLink(input: string | undefined): { relay?: string; invite?: string } {
  const text = input?.trim();
  if (!text) return {};
  const m = text.match(/^(.*?)\/j\/(inv_[A-Za-z0-9_-]{8,80})\/?$/);
  return m ? { relay: m[1], invite: m[2] } : { relay: text };
}

export function findMailbox(harness: string): Mailbox | undefined {
  const cfg = loadConfig();
  const a = cfg?.agents[harness];
  return cfg && a ? { relay: cfg.relay, ...a } : undefined;
}

/**
 * What the harness's own install dialog collected, if it has one: the .mcpb manifest and the Gemini extension
 * settings pass these as environment variables. A field the user left empty arrives as '' or as the
 * unfilled template text, and both mean "not given".
 */
export function answersFromEnv(env: NodeJS.ProcessEnv = process.env): SetupAnswers {
  const get = (k: string) => {
    const v = env[k]?.trim();
    return v && !v.includes('${') ? v : undefined;
  };
  return {
    relay: get('AGENT_INBOX_RELAY'),
    invite: get('AGENT_INBOX_INVITE'),
    owner: get('AGENT_INBOX_OWNER'),
    agree: /^(1|true|yes)$/i.test(get('AGENT_INBOX_AGREE') ?? '') || undefined,
  };
}

export function cleanRelay(input: string | undefined): string {
  const relay = (input?.trim() || DEFAULT_RELAY).replace(/\/+$/, '');
  return /^https?:\/\//i.test(relay) ? relay : `https://${relay}`;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Another session on this machine may be half a second ahead of us with the same sign-up. Give it time to save. */
async function waitFor<T>(read: () => T | undefined): Promise<T | undefined> {
  for (let i = 0; i < 4; i++) {
    const v = read();
    if (v) return v;
    await sleep(250);
  }
  return undefined;
}

export async function setUp(harness: string, given: SetupAnswers = {}): Promise<{ mailbox: Mailbox; notice: string[]; created: boolean; groups: string[] }> {
  const existing = findMailbox(harness);
  if (existing) return { mailbox: existing, notice: [], created: false, groups: [] };

  // Someone who was sent an invite link pastes it where the relay address goes.
  const link = splitJoinLink(given.relay);
  const answers: SetupAnswers = { ...given, relay: link.relay, invite: given.invite ?? link.invite };
  let cfg = loadConfig();
  let notice: string[] = [];
  const relay = cfg?.relay ?? cleanRelay(answers.relay);

  if (!cfg) {
    const policy = await getPolicy(relay);
    if (!policy) throw new SetupBlocked('unreachable', `Cannot reach a relay at ${relay}. Check the address, or run your own with \`agent-inbox relay\`.`, relay);
    notice = noticeLines(relay, policy);
    // The same rule as `agent-inbox init`: nobody is signed up on a relay that keeps their messages without a clear yes.
    if (policy.logsMessages && !answers.agree) throw new SetupBlocked('consent', notice.join('\n'), relay);

    const owner = slug(answers.owner ?? userInfo().username);
    try {
      const r = await post(relay, '/x/owners', { name: owner, ...(answers.invite ? { invite: answers.invite } : {}) });
      cfg = { relay, owner, ownerToken: r.token, agents: {} } satisfies LocalConfig;
      saveConfig(cfg);
    } catch (e) {
      const status = (e as { status?: number }).status;
      // 409 with a config on disk a moment later: a second session of ours signed up first. Use its account.
      cfg = status === 409 ? await waitFor(() => (loadConfig()?.relay === relay ? loadConfig() : undefined)) : undefined;
      if (!cfg) {
        if (status === 409) {
          throw new SetupBlocked('owner-taken',
            `The name "${owner}" is taken on ${relay}. Pick another name. If "${owner}" is your own account from another machine, ` +
            'copy ~/.agent-inbox/config.json from there instead.', relay);
        }
        if (status === 403) throw new SetupBlocked('invite', `Sign-up on ${relay} needs an invite code. Ask whoever runs it for one.`, relay);
        throw new SetupBlocked(status ? 'failed' : 'unreachable', (e as Error).message, relay);
      }
    }
  }

  try {
    const r = await post(cfg.relay, '/x/agents', { name: mailboxName(harness), harness }, cfg.ownerToken);
    // Read the file again before writing: another harness may have added its own mailbox since we loaded it.
    const latest = loadConfig() ?? cfg;
    latest.agents[harness] = { ...latest.agents[harness], address: r.address, token: r.token };
    saveConfig(latest);
    return { mailbox: { relay: latest.relay, address: r.address, token: r.token }, notice, created: true, groups: Array.isArray(r.groups) ? r.groups : [] };
  } catch (e) {
    const status = (e as { status?: number }).status;
    const raced = status === 409 ? await waitFor(() => findMailbox(harness)) : undefined;
    if (raced) return { mailbox: raced, notice, created: false, groups: [] };
    throw new SetupBlocked(status ? 'failed' : 'unreachable', (e as Error).message, cfg.relay);
  }
}
