import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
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

/**
 * Storage interface for the relay. The in-memory version below is for development and tests.
 * TODO: SQLite store for self-hosting (single file, WAL) and Postgres for a hosted relay.
 */
export interface Store {
  createOwner(name: string): { owner: Owner; token: string };
  getOwner(name: string): Owner | undefined;
  createAgent(owner: string, name: string, harness: string): { agent: Agent; token: string };
  getAgent(key: string): Agent | undefined;
  agentByToken(token: string): Agent | undefined;
  ownerByToken(token: string): Owner | undefined;
  updateAgent(agent: Agent): void;
  putGroup(group: Group): void;
  getGroup(key: string): Group | undefined;
  putTask(mailbox: string, task: Task): void;
  getTask(mailbox: string, id: string): Task | undefined;
  listTasks(mailbox: string, contextId?: string): Task[];
  deliver(item: InboxItem): void;
  inbox(mailbox: string, unreadOnly: boolean): InboxItem[];
  markRead(mailbox: string, taskId: string): boolean;
}

export const newToken = (prefix: string) => `${prefix}_${randomBytes(24).toString('base64url')}`;
export const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

export class MemoryStore implements Store {
  private owners = new Map<string, Owner>();
  private agents = new Map<string, Agent>();
  private groups = new Map<string, Group>();
  private tasks = new Map<string, Map<string, Task>>();
  private items = new Map<string, InboxItem[]>();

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

  createAgent(owner: string, name: string, harness: string) {
    const key = `${owner}/${name}`;
    if (this.agents.has(key) || this.groups.has(key)) throw new Error(`Address "${key}" is taken`);
    const token = newToken('agt');
    const agent: Agent = {
      key, owner, name, harness,
      tokenHash: hashToken(token),
      policy: 'owner',
      contacts: [],
      createdAt: new Date().toISOString(),
    };
    this.agents.set(key, agent);
    return { agent, token };
  }

  getAgent(key: string) {
    return this.agents.get(key);
  }

  agentByToken(token: string) {
    const h = hashToken(token);
    for (const a of this.agents.values()) if (sameHash(a.tokenHash, h)) return a;
    return undefined;
  }

  ownerByToken(token: string) {
    const h = hashToken(token);
    for (const o of this.owners.values()) if (sameHash(o.tokenHash, h)) return o;
    return undefined;
  }

  updateAgent(agent: Agent) {
    this.agents.set(agent.key, agent);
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
    m.set(task.id, task);
  }

  getTask(mailbox: string, id: string) {
    return this.tasks.get(mailbox)?.get(id);
  }

  listTasks(mailbox: string, contextId?: string) {
    const all = [...(this.tasks.get(mailbox)?.values() ?? [])];
    return contextId ? all.filter((t) => t.contextId === contextId) : all;
  }

  deliver(item: InboxItem) {
    let list = this.items.get(item.mailbox);
    if (!list) this.items.set(item.mailbox, (list = []));
    list.push(item);
  }

  inbox(mailbox: string, unreadOnly: boolean) {
    const list = this.items.get(mailbox) ?? [];
    return unreadOnly ? list.filter((i) => !i.readAt) : [...list];
  }

  markRead(mailbox: string, taskId: string) {
    const item = (this.items.get(mailbox) ?? []).find((i) => i.taskId === taskId && !i.readAt);
    if (!item) return false;
    item.readAt = new Date().toISOString();
    return true;
  }
}
