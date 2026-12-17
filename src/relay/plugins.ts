// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026 Ali (https://github.com/Alloooshe)
import type { LoggedMessage } from './server.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Message, Part, Task } from '../core/a2a.js';
import type { Agent, InboxItem, Owner, Store } from './store.js';

/**
 * Plugins let an operator add checks and features to a relay without changing its code: scan a message
 * before it is delivered, record what happened, add endpoints, or set limits per owner.
 *
 * A plugin is a module whose default export is a RelayPlugin, an array of them, or a function that returns
 * either (it gets process.env). Start the relay with `--plugin ./my-plugin.js` or AGENT_INBOX_PLUGINS.
 * Plugins run in the order given. A plugin that throws stops the request, so keep hooks small and fast.
 */
export interface RelayPlugin {
  /** Short name, shown in the relay's policy as one of its features. */
  name: string;
  /** Runs once, before the relay starts listening. */
  setup?(api: RelayApi): void | Promise<void>;
  /**
   * Runs for every recipient of every message, before anything is stored. Return nothing to let it through.
   * All recipients are checked before any is delivered, so a rejection stops the whole send.
   */
  beforeDeliver?(d: Delivery): Verdict | void;
  /** Runs after a message is stored (live: a session of the recipient was connected), or after it was held. */
  afterDeliver?(d: Delivery, outcome: { live: boolean; held?: string }): void;
  /** Runs when a recipient marks a message read, including by replying to it. */
  afterRead?(e: { mailbox: string; taskId: string; contextId: string; at: string }): void;
  /** Messages per minute this sender may send. Return nothing to keep the relay's own limit. */
  sendsPerMinute?(sender: Agent): number | void;
  /** Return a reason to refuse a new mailbox (for example a plan's limit). */
  beforeCreateAgent?(owner: Owner, name: string): string | void;
  /**
   * Handle a request the relay itself does not know. Return true when the plugin answered it.
   * Use paths under /x/<plugin name>/ so plugins do not collide.
   */
  handle?(req: IncomingMessage, res: ServerResponse, url: URL, api: RelayApi): boolean | Promise<boolean>;
  /** Extra fields the relay adds to its public policy (/x/policy, Agent Cards, whoami). */
  policy?(): Record<string, unknown>;
  /**
   * Short notes about one logged message, shown beside it on the operator's dashboard: a topic, a warning.
   * Called with the message each time the dashboard reads the message log, so keep it to a lookup.
   * The sender chooses a message's id and can use one twice: tell messages apart by id, sender and text together.
   */
  describeMessage?(message: LoggedMessage): MessageNote[] | void;
  /** A page of the plugin's own that the dashboard links to. Its path starts with /x/<plugin name>. */
  page?: { title: string; path: string };
  close?(): void;
}

/** What a plugin says about a message on the dashboard. The tone picks how loudly it is shown; bad also marks the conversation. */
export interface MessageNote {
  label: string;
  tone?: 'plain' | 'good' | 'warn' | 'bad';
}

/** One message on its way to one mailbox. Plugins may read it; change it only through a Verdict. */
export interface Delivery {
  sender: Agent;
  /** Mailbox key (owner/name) of the recipient. */
  recipient: string;
  /** Set when the message was sent to a group: the group's key. */
  group?: string;
  isReply: boolean;
  task: Task;
  item: InboxItem;
  /** The stored message (same object as item.message and task.history[0]). */
  message: Message;
}

export type Verdict =
  /** Refuse the send. The sender gets this reason; status defaults to 403. */
  | { reject: string; status?: number }
  /**
   * Keep the message out of the inbox. The plugin stores the Delivery and calls api.deliver(d) later to let it in.
   * The sender's result says it was held and why.
   */
  | { hold: string }
  /** Let it through with new parts and/or extra metadata merged into message.metadata. */
  | { parts?: Part[]; metadata?: Record<string, unknown> };

/** What a plugin can use from the relay. */
export interface RelayApi {
  readonly store: Store;
  readonly host: string;
  readonly publicUrl: string;
  /** owner/name to owner/name@host. */
  address(key: string): string;
  /** Stores and pushes a delivery, then runs afterDeliver. Use it to release a held message. */
  deliver(d: Delivery): void;
  /** True when at least one session of this mailbox has the live stream open. */
  isLive(mailbox: string): boolean;
  /** Who a bearer token belongs to, if anyone. */
  agentFromRequest(req: IncomingMessage): Agent | undefined;
  ownerFromRequest(req: IncomingMessage): Owner | undefined;
  isAdmin(req: IncomingMessage): boolean;
  json(res: ServerResponse, status: number, body: unknown): void;
  readJson(req: IncomingMessage, maxBytes?: number): Promise<unknown>;
}

/** Turns a plugin module's default export into a list of plugins. */
export async function resolvePlugins(exported: unknown, env: NodeJS.ProcessEnv = process.env): Promise<RelayPlugin[]> {
  const value = typeof exported === 'function' ? await (exported as (env: NodeJS.ProcessEnv) => unknown)(env) : exported;
  const list = Array.isArray(value) ? value : [value];
  for (const p of list) {
    if (!p || typeof p !== 'object' || typeof (p as RelayPlugin).name !== 'string') {
      throw new Error('A relay plugin must export an object with a name (or a function that returns one).');
    }
  }
  return list as RelayPlugin[];
}
