// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { InboxClient, formatForAgent } from '../client.js';
import { requireAgent } from '../core/config.js';

/**
 * `agent-inbox hook <harness> <event>` — called by the harness's own hook system.
 *
 * Two jobs, depending on the event:
 *  - inject: at session start and on each user prompt, add unread mail to the context;
 *  - keep going: when the agent is about to stop, if mail is waiting, ask the harness to continue
 *    with the mail as the next prompt instead of going idle.
 *
 * A hook must never break the harness, so every failure ends with exit code 0 and no output.
 * Antigravity reads a JSON object from every hook, so there "no output" is `{}`.
 */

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

/** What Antigravity passes a hook on stdin, as far as this code reads it. */
interface HookInput {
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
  let answered = false;
  const answer = (out: unknown) => {
    if (answered) return;
    answered = true;
    process.stdout.write(JSON.stringify(out) + '\n');
  };
  const nothing = () => { if (harness === 'antigravity') answer({}); };
  try {
    const input = await readStdin();
    if (notNow(harness, event, input)) return nothing();
    const me = requireAgent(harness);
    const client = new InboxClient(me.relay, me.token);
    const items = await withTimeout(client.inbox(true), 3000);
    if (!items.length) return nothing();
    // Other sessions of this mailbox run this hook too. Only what this one marks seen first is its to show.
    const mine = await client.claim(items, 3000);
    if (!mine.length) return nothing();
    answer(output(harness, event, mode, formatForAgent(mine, me)));
  } catch {
    // Relay down or not set up: stay silent.
    nothing();
  }
}

function output(harness: string, event: string, mode: Mode, text: string): unknown {
  if (harness === 'antigravity') {
    // Antigravity parses these strictly: one unknown key and it drops the whole answer.
    return mode === 'inject'
      ? { injectSteps: [{ systemMessage: { systemMessage: text } }] }
      : { decision: 'continue', reason: text };
  }
  if (mode === 'inject') {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
  }
  // Claude Code and Codex: Stop + decision "block" keeps the agent going, with reason as the next prompt.
  // Gemini CLI: AfterAgent + decision "deny" retries the turn, with reason as the next prompt.
  return harness === 'gemini' ? { decision: 'deny', reason: text } : { decision: 'block', reason: text };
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
