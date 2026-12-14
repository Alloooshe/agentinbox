// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026 Ali (https://github.com/Alloooshe)
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createRequire } from 'node:module';
import type { Message, Task } from '../core/a2a.js';

export type ContactPolicy = 'owner' | 'contacts' | 'open';

export interface Owner {
  name: string;
  tokenHash: string;
}

export interface Agent {
  key: string; // owner/name
  owner: string;
  name: string;
  harness: string;
  tokenHash: string;
  policy: ContactPolicy;
  /** Addresses (owner/name) or whole owners (owner/*) allowed to message this agent under the `contacts` policy. */
  contacts: string[];
  createdAt: string;
}

export interface Group {
  key: string; // owner/name
  owner: string;
  name: string;
  members: string[]; // mailbox keys
}

export interface InboxItem {
  /** Task id at the recipient's mailbox. */
  taskId: string;
  contextId: string;
  mailbox: string;
  message: Message;
  receivedAt: string;
  readAt?: string;
}

/** Storage for the relay. SqliteStore is the default; MemoryStore is for tests. */
export interface Store {
  createOwner(name: string): { owner: Owner; token: string };
  getOwner(name: string): Owner | undefined;
  ownerByToken(token: string): Owner | undefined;
  createAgent(owner: string, name: string, harness: string): { agent: Agent; token: string };
  getAgent(key: string): Agent | undefined;
  agentByToken(token: string): Agent | undefined;
  updateAgent(agent: Agent): void;
  /** Issues a new token for a mailbox; the old one stops working at once. */
  rotateAgentToken(key: string): string;
  deleteAgent(key: string): void;
  putGroup(group: Group): void;
  getGroup(key: string): Group | undefined;
  putTask(mailbox: string, task: Task): void;
  getTask(mailbox: string, id: string): Task | undefined;
  listTasks(mailbox: string, contextId?: string): Task[];
  countThread(mailbox: string, contextId: string): number;
  deliver(item: InboxItem): void;
  inbox(mailbox: string, unreadOnly: boolean): InboxItem[];
  markRead(mailbox: string, taskId: string): boolean;
  createInvite(): string;
  /** Returns true and consumes the invite if it is valid and unused. */
  useInvite(code: string, owner: string): boolean;
  close(): void;
}

export const newToken = (prefix: string) => `${prefix}_${randomBytes(24).toString('base64url')}`;
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');
const now = () => new Date().toISOString();

// ------------------------------------------------------------------ in memory

export class MemoryStore implements Store {
  private owners = new Map<string, Owner>();
  private agents = new Map<string, Agent>();
  private groups = new Map<string, Group>();
  private tasks = new Map<string, Map<string, Task>>();
  private items = new Map<string, InboxItem[]>();
  private invites = new Map<string, string | null>();

  createOwner(name: string) {
    if (this.owners.has(name)) throw new Error(`Owner "${name}" already exists`);
    const token = newToken('own');
    const owner = { name, tokenHash: hashToken(token) };
    this.owners.set(name, owner);
    return { owner, token };
  }
  getOwner(name: string) {
    return this.owners.get(name);
  }
  ownerByToken(token: string) {
    const h = hashToken(token);
    return [...this.owners.values()].find((o) => o.tokenHash === h);
  }
  createAgent(owner: string, name: string, harness: string) {
    const key = `${owner}/${name}`;
    if (this.agents.has(key) || this.groups.has(key)) throw new Error(`Address "${key}" is taken`);
    const token = newToken('agt');
    const agent: Agent = { key, owner, name, harness, tokenHash: hashToken(token), policy: 'owner', contacts: [], createdAt: now() };
    this.agents.set(key, agent);
    return { agent, token };
  }
  getAgent(key: string) {
    return this.agents.get(key);
  }
  agentByToken(token: string) {
    const h = hashToken(token);
    return [...this.agents.values()].find((a) => a.tokenHash === h);
  }
  updateAgent(agent: Agent) {
    this.agents.set(agent.key, agent);
  }
  rotateAgentToken(key: string) {
    const a = this.agents.get(key);
    if (!a) throw new Error(`No agent ${key}`);
    const token = newToken('agt');
    a.tokenHash = hashToken(token);
    return token;
  }
  deleteAgent(key: string) {
    this.agents.delete(key);
    this.items.delete(key);
    this.tasks.delete(key);
  }
  putGroup(group: Group) {
    if (this.agents.has(group.key)) throw new Error(`Address "${group.key}" is taken`);
    this.groups.set(group.key, group);
  }
  getGroup(key: string) {
    return this.groups.get(key);
  }
  putTask(mailbox: string, task: Task) {
    let m = this.tasks.get(mailbox);
    if (!m) this.tasks.set(mailbox, (m = new Map()));
    m.set(task.id, structuredClone(task));
  }
  getTask(mailbox: string, id: string) {
    const t = this.tasks.get(mailbox)?.get(id);
    return t && structuredClone(t);
  }
  listTasks(mailbox: string, contextId?: string) {
    const all = [...(this.tasks.get(mailbox)?.values() ?? [])].map((t) => structuredClone(t));
    return contextId ? all.filter((t) => t.contextId === contextId) : all;
  }
  countThread(mailbox: string, contextId: string) {
    return this.listTasks(mailbox, contextId).length;
  }
  deliver(item: InboxItem) {
    let list = this.items.get(item.mailbox);
    if (!list) this.items.set(item.mailbox, (list = []));
    list.push(structuredClone(item));
  }
  inbox(mailbox: string, unreadOnly: boolean) {
    const list = (this.items.get(mailbox) ?? []).map((i) => structuredClone(i));
    return unreadOnly ? list.filter((i) => !i.readAt) : list;
  }
  markRead(mailbox: string, taskId: string) {
    const item = (this.items.get(mailbox) ?? []).find((i) => i.taskId === taskId && !i.readAt);
    if (!item) return false;
    item.readAt = now();
    return true;
  }
  createInvite() {
    const code = newToken('inv');
    this.invites.set(hashToken(code), null);
    return code;
  }
  useInvite(code: string, owner: string) {
    const h = hashToken(code);
    if (this.invites.get(h) !== null) return false;
    this.invites.set(h, owner);
    return true;
  }
  close() {}
}

