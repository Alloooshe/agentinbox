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
  createdAt: string;
  /** Groups (owner/name) every mailbox of this owner is added to when it is created. Set by the invite they signed up with. */
  joins?: string[];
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
  /** The last time a session of this mailbox talked to the relay: read mail, sent, or opened the live stream. */
  lastSeenAt?: string;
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

/** What the relay's operator may see about one mailbox: counts and times, never what a message says. */
export interface MailboxStats {
  mailbox: string;
  received: number;
  unread: number;
  lastReceivedAt?: string;
}

export interface Invite {
  /** The first 12 characters of the code's hash. It tells invites apart and is useless for signing up. */
  id: string;
  createdAt: string;
  usedBy?: string;
  /** The operator's own reminder of who the invite is for. */
  note?: string;
  /** Groups (owner/name) the person's mailboxes are added to when they sign up with this invite. */
  groups?: string[];
}

/** Storage for the relay. SqliteStore is the default; MemoryStore is for tests. */
export interface Store {
  createOwner(name: string, joins?: string[]): { owner: Owner; token: string };
  getOwner(name: string): Owner | undefined;
  ownerByToken(token: string): Owner | undefined;
  createAgent(owner: string, name: string, harness: string): { agent: Agent; token: string };
  getAgent(key: string): Agent | undefined;
  agentByToken(token: string): Agent | undefined;
  updateAgent(agent: Agent): void;
  /** Records that a session of this mailbox was just here. */
  touchAgent(key: string, at: string): void;
  /** Issues a new token for a mailbox; the old one stops working at once. */
  rotateAgentToken(key: string): string;
  deleteAgent(key: string): void;
  putGroup(group: Group): void;
  getGroup(key: string): Group | undefined;
  /** Deletes a group, and takes it out of every invite and sign-up that would have added mailboxes to it. */
  deleteGroup(key: string): boolean;
  putTask(mailbox: string, task: Task): void;
  getTask(mailbox: string, id: string): Task | undefined;
  listTasks(mailbox: string, contextId?: string): Task[];
  countThread(mailbox: string, contextId: string): number;
  deliver(item: InboxItem): void;
  inbox(mailbox: string, unreadOnly: boolean): InboxItem[];
  markRead(mailbox: string, taskId: string): boolean;
  createInvite(note?: string, groups?: string[]): string;
  /** Consumes the invite if it is valid and unused, and returns the groups it adds the newcomer to. Otherwise undefined. */
  useInvite(code: string, owner: string): { groups: string[] } | undefined;

  // What the operator's dashboard reads and does.
  listOwners(): Owner[];
  listAgents(): Agent[];
  listGroups(): Group[];
  mailboxStats(): MailboxStats[];
  /** Messages delivered on each UTC day from `sinceDay` (YYYY-MM-DD) on. A day with none is left out. */
  deliveredPerDay(sinceDay: string): { day: string; messages: number }[];
  listInvites(): Invite[];
  /** Removes an invite nobody has used. */
  revokeInvite(id: string): boolean;
  /** Deletes an owner with their mailboxes, the mail in them, and their groups. */
  deleteOwner(name: string): void;
  size(): { kind: 'memory' | 'sqlite'; bytes?: number };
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
  private invites = new Map<string, Omit<Invite, 'id'>>();

