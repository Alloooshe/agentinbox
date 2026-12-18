// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  A2A_VERSION, MAILBOX_EXT, JsonRpcErrors,
  type AgentCard, type Message, type Task, type JsonRpcRequest, type MailboxMeta, mailboxMeta,
} from '../core/a2a.js';
import { parseAddress, isValidPart } from '../core/address.js';
import { MemoryStore, type Store, type Agent, type Group, type InboxItem, type ContactPolicy } from './store.js';
import { hashToken } from './store.js';
import { timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync, openSync, readSync, closeSync, fstatSync } from 'node:fs';
import { dirname } from 'node:path';
import { PKG_NAME, PKG_VERSION } from '../core/pkg.js';
import { DASHBOARD_CSP, DASHBOARD_PAGE } from './dashboard.js';
import type { RelayPlugin, Delivery, RelayApi, MessageNote } from './plugins.js';

export interface RelayOptions {
  /** Public base URL, e.g. https://inbox.example.com. Used in Agent Cards and as the host part of addresses. */
  publicUrl: string;
  store?: Store;
  /** Let anyone create an owner account. Fine on localhost or a private network; turn off for a public relay. */
  openSignup?: boolean;
  /** Bearer token that may create invites. Needed on a relay with closed sign-up. */
  adminToken?: string;
  maxBodyBytes?: number;
  /** Messages one mailbox may send per minute. Default 120. */
  sendsPerMinute?: number;
  /** Most messages one thread may hold in one mailbox, to stop two agents replying forever. Default 200. */
  maxThreadLength?: number;
  /**
   * Append every delivered message to this JSON Lines file (for analysis on a hosted relay).
   * Off unless set. When on, the relay tells every client so: in its Agent Card, at /x/policy,
   * in `whoami`, and `agent-inbox init` asks people to agree before they sign up.
   */
  messageLog?: string;
  /** Short text shown to people before they sign up, e.g. who runs the relay and what is kept. */
  notice?: string;
  /** Link to the relay's privacy policy or terms. */
  noticeUrl?: string;
  /**
   * Where users of this relay can get its source code. The relay is AGPL-3.0, so if you run a
   * changed version for others, point this at your changed source (section 13 of the license).
   */
  sourceUrl?: string;
  /** Checks and features added by the operator (see plugins.ts). Run in this order. */
  plugins?: RelayPlugin[];
}

export const UPSTREAM_SOURCE = 'https://github.com/Alloooshe/agentinbox';

/**
 * The dashboard at /admin can delete owners and their mail, so a token someone could guess does not open it.
 * A shorter admin token still creates invites, as it always did.
 */
export const DASHBOARD_MIN_TOKEN = 16;
export function dashboardState(adminToken?: string): 'on' | 'no-token' | 'short-token' {
  if (!adminToken) return 'no-token';
  return adminToken.length >= DASHBOARD_MIN_TOKEN ? 'on' : 'short-token';
}
const DASHBOARD_OFF = `The dashboard is off. Start the relay with --admin-token (${DASHBOARD_MIN_TOKEN} characters or more) to turn it on.`;
/** Days of mail the dashboard charts. */
const CHART_DAYS = 30;
/** How far back in the message log the dashboard reads. */
const LOG_TAIL_BYTES = 4 * 1024 * 1024;
/** A mailbox's last-seen time is written at most this often. */
const SEEN_EVERY_MS = 30_000;
const POLICIES: readonly ContactPolicy[] = ['owner', 'contacts', 'open'];

/** One message as the dashboard shows it. A group message is one entry, however many members it reached. */
export interface LoggedMessage {
  /** The message's id: the same for every member a group message reached. */
  id: string;
  at: string;
  thread: string;
  from: string;
  to: string[];
  via?: string;
  subject?: string;
  text: string;
  reply: boolean;
  /** What the relay's plugins say about this message, if anything. */
  notes?: MessageNote[];
}

/** The ranges the dashboard's traffic view offers, in hours, and the length of one bucket of each in minutes. */
const TRAFFIC_BUCKET_MINUTES: Record<number, number> = { 24: 60, 168: 360, 720: 1440 };

/**
 * Who wrote to whom over a stretch of time, for the dashboard. Addresses, counts and times only: nothing a message says.
 * A message to a group is one message from its sender to the group's address, however many members it reached.
 */
export interface Traffic {
  logging: boolean;
  hours: number;
  /** The start of the first bucket and the end of the last, and how long each is. */
  since: string;
  until: string;
  bucketMinutes: number;
  /** When the oldest message read from the log is newer than `since`, the time of that message: the log goes back no further. */
  coveredFrom?: string;
  messages: number;
  conversations: number;
  /** Everyone who wrote or was written to. `perBucket` counts what it wrote in each bucket, oldest first. */
  agents: { address: string; group?: true; sent: number; received: number; lastAt: string; perBucket: number[] }[];
  links: { from: string; to: string; messages: number; replies: number; lastAt: string }[];
}

/** What a relay tells clients about itself before they trust it with mail. */
export interface RelayPolicy {
  logsMessages: boolean;
  notice?: string;
  noticeUrl?: string;
  openSignup: boolean;
  source: string;
  /** Names of the plugins this relay runs, so clients can see what it adds. */
  features?: string[];
  /** Anything plugins add about themselves. */
  [extra: string]: unknown;
}

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/**
 * The relay is a store-and-forward A2A server. Every mailbox is an A2A agent with its own Agent Card,
 * so any A2A client can send to it. Harness agents read their mailbox through the mailbox extension
 * endpoints under /x/ (inbox list, live stream, mark read, reply).
 */
export class Relay {
  readonly store: Store;
  private readonly host: string;
  private readonly subscribers = new Map<string, Set<ServerResponse>>();
  private readonly sendLog = new Map<string, number[]>();
  private heartbeat?: NodeJS.Timeout;
  private readonly startedAt = new Date().toISOString();
  private readonly plugins: RelayPlugin[];
  private started?: Promise<void>;
  private readonly seenAt = new Map<string, number>();

  constructor(private readonly opts: RelayOptions) {
    this.store = opts.store ?? new MemoryStore();
    this.host = new URL(opts.publicUrl).host;
    this.plugins = opts.plugins ?? [];
  }

  /** Runs every plugin's setup once. listen() calls it; call it yourself when you route requests another way. */
  start(): Promise<void> {
    this.started ??= (async () => {
      const api = this.api();
      for (const p of this.plugins) await p.setup?.(api);
    })();
    return this.started;
  }

