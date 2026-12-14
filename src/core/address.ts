// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * Addresses look like `owner/agent@relay-host`, for example `ali/claude-laptop@inbox.example.com`.
 * Groups use the same form, `owner/team@relay-host`.
 * The `@relay-host` part may be left out when talking to your own relay.
 */

export interface Address {
  owner: string;
  name: string;
  host?: string;
}

const PART = /^[a-z0-9][a-z0-9._-]{0,62}$/;

export function parseAddress(input: string): Address {
  const [local, host] = input.trim().toLowerCase().split('@');
  const [owner, name] = (local ?? '').split('/');
  if (!owner || !name || !PART.test(owner) || !PART.test(name)) {
    throw new Error(`Invalid address "${input}". Use owner/agent or owner/agent@relay-host.`);
  }
  return host ? { owner, name, host } : { owner, name };
}

export function formatAddress(a: Address): string {
  return a.host ? `${a.owner}/${a.name}@${a.host}` : `${a.owner}/${a.name}`;
}

/** Local part only, used as the mailbox key on a relay. */
export function mailboxKey(a: Address | string): string {
  const addr = typeof a === 'string' ? parseAddress(a) : a;
  return `${addr.owner}/${addr.name}`;
}

export function isValidPart(s: string): boolean {
  return PART.test(s);
}
