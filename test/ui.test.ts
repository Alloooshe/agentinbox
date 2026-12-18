// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * How the CLI looks on a terminal, and that it looks like nothing at all anywhere else: without colour every helper
 * gives its text back untouched, so scripts, tests and agents read the words the commands always printed.
 */
import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { Relay } from '../src/relay/server.js';
import { MemoryStore } from '../src/relay/store.js';
import { colourDepth, paint, strip, width, pad, padLeft, wrap, format, rows, table, banner, done, flag, errorLine, help, columns, Spinner, spin } from '../src/cli/ui.js';

const ESC = /\x1b\[/;
const tty = { isTTY: true }, pipe = { isTTY: false };

describe('when the CLI uses colour', () => {
  test('never without a terminal, and never when asked not to', () => {
    assert.equal(colourDepth(pipe, {}), 0);
    assert.equal(colourDepth(pipe, { TERM: 'xterm-256color', COLORTERM: 'truecolor' }), 0);
    assert.equal(colourDepth(tty, { NO_COLOR: '1' }), 0);
    assert.equal(colourDepth(tty, { TERM: 'dumb' }), 0);
    assert.equal(colourDepth(tty, { FORCE_COLOR: '0' }), 0);
  });

  test('on a terminal, with as many colours as it says it has', () => {
    assert.equal(colourDepth(tty, {}), 4);
    assert.equal(colourDepth(tty, { TERM: 'xterm-256color' }), 8);
    assert.equal(colourDepth(tty, { TERM: 'xterm-256color', COLORTERM: 'truecolor' }), 24);
    // An empty NO_COLOR is not a request.
    assert.equal(colourDepth(tty, { NO_COLOR: '' }), 4);
  });

  test('FORCE_COLOR turns it on without a terminal', () => {
    assert.equal(colourDepth(pipe, { FORCE_COLOR: '1' }), 4);
    assert.equal(colourDepth(pipe, { FORCE_COLOR: '1', TERM: 'xterm-256color' }), 8);
    assert.equal(colourDepth(pipe, { FORCE_COLOR: '2' }), 8);
    assert.equal(colourDepth(pipe, { FORCE_COLOR: '3' }), 24);
  });

  test('the accent is plain blue on 16 colours, and the dashboard blue where the terminal has more', () => {
    assert.equal(paint(4, {}).accent('x'), '\x1b[34mx\x1b[39m');
    assert.equal(paint(8, {}).accent('x'), '\x1b[38;5;69mx\x1b[39m');
    assert.equal(paint(24, {}).accent('x'), '\x1b[38;2;74;116;245mx\x1b[39m');
    // A terminal that says what it is painted on gets the dashboard's own light or dark blue.
    assert.equal(paint(24, { COLORFGBG: '0;15' }).accent('x'), '\x1b[38;2;26;75;224mx\x1b[39m');
    assert.equal(paint(24, { COLORFGBG: '15;0' }).accent('x'), '\x1b[38;2;143;168;255mx\x1b[39m');
  });
});

describe('without colour, text comes back as it was written', () => {
  const p = paint(0);
  const text = '  ✓ Codex starts `agent-inbox`\n! a warning that is long enough to wrap if anything wrapped it at all, which nothing does here\n[dry run] would update /tmp/x.json';

  test('every style is the text itself', () => {
    assert.equal(p.on, false);
    for (const style of [p.bold, p.dim, p.accent, p.good, p.warn, p.bad]) assert.equal(style('agent-inbox'), 'agent-inbox');
  });

  test('lines, marks, banners, errors and the help page are untouched', () => {
    assert.equal(format(text, p, 20), text);
    assert.equal(done('Deleted ali/team.', p), 'Deleted ali/team.');
    assert.equal(flag('could not run it', p), 'could not run it');
    assert.deepEqual(banner('set up this machine', p), []);
    assert.equal(errorLine('Usage: agent-inbox send <to> <text>', p), 'agent-inbox: Usage: agent-inbox send <to> <text>');
    assert.equal(help('agent-inbox — an inbox\n\nSetup\n  agent-inbox status   what is set up\n', p, 40), 'agent-inbox — an inbox\n\nSetup\n  agent-inbox status   what is set up\n');
    assert.doesNotMatch(rows([['Relay', 'http://127.0.0.1:8787']], p).join('\n'), ESC);
  });
});

describe('with colour', () => {
  const p = paint(4, {});

  test('styles add codes that strip() takes off again', () => {
    for (const style of [p.bold, p.dim, p.accent, p.good, p.warn, p.bad]) {
      assert.match(style('agent-inbox'), ESC);
      assert.equal(strip(style('agent-inbox')), 'agent-inbox');
    }
    assert.equal(p.bold(''), '', 'nothing to style, nothing added');
  });

  test('width and padding count what shows, not the codes', () => {
    const name = p.bold(p.accent('codex'));
    assert.ok(name.length > 5);
    assert.equal(width(name), 5);
    assert.equal(width(pad(name, 12)), 12);
    assert.equal(pad(name, 12), name + ' '.repeat(7));
    assert.equal(padLeft(p.bold('7'), 4), '   ' + p.bold('7'));
    assert.equal(pad(name, 2), name, 'never cut');
    assert.equal(width('✓ é ◎'), 5);
  });

  test('rows and tables line up whatever is coloured in them', () => {
    const lines = rows([['Relay', p.bold('http://127.0.0.1:8787')], ['Account', 'ali']], p).map(strip);
    assert.deepEqual(lines, ['  Relay    http://127.0.0.1:8787', '  Account  ali']);

    const grid = table(['Tool', 'Mailbox', 'Unread', 'Mode'], [
      [`${p.good('✓')} Codex`, p.bold('ali/codex-mac'), p.bold('12'), 'attended'],
      [`${p.warn('!')} Claude desktop app`, p.dim('(no mailbox)'), '', 'unattended'],
    ], { right: [2], p }).map(strip);
    assert.deepEqual(grid, [
      '  Tool                  Mailbox        Unread  Mode',
      '  ✓ Codex               ali/codex-mac      12  attended',
      '  ! Claude desktop app  (no mailbox)           unattended',
    ]);
  });

  test('a line takes its mark’s colour, shows a command without its backticks, and wraps under its own text', () => {
    assert.equal(format('✓ done', p, 80), `${p.good('✓')} done`);
    assert.equal(format('  ! careful', p, 80), `  ${p.warn('!')} careful`);
    assert.equal(format('· next', p, 80), `${p.dim('·')} next`);
    assert.equal(format('[dry run] would update x', p, 80), `${p.dim('[dry run]')} would update x`);
    assert.equal(format('Run `agent-inbox init`.', p, 80), `Run ${p.accent('agent-inbox init')}.`);
    assert.equal(format('!important is not a mark', p, 80), '!important is not a mark');

    const wrapped = format('  · Claude Code: start it with `agent-inbox claude` and new mail wakes an idle session.', p, 40).split('\n');
    assert.deepEqual(wrapped.map(strip), ['  · Claude Code: start it with', '    agent-inbox claude and new mail', '    wakes an idle session.']);
    assert.ok(wrapped.every((l) => width(l) <= 40));
  });

  test('wrapping never breaks a command or a name in two, and keeps the spaces that align a row', () => {
    const command = p.accent('npx -y @alloooshe/agent-inbox join https://relay.example/j/inv_abc');
    const lines = wrap(`They run: ${command} on their own machine`, 30, '  ');
    assert.ok(lines.some((l) => l.includes(command)), 'the command is on one line, whole');
    assert.deepEqual(wrap('  ✓ Codex        ali/codex-mac', 80), ['  ✓ Codex        ali/codex-mac']);
    assert.deepEqual(wrap('one two three four', 9, '  '), ['one two', '  three', '  four']);
    // Too wide for any line: it stays where it is, for the terminal to fold.
    assert.deepEqual(wrap('kept in /a/very/long/path/that/fits/no/line.json', 20), ['kept in /a/very/long/path/that/fits/no/line.json']);
  });

  test('an error names what kind of stop it is', () => {
    assert.equal(strip(errorLine('Unknown harness "nope".', p, 80)), 'error  Unknown harness "nope".');
    assert.match(errorLine('Unknown harness "nope".', p, 80), /\x1b\[31m/);
    assert.equal(strip(errorLine('Usage: agent-inbox send <to> <text>', p, 80)), 'usage  agent-inbox send <to> <text>');
    assert.equal(strip(errorLine('Stopped. Nothing was set up.', p, 80)), '!  Stopped. Nothing was set up.');
    const long = errorLine('Cannot reach a relay at http://127.0.0.1:1. Check the link, and that you are on the network the relay is on.', p, 50).split('\n');
    assert.ok(long.length > 1 && long.every((l) => width(l) <= 50));
    assert.ok(long.slice(1).every((l) => l.startsWith('       ')), 'later lines sit under the text');
  });

  test('the width to lay out for comes from the terminal, then COLUMNS, and stays readable', () => {
    assert.equal(columns({ columns: 80 }, {}), 79);
    assert.equal(columns({}, { COLUMNS: '72' }), 71);
    assert.equal(columns({}, {}), 79);
    assert.equal(columns({ columns: 240 }, {}), 100);
    assert.equal(columns({ columns: 10 }, {}), 40);
  });
});

describe('the spinner', () => {
  const screen = (isTTY: boolean) => {
    const written: string[] = [];
    return { isTTY, written, write: (s: string) => written.push(s) };
  };
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

  test('writes nothing without a terminal', async () => {
    const s = screen(false);
    const spinner = new Spinner(s, paint(4, {})).start('Reaching the relay');
    assert.equal(spinner.on, false);
    await wait(200);
    spinner.stop();
    assert.equal(await spin('Reaching the relay', wait(120).then(() => 'answer'), s), 'answer');
    assert.deepEqual(s.written, []);
  });

  test('writes nothing on a terminal without colour', async () => {
    const s = screen(true);
    const spinner = new Spinner(s, paint(0)).start('Reaching the relay');
    await wait(200);
    spinner.stop();
    assert.deepEqual(s.written, []);
  });

  test('on a terminal it turns while the wait lasts, then takes its line away', async () => {
    const s = screen(true);
    const spinner = new Spinner(s, paint(4, {})).start('Reaching the relay');
    assert.equal(spinner.on, true);
    await wait(300);
    spinner.stop();
    assert.ok(s.written.length >= 2, 'more than one frame');
    assert.match(s.written[0]!, /^\x1b\[\?25l\r\x1b\[2K/, 'hides the cursor and starts at the line’s beginning');
    assert.match(strip(s.written.join('')), /Reaching the relay/);
    assert.equal(s.written.at(-1), '\r\x1b[2K\x1b[?25h', 'clears its line and gives the cursor back');
    const frames = s.written.length;
    await wait(200);
    assert.equal(s.written.length, frames, 'stopped means stopped');
  });

  test('a wait too short to notice shows nothing', async () => {
    const s = screen(true);
    new Spinner(s, paint(4, {})).start('Reaching the relay').stop();
    assert.deepEqual(s.written, []);
  });
});

describe('the commands', () => {
  const CLI = resolve('dist/src/cli/index.js');
  let relay: Relay, server: Server, base: string;

  before(async () => {
    relay = new Relay({ publicUrl: 'http://relay.test', openSignup: true, store: new MemoryStore() });
    server = (await relay.listen(0)) as Server;
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => {
    server.closeAllConnections();
    server.close();
    relay.store.close();
  });

  const newHome = () => mkdtempSync(join(tmpdir(), 'ai-ui-'));
  function cli(home: string, args: string[], extra: Record<string, string> = {}): Promise<{ code: number | null; out: string; err: string }> {
    const env: Record<string, string> = {};
    for (const [k, val] of Object.entries(process.env)) {
      if (val !== undefined && !k.startsWith('AGENT_INBOX') && !k.startsWith('npm_') && !/^(CLAUDE_CONFIG_DIR|FORCE_COLOR|NO_COLOR|COLUMNS|COLORFGBG)$/.test(k)) env[k] = val;
    }
    return new Promise((ok) => {
      const child = spawn(process.execPath, [CLI, ...args], {
        env: { ...env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'AppData', 'Roaming'), PATH: '/usr/bin:/bin', ...extra },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '', err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('close', (code) => ok({ code, out, err }));
    });
  }
  const COLOUR = { FORCE_COLOR: '1', COLUMNS: '80' };

  test('help is plain text in a pipe, and fits 80 columns in colour with every command in it', async () => {
    const plain = await cli(newHome(), []);
    assert.doesNotMatch(plain.out, ESC);
    assert.match(plain.out, /^agent-inbox — an inbox that wakes coding agents\n/);

    const rich = await cli(newHome(), [], COLOUR);
    assert.match(rich.out, ESC);
    const lines = rich.out.split('\n');
    assert.deepEqual(lines.filter((l) => width(l) > 79), [], 'no line is wider than the terminal');
    const commands = [...plain.out.matchAll(/^  agent-inbox (\S+)/gm)].map((m) => m[1]!);
    assert.ok(commands.length > 20);
    for (const name of new Set(commands)) assert.match(strip(rich.out), new RegExp(`^    ${name}( |$)`, 'm'), `${name} is on the page`);
    // What each command does came along too.
    assert.match(strip(rich.out), /^    status +relay, mailboxes, unread mail and harness wiring$/m);
    assert.match(strip(rich.out), /--plugin MODULE \.\.\.: extra checks and features/);

    assert.doesNotMatch((await cli(newHome(), [], { ...COLOUR, NO_COLOR: '1', FORCE_COLOR: '0' })).out, ESC);
  });

  test('init and status say the same in colour, laid out in columns', async () => {
    const home = newHome();
    const init = await cli(home, ['init', 'codex', 'claude-desktop', '--relay', base, '--owner', 'uma'], COLOUR);
    assert.equal(init.code, 0, init.err);
    assert.match(init.out, ESC);
    const said = strip(init.out);
    assert.match(said, /◎ Agent Inbox/);
    assert.match(said, /^  ✓ Codex {15}uma\/codex-\S+$/m);
    assert.match(said, /^  ✓ Claude desktop app {2}uma\/claude-desktop-\S+$/m);
    assert.match(said, /Restart your agent sessions to pick up the inbox\./);

    // The same machine, read without colour: the words `status` always printed.
    const plain = await cli(home, ['status']);
    assert.doesNotMatch(plain.out, ESC);
    assert.match(plain.out, /^codex +uma\/codex-\S+ · unread 0 · mode attended · mcp yes · hooks 3$/m);

    const wide = strip((await cli(home, ['status'], { ...COLOUR, COLUMNS: '160' })).out).split('\n');
    const head = wide.find((l) => /Tool +Mailbox +Unread +Mode +Wiring/.test(l));
    assert.ok(head, 'a table with a heading');
    const codex = wide.find((l) => l.includes('✓ Codex'))!, desktop = wide.find((l) => l.includes('✓ Claude desktop app'))!;
    assert.match(codex, /✓ Codex +uma\/codex-\S+ +0  attended  mcp, 3 hooks$/);
    assert.match(desktop, /✓ Claude desktop app +uma\/claude-desktop-\S+ +0  attended  mcp$/);
    for (const column of ['Mailbox', 'Mode', 'Wiring']) {
      const at = head.indexOf(column);
      assert.equal(codex.slice(at - 2, at), '  ', `${column} starts in the same place on every row`);
      assert.notEqual(codex[at], ' ');
      assert.notEqual(desktop[at], ' ');
    }
    // Too narrow for the table, each tool takes two lines, and nothing runs past the edge.
    const narrow = strip((await cli(home, ['status'], COLOUR)).out).split('\n');
    assert.ok(!narrow.some((l) => /Tool +Mailbox/.test(l)));
    assert.deepEqual(narrow.filter((l) => width(l) > 79), []);
    assert.ok(narrow.some((l) => /^    0 unread · attended · mcp, 3 hooks$/.test(l)));
  });

  test('what agents read is the same bytes whatever the colour, errors included', async () => {
    const home = newHome();
    assert.equal((await cli(home, ['init', 'codex', '--relay', base, '--owner', 'vera'])).code, 0);
    for (const args of [['send'], ['reply'], ['inbox', '--as', 'nobody'], ['who', '--as', 'nobody']]) {
      const plain = await cli(home, args), rich = await cli(home, args, COLOUR);
      assert.equal(plain.code, 1);
      assert.match(plain.err, /^agent-inbox: /);
      assert.equal(rich.err, plain.err, args.join(' '));
      assert.equal(rich.out, plain.out, args.join(' '));
    }
    const inbox = await cli(home, ['inbox', '--as', 'codex']), again = await cli(home, ['inbox', '--as', 'codex'], COLOUR);
    assert.equal(inbox.out, 'No new messages.\n');
    assert.equal(again.out, inbox.out);
    assert.equal((await cli(home, ['hook', 'codex', 'Stop'], COLOUR)).out, (await cli(home, ['hook', 'codex', 'Stop'])).out);

    // A command a person runs does take the look, on stderr too.
    const usage = await cli(home, ['rotate'], COLOUR);
    assert.equal(usage.code, 1);
    assert.match(usage.err, ESC);
    assert.equal(strip(usage.err), 'usage  agent-inbox rotate <codex>\n');
    assert.equal((await cli(home, ['rotate'])).err, 'agent-inbox: Usage: agent-inbox rotate <codex>\n');
  });
});
