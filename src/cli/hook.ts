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
 */

type Mode = 'inject' | 'continue';

const EVENTS: Record<string, Record<string, Mode>> = {
  // https://code.claude.com/docs/en/hooks
  claude: { SessionStart: 'inject', UserPromptSubmit: 'inject', Stop: 'continue' },
  // https://developers.openai.com/codex/hooks
  codex: { SessionStart: 'inject', UserPromptSubmit: 'inject', Stop: 'continue' },
  // https://geminicli.com/docs/hooks/reference
  gemini: { SessionStart: 'inject', BeforeAgent: 'inject', AfterAgent: 'continue' },
};

export async function runHook(harness: string, event: string): Promise<void> {
  const mode = EVENTS[harness]?.[event];
  if (!mode) return;
  try {
    await drainStdin();
    const me = requireAgent(harness);
    const client = new InboxClient(me.relay, me.token);
    const items = await withTimeout(client.inbox(true), 3000);
    if (!items.length) return;
    const text = formatForAgent(items, me.mode);
    process.stdout.write(JSON.stringify(output(harness, event, mode, text)) + '\n');
    await Promise.all(items.map((i) => client.markRead(i.taskId)));
  } catch {
    // Relay down or not set up: stay silent.
  }
}

function output(harness: string, event: string, mode: Mode, text: string): unknown {
  if (mode === 'inject') {
    return { hookSpecificOutput: { hookEventName: event, additionalContext: text } };
  }
  // Claude Code and Codex: Stop + decision "block" keeps the agent going, with reason as the next prompt.
  // Gemini CLI: AfterAgent + decision "deny" retries the turn, with reason as the next prompt.
  return harness === 'gemini' ? { decision: 'deny', reason: text } : { decision: 'block', reason: text };
}

async function drainStdin(): Promise<void> {
  if (process.stdin.isTTY) return;
  await withTimeout(
    new Promise<void>((resolve) => {
      process.stdin.on('data', () => {});
      process.stdin.on('end', resolve);
      process.stdin.on('error', () => resolve());
    }),
    1000,
  ).catch(() => {});
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error('timeout')), ms).unref())]);
}
