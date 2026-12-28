// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_DIR, CONFIG_PATH, loadConfig } from './config.js';
import { PKG_NAME } from './pkg.js';

/**
 * Why mail is not arriving, and when to tell the person at the keyboard.
 *
 * A broken inbox looks exactly like a quiet one, so somebody has to say it. The hooks, the Claude Code channel and
 * the tools all use the words written here. The notices are for the user: they are not mail, and nothing in them
 * comes from another agent.
 */

export type ProblemKind =
  /** Nothing answers at the relay's address, or what answers is not a working relay. */
  | 'unreachable'
  /** The relay answers and does not accept this mailbox's token. */
  | 'refused'
  /** This machine, or this harness on it, has no mailbox yet. */
  | 'not-set-up'
  /** ~/.agent-inbox/config.json is there and cannot be used. */
  | 'broken-config';

export interface Problem {
  kind: ProblemKind;
  harness: string;
  relay?: string;
  /** The mailbox's address, where there is one. */
  address?: string;
  /** In a few plain words: "connection refused", "no answer in 3 seconds". */
  reason?: string;
}

/** A call to the relay that failed because of the relay or the connection, not because of what was asked. */
export class RelayError extends Error {
  constructor(public kind: 'unreachable' | 'refused', public relay: string, public reason: string) {
    super(kind === 'refused'
      ? `The relay at ${shown(relay)} refused this mailbox: ${reason}`
      : `Cannot reach the relay at ${shown(relay)}: ${reason}`);
  }
}

/** The relay's address as it is safe to show: without a user name, password or query someone put in it. */
function shown(relay: string): string {
  try {
    const u = new URL(relay);
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch {
    return relay;
  }
}

const REASONS: Record<string, string> = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'the connection was cut',
  UND_ERR_SOCKET: 'the connection was cut',
  ENOTFOUND: 'its address was not found',
  EAI_AGAIN: 'its address could not be looked up',
  ENETUNREACH: 'no network route to it',
  EHOSTUNREACH: 'no network route to it',
  ETIMEDOUT: 'no answer',
  UND_ERR_CONNECT_TIMEOUT: 'no answer',
  UND_ERR_HEADERS_TIMEOUT: 'no answer',
  UND_ERR_BODY_TIMEOUT: 'no answer',
};

/** Why a fetch failed, in a few words. Node hides the useful part in `cause`, sometimes one level further down. */
export function reasonOf(err: unknown, timeoutMs?: number): string {
  const e = err as { name?: string; code?: unknown; cause?: { code?: unknown; errors?: { code?: unknown }[] } };
  if (e?.name === 'TimeoutError') return timeoutMs ? `no answer in ${Math.round(timeoutMs / 1000)} seconds` : 'no answer';
  const code = String(e?.cause?.code ?? e?.cause?.errors?.[0]?.code ?? e?.code ?? '');
  if (REASONS[code]) return REASONS[code];
  if (/CERT|TLS|SSL|SELF_SIGNED/.test(code)) return `its certificate was not accepted (${code})`;
  return code && /^[A-Z0-9_]+$/.test(code) ? code : 'the connection failed';
}

/** What is wrong before the relay is even asked. undefined when this harness has a mailbox. */
export function setupProblem(harness: string): Problem | undefined {
  try {
    const cfg = loadConfig();
    if (!cfg) return { kind: 'not-set-up', harness };
    if (typeof cfg.relay !== 'string' || !cfg.agents) return { kind: 'broken-config', harness };
    return cfg.agents[harness] ? undefined : { kind: 'not-set-up', harness };
  } catch {
    return { kind: 'broken-config', harness };
  }
}

/** The pip package puts `agent-inbox` on the PATH. For everyone else npx works, installed or not. */
const command = () => (process.env.AGENT_INBOX_LAUNCHER ? 'agent-inbox' : `npx -y ${PKG_NAME}`);

function onThisMachine(relay: string): boolean {
  try {
    return /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0)$/i.test(new URL(relay).hostname);
  } catch {
    return false;
  }
}

