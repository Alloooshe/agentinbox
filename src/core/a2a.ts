// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * The subset of A2A v1.0 that agent-inbox uses.
 *
 * Shapes follow the v1.0 ProtoJSON binding: PascalCase JSON-RPC method names,
 * prefixed enum values (TASK_STATE_*, ROLE_*), parts identified by member name
 * (text / data / url) and no `kind` discriminator.
 * Spec: https://a2a-protocol.org (A2A v1.0, Linux Foundation AAIF).
 *
 * TODO: replace these hand-written types with @a2a-js/sdk once its v1.0 types
 * are stable, and run its conformance checks against the relay.
 */

export const A2A_VERSION = '1.0';

/** URI of the agent-inbox mailbox extension, declared in every mailbox Agent Card. */
export const MAILBOX_EXT = 'https://github.com/Alloooshe/agent-inbox/blob/main/docs/DESIGN.md#mailbox-extension-v1';

export type Role = 'ROLE_USER' | 'ROLE_AGENT';

export type TaskState =
  | 'TASK_STATE_SUBMITTED'
  | 'TASK_STATE_WORKING'
  | 'TASK_STATE_INPUT_REQUIRED'
  | 'TASK_STATE_AUTH_REQUIRED'
  | 'TASK_STATE_COMPLETED'
  | 'TASK_STATE_FAILED'
  | 'TASK_STATE_CANCELED'
  | 'TASK_STATE_REJECTED';

export interface Part {
  text?: string;
  data?: unknown;
  url?: string;
  mediaType?: string;
  filename?: string;
}

export interface Message {
  messageId: string;
  contextId?: string;
  taskId?: string;
  role: Role;
  parts: Part[];
  metadata?: Record<string, unknown>;
  extensions?: string[];
  referenceTaskIds?: string[];
}

export interface TaskStatus {
  state: TaskState;
  message?: Message;
  timestamp: string;
}

export interface Artifact {
  artifactId: string;
  name?: string;
  parts: Part[];
}

export interface Task {
  id: string;
  contextId: string;
  status: TaskStatus;
  history?: Message[];
  artifacts?: Artifact[];
  metadata?: Record<string, unknown>;
}

export interface AgentInterface {
  url: string;
  protocolBinding: 'JSONRPC' | 'HTTP+JSON' | 'GRPC';
  protocolVersion: string;
}

export interface AgentExtension {
  uri: string;
  description?: string;
  required?: boolean;
  params?: Record<string, unknown>;
}

export interface AgentCard {
  name: string;
  description: string;
  version: string;
  supportedInterfaces: AgentInterface[];
  capabilities: {
    streaming?: boolean;
    pushNotifications?: boolean;
    extendedAgentCard?: boolean;
    extensions?: AgentExtension[];
  };
  defaultInputModes: string[];
  defaultOutputModes: string[];
  skills: { id: string; name: string; description: string; tags: string[] }[];
  securitySchemes?: Record<string, unknown>;
  securityRequirements?: Record<string, string[]>[];
}

/** Envelope data stored under message.metadata[MAILBOX_EXT]. */
export interface MailboxMeta {
  /** Sender address. Always set by the relay from the sender's token, never trusted from the client. */
  from: string;
  /** Recipient addresses (a person-agent or a group). */
  to: string[];
  subject?: string;
  /** When false, the task completes on delivery. Default true. */
  expectReply?: boolean;
  /** For group fan-out: the group address the message was sent to. */
  via?: string;
}

export function mailboxMeta(m: Message): MailboxMeta | undefined {
  return m.metadata?.[MAILBOX_EXT] as MailboxMeta | undefined;
}

export function textOf(m: Message): string {
  return m.parts.map((p) => p.text ?? (p.data !== undefined ? JSON.stringify(p.data) : p.url ?? '')).join('\n');
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number | null;
  method: string;
  params?: any;
}

export const JsonRpcErrors = {
  parse: { code: -32700, message: 'Parse error' },
  invalidRequest: { code: -32600, message: 'Invalid request' },
  methodNotFound: { code: -32601, message: 'Method not found' },
  invalidParams: { code: -32602, message: 'Invalid params' },
  taskNotFound: { code: -32001, message: 'Task not found' },
  unsupported: { code: -32004, message: 'Unsupported operation' },
  unauthorized: { code: -32010, message: 'Not allowed to message this agent' },
  rateLimited: { code: -32011, message: 'Too many messages' },
} as const;