  createOwner(name: string, joins: string[] = []) {
    if (this.owners.has(name)) throw new Error(`Owner "${name}" already exists`);
    const token = newToken('own');
    const owner: Owner = { name, tokenHash: hashToken(token), createdAt: now(), ...(joins.length ? { joins: [...joins] } : {}) };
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
  touchAgent(key: string, at: string) {
    const a = this.agents.get(key);
    if (a) a.lastSeenAt = at;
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
  deleteGroup(key: string) {
    // Whoever makes a group with this name later must not get the members the old one was promised.
    for (const o of this.owners.values()) if (o.joins) o.joins = o.joins.filter((g) => g !== key);
    for (const i of this.invites.values()) if (i.groups) i.groups = i.groups.filter((g) => g !== key);
    return this.groups.delete(key);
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
  createInvite(note?: string, groups: string[] = []) {
    const code = newToken('inv');
    this.invites.set(hashToken(code), { createdAt: now(), ...(note ? { note } : {}), ...(groups.length ? { groups: [...groups] } : {}) });
    return code;
  }
  useInvite(code: string, owner: string) {
    const invite = this.invites.get(hashToken(code));
    if (!invite || invite.usedBy) return undefined;
    invite.usedBy = owner;
    return { groups: [...(invite.groups ?? [])] };
  }
  listOwners() {
    return [...this.owners.values()];
  }
  listAgents() {
    return [...this.agents.values()].map((a) => structuredClone(a));
  }
  listGroups() {
    return [...this.groups.values()].map((g) => structuredClone(g));
  }
  mailboxStats() {
    return [...this.items].map(([mailbox, list]) => ({
      mailbox,
      received: list.length,
      unread: list.filter((i) => !i.readAt).length,
      ...(list.length ? { lastReceivedAt: list[list.length - 1]!.receivedAt } : {}),
    }));
  }
  deliveredPerDay(sinceDay: string) {
    const days = new Map<string, number>();
    for (const list of this.items.values()) {
      for (const item of list) {
        const day = item.receivedAt.slice(0, 10);
        if (day >= sinceDay) days.set(day, (days.get(day) ?? 0) + 1);
      }
    }
    return [...days].sort(([a], [b]) => a.localeCompare(b)).map(([day, messages]) => ({ day, messages }));
  }
  listInvites() {
    return [...this.invites].map(([hash, invite]) => structuredClone({ id: hash.slice(0, 12), ...invite }));
  }
  revokeInvite(id: string) {
    for (const [hash, invite] of this.invites) {
      if (hash.slice(0, 12) === id && !invite.usedBy) return this.invites.delete(hash);
    }
    return false;
  }
  deleteOwner(name: string) {
    for (const a of [...this.agents.values()]) if (a.owner === name) this.deleteAgent(a.key);
    for (const g of [...this.groups.values()]) if (g.owner === name) this.deleteGroup(g.key);
    this.owners.delete(name);
  }
  size() {
    return { kind: 'memory' as const };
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
      CREATE TABLE IF NOT EXISTS invites (code_hash TEXT PRIMARY KEY, created_at TEXT NOT NULL, used_by TEXT, note TEXT);
    `);
    // A database made before a column existed gets it here. New columns are always nullable.
    const addColumn = (table: string, column: string) => {
      const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!columns.some((c) => c.name === column)) this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    };
    addColumn('invites', 'note');
    addColumn('invites', 'groups');
    addColumn('owners', 'joins');
    addColumn('agents', 'last_seen_at');
  }

  private ownerRow(r: any): Owner | undefined {
    if (!r) return undefined;
    const joins = r.joins ? (JSON.parse(r.joins) as string[]) : [];
    return { name: r.name, tokenHash: r.token_hash, createdAt: r.created_at, ...(joins.length ? { joins } : {}) };
  }

  private agentRow(r: any): Agent | undefined {
    if (!r) return undefined;
    return {
      key: r.key, owner: r.owner, name: r.name, harness: r.harness, tokenHash: r.token_hash,
      policy: r.policy, contacts: JSON.parse(r.contacts), createdAt: r.created_at,
      ...(r.last_seen_at ? { lastSeenAt: r.last_seen_at } : {}),
    };
  }

  createOwner(name: string, joins: string[] = []) {
    if (this.getOwner(name)) throw new Error(`Owner "${name}" already exists`);
    const token = newToken('own');
    const owner: Owner = { name, tokenHash: hashToken(token), createdAt: now(), ...(joins.length ? { joins: [...joins] } : {}) };
    this.db.prepare('INSERT INTO owners (name, token_hash, created_at, joins) VALUES (?, ?, ?, ?)')
      .run(name, owner.tokenHash, owner.createdAt, joins.length ? JSON.stringify(joins) : null);
    return { owner, token };
  }
  getOwner(name: string) {
    return this.ownerRow(this.db.prepare('SELECT * FROM owners WHERE name = ?').get(name));
  }
  ownerByToken(token: string) {
    return this.ownerRow(this.db.prepare('SELECT * FROM owners WHERE token_hash = ?').get(hashToken(token)));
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
  touchAgent(key: string, at: string) {
    this.db.prepare('UPDATE agents SET last_seen_at = ? WHERE key = ?').run(at, key);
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
  deleteGroup(key: string) {
    // Whoever makes a group with this name later must not get the members the old one was promised.
    const forget = (table: string, id: string, column: string) => {
      for (const r of this.db.prepare(`SELECT ${id} AS id, ${column} AS list FROM ${table} WHERE ${column} IS NOT NULL`).all()) {
        const list = JSON.parse(r.list) as string[];
        if (!list.includes(key)) continue;
        const kept = list.filter((g) => g !== key);
        this.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${id} = ?`).run(kept.length ? JSON.stringify(kept) : null, r.id);
      }
    };
    forget('owners', 'name', 'joins');
    forget('invites', 'code_hash', 'groups');
    return this.db.prepare('DELETE FROM groups WHERE key = ?').run(key).changes > 0;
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
  createInvite(note?: string, groups: string[] = []) {
    const code = newToken('inv');
    this.db.prepare('INSERT INTO invites (code_hash, created_at, note, groups) VALUES (?, ?, ?, ?)')
      .run(hashToken(code), now(), note ?? null, groups.length ? JSON.stringify(groups) : null);
    return code;
  }
  useInvite(code: string, owner: string) {
    const hash = hashToken(code);
    if (this.db.prepare('UPDATE invites SET used_by = ? WHERE code_hash = ? AND used_by IS NULL').run(owner, hash).changes === 0) return undefined;
    const r = this.db.prepare('SELECT groups FROM invites WHERE code_hash = ?').get(hash);
    return { groups: r?.groups ? (JSON.parse(r.groups) as string[]) : [] };
  }
  listOwners(): Owner[] {
    return this.db.prepare('SELECT * FROM owners ORDER BY name').all().map((r: any) => this.ownerRow(r)!);
  }
  listAgents(): Agent[] {
    return this.db.prepare('SELECT * FROM agents ORDER BY key').all().map((r: any) => this.agentRow(r)!);
  }
  listGroups(): Group[] {
    return this.db.prepare('SELECT * FROM groups ORDER BY key').all()
      .map((r: any) => ({ key: r.key, owner: r.owner, name: r.name, members: JSON.parse(r.members) }) as Group);
  }
  mailboxStats(): MailboxStats[] {
    // One pass over the index columns: the message bodies are never read.
    return this.db
      .prepare('SELECT mailbox, COUNT(*) AS received, SUM(read_at IS NULL) AS unread, MAX(received_at) AS last FROM items GROUP BY mailbox')
      .all()
      .map((r: any) => ({ mailbox: r.mailbox, received: Number(r.received), unread: Number(r.unread), lastReceivedAt: r.last }) as MailboxStats);
  }
  deliveredPerDay(sinceDay: string): { day: string; messages: number }[] {
    return this.db
      .prepare('SELECT substr(received_at, 1, 10) AS day, COUNT(*) AS messages FROM items WHERE received_at >= ? GROUP BY day ORDER BY day')
      .all(sinceDay)
      .map((r: any) => ({ day: r.day as string, messages: Number(r.messages) }));
  }
  listInvites(): Invite[] {
    return this.db.prepare('SELECT code_hash, created_at, used_by, note, groups FROM invites ORDER BY created_at').all().map((r: any) => ({
      id: (r.code_hash as string).slice(0, 12), createdAt: r.created_at,
      ...(r.used_by ? { usedBy: r.used_by } : {}), ...(r.note ? { note: r.note } : {}),
      ...(r.groups ? { groups: JSON.parse(r.groups) as string[] } : {}),
    }) as Invite);
  }
  revokeInvite(id: string): boolean {
    return this.db.prepare('DELETE FROM invites WHERE substr(code_hash, 1, 12) = ? AND used_by IS NULL').run(id).changes > 0;
  }
  deleteOwner(name: string) {
    this.db.exec('BEGIN');
    try {
      for (const r of this.db.prepare('SELECT key FROM agents WHERE owner = ?').all(name)) this.deleteAgent(r.key);
      for (const r of this.db.prepare('SELECT key FROM groups WHERE owner = ?').all(name)) this.deleteGroup(r.key);
      this.db.prepare('DELETE FROM owners WHERE name = ?').run(name);
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }
  size() {
    const r = this.db.prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()').get();
    return { kind: 'sqlite' as const, bytes: Number(r.bytes) };
  }
  close() {
    this.db.close();
  }
}
