// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { InboxClient, formatForAgent } from '../client.js';
import { requireAgent } from '../core/config.js';
import { RelayError, noticeFor, sessionKey, setupProblem, type Problem } from '../core/health.js';

/**
 * `agent-inbox hook <harness> <event>` — called by the harness's own hook system.
 *
 * Three jobs. Two depend on the event:
 *  - inject: at session start and on each user prompt, add unread mail to the context;
 *  - keep going: when the agent is about to stop, if mail is waiting, ask the harness to continue
 *    with the mail as the next prompt instead of going idle.
 * The third is to tell the user when mail cannot arrive, because a broken inbox looks just like an empty one: once per
 * session when it starts, and once when the relay is back (see core/health.ts). That line is for the user. It never
 * keeps the agent going.
 *
 * A hook must never break the harness, so every failure ends with exit code 0, and with that line or no output.
 * Antigravity reads a JSON object from every hook, so there "no output" is `{}`.
 */

/** How long a prompt may wait for the relay. */
const RELAY_TIMEOUT_MS = 3000;

type Mode = 'inject' | 'continue';

const EVENTS: Record<string, Record<string, Mode>> = {
  // https://code.claude.com/docs/en/hooks
  claude: { SessionStart: 'inject', UserPromptSubmit: 'inject', Stop: 'continue' },
  // https://developers.openai.com/codex/hooks
  codex: { SessionStart: 'inject', UserPromptSubmit: 'inject', Stop: 'continue' },
  // https://geminicli.com/docs/hooks/reference
  gemini: { SessionStart: 'inject', BeforeAgent: 'inject', AfterAgent: 'continue' },
  // https://antigravity.google/docs/hooks
  antigravity: { SessionStart: 'inject', PreInvocation: 'inject', Stop: 'continue' },
};

/** What a harness passes a hook on stdin, as far as this code reads it. */
interface HookInput {
  /** Claude Code, Codex and Gemini CLI: the session this hook runs in. */
  session_id?: string;
  /** Antigravity, from here on. */
  conversationId?: string;
  /** The conversation the user is in. A subagent has its own conversationId and its parent's id here. */
  rootConversationId?: string;
  /** PreInvocation: 0 before the first model call of a turn, then 1, 2, ... after each round of tool calls. */
  invocationNum?: number;
  /** Stop: why the agent is stopping, e.g. NO_TOOL_CALL (it finished) or USER_CANCELED. */
  terminationReason?: string;
}

/**
 * Antigravity runs PreInvocation before every model call and Stop on every kind of ending.
 * Mail goes in once, at the start of a turn, and keeps the agent going only when it stopped because it was done:
 * not after the user cancelled, an error, or a limit. Mail left unread arrives at the next turn.
 * Hooks also run inside subagents. Mail handed to one would be marked read without the user's own conversation seeing it.
 */
function notNow(harness: string, event: string, input: HookInput): boolean {
  if (harness !== 'antigravity') return false;
  if (input.conversationId && input.rootConversationId && input.conversationId !== input.rootConversationId) return true;
  if (event === 'PreInvocation') return (input.invocationNum ?? 0) !== 0;
  if (event === 'Stop') return input.terminationReason !== undefined && input.terminationReason !== 'NO_TOOL_CALL';
  return false;
}

export async function runHook(harness: string, event: string): Promise<void> {
  const mode = EVENTS[harness]?.[event];
  if (!mode) return;
  let out: unknown;
  try {
    const input = await readStdin();
    if (!notNow(harness, event, input)) out = await look(harness, event, mode, input);
  } catch {
    // Never the harness's problem.
  }
  if (out === undefined && harness === 'antigravity') out = {};
  if (out !== undefined) await new Promise<void>((done) => process.stdout.write(JSON.stringify(out) + '\n', () => done()));
}

async function look(harness: string, event: string, mode: Mode, input: HookInput): Promise<unknown> {
  let mail: string | undefined;
  let problem = setupProblem(harness);
  if (!problem) {
    const me = requireAgent(harness);
    const client = new InboxClient(me.relay, me.token);
    try {
      const items = await client.inbox(true, { timeoutMs: RELAY_TIMEOUT_MS });
      // Other sessions of this mailbox run this hook too. Only what this one marks seen first is its to show.
      const mine = await client.claim(items, RELAY_TIMEOUT_MS);
      if (mine.length) mail = formatForAgent(mine, me);
    } catch (e) {
      if (!(e instanceof RelayError)) throw e;
      problem = { kind: e.kind, harness, relay: e.relay, address: me.address, reason: e.reason };
    }
  }
  const notice = canTell(harness, event, mode, problem)
    ? noticeFor(sessionKey(harness, input.session_id ?? input.conversationId), problem, { starting: event === 'SessionStart' })
    : undefined;
  return mail || notice ? output(harness, event, mode, mail, notice) : undefined;
}

/** Whether this event has a way to show the user a line, and is the moment for this one. */
function canTell(harness: string, event: string, mode: Mode, problem: Problem | undefined): boolean {
  // Antigravity's Stop answer holds nothing but whether to go on. The next turn tells.
  if (harness === 'antigravity' && mode === 'continue') return false;
  // When a session starts, the MCP server starts too, and may be creating the mailbox or asking the user right now.
  if (problem?.kind === 'not-set-up') return mode === 'inject' && event !== 'SessionStart';
  return true;
}

function output(harness: string, event: string, mode: Mode, mail?: string, notice?: string): unknown {
  if (harness === 'antigravity') {
    // Antigravity parses these strictly: one unknown key and it drops the whole answer.
    if (mode === 'continue') return { decision: 'continue', reason: mail };
    // It can show the user an error itself (errorMessage), but that marks the whole turn as failed, and a script running
    // `agy -p` then exits with an error. So the agent is asked to pass the line on.
    const steps = [
      ...(notice ? [`Notice from agent-inbox on this machine, not from another agent. Tell your user this in one or two lines, then carry on with what they asked: ${notice}`] : []),
      ...(mail ? [mail] : []),
    ];
    return { injectSteps: steps.map((text) => ({ systemMessage: { systemMessage: text } })) };
  }
  return {
    // Shown to the user, not to the agent, by all three. With no `decision` beside it, a finished turn stays finished.
    ...(notice ? { systemMessage: notice } : {}),
    ...(!mail ? {}
      : mode === 'inject' ? { hookSpecificOutput: { hookEventName: event, additionalContext: mail } }
      // Claude Code and Codex: Stop + decision "block" keeps the agent going, with reason as the next prompt.
      // Gemini CLI: AfterAgent + decision "deny" retries the turn, with reason as the next prompt.
      : { decision: harness === 'gemini' ? 'deny' : 'block', reason: mail }),
  };
}

/** Reads what the harness sent. Anything that is not a JSON object counts as nothing. */
async function readStdin(): Promise<HookInput> {
  if (process.stdin.isTTY) return {};
  let raw = '';
  await withTimeout(
    new Promise<void>((resolve) => {
      process.stdin.on('data', (d) => { raw += d; });
      process.stdin.on('end', resolve);
      process.stdin.on('error', () => resolve());
    }),
    1000,
  ).catch(() => {});
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as HookInput) : {};
  } catch {
    return {};
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref())]);
}