/** What is wrong and what to do about it, for the user. */
export function explain(p: Problem): string {
  const relay = p.relay ? shown(p.relay) : 'its address';
  switch (p.kind) {
    case 'unreachable':
      return `agent-inbox can't reach its relay at ${relay} (${p.reason ?? 'no answer'}), so messages from other agents aren't arriving. ` +
        (p.relay && onThisMachine(p.relay)
          ? `That address is this machine: start the relay again the way you did before, for example with \`${command()} relay\`.`
          : 'Check your connection, and your VPN if the relay needs one. If those are fine, ask whoever runs the relay whether it is up and still at this address.');
    case 'refused':
      return `The relay at ${relay} doesn't accept agent-inbox's mailbox${p.address ? ` ${p.address}` : ''}, so messages from other agents aren't arriving. ` +
        `The mailbox was deleted there, or its token was replaced. Try \`${command()} rotate ${p.harness}\` for a new token, then restart this session. ` +
        'If that fails, ask whoever runs the relay for a new invite.';
    case 'not-set-up':
      return 'agent-inbox is installed but not set up here, so other agents can\'t message this one yet. ' +
        'Ask your agent to set up the agent inbox, or uninstall agent-inbox if you don\'t want it.';
    case 'broken-config':
      return `agent-inbox can't read its settings in ${CONFIG_PATH}, so messages from other agents aren't arriving. ` +
        'Fix or restore that file. If you can\'t, move it away and set up agent-inbox again.';
  }
}

export const RECOVERED = 'agent-inbox is connected to its relay again. Messages from other agents arrive as usual.';

// ---------------------------------------------------------------- said once, not at every prompt

const HOUR = 3_600_000;
/** The same problem in the same session is said again after this long, for a session that stays open for days. */
export const REPEAT_MS = 4 * HOUR;
/** A connection that comes and goes: after "connected again", the same problem stays quiet for this long. */
export const FLAP_MS = 10 * 60_000;
/** Not being set up may be a choice, so it is said once per harness and then left alone. Old records go after this long too. */
export const KEEP_MS = 30 * 24 * HOUR;

/** What a session was last told. One small file per session, so sessions never overwrite each other's. */
interface Told { kind: ProblemKind; relay?: string; at: number; over?: boolean }

const NOTICES_DIR = join(CONFIG_DIR, 'notices');
const fileFor = (key: string) => join(NOTICES_DIR, `${createHash('sha256').update(key).digest('hex').slice(0, 24)}.json`);

function lastTold(key: string): Told | undefined {
  try {
    const t = JSON.parse(readFileSync(fileFor(key), 'utf8')) as Told;
    return t && typeof t.at === 'number' ? t : undefined;
  } catch {
    return undefined;
  }
}

/** False when it could not be written down: then nothing stops the notice from coming back at every prompt. */
function remember(key: string, told: Told): boolean {
  try {
    mkdirSync(NOTICES_DIR, { recursive: true, mode: 0o700 });
    for (const f of readdirSync(NOTICES_DIR)) {
      const path = join(NOTICES_DIR, f);
      try {
        if (told.at - statSync(path).mtimeMs > KEEP_MS) rmSync(path, { force: true });
      } catch { /* another session removed it first */ }
    }
    const file = fileFor(key);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(told), { mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch {
    return false;
  }
}

/** One session of one harness. Without a session id all sessions of the harness share a record. */
export const sessionKey = (harness: string, session?: string) => `${harness}:${session ?? ''}`;

/**
 * What to tell the user in this session now, if anything: a problem the first time it is seen, and once that the
 * relay is back. `problem` undefined means the relay answered. Calling this counts as telling them, so call it
 * only where the text will be shown. `starting` is for the start of a session, which happens once: there a problem
 * is told even when it cannot be written down that it was.
 */
export function noticeFor(session: string, problem: Problem | undefined, opts: { starting?: boolean; now?: number } = {}): string | undefined {
  const now = opts.now ?? Date.now();
  // Not being set up belongs to the harness, not to one session.
  const key = problem?.kind === 'not-set-up' ? `setup:${problem.harness}` : session;
  const told = lastTold(key);
  if (!problem) {
    if (!told || told.over) return undefined;
    return remember(key, { ...told, over: true }) ? RECOVERED : undefined;
  }
  if (told && told.kind === problem.kind && told.relay === problem.relay) {
    const quiet = problem.kind === 'not-set-up' ? KEEP_MS : told.over ? FLAP_MS : REPEAT_MS;
    // A time in the future means the clock was changed: say it again and write down the right time.
    if (told.at <= now && now - told.at < quiet) return undefined;
  }
  const kept = remember(key, { kind: problem.kind, relay: problem.relay, at: now });
  return kept || opts.starting ? explain(problem) : undefined;
}