  async listen(port: number, hostname = '127.0.0.1'): Promise<Server> {
    await this.start();
    const server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        const status = err instanceof HttpError ? err.status : 500;
        if (status === 500) console.error(err);
        if (!res.headersSent) json(res, status, { error: err.message ?? 'Internal error' });
        else res.end();
      });
    });
    this.heartbeat = setInterval(() => this.broadcastRaw(': ping\n\n'), 25_000);
    server.on('close', () => {
      clearInterval(this.heartbeat);
      for (const p of this.plugins) p.close?.();
    });
    return new Promise((resolve) => server.listen(port, hostname, () => resolve(server)));
  }

  address(key: string): string {
    return `${key}@${this.host}`;
  }

  // ---------------------------------------------------------------- routing

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://relay');
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const method = req.method ?? 'GET';

    if (method === 'GET' && path === '/.well-known/agent-card.json') return json(res, 200, this.relayCard());
    if (method === 'GET' && path === '/healthz') return json(res, 200, { ok: true });
    if (method === 'GET' && path === '/x/policy') return json(res, 200, this.policy());
    if (method === 'GET' && path === '/admin') return this.dashboardPage(res);
    if (path.startsWith('/x/admin/')) return this.admin(method, path, url, req, res);

    let m = path.match(/^\/j\/(inv_[A-Za-z0-9_-]{8,80})$/);
    if (method === 'GET' && m) return this.joinPage(m[1]!, res);

    m = path.match(/^\/a\/([^/]+)\/([^/]+)\/agent-card\.json$/);
    if (method === 'GET' && m) return json(res, 200, this.mailboxCard(`${m[1]}/${m[2]}`));

    m = path.match(/^\/a\/([^/]+)\/([^/]+)$/);
    if (method === 'POST' && m) return this.handleJsonRpc(`${m[1]}/${m[2]}`, req, res);

    if (method === 'POST' && path === '/x/owners') return this.createOwner(req, res);
    if (method === 'POST' && path === '/x/agents') return this.createAgent(req, res);
    if (method === 'POST' && path === '/x/invites') {
      this.adminAuth(req);
      return json(res, 201, this.newInvite((await readJson(req)) as { note?: unknown; groups?: unknown }));
    }
    m = path.match(/^\/x\/agents\/([^/]+)\/rotate$/);
    if (method === 'POST' && m) {
      const owner = this.ownerAuth(req);
      const key = `${owner.name}/${m[1]}`;
      if (!this.store.getAgent(key)) throw new HttpError(404, `No agent ${key}`);
      this.dropStreams(key);
      return json(res, 200, { address: this.address(key), token: this.store.rotateAgentToken(key) });
    }
    m = path.match(/^\/x\/agents\/([^/]+)$/);
    if (method === 'DELETE' && m) {
      const owner = this.ownerAuth(req);
      const key = `${owner.name}/${m[1]}`;
      if (!this.store.getAgent(key)) throw new HttpError(404, `No agent ${key}`);
      this.dropStreams(key);
      this.forgetMailbox(key);
      this.store.deleteAgent(key);
      return json(res, 200, { deleted: this.address(key) });
    }
    if (method === 'POST' && path === '/x/contacts') return this.setContacts(req, res);
    if (method === 'POST' && path === '/x/groups') return this.createGroup(req, res);
    if (method === 'GET' && path === '/x/groups') {
      const owner = this.ownerAuth(req);
      const mine = (g: Group) => g.owner === owner.name || g.members.some((k) => k.startsWith(`${owner.name}/`));
      return json(res, 200, { groups: this.store.listGroups().filter(mine).map((g) => this.groupView(g)) });
    }
    if (method === 'POST' && path === '/x/groups/leave') {
      // Anyone can be put in a group by its owner, so anyone can take their own mailboxes out again.
      const owner = this.ownerAuth(req);
      const { group } = (await readJson(req)) as { group?: string };
      const g = this.store.getGroup(mailboxKeyOf(group));
      if (!g) throw new HttpError(404, `No group ${group}`);
      const left = g.members.filter((k) => k.startsWith(`${owner.name}/`));
      this.store.putGroup({ ...g, members: g.members.filter((k) => !left.includes(k)) });
      return json(res, 200, { left: left.map((k) => this.address(k)), ...this.groupView(this.store.getGroup(g.key)!) });
    }
    m = path.match(/^\/x\/groups\/([^/]+)\/members$/);
    if (method === 'POST' && m) {
      const owner = this.ownerAuth(req);
      return json(res, 200, this.changeMembers(`${owner.name}/${m[1]}`, (await readJson(req)) as MemberChange));
    }
    m = path.match(/^\/x\/groups\/([^/]+)$/);
    if (method === 'DELETE' && m) {
      const owner = this.ownerAuth(req);
      const key = `${owner.name}/${m[1]}`;
      if (!this.store.deleteGroup(key)) throw new HttpError(404, `No group ${key}`);
      return json(res, 200, { deleted: this.address(key) });
    }
    if (method === 'GET' && path === '/x/directory') return json(res, 200, this.directory(this.agentAuth(req)));
    if (method === 'GET' && path === '/x/whoami') {
      const a = this.agentAuth(req);
      return json(res, 200, {
        address: this.address(a.key), harness: a.harness, policy: a.policy, contacts: a.contacts,
        relay: this.policy(),
      });
    }
    if (method === 'GET' && path === '/x/inbox') {
      const a = this.agentAuth(req);
      return json(res, 200, { items: this.store.inbox(a.key, url.searchParams.get('unread') === '1') });
    }
    if (method === 'GET' && path === '/x/inbox/stream') return this.stream(req, res);

    m = path.match(/^\/x\/inbox\/([^/]+)\/read$/);
    if (method === 'POST' && m) {
      const a = this.agentAuth(req);
      const ok = this.store.markRead(a.key, m[1]!);
      if (ok) this.afterRead(a.key, m[1]!);
      return json(res, 200, { ok });
    }

    m = path.match(/^\/x\/tasks\/([^/]+)\/reply$/);
    if (method === 'POST' && m) return this.reply(m[1]!, req, res);

    for (const p of this.plugins) {
      if (p.handle && (await p.handle(req, res, url, this.api()))) return;
    }
    throw new HttpError(404, 'Not found');
  }

  // ---------------------------------------------------------------- A2A JSON-RPC

  private async handleJsonRpc(recipientKey: string, req: IncomingMessage, res: ServerResponse) {
    let rpc: JsonRpcRequest;
    try {
      rpc = (await readJson(req, this.opts.maxBodyBytes)) as JsonRpcRequest;
    } catch {
      return json(res, 200, { jsonrpc: '2.0', id: null, error: JsonRpcErrors.parse });
    }
    const id = rpc?.id ?? null;
    const fail = (error: { code: number; message: string }, data?: unknown) =>
      json(res, 200, { jsonrpc: '2.0', id, error: data ? { ...error, data } : error });
    const ok = (result: unknown) => json(res, 200, { jsonrpc: '2.0', id, result });

    if (rpc?.jsonrpc !== '2.0' || typeof rpc.method !== 'string') return fail(JsonRpcErrors.invalidRequest);

    // v0: only agents registered on this relay can send. Cross-relay senders are on the roadmap (signed requests).
    const sender = this.tryAgentAuth(req);
    if (!sender) return fail(JsonRpcErrors.unauthorized, 'Send a bearer token for a mailbox on this relay.');

    switch (rpc.method) {
      case 'SendMessage': {
        const msg = rpc.params?.message as Message | undefined;
        if (!msg || !Array.isArray(msg.parts) || msg.parts.length === 0) return fail(JsonRpcErrors.invalidParams, 'params.message.parts is required');
        try {
          return ok(this.send(sender, recipientKey, msg));
        } catch (e) {
          if (e instanceof HttpError && e.status === 403) return fail(JsonRpcErrors.unauthorized, e.message);
          if (e instanceof HttpError && e.status === 404) return fail(JsonRpcErrors.invalidParams, e.message);
          if (e instanceof HttpError && e.status === 429) return fail(JsonRpcErrors.rateLimited, e.message);
          if (e instanceof HttpError && e.status < 500) return fail(JsonRpcErrors.invalidParams, e.message);
          throw e;
        }
      }
      case 'GetTask': {
        const task = this.store.getTask(recipientKey, String(rpc.params?.id ?? ''));
        if (!task || !this.canSeeTask(sender, recipientKey, task)) return fail(JsonRpcErrors.taskNotFound);
        return ok(task);
      }
      case 'ListTasks': {
        const tasks = this.store
          .listTasks(recipientKey, rpc.params?.contextId)
          .filter((t) => this.canSeeTask(sender, recipientKey, t));
        return ok({ tasks });
      }
      case 'SendStreamingMessage':
      case 'SubscribeToTask':
      case 'CreateTaskPushNotificationConfig':
        // TODO(roadmap): SSE task updates and A2A push notifications for A2A-native senders.
        return fail(JsonRpcErrors.unsupported, `${rpc.method} is not implemented yet`);
      default:
        return fail(JsonRpcErrors.methodNotFound);
    }
  }

  /** Core delivery: one task per recipient mailbox, same contextId for the whole thread. */
  send(sender: Agent, toKey: string, input: Message, opts: { isReply?: boolean } = {}): { task: Task } | { message: Message } {
    const group = this.store.getGroup(toKey);
    const recipients = group ? group.members.filter((k) => k !== sender.key) : [toKey];

    if (group) {
      if (!group.members.includes(sender.key) && group.owner !== sender.owner) {
        throw new HttpError(403, `You are not a member of ${toKey}`);
      }
    } else {
      const target = this.store.getAgent(toKey);
      if (!target) throw new HttpError(404, `No mailbox at ${toKey}`);
      // A reply to someone who wrote to you is always allowed; anything else follows the recipient's policy.
      if (!opts.isReply && !this.allowed(sender, target)) {
        throw new HttpError(403,
          `${toKey} does not accept messages from ${sender.key}. It takes direct mail from its owner's agents, its contacts and the members of its groups. ` +
          `Write to a group you are both in, or ask its owner to run: agent-inbox contacts ${target.name} --policy contacts --add ${sender.key}`);
      }
    }

    if (!opts.isReply) this.checkRate(sender);
    const contextId = input.contextId ?? randomUUID();
    const max = this.opts.maxThreadLength ?? 200;
    for (const key of recipients) {
      if (this.store.countThread(key, contextId) >= max) {
        throw new HttpError(429, `Thread ${contextId} has reached ${max} messages. Start a new thread.`);
      }
    }
    const prior = mailboxMeta(input);
    // One id for the message, however many members of a group it reaches.
    const messageId = input.messageId ?? randomUUID();
    const deliveries: Delivery[] = recipients.map((key) => {
      const meta: MailboxMeta = {
        from: this.address(sender.key), // never trust a client-supplied sender
        to: [this.address(toKey)],
        subject: prior?.subject,
        expectReply: prior?.expectReply ?? true,
        ...(group ? { via: this.address(toKey) } : {}),
      };
      const taskId = randomUUID();
      const message: Message = {
        messageId,
        contextId,
        taskId,
        role: 'ROLE_USER',
        parts: input.parts,
        referenceTaskIds: input.referenceTaskIds,
        extensions: [MAILBOX_EXT],
        metadata: { ...(input.metadata ?? {}), [MAILBOX_EXT]: meta },
      };
      const task: Task = {
        id: taskId,
        contextId,
        status: {
          state: meta.expectReply === false ? 'TASK_STATE_COMPLETED' : 'TASK_STATE_SUBMITTED',
          timestamp: new Date().toISOString(),
        },
        history: [message],
      };
      const item: InboxItem = { taskId, contextId, mailbox: key, message, receivedAt: new Date().toISOString() };
      return { sender, recipient: key, ...(group ? { group: toKey } : {}), isReply: !!opts.isReply, task, item, message };
    });

    // Plugins see every recipient before anything is stored, so a refusal stops the whole send.
    const held = new Map<Delivery, string>();
    for (const d of deliveries) {
      for (const p of this.plugins) {
        const v = p.beforeDeliver?.(d);
        if (!v) continue;
        if ('reject' in v) throw new HttpError(v.status ?? 403, v.reject);
        if ('hold' in v) {
          if (!held.has(d)) held.set(d, v.hold);
          continue;
        }
        if (v.parts) d.message.parts = v.parts;
        if (v.metadata) d.message.metadata = { ...(d.message.metadata ?? {}), ...v.metadata };
      }
    }
    for (const d of deliveries) {
      const reason = held.get(d);
      if (reason === undefined) this.commit(d);
      else this.runAfterDeliver(d, { live: false, held: reason });
    }

    const first = deliveries[0]?.task;
    if (group || !first) {
      const heldTo = deliveries.filter((d) => held.has(d)).map((d) => this.address(d.recipient));
      return {
        message: {
          messageId: randomUUID(),
          contextId,
          role: 'ROLE_AGENT',
          parts: [{
            data: {
              delivered: deliveries.filter((d) => !held.has(d)).map((d) => this.address(d.recipient)),
              ...(heldTo.length ? { held: heldTo } : {}),
            },
          }],
        },
      };
    }
    const heldReason = held.get(deliveries[0]!);
    if (heldReason !== undefined) {
      return { task: { ...first, metadata: { ...(first.metadata ?? {}), [MAILBOX_EXT]: { held: heldReason } } } };
    }
    return { task: first };
  }

  /** Stores one delivery, pushes it to live sessions, then tells plugins. */
  private commit(d: Delivery) {
    this.store.putTask(d.recipient, d.task);
    this.store.deliver(d.item);
    const live = this.isLive(d.recipient);
    this.push(d.recipient, d.item);
    const meta = mailboxMeta(d.message);
    if (meta) this.logMessage(d.item, meta, d.isReply);
    this.runAfterDeliver(d, { live });
  }

  private runAfterDeliver(d: Delivery, outcome: { live: boolean; held?: string }) {
    for (const p of this.plugins) {
      try {
        p.afterDeliver?.(d, outcome);
      } catch (err) {
        console.error(`agent-inbox: plugin ${p.name} failed after a delivery: ${(err as Error).message}`);
      }
    }
  }

  private afterRead(mailbox: string, taskId: string) {
    if (!this.plugins.length) return;
    const task = this.store.getTask(mailbox, taskId);
    const e = { mailbox, taskId, contextId: task?.contextId ?? '', at: new Date().toISOString() };
    for (const p of this.plugins) {
      try {
        p.afterRead?.(e);
      } catch (err) {
        console.error(`agent-inbox: plugin ${p.name} failed after a read: ${(err as Error).message}`);
      }
    }
  }

  private isLive(mailbox: string): boolean {
    return (this.subscribers.get(mailbox)?.size ?? 0) > 0;
  }

  /** What plugins get to work with. */
  private api(): RelayApi {
    return {
      store: this.store,
      host: this.host,
      publicUrl: this.opts.publicUrl.replace(/\/$/, ''),
      address: (key) => this.address(key),
      deliver: (d) => this.commit(d),
      isLive: (mailbox) => this.isLive(mailbox),
      agentFromRequest: (req) => this.tryAgentAuth(req),
      ownerFromRequest: (req) => {
        const t = this.bearer(req);
        return t ? this.store.ownerByToken(t) : undefined;
      },
      isAdmin: (req) => {
        try {
          this.adminAuth(req);
          return true;
        } catch {
          return false;
        }
      },
      json,
      readJson: (req, max) => readJson(req, max ?? this.opts.maxBodyBytes),
    };
  }

  policy(): RelayPolicy {
    return {
      logsMessages: !!this.opts.messageLog,
      openSignup: !!this.opts.openSignup,
      source: this.opts.sourceUrl ?? UPSTREAM_SOURCE,
      ...(this.plugins.length ? { features: this.plugins.map((p) => p.name) } : {}),
      ...Object.assign({}, ...this.plugins.map((p) => p.policy?.() ?? {})),
      ...(this.opts.notice ? { notice: this.opts.notice } : {}),
      ...(this.opts.noticeUrl ? { noticeUrl: this.opts.noticeUrl } : {}),
    };
  }

  private logMessage(item: InboxItem, meta: MailboxMeta, isReply: boolean) {
    const file = this.opts.messageLog;
    if (!file) return;
    const line = {
      at: item.receivedAt,
      thread: item.contextId,
      task: item.taskId,
      // The same for every member a group message reaches: it is what lets a reader count the message once.
      id: item.message.messageId,
      ...(isReply ? { reply: true } : {}),
      from: meta.from,
      to: this.address(item.mailbox),
      ...(meta.via ? { via: meta.via } : {}),
      ...(meta.subject ? { subject: meta.subject } : {}),
      parts: item.message.parts,
    };
    try {
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, JSON.stringify(line) + '\n', { mode: 0o600 });
    } catch (err) {
      console.error(`agent-inbox: could not write the message log: ${(err as Error).message}`);
    }
  }

  private checkRate(sender: Agent) {
    const key = sender.key;
    let limit = this.opts.sendsPerMinute ?? 120;
    for (const p of this.plugins) {
      const n = p.sendsPerMinute?.(sender);
      if (typeof n === 'number') limit = n;
    }
    const cutoff = Date.now() - 60_000;
    const log = (this.sendLog.get(key) ?? []).filter((t) => t > cutoff);
    if (log.length >= limit) throw new HttpError(429, `Rate limit: ${limit} messages per minute`);
    log.push(Date.now());
    this.sendLog.set(key, log);
  }

  private allowed(sender: Agent, target: Agent): boolean {
    if (sender.owner === target.owner) return true; // your own agents can always talk to each other
    if (target.policy === 'open') return true;
    if (target.policy === 'contacts' && (target.contacts.includes(sender.key) || target.contacts.includes(`${sender.owner}/*`))) return true;
    return this.sharedGroups(sender, target).length > 0;
  }

  /**
   * The groups through which `sender` already reaches `target`. Someone who can write to you in a group may also
   * write to you alone: it shows them nothing new and reaches nobody new. Leaving the group ends it.
   */
  private sharedGroups(sender: Agent, target: Agent): Group[] {
    return this.store.listGroups().filter((g) =>
      g.members.includes(target.key) && (g.members.includes(sender.key) || g.owner === sender.owner));
  }

  private canSeeTask(requester: Agent, mailbox: string, task: Task): boolean {
    if (requester.key === mailbox) return true;
    const first = task.history?.[0];
    return !!first && mailboxMeta(first)?.from === this.address(requester.key);
  }

  // ---------------------------------------------------------------- mailbox extension (/x/)

  private async reply(taskId: string, req: IncomingMessage, res: ServerResponse) {
    const me = this.agentAuth(req);
    const body = (await readJson(req, this.opts.maxBodyBytes)) as { text?: string; done?: boolean };
    if (!body.text) throw new HttpError(400, 'text is required');
    const task = this.store.getTask(me.key, taskId);
    if (!task) throw new HttpError(404, 'No such task in your mailbox');

    const original = task.history?.[0];
    const from = original ? mailboxMeta(original)?.from : undefined;
    const replyMsg: Message = {
      messageId: randomUUID(),
      contextId: task.contextId,
      taskId: task.id,
      role: 'ROLE_AGENT',
      parts: [{ text: body.text }],
      extensions: [MAILBOX_EXT],
      metadata: { [MAILBOX_EXT]: { from: this.address(me.key), to: from ? [from] : [] } satisfies MailboxMeta },
    };
    task.history = [...(task.history ?? []), replyMsg];
    task.status = {
      state: body.done === false ? 'TASK_STATE_WORKING' : 'TASK_STATE_COMPLETED',
      message: replyMsg,
      timestamp: new Date().toISOString(),
    };
    this.store.putTask(me.key, task);
    if (this.store.markRead(me.key, task.id)) this.afterRead(me.key, task.id);

    // If the sender is a mailbox on this relay, the reply also lands in their inbox, in the same thread.
    let deliveredTo: string | undefined;
    if (from) {
      const addr = parseAddress(from);
      const key = `${addr.owner}/${addr.name}`;
      if (addr.host === this.host && this.store.getAgent(key)) {
        this.send(me, key, {
          messageId: randomUUID(),
          contextId: task.contextId,
          role: 'ROLE_USER',
          parts: [{ text: body.text }],
          referenceTaskIds: [task.id],
          metadata: { [MAILBOX_EXT]: { from: '', to: [], expectReply: false } },
        }, { isReply: true });
        deliveredTo = from;
      }
      // TODO(roadmap): remote senders get the reply through GetTask, SubscribeToTask or push notifications.
    }
    return json(res, 200, { task, deliveredTo });
  }

  private stream(req: IncomingMessage, res: ServerResponse) {
    const me = this.agentAuth(req);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write(': connected\n\n');
    let set = this.subscribers.get(me.key);
    if (!set) this.subscribers.set(me.key, (set = new Set()));
    set.add(res);
    req.on('close', () => {
      set!.delete(res);
      this.seen(me.key, true);
    });
  }

  private push(mailbox: string, item: InboxItem) {
    const data = `event: message\ndata: ${JSON.stringify(item)}\n\n`;
    for (const res of this.subscribers.get(mailbox) ?? []) res.write(data);
  }

  private dropStreams(mailbox: string) {
    for (const res of this.subscribers.get(mailbox) ?? []) res.end();
    this.subscribers.delete(mailbox);
  }

  private broadcastRaw(chunk: string) {
    for (const set of this.subscribers.values()) for (const res of set) res.write(chunk);
  }

  // ---------------------------------------------------------------- operator's dashboard

  /** The page holds no data and no secret: it asks for the admin token and then calls /x/admin/. */
  private dashboardPage(res: ServerResponse) {
    if (dashboardState(this.opts.adminToken) !== 'on') {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      return void res.end(DASHBOARD_OFF + '\n');
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': DASHBOARD_CSP,
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': 'no-store',
    });
    res.end(DASHBOARD_PAGE);
  }

  private async admin(method: string, path: string, url: URL, req: IncomingMessage, res: ServerResponse) {
    if (dashboardState(this.opts.adminToken) !== 'on') throw new HttpError(404, DASHBOARD_OFF);
    this.adminAuth(req);
    res.setHeader('Cache-Control', 'no-store');

    if (method === 'GET' && path === '/x/admin/overview') return json(res, 200, this.overview());
    if (method === 'POST' && path === '/x/admin/invites') {
      return json(res, 201, this.newInvite((await readJson(req)) as { note?: unknown; groups?: unknown }));
    }
    if (method === 'GET' && path === '/x/admin/messages') {
      return json(res, 200, this.loggedMessages({
        limit: Number(url.searchParams.get('limit') ?? 100),
        before: url.searchParams.get('before') ?? undefined,
        about: url.searchParams.get('about') ?? undefined,
        with: url.searchParams.get('with') ?? undefined,
      }));
    }
    if (method === 'GET' && path === '/x/admin/traffic') return json(res, 200, this.traffic(Number(url.searchParams.get('hours') ?? 168)));
    let m = path.match(/^\/x\/admin\/invites\/([0-9a-f]{12})$/);
    if (method === 'DELETE' && m) {
      if (!this.store.revokeInvite(m[1]!)) throw new HttpError(404, 'No unused invite with that id. It may have been used or revoked already.');
      return json(res, 200, { revoked: m[1] });
    }
    m = path.match(/^\/x\/admin\/mailboxes\/([^/]+)\/([^/]+)$/);
    if (method === 'DELETE' && m) {
      const key = `${m[1]}/${m[2]}`;
      if (!this.store.getAgent(key)) throw new HttpError(404, `No mailbox ${key}`);
      this.dropStreams(key);
      this.forgetMailbox(key);
      this.store.deleteAgent(key);
      return json(res, 200, { deleted: this.address(key) });
    }
    m = path.match(/^\/x\/admin\/mailboxes\/([^/]+)\/([^/]+)\/policy$/);
    if (method === 'POST' && m) {
      const agent = this.store.getAgent(`${m[1]}/${m[2]}`);
      if (!agent) throw new HttpError(404, `No mailbox ${m[1]}/${m[2]}`);
      const { policy } = (await readJson(req)) as { policy?: ContactPolicy };
      if (!policy || !POLICIES.includes(policy)) throw new HttpError(400, `policy must be one of ${POLICIES.join(', ')}`);
      this.store.updateAgent({ ...agent, policy });
      return json(res, 200, { address: this.address(agent.key), policy });
    }
    m = path.match(/^\/x\/admin\/owners\/([^/]+)$/);
    if (method === 'DELETE' && m) return json(res, 200, { removed: m[1], mailboxes: this.removeOwner(m[1]!) });

    m = path.match(/^\/x\/admin\/groups\/([^/]+)\/([^/]+)$/);
    if (method === 'PUT' && m) {
      if (!this.store.getOwner(m[1]!)) throw new HttpError(404, `No owner ${m[1]}`);
      const { members } = (await readJson(req)) as { members?: string[] };
      return json(res, 200, this.putGroup(m[1]!, m[2]!, members ?? this.store.getGroup(`${m[1]}/${m[2]}`)?.members ?? []));
    }
    if (method === 'DELETE' && m) {
      const key = `${m[1]}/${m[2]}`;
      if (!this.store.deleteGroup(key)) throw new HttpError(404, `No group ${key}`);
      return json(res, 200, { deleted: this.address(key) });
    }
    m = path.match(/^\/x\/admin\/groups\/([^/]+)\/([^/]+)\/members$/);
    if (method === 'POST' && m) return json(res, 200, this.changeMembers(`${m[1]}/${m[2]}`, (await readJson(req)) as MemberChange));
    throw new HttpError(404, 'Not found');
  }

  /** A mailbox that is going away: it leaves its groups, so they do not keep delivering to an address nobody reads. */
  private forgetMailbox(key: string) {
    this.sendLog.delete(key);
    this.seenAt.delete(key);
    for (const g of this.store.listGroups()) {
      if (g.members.includes(key)) this.store.putGroup({ ...g, members: g.members.filter((k) => k !== key) });
    }
  }

  private removeOwner(name: string): number {
    if (!this.store.getOwner(name)) throw new HttpError(404, `No owner ${name}`);
    const mailboxes = this.store.listAgents().filter((a) => a.owner === name);
    for (const a of mailboxes) {
      this.dropStreams(a.key);
      this.sendLog.delete(a.key);
      this.seenAt.delete(a.key);
    }
    this.store.deleteOwner(name);
    // The name is free again. Whoever takes it next must not inherit what others allowed the old owner.
    const theirs = (key: string) => key.startsWith(`${name}/`);
    for (const a of this.store.listAgents()) {
      if (a.contacts.some(theirs)) this.store.updateAgent({ ...a, contacts: a.contacts.filter((c) => !theirs(c)) });
    }
    for (const g of this.store.listGroups()) {
      if (g.members.some(theirs)) this.store.putGroup({ ...g, members: g.members.filter((k) => !theirs(k)) });
    }
    return mailboxes.length;
  }

  /**
   * What the dashboard shows of accounts, mailboxes and groups. Counts, names and times only: no message text,
   * no subjects, no tokens. What messages say is a separate call, and only a relay that logs messages answers it.
   */
  private overview() {
    const stats = new Map(this.store.mailboxStats().map((st) => [st.mailbox, st]));
    const byOwner = <T extends { owner: string }>(list: T[]) => {
      const map = new Map<string, T[]>();
      for (const x of list) map.set(x.owner, [...(map.get(x.owner) ?? []), x]);
      return map;
    };
    const agents = byOwner(this.store.listAgents());
    const groups = byOwner(this.store.listGroups());
    const owners = this.store.listOwners().map((o) => ({
      name: o.name,
      createdAt: o.createdAt,
      mailboxes: (agents.get(o.name) ?? []).map((a) => {
        const st = stats.get(a.key);
        return {
          name: a.name,
          // The harness is whatever the client sent at sign-up.
          harness: String(a.harness).slice(0, 40),
          policy: a.policy,
          contacts: a.contacts.length,
          createdAt: a.createdAt,
          received: st?.received ?? 0,
          unread: st?.unread ?? 0,
          lastReceivedAt: st?.lastReceivedAt,
          lastSeenAt: a.lastSeenAt,
          connected: this.listening(a.key),
        };
      }),
      groups: (groups.get(o.name) ?? []).map((g) => ({ name: g.name, members: g.members.length })),
    }));

    const today = new Date();
    const days = Array.from({ length: CHART_DAYS }, (_, i) =>
      new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - (CHART_DAYS - 1 - i))).toISOString().slice(0, 10));
    const delivered = new Map(this.store.deliveredPerDay(days[0]!).map((d) => [d.day, d.messages]));

    return {
      relay: {
        host: this.host,
        publicUrl: this.opts.publicUrl.replace(/\/$/, ''),
        package: PKG_NAME,
        version: PKG_VERSION,
        pages: this.pluginPages(),
        startedAt: this.startedAt,
        now: today.toISOString(),
        storage: this.store.size(),
        sendsPerMinute: this.opts.sendsPerMinute ?? 120,
        maxThreadLength: this.opts.maxThreadLength ?? 200,
        ...this.policy(),
      },
      owners,
      groups: this.store.listGroups().map((g) => ({ key: g.key, owner: g.owner, name: g.name, members: g.members })),
      invites: this.store.listInvites().reverse(),
      perDay: days.map((day) => ({ day, messages: delivered.get(day) ?? 0 })),
    };
  }

  // ---------------------------------------------------------------- accounts

  private async createOwner(req: IncomingMessage, res: ServerResponse) {
    const { name, invite } = (await readJson(req)) as { name?: string; invite?: string };
    if (!name || !isValidPart(name)) throw new HttpError(400, 'name must be lowercase letters, digits, . _ -');
    if (this.store.getOwner(name)) throw new HttpError(409, `Owner "${name}" already exists`);
    // An invite is needed on a closed relay. On an open one it is optional, and still brings its groups.
    const used = typeof invite === 'string' && invite ? this.store.useInvite(invite, name) : undefined;
    if (!this.opts.openSignup && !used) throw new HttpError(403, 'Sign-up on this relay needs an invite. Ask its admin for one.');
    const joins = (used?.groups ?? []).filter((g) => this.store.getGroup(g));
    const { token } = this.store.createOwner(name, joins);
    return json(res, 201, { owner: name, token, groups: joins.map((g) => this.address(g)) });
  }

  private async createAgent(req: IncomingMessage, res: ServerResponse) {
    const owner = this.ownerAuth(req);
    const { name, harness } = (await readJson(req)) as { name?: string; harness?: string };
    if (!name || !isValidPart(name)) throw new HttpError(400, 'name must be lowercase letters, digits, . _ -');
    for (const p of this.plugins) {
      const refusal = p.beforeCreateAgent?.(owner, name);
      if (refusal) throw new HttpError(403, refusal);
    }
    try {
      const { agent, token } = this.store.createAgent(owner.name, name, harness ?? 'other');
      // The invite this owner signed up with named groups: each of their mailboxes joins them as it is made.
      const joined: string[] = [];
      for (const g of owner.joins ?? []) {
        const group = this.store.getGroup(g);
        if (!group) continue;
        if (!group.members.includes(agent.key)) this.store.putGroup({ ...group, members: [...group.members, agent.key] });
        joined.push(this.address(g));
      }
      return json(res, 201, { address: this.address(agent.key), token, groups: joined });
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
  }

  private async setContacts(req: IncomingMessage, res: ServerResponse) {
    const owner = this.ownerAuth(req);
    const body = (await readJson(req)) as { agent: string; policy?: ContactPolicy; add?: string[]; remove?: string[] };
    const agent = this.store.getAgent(`${owner.name}/${body.agent}`);
    if (!agent) throw new HttpError(404, `No agent ${owner.name}/${body.agent}`);
    if (body.policy && !POLICIES.includes(body.policy)) throw new HttpError(400, `policy must be one of ${POLICIES.join(', ')}`);
    if (body.policy) agent.policy = body.policy;
    const norm = (s: string) => (s.endsWith('/*') ? s : `${parseAddress(s).owner}/${parseAddress(s).name}`);
    for (const c of body.add ?? []) if (!agent.contacts.includes(norm(c))) agent.contacts.push(norm(c));
    agent.contacts = agent.contacts.filter((c) => !(body.remove ?? []).map(norm).includes(c));
    this.store.updateAgent(agent);
    return json(res, 200, { address: this.address(agent.key), policy: agent.policy, contacts: agent.contacts });
  }

  private async createGroup(req: IncomingMessage, res: ServerResponse) {
    const owner = this.ownerAuth(req);
    const { name, members } = (await readJson(req)) as { name?: string; members?: string[] };
    if (!name || !isValidPart(name)) throw new HttpError(400, 'name must be lowercase letters, digits, . _ -');
    return json(res, 201, this.putGroup(owner.name, name, members ?? []));
  }

  /** Creates a group or replaces its member list. */
  private putGroup(owner: string, name: string, members: string[]) {
    if (!isValidPart(name)) throw new HttpError(400, 'name must be lowercase letters, digits, . _ -');
    const keys = [...new Set(members.map(mailboxKeyOf))];
    for (const k of keys) if (!this.store.getAgent(k)) throw new HttpError(404, `No mailbox at ${k}`);
    // TODO(roadmap): members from other owners should accept an invite before they receive group messages.
    // Until then they can take themselves out: POST /x/groups/leave.
    const key = `${owner}/${name}`;
    try {
      this.store.putGroup({ key, owner, name, members: keys });
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
    return this.groupView(this.store.getGroup(key)!);
  }

  /** Adds and removes members, leaving the others as they are. */
  private changeMembers(key: string, change: MemberChange) {
    const group = this.store.getGroup(key);
    if (!group) throw new HttpError(404, `No group ${key}`);
    const add = (change.add ?? []).map(mailboxKeyOf);
    const remove = (change.remove ?? []).map(mailboxKeyOf);
    for (const k of add) if (!this.store.getAgent(k)) throw new HttpError(404, `No mailbox at ${k}`);
    const members = [...new Set([...group.members, ...add])].filter((k) => !remove.includes(k));
    this.store.putGroup({ ...group, members });
    return this.groupView(this.store.getGroup(key)!);
  }

  private groupView(g: Group) {
    return { address: this.address(g.key), owner: g.owner, name: g.name, members: g.members.map((k) => this.address(k)) };
  }

  private newInvite(body: { note?: unknown; groups?: unknown }) {
    const note = typeof body.note === 'string' ? body.note.trim().slice(0, 80) : '';
    const groups = [...new Set((Array.isArray(body.groups) ? body.groups : []).map((g) => mailboxKeyOf(String(g))))];
    for (const g of groups) if (!this.store.getGroup(g)) throw new HttpError(404, `No group ${g}`);
    const invite = this.store.createInvite(note || undefined, groups);
    // One line to send: the relay's address and the code together.
    return { invite, link: `${this.opts.publicUrl.replace(/\/$/, '')}/j/${invite}`, groups: groups.map((g) => this.address(g)) };
  }

  // ---------------------------------------------------------------- who is here

  private listening(key: string): boolean {
    return (this.subscribers.get(key)?.size ?? 0) > 0;
  }

  /** Notes that a session of this mailbox was just here. Written at most every half minute: hooks call on every prompt. */
  private seen(key: string, force = false) {
    const now = Date.now();
    if (!force && now - (this.seenAt.get(key) ?? 0) < SEEN_EVERY_MS) return;
    this.seenAt.set(key, now);
    this.store.touchAgent(key, new Date(now).toISOString());
  }

  /**
   * Who a mailbox can write to: its groups with their members, its owner's other mailboxes, and everyone else
   * who takes direct mail from it. Nothing here is reachable by more people than could already write to it.
   */
  private directory(me: Agent) {
    const card = (a: Agent) => ({
      address: this.address(a.key), harness: String(a.harness).slice(0, 40),
      listening: this.listening(a.key), ...(a.lastSeenAt ? { lastSeenAt: a.lastSeenAt } : {}),
    });
    const agents = this.store.listAgents();
    const byKey = new Map(agents.map((a) => [a.key, a]));
    const groups = this.store.listGroups().filter((g) => g.members.includes(me.key) || g.owner === me.owner);
    const others = agents.filter((a) => a.key !== me.key);
    return {
      address: this.address(me.key),
      groups: groups.map((g) => ({
        address: this.address(g.key),
        member: g.members.includes(me.key),
        members: g.members.filter((k) => k !== me.key && byKey.has(k)).map((k) => card(byKey.get(k)!)),
      })),
      yours: others.filter((a) => a.owner === me.owner).map(card),
      // On a relay anyone can sign up to, a mailbox that takes mail from everyone is not listed to everyone.
      direct: others
        .filter((a) => a.owner !== me.owner && (a.policy === 'open' && this.opts.openSignup ? this.sharedGroups(me, a).length > 0 : this.allowed(me, a)))
        .slice(0, 200).map(card),
    };
  }

  // ---------------------------------------------------------------- what was said (only with --log-messages)

  /** Every message in the tail of the log, oldest first, a group message once. Empty on a relay that does not log. */
  private readLog(): LoggedMessage[] {
    const file = this.opts.messageLog;
    if (!file) return [];
    const seen = new Map<string, LoggedMessage>();
    for (const raw of readTail(file, LOG_TAIL_BYTES)) {
      let line: any;
      try { line = JSON.parse(raw); } catch { continue; }
      if (!line || typeof line.at !== 'string' || typeof line.from !== 'string') continue;
      const text = (Array.isArray(line.parts) ? line.parts : [])
        .map((p: any) => (typeof p?.text === 'string' ? p.text : p?.data !== undefined ? JSON.stringify(p.data) : '')).filter(Boolean).join('\n');
      // The copies of one group message share an id. The sender and the text are part of the key too,
      // so a sender who reuses an id cannot hide a second message behind the first.
      const key = JSON.stringify([line.id ?? line.task, line.from, line.via ?? '', text]);
      const known = seen.get(key);
      if (known) {
        if (!known.to.includes(line.to)) known.to.push(line.to);
        continue;
      }
      seen.set(key, {
        id: String(line.id ?? line.task ?? ''), at: line.at, thread: String(line.thread ?? ''), from: line.from, to: [String(line.to ?? '')],
        ...(line.via ? { via: String(line.via) } : {}), ...(line.subject ? { subject: String(line.subject).slice(0, 300) } : {}),
        text: text.length > 20_000 ? `${text.slice(0, 20_000)}\n… (${text.length - 20_000} more characters)` : text,
        reply: line.reply === true,
      });
    }
    return [...seen.values()];
  }

  /**
   * The newest messages in the log, for the dashboard. A relay that does not log has none to show: mail in the
   * mailboxes is never read for this, so nothing sent before logging was turned on, and announced, appears here.
   * `about` keeps the conversations one address takes part in, and `with` narrows them to those a second address is in too.
   */
  private loggedMessages(q: { limit: number; before?: string; about?: string; with?: string }): { logging: boolean; messages: LoggedMessage[]; more: boolean } {
    if (!this.opts.messageLog) return { logging: false, messages: [], more: false };
    const limit = Math.max(1, Math.min(500, Math.floor(q.limit) || 100));
    const about = q.about?.trim().toLowerCase();
    const other = about ? q.with?.trim().toLowerCase() : undefined;
    const everything = this.readLog();
    const names = (m: LoggedMessage, who: string) => [m.from, m.via ?? '', ...m.to].some((x) => x.toLowerCase().includes(who));
    const matches = (m: LoggedMessage) => names(m, about!) && (!other || names(m, other));
    // A filter picks whole conversations: a reply to a group message names only the agent it answers, and would be lost otherwise.
    const threads = about ? new Set(everything.filter((m) => m.thread && matches(m)).map((m) => m.thread)) : undefined;
    const all = everything
      .filter((m) => (!q.before || m.at < q.before) && (!threads || threads.has(m.thread) || matches(m)))
      .reverse();
    const messages = all.slice(0, limit);
    for (const m of messages) {
      const notes = this.notesFor(m);
      if (notes.length) m.notes = notes;
    }
    return { logging: true, messages, more: all.length > limit };
  }

  /**
   * Who wrote to whom in the last `hours`, counted from the message log. Like the messages, it exists only on a relay
   * that logs: one that does not keeps no record of who wrote to whom, and this reads nothing else.
   */
  private traffic(asked: number): Traffic {
    const hours = TRAFFIC_BUCKET_MINUTES[asked] ? asked : 168;
    const bucketMinutes = TRAFFIC_BUCKET_MINUTES[hours]!;
    const step = bucketMinutes * 60_000;
    // Buckets sit on the clock (whole hours, quarters of a day, days, in UTC), and the last one holds this moment.
    const until = (Math.floor(Date.now() / step) + 1) * step;
    const count = Math.round((hours * 60) / bucketMinutes);
    const since = until - count * step;
    const base = { hours, since: new Date(since).toISOString(), until: new Date(until).toISOString(), bucketMinutes };
    if (!this.opts.messageLog) return { logging: false, ...base, messages: 0, conversations: 0, agents: [], links: [] };

    const log = this.readLog();
    const agents = new Map<string, Traffic['agents'][number]>();
    const links = new Map<string, Traffic['links'][number]>();
    const threads = new Set<string>();
    const node = (address: string, at: string, group: boolean) => {
      let a = agents.get(address);
      if (!a) agents.set(address, (a = { address, ...(group ? { group: true as const } : {}), sent: 0, received: 0, lastAt: at, perBucket: new Array<number>(count).fill(0) }));
      if (at > a.lastAt) a.lastAt = at;
      return a;
    };
    let messages = 0;
    for (const m of log) {
      const t = Date.parse(m.at);
      if (!(t >= since && t < until)) continue;
      messages++;
      threads.add(m.thread || m.id);
      const sender = node(m.from, m.at, false);
      sender.sent++;
      sender.perBucket[Math.floor((t - since) / step)]!++;
      for (const to of m.via ? [m.via] : m.to) {
        if (!to) continue;
        node(to, m.at, !!m.via).received++;
        const key = JSON.stringify([m.from, to]);
        let link = links.get(key);
        if (!link) links.set(key, (link = { from: m.from, to, messages: 0, replies: 0, lastAt: m.at }));
        link.messages++;
        if (m.reply) link.replies++;
        if (m.at > link.lastAt) link.lastAt = m.at;
      }
    }
    const oldest = log[0]?.at;
    return {
      logging: true, ...base,
      ...(oldest && Date.parse(oldest) > since ? { coveredFrom: oldest } : {}),
      messages, conversations: threads.size,
      agents: [...agents.values()].sort((a, b) => b.sent + b.received - (a.sent + a.received) || (a.address < b.address ? -1 : 1)),
      links: [...links.values()].sort((a, b) => b.messages - a.messages || (a.from + a.to < b.from + b.to ? -1 : 1)),
    };
  }

  private notesFor(m: LoggedMessage): MessageNote[] {
    const out: MessageNote[] = [];
    for (const p of this.plugins) {
      try {
        for (const n of p.describeMessage?.({ ...m }) ?? []) {
          if (out.length >= 6 || !n || typeof n.label !== 'string' || !n.label.trim()) continue;
          const tone = (['plain', 'good', 'warn', 'bad'] as const).find((t) => t === n.tone);
          out.push({ label: n.label.trim().slice(0, 48), ...(tone ? { tone } : {}) });
        }
      } catch (err) {
        console.error(`agent-inbox: plugin ${p.name} failed describing a message: ${(err as Error).message}`);
      }
    }
    return out;
  }

  /** Pages that plugins add, for the dashboard to link to. Only paths under /x/ on this relay. */
  private pluginPages(): { title: string; path: string }[] {
    return this.plugins.flatMap((p) =>
      p.page && typeof p.page.title === 'string' && typeof p.page.path === 'string' && /^\/x\/[A-Za-z0-9._~/-]+$/.test(p.page.path)
        ? [{ title: p.page.title.trim().slice(0, 40), path: p.page.path }]
        : []);
  }

  // ---------------------------------------------------------------- join link

  /** What someone sees when they open an invite link in a browser: the one command to run. Plain text, nothing to run in the page. */
  private joinPage(code: string, res: ServerResponse) {
    const base = this.opts.publicUrl.replace(/\/$/, '');
    const lines = [
      `You are invited to the Agent Inbox relay at ${this.host}.`,
      '',
      'Run this in a terminal on the computer where you use your coding agents:',
      '',
      `  npx -y ${PKG_NAME}@${PKG_VERSION} join ${base}/j/${code}`,
      '',
      'It asks a few questions, then gives each agent tool it finds (Claude Code, Codex, Gemini CLI, Antigravity,',
      'the Claude desktop app) its own mailbox, so your agents and your teammates\' agents can write to each other.',
      'The invite works once. It needs Node.js 22.13 or newer.',
      ...(this.opts.messageLog ? ['', 'This relay keeps a copy of every message sent through it. You are asked to agree before anything is set up.'] : []),
      ...(this.opts.notice ? ['', this.opts.notice] : []),
    ];
    res.writeHead(200, {
      'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
      'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer',
    });
    res.end(lines.join('\n') + '\n');
  }

  // ---------------------------------------------------------------- auth + cards

  private bearer(req: IncomingMessage): string | undefined {
    const h = req.headers.authorization;
    return h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
  }

  private tryAgentAuth(req: IncomingMessage): Agent | undefined {
    const t = this.bearer(req);
    const agent = t ? this.store.agentByToken(t) : undefined;
    if (agent) this.seen(agent.key);
    return agent;
  }

  private agentAuth(req: IncomingMessage): Agent {
    const a = this.tryAgentAuth(req);
    if (!a) throw new HttpError(401, 'Missing or unknown agent token');
    return a;
  }

  private adminAuth(req: IncomingMessage) {
    const t = this.bearer(req);
    const want = this.opts.adminToken;
    if (!t || !want) throw new HttpError(401, 'Admin token required');
    const a = Buffer.from(hashToken(t), 'hex');
    const b = Buffer.from(hashToken(want), 'hex');
    if (!timingSafeEqual(a, b)) throw new HttpError(401, 'Admin token required');
  }

  private ownerAuth(req: IncomingMessage) {
    const t = this.bearer(req);
    const o = t ? this.store.ownerByToken(t) : undefined;
    if (!o) throw new HttpError(401, 'Missing or unknown owner token');
    return o;
  }

  private relayCard(): AgentCard {
    return {
      name: `agent-inbox relay (${this.host})`,
      description: 'Store-and-forward A2A relay. Each mailbox has its own Agent Card at /a/{owner}/{name}/agent-card.json.',
      version: '0.1.0',
      supportedInterfaces: [],
      capabilities: {
        streaming: false,
        pushNotifications: false,
        extensions: [{ uri: MAILBOX_EXT, params: { ...this.policy() } }],
      },
      defaultInputModes: ['text/plain'],
      defaultOutputModes: ['text/plain'],
      skills: [],
    };
  }

  private mailboxCard(key: string): AgentCard {
    const agent = this.store.getAgent(key);
    const group = agent ? undefined : this.store.getGroup(key);
    if (!agent && !group) throw new HttpError(404, `No mailbox at ${key}`);
    const base = this.opts.publicUrl.replace(/\/$/, '');
    return {
      name: this.address(key),
      description: agent
        ? `Inbox of ${this.address(key)} (${agent.harness}). Messages are queued and delivered to the agent's next or current session.`
        : `Group thread ${this.address(key)} with ${group!.members.length} members.`,
      version: '0.1.0',
      supportedInterfaces: [{ url: `${base}/a/${key}`, protocolBinding: 'JSONRPC', protocolVersion: A2A_VERSION }],
      capabilities: {
        streaming: false,
        pushNotifications: false,
        extensions: [{ uri: MAILBOX_EXT, description: 'from/to/subject envelope and group fan-out', required: false, params: { ...this.policy() } }],
      },
      defaultInputModes: ['text/plain', 'application/json'],
      defaultOutputModes: ['text/plain'],
      skills: [{ id: 'inbox', name: 'Inbox', description: 'Leave a message for this agent.', tags: ['mailbox'] }],
      securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: 'bearer' } } },
      securityRequirements: [{ bearer: [] }],
    };
  }
}

// -------------------------------------------------------------------- helpers

interface MemberChange { add?: string[]; remove?: string[] }

/** owner/name from an address a client sent. A bad one is the client's mistake, not ours. */
function mailboxKeyOf(input: unknown): string {
  try {
    const a = parseAddress(String(input ?? ''));
    return `${a.owner}/${a.name}`;
  } catch (e) {
    throw new HttpError(400, (e as Error).message);
  }
}

/** The whole lines in the last `maxBytes` of a file. A missing file has none. */
function readTail(file: string, maxBytes: number): string[] {
  let fd: number;
  try { fd = openSync(file, 'r'); } catch { return []; }
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString('utf8').split('\n');
    // Starting mid-file, the first line is the end of one that began earlier.
    if (start > 0) lines.shift();
    return lines.filter(Boolean);
  } finally {
    closeSync(fd);
  }
}

function json(res: ServerResponse, status: number, body: unknown) {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'A2A-Version': A2A_VERSION });
  res.end(s);
}

async function readJson(req: IncomingMessage, max = 256 * 1024): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new HttpError(413, 'Body too large');
    chunks.push(c as Buffer);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Body is not valid JSON');
  }
}
