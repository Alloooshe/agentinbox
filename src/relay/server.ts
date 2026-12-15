// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import {
  A2A_VERSION, MAILBOX_EXT, JsonRpcErrors,
  type AgentCard, type Message, type Task, type JsonRpcRequest, type MailboxMeta, mailboxMeta,
} from '../core/a2a.js';
import { parseAddress, isValidPart } from '../core/address.js';
import { MemoryStore, type Store, type Agent, type InboxItem, type ContactPolicy } from './store.js';
import { hashToken } from './store.js';
import { timingSafeEqual } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { PKG_NAME, PKG_VERSION } from '../core/pkg.js';
import { DASHBOARD_CSP, DASHBOARD_PAGE } from './dashboard.js';
import type { RelayPlugin, Delivery, RelayApi } from './plugins.js';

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
    if (path.startsWith('/x/admin/')) return this.admin(method, path, req, res);

    let m = path.match(/^\/a\/([^/]+)\/([^/]+)\/agent-card\.json$/);
    if (method === 'GET' && m) return json(res, 200, this.mailboxCard(`${m[1]}/${m[2]}`));

    m = path.match(/^\/a\/([^/]+)\/([^/]+)$/);
    if (method === 'POST' && m) return this.handleJsonRpc(`${m[1]}/${m[2]}`, req, res);

    if (method === 'POST' && path === '/x/owners') return this.createOwner(req, res);
    if (method === 'POST' && path === '/x/agents') return this.createAgent(req, res);
    if (method === 'POST' && path === '/x/invites') {
      this.adminAuth(req);
      return json(res, 201, { invite: this.store.createInvite() });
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
      this.store.deleteAgent(key);
      return json(res, 200, { deleted: this.address(key) });
    }
    if (method === 'POST' && path === '/x/contacts') return this.setContacts(req, res);
    if (method === 'POST' && path === '/x/groups') return this.createGroup(req, res);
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
      if (!opts.isReply && !this.allowed(sender, target)) throw new HttpError(403, `${toKey} does not accept messages from ${sender.key}`);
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
        messageId: input.messageId ?? randomUUID(),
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
    if (meta) this.logMessage(d.item, meta);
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

  private logMessage(item: InboxItem, meta: MailboxMeta) {
    const file = this.opts.messageLog;
    if (!file) return;
    const line = {
      at: item.receivedAt,
      thread: item.contextId,
      task: item.taskId,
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
    if (target.policy === 'contacts') {
      return target.contacts.includes(sender.key) || target.contacts.includes(`${sender.owner}/*`);
    }
    return false;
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
    req.on('close', () => set!.delete(res));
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

  private async admin(method: string, path: string, req: IncomingMessage, res: ServerResponse) {
    if (dashboardState(this.opts.adminToken) !== 'on') throw new HttpError(404, DASHBOARD_OFF);
    this.adminAuth(req);
    res.setHeader('Cache-Control', 'no-store');

    if (method === 'GET' && path === '/x/admin/overview') return json(res, 200, this.overview());
    if (method === 'POST' && path === '/x/admin/invites') {
      const { note } = (await readJson(req)) as { note?: unknown };
      const text = typeof note === 'string' ? note.trim().slice(0, 80) : '';
      return json(res, 201, { invite: this.store.createInvite(text || undefined) });
    }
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
      this.sendLog.delete(key);
      this.store.deleteAgent(key);
      return json(res, 200, { deleted: this.address(key) });
    }
    m = path.match(/^\/x\/admin\/owners\/([^/]+)$/);
    if (method === 'DELETE' && m) return json(res, 200, { removed: m[1], mailboxes: this.removeOwner(m[1]!) });
    throw new HttpError(404, 'Not found');
  }

  private removeOwner(name: string): number {
    if (!this.store.getOwner(name)) throw new HttpError(404, `No owner ${name}`);
    const mailboxes = this.store.listAgents().filter((a) => a.owner === name);
    for (const a of mailboxes) {
      this.dropStreams(a.key);
      this.sendLog.delete(a.key);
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

  /** Everything the dashboard shows. Counts, names and times only: no message text, no subjects, no tokens. */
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
          connected: (this.subscribers.get(a.key)?.size ?? 0) > 0,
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
        startedAt: this.startedAt,
        now: today.toISOString(),
        storage: this.store.size(),
        sendsPerMinute: this.opts.sendsPerMinute ?? 120,
        maxThreadLength: this.opts.maxThreadLength ?? 200,
        ...this.policy(),
      },
      owners,
      invites: this.store.listInvites().reverse(),
      perDay: days.map((day) => ({ day, messages: delivered.get(day) ?? 0 })),
    };
  }

  // ---------------------------------------------------------------- accounts

  private async createOwner(req: IncomingMessage, res: ServerResponse) {
    const { name, invite } = (await readJson(req)) as { name?: string; invite?: string };
    if (!name || !isValidPart(name)) throw new HttpError(400, 'name must be lowercase letters, digits, . _ -');
    if (this.store.getOwner(name)) throw new HttpError(409, `Owner "${name}" already exists`);
    if (!this.opts.openSignup && !(invite && this.store.useInvite(invite, name))) {
      throw new HttpError(403, 'Sign-up on this relay needs an invite. Ask its admin for one.');
    }
    const { token } = this.store.createOwner(name);
    return json(res, 201, { owner: name, token });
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
      return json(res, 201, { address: this.address(agent.key), token });
    } catch (e) {
      throw new HttpError(409, (e as Error).message);
    }
  }

  private async setContacts(req: IncomingMessage, res: ServerResponse) {
    const owner = this.ownerAuth(req);
    const body = (await readJson(req)) as { agent: string; policy?: ContactPolicy; add?: string[]; remove?: string[] };
    const agent = this.store.getAgent(`${owner.name}/${body.agent}`);
    if (!agent) throw new HttpError(404, `No agent ${owner.name}/${body.agent}`);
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
    const keys = (members ?? []).map((m) => {
      const a = parseAddress(m);
      return `${a.owner}/${a.name}`;
    });
    for (const k of keys) if (!this.store.getAgent(k)) throw new HttpError(404, `No mailbox at ${k}`);
    // TODO(roadmap): members from other owners should accept an invite before they receive group messages.
    const key = `${owner.name}/${name}`;
    this.store.putGroup({ key, owner: owner.name, name, members: keys });
    return json(res, 201, { address: this.address(key), members: keys.map((k) => this.address(k)) });
  }

  // ---------------------------------------------------------------- auth + cards

  private bearer(req: IncomingMessage): string | undefined {
    const h = req.headers.authorization;
    return h?.startsWith('Bearer ') ? h.slice(7).trim() : undefined;
  }

  private tryAgentAuth(req: IncomingMessage): Agent | undefined {
    const t = this.bearer(req);
    return t ? this.store.agentByToken(t) : undefined;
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