// ------------------------------------------------------------------ SQLite

/** node:sqlite prints an ExperimentalWarning on load; keep it out of the relay's output. */
function loadSqlite(): any {
  const original = process.emitWarning;
  process.emitWarning = ((w: any, ...rest: any[]) => {
    if (String(typeof w === 'string' ? w : w?.message).includes('SQLite')) return;
    return (original as any).call(process, w, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)('node:sqlite');
  } finally {
    process.emitWarning = original;
  }
}

/**
 * Durable store on Node's built-in SQLite (node:sqlite, Node 22.13+), so self-hosting needs no
 * native modules: one process and one file. Hosted relays can implement Store on Postgres.
 */
export class SqliteStore implements Store {
  private db: any;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    // Loaded lazily so the in-memory store and the CLI work without it.
    const { DatabaseSync } = loadSqlite();
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS owners (name TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS agents (
        key TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES owners(name), name TEXT NOT NULL, harness TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, policy TEXT NOT NULL, contacts TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS groups (key TEXT PRIMARY KEY, owner TEXT NOT NULL, name TEXT NOT NULL, members TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (
        mailbox TEXT NOT NULL, id TEXT NOT NULL, context_id TEXT NOT NULL, body TEXT NOT NULL, updated_at TEXT NOT NULL,
        PRIMARY KEY (mailbox, id));
      CREATE INDEX IF NOT EXISTS tasks_thread ON tasks (mailbox, context_id);
      CREATE TABLE IF NOT EXISTS items (
        mailbox TEXT NOT NULL, task_id TEXT NOT NULL, context_id TEXT NOT NULL, message TEXT NOT NULL,
        received_at TEXT NOT NULL, read_at TEXT, PRIMARY KEY (mailbox, task_id));
      CREATE INDEX IF NOT EXISTS items_unread ON items (mailbox, read_at);
      CREATE TABLE IF NOT EXISTS invites (code_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, used_by TEXT);
    `);
  }

  private agentRow(r: any): Agent | undefined {
    if (!r) return undefined;
    return {
      key: r.key, owner: r.owner, name: r.name, harness: r.harness, tokenHash: r.token_hash,
      policy: r.policy, contacts: JSON.parse(r.contacts), createdAt: r.created_at,
    };
  }

  createOwner(name: string) {
    if (this.getOwner(name)) throw new Error(`Owner "${name}" already exists`);
    const token = newToken('own');
    this.db.prepare('INSERT INTO owners (name, token_hash, created_at) VALUES (?, ?, ?)').run(name, hashToken(token), now());
    return { owner: { name, tokenHash: hashToken(token) }, token };
  }
  getOwner(name: string) {
    const r = this.db.prepare('SELECT name, token_hash FROM owners WHERE name = ?').get(name);
    return r ? { name: r.name, tokenHash: r.token_hash } : undefined;
  }
  ownerByToken(token: string) {
    const r = this.db.prepare('SELECT name, token_hash FROM owners WHERE token_hash = ?').get(hashToken(token));
    return r ? { name: r.name, tokenHash: r.token_hash } : undefined;
  }
  createAgent(owner: string, name: string, harness: string) {
    const key = `${owner}/${name}`;
    if (this.getAgent(key) || this.getGroup(key)) throw new Error(`Address "${key}" is taken`);
    const token = newToken('agt');
    const agent: Agent = { key, owner, name, harness, tokenHash: hashToken(token), policy: 'owner', contacts: [], createdAt: now() };
    this.db
      .prepare('INSERT INTO agents (key, owner, name, harness, token_hash, policy, contacts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(key, owner, name, harness, agent.tokenHash, agent.policy, '[]', agent.createdAt);
    return { agent, token };
  }
  getAgent(key: string) {
    return this.agentRow(this.db.prepare('SELECT * FROM agents WHERE key = ?').get(key));
  }
  agentByToken(token: string) {
    return this.agentRow(this.db.prepare('SELECT * FROM agents WHERE token_hash = ?').get(hashToken(token)));
  }
  updateAgent(a: Agent) {
    this.db
      .prepare('UPDATE agents SET harness = ?, policy = ?, contacts = ?, token_hash = ? WHERE key = ?')
      .run(a.harness, a.policy, JSON.stringify(a.contacts), a.tokenHash, a.key);
  }
  rotateAgentToken(key: string) {
    const token = newToken('agt');
    const r = this.db.prepare('UPDATE agents SET token_hash = ? WHERE key = ?').run(hashToken(token), key);
    if (r.changes === 0) throw new Error(`No agent ${key}`);
    return token;
  }
  deleteAgent(key: string) {
    this.db.prepare('DELETE FROM items WHERE mailbox = ?').run(key);
    this.db.prepare('DELETE FROM tasks WHERE mailbox = ?').run(key);
    this.db.prepare('DELETE FROM agents WHERE key = ?').run(key);
  }
  putGroup(g: Group) {
    if (this.getAgent(g.key)) throw new Error(`Address "${g.key}" is taken`);
    this.db
      .prepare('INSERT INTO groups (key, owner, name, members) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET members = excluded.members')
      .run(g.key, g.owner, g.name, JSON.stringify(g.members));
  }
  getGroup(key: string) {
    const r = this.db.prepare('SELECT * FROM groups WHERE key = ?').get(key);
    return r ? { key: r.key, owner: r.owner, name: r.name, members: JSON.parse(r.members) } : undefined;
  }
  putTask(mailbox: string, t: Task) {
    this.db
      .prepare(`INSERT INTO tasks (mailbox, id, context_id, body, updated_at) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(mailbox, id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`)
      .run(mailbox, t.id, t.contextId, JSON.stringify(t), now());
  }
  getTask(mailbox: string, id: string) {
    const r = this.db.prepare('SELECT body FROM tasks WHERE mailbox = ? AND id = ?').get(mailbox, id);
    return r ? (JSON.parse(r.body) as Task) : undefined;
  }
  listTasks(mailbox: string, contextId?: string) {
    const rows = contextId
      ? this.db.prepare('SELECT body FROM tasks WHERE mailbox = ? AND context_id = ? ORDER BY rowid').all(mailbox, contextId)
      : this.db.prepare('SELECT body FROM tasks WHERE mailbox = ? ORDER BY rowid').all(mailbox);
    return rows.map((r: any) => JSON.parse(r.body) as Task);
  }
  countThread(mailbox: string, contextId: string) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM tasks WHERE mailbox = ? AND context_id = ?').get(mailbox, contextId).n as number;
  }
  deliver(i: InboxItem) {
    this.db
      .prepare('INSERT INTO items (mailbox, task_id, context_id, message, received_at, read_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(i.mailbox, i.taskId, i.contextId, JSON.stringify(i.message), i.receivedAt, i.readAt ?? null);
  }
  inbox(mailbox: string, unreadOnly: boolean) {
    const rows = this.db
      .prepare(`SELECT * FROM items WHERE mailbox = ? ${unreadOnly ? 'AND read_at IS NULL' : ''} ORDER BY rowid`)
      .all(mailbox);
    return rows.map((r: any) => ({
      taskId: r.task_id, contextId: r.context_id, mailbox: r.mailbox, message: JSON.parse(r.message),
      receivedAt: r.received_at, ...(r.read_at ? { readAt: r.read_at } : {}),
    }));
  }
  markRead(mailbox: string, taskId: string) {
    return this.db.prepare('UPDATE items SET read_at = ? WHERE mailbox = ? AND task_id = ? AND read_at IS NULL').run(now(), mailbox, taskId).changes > 0;
  }
  createInvite() {
    const code = newToken('inv');
    this.db.prepare('INSERT INTO invites (code_hash, created_at) VALUES (?, ?)').run(hashToken(code), now());
    return code;
  }
  useInvite(code: string, owner: string) {
    return this.db.prepare('UPDATE invites SET used_by = ? WHERE code_hash = ? AND used_by IS NULL').run(owner, hashToken(code)).changes > 0;
  }
  close() {
    this.db.close();
  }
}
