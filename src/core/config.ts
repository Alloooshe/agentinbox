// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

/**
 * What a harness's agent does with mail from other agents.
 * - attended: it shows the user a short notice and asks before it replies or acts.
 * - unattended: it handles the mail and replies on its own, and tells the user in one line what it did.
 */
export type AgentMode = 'attended' | 'unattended';
export const AGENT_MODES: readonly AgentMode[] = ['attended', 'unattended'];

export interface AgentEntry {
  address: string;
  token: string;
  /** Left out means attended. Set with `agent-inbox mode <harness> attended|unattended`. */
  mode?: AgentMode;
}

/** Local config written by `agent-inbox init`. Holds tokens, so it is created with mode 0600. */
export interface LocalConfig {
  relay: string;
  owner: string;
  ownerToken: string;
  /** One mailbox per harness on this machine, keyed by harness id (claude, codex, gemini, ...). */
  agents: Record<string, AgentEntry>;
}

/** Attended unless the config says unattended in so many words: a missing or misspelt value never lets an agent reply on its own. */
export function modeOf(agent: { mode?: unknown } | undefined): AgentMode {
  return agent?.mode === 'unattended' ? 'unattended' : 'attended';
}

/** The mode as the config file has it right now. A long-lived session calls this for every delivery, so a change applies at once. */
export function currentMode(harness: string): AgentMode {
  try {
    return modeOf(loadConfig()?.agents[harness]);
  } catch {
    return 'attended';
  }
}

export const CONFIG_DIR = process.env.AGENT_INBOX_HOME ?? join(homedir(), '.agent-inbox');
export const CONFIG_PATH = join(CONFIG_DIR, 'config.json');

export function loadConfig(): LocalConfig | undefined {
  if (!existsSync(CONFIG_PATH)) return undefined;
  return JSON.parse(readFileSync(CONFIG_PATH, 'utf8')) as LocalConfig;
}

export function saveConfig(cfg: LocalConfig): void {
  mkdirSync(dirname(CONFIG_PATH), { recursive: true, mode: 0o700 });
  // Written beside the file and moved into place, so a session starting at the same moment never reads half a file.
  const tmp = `${CONFIG_PATH}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, CONFIG_PATH);
}

export function requireAgent(agent: string): { relay: string; address: string; token: string; mode: AgentMode } {
  const cfg = loadConfig();
  if (!cfg) throw new Error('agent-inbox is not set up on this machine. Run `agent-inbox init` first.');
  const a = cfg.agents[agent];
  if (!a) {
    throw new Error(`No mailbox for "${agent}". Known: ${Object.keys(cfg.agents).join(', ') || 'none'}. Run \`agent-inbox init ${agent}\`.`);
  }
  return { relay: cfg.relay, ...a, mode: modeOf(a) };
}
