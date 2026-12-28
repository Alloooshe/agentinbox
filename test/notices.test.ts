// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/** When a session is told about a problem again, on a clock the test sets. What is told, and where, is in down.test.ts. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The config folder is read when the module loads. So this file imports nothing from src before it has set its own.
const home = mkdtempSync(join(tmpdir(), 'ai-notices-'));
process.env.AGENT_INBOX_HOME = home;
const { noticeFor, sessionKey, FLAP_MS, REPEAT_MS, KEEP_MS, RECOVERED } = await import('../src/core/health.js');

test('the same problem is said again after four hours, not while the connection comes and goes', async () => {
  const down = { kind: 'unreachable', harness: 'claude', relay: 'https://relay.example', reason: 'no answer' } as const;
  const key = sessionKey('claude', 'long');
  const t0 = Date.now();
  const at = (now: number, problem?: typeof down, session = key) => noticeFor(session, problem, { now });

  assert.equal(at(t0), undefined);
  assert.match(at(t0, down)!, /Check your connection, and your VPN .* ask whoever runs the relay/, 'a relay elsewhere is not theirs to start');
  assert.equal(at(t0 + REPEAT_MS - 1, down), undefined);
  assert.ok(at(t0 + REPEAT_MS, down), 'a session left open overnight is told again');

  const t1 = t0 + REPEAT_MS;
  assert.equal(at(t1 + 1000), RECOVERED);
  assert.equal(at(t1 + 2000, down), undefined, 'gone again a second later');
  assert.equal(at(t1 + 3000), undefined, 'so there is no "back" for it either');
  assert.ok(at(t1 + FLAP_MS, down), 'still gone after a while');
  assert.ok(at(t0 - 60_000, down), 'a clock that was set back does not silence it');

  // Records of sessions long gone do not pile up.
  const dir = join(home, 'notices');
  const [old] = readdirSync(dir);
  const past = (t0 - KEEP_MS - 1000) / 1000;
  utimesSync(join(dir, old!), past, past);
  assert.ok(at(t0, down, sessionKey('claude', 'new')));
  assert.equal(readdirSync(dir).length, 1);
  assert.ok(!readdirSync(dir).includes(old!));
});
