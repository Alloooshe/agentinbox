// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * How the CLI looks in a terminal: colour, marks, aligned rows, the help page, a spinner and the questions it asks.
 *
 * Two rules hold everywhere. Without colour, every function here gives its text back as it came, so a script, a test
 * or an agent reads exactly the words the caller wrote: the look is added for a terminal and nothing is reworded.
 * And what agents and harnesses read (mcp, hook, inbox, wait, who, whoami, send, reply) does not come through here.
 *
 * Colour is on when the stream is a terminal, NO_COLOR is not set and TERM is not "dumb". FORCE_COLOR turns it on
 * without a terminal, and FORCE_COLOR=0 turns it off with one. stdout and stderr are judged separately.
 *
 * The palette is the dashboard's: one accent (its biro blue) for the thing to run or copy, green for what is done,
 * yellow for a warning, red for an error, dim for what is secondary and bold for names and addresses.
 */
import { createInterface, type Interface } from 'node:readline/promises';

type Env = Record<string, string | undefined>;
/** As much of a terminal as this file needs, so a test can stand in for one. */
export interface Screen { isTTY?: boolean; columns?: number; write(text: string): unknown }

/** How many colours to use: none, the 16 every terminal has, 256, or 24-bit. */
export type Depth = 0 | 4 | 8 | 24;

export function colourDepth(stream: { isTTY?: boolean }, env: Env = process.env): Depth {
  const best = (): Depth => (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? '') ? 24 : /256/.test(env.TERM ?? '') ? 8 : 4);
  const force = env.FORCE_COLOR;
  if (force !== undefined) {
    if (force === '0' || force === 'false') return 0;
    return force === '3' ? 24 : force === '2' ? 8 : best();
  }
  if (!stream.isTTY || env.NO_COLOR || env.TERM === 'dumb') return 0;
  return best();
}

export interface Paint {
  /** Whether anything is coloured. When it is not, every function here returns its text as it came. */
  readonly on: boolean;
  bold(s: string): string;
  dim(s: string): string;
  /** The one accent: a command to run, a link to open, the thing to copy. */
  accent(s: string): string;
  good(s: string): string;
  warn(s: string): string;
  bad(s: string): string;
}

/**
 * The dashboard's blue, as near as the terminal gets. Some terminals say what they are painted on (COLORFGBG): then it is
 * the dashboard's own light or dark blue. Otherwise it is one between the two that reads on both.
 */
const ACCENT: Record<4 | 8 | 24, { light: string; dark: string; any: string }> = {
  24: { light: '38;2;26;75;224', dark: '38;2;143;168;255', any: '38;2;74;116;245' },
  8: { light: '38;5;26', dark: '38;5;111', any: '38;5;69' },
  4: { light: '34', dark: '34', any: '34' },
};

export function paint(depth: Depth, env: Env = process.env): Paint {
  const sgr = (open: string, close: number) => (s: string) => (depth && s ? `\x1b[${open}m${s}\x1b[${close}m` : s);
  const bg = /;(\d+)$/.exec(env.COLORFGBG ?? '')?.[1];
  const ground = bg === undefined ? 'any' : bg === '7' || bg === '15' ? 'light' : Number(bg) <= 8 ? 'dark' : 'any';
  return {
    on: depth > 0,
    bold: sgr('1', 22), dim: sgr('2', 22),
    accent: sgr(ACCENT[depth || 4][ground], 39),
    good: sgr('32', 39), warn: sgr('33', 39), bad: sgr('31', 39),
  };
}

export const out: Paint = paint(colourDepth(process.stdout));
export const err: Paint = paint(colourDepth(process.stderr));

// ------------------------------------------------------------------ measuring

const STYLE = /\x1b\[[0-9;?]*[A-Za-z]/g;
export const strip = (s: string) => s.replace(STYLE, '');

const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** How many columns a string takes on screen: what shows, not the colour codes around it. */
export function width(s: string): number {
  let n = 0;
  for (const _ of letters.segment(strip(s))) n++;
  return n;
}
export const pad = (s: string, to: number) => s + ' '.repeat(Math.max(0, to - width(s)));
export const padLeft = (s: string, to: number) => ' '.repeat(Math.max(0, to - width(s))) + s;

/**
 * The width to lay text out for: one less than the terminal's (or COLUMNS), so a full line never touches the edge,
 * and between 40 and 100, so a wide window keeps lines short enough to read.
 */
export function columns(stream: { columns?: number } = process.stdout, env: Env = process.env): number {
  return Math.max(40, Math.min(100, screen(stream, env)));
}

/** All the width there is, for a table, which is read across and not line by line. */
export function screen(stream: { columns?: number } = process.stdout, env: Env = process.env): number {
  const n = stream.columns ?? Number(env.COLUMNS);
  return (Number.isFinite(n) && n > 0 ? Math.floor(n) : 80) - 1;
}

/** +1 for each colour code that starts a style and -1 for each that ends one. */
function balance(s: string): number {
  let n = 0;
  for (const m of s.matchAll(STYLE)) n += /\[(22|39)m$/.test(m[0]) ? -1 : 1;
  return n;
}

/** A word and the spaces before it. */
type Word = { gap: string; text: string };

/**
 * Puts words on lines of at most `to` columns. A word is never broken. One too wide for any line (a path, a long command)
 * stays where it is and the terminal folds it, which still copies as one piece.
 */
function fit(words: Word[], to: number, lead: string, hang: string): string[] {
  const lines: string[] = [];
  let line = lead, empty = true;
  for (const w of words) {
    const over = width(line) + width(w.gap) + width(w.text) > to;
    if (!empty && over && width(hang) + width(w.text) <= to) { lines.push(line); line = hang; empty = true; }
    line += (empty ? '' : w.gap) + w.text;
    empty = false;
  }
  return [...lines, line];
}

/**
 * Breaks a line at its spaces to fit `to` columns. Later lines start with `hang`. The spaces a line begins with are kept,
 * and so are runs of spaces inside it, which are how rows are aligned. A styled run (a command, a name) is never broken:
 * a command split over two lines pastes into a shell as two commands.
 */
export function wrap(text: string, to: number, hang = ''): string[] {
  const lead = /^ */.exec(text)![0];
  const parts = text.slice(lead.length).split(/( +)/);
  const words: Word[] = [];
  let gap = '', run = '', before = '', depth = 0;
  for (let i = 0; i < parts.length; i += 2) {
    if (!run) before = gap;
    run += (run ? gap : '') + parts[i]!;
    depth += balance(parts[i]!);
    gap = parts[i + 1] ?? '';
    if (depth <= 0) { words.push({ gap: before, text: run }); run = ''; depth = 0; }
  }
  if (run) words.push({ gap: before, text: run });
  return fit(words, to, lead, hang);
}

// ------------------------------------------------------------------ lines for a person

const MARK = /^( *)(✓|!|·|\[dry run\])(?= |$)/;

/**
 * One piece of text for a person, laid out for a terminal: the mark a line starts with (✓ ! · or [dry run]) takes its
 * colour, a `command` in backticks becomes the accent without the backticks, and a long line wraps under its own text.
 * `tone` colours the whole of it, for a note that should sit back. Without colour the text comes back untouched.
 */
export function format(text: string, p: Paint = out, cols = columns(), tone?: (s: string) => string): string {
  if (!p.on) return text;
  return text.split('\n').map((raw) => {
    const m = MARK.exec(raw);
    const lead = m ? m[1]! : /^ */.exec(raw)![0];
    const mark = m ? m[2]! : '';
    const body = raw.slice(lead.length + mark.length).replace(/`([^`\n]+)`/g, (_, code: string) => p.accent(code));
    const head = lead + (mark === '✓' ? p.good(mark) : mark === '!' ? p.warn(mark) : p.dim(mark));
    const lines = wrap(head + body, cols, ' '.repeat(lead.length + (mark ? width(mark) + 1 : 0)));
    if (!tone) return lines.join('\n');
    return lines.map((l) => { const at = /^ */.exec(l)![0].length; return l.slice(0, at) + tone(l.slice(at)); }).join('\n');
  }).join('\n');
}

/** A left margin for what `say`, `note` and `warn` print. Set only for a terminal, by a command that opens with a banner. */
let edge = '';
export function margin(spaces: number) { edge = ' '.repeat(spaces); }
const indent = (text: string, by: string) => (by ? text.split('\n').map((l) => (l ? by + l : l)).join('\n') : text);

/** Prints text to the person at the terminal. Without colour it prints exactly what it was given. */
export function say(text = '') { console.log(out.on ? format(indent(text, edge), out) : text); }
/** Like `say`, for what is secondary: dimmed on a terminal. */
export function note(text: string) { console.log(out.on ? format(indent(text, edge), out, columns(), out.dim) : text); }
/** Like `say`, to stderr. */
export function warn(text: string) { console.warn(err.on ? format(indent(text, edge), err, columns(process.stderr)) : text); }

/** Marks a line as done (✓) or as needing a look (!) on a terminal. Without colour the line is as it was. */
export const done = (text: string, p: Paint = out) => (p.on ? `✓ ${text}` : text);
export const flag = (text: string, p: Paint = err) => (p.on ? `! ${text}` : text);

/** The line a setup command opens with on a terminal: the mark from the dashboard, the name, and what this command does. */
export function banner(sub = '', p: Paint = out): string[] {
  if (!p.on) return [];
  return ['', `  ${p.accent('◎')} ${p.bold('Agent Inbox')}${sub ? `  ${p.dim(sub)}` : ''}`, ''];
}

/** Names and their values in two columns, the names dimmed. */
export function rows(pairs: [string, string][], p: Paint = out, lead = '  '): string[] {
  const w = Math.max(0, ...pairs.map(([k]) => width(k)));
  return pairs.map(([k, v]) => `${lead}${p.dim(pad(k, w))}  ${v}`);
}

/** A table with a dimmed heading. Columns listed in `right` are set against their right edge, as numbers are. */
export function table(head: string[], body: string[][], o: { right?: number[]; lead?: string; p?: Paint } = {}): string[] {
  const p = o.p ?? out, lead = o.lead ?? '  ';
  const w = head.map((h, i) => Math.max(width(h), ...body.map((r) => width(r[i] ?? ''))));
  const row = (cells: string[]) =>
    (lead + cells.map((c, i) => (o.right?.includes(i) ? padLeft(c, w[i]!) : pad(c, w[i]!))).join('  ')).trimEnd();
  return [row(head.map((h) => p.dim(h))), ...body.map(row)];
}

/** What a failed command says on stderr. In colour it names what kind of stop it is and wraps under its own text. */
export function errorLine(message: string, p: Paint = err, cols = columns(process.stderr)): string {
  if (!p.on) return `agent-inbox: ${message}`;
  const usage = /^Usage: (\S+ \S+)(.*)$/s.exec(message);
  const label = usage ? p.bold('usage') : /^Stopped\./.test(message) ? p.warn('!') : p.bold(p.bad('error'));
  const text = usage ? p.accent(usage[1]!) + usage[2]! : message;
  const hang = ' '.repeat(width(label) + 2);
  return format(text, p, cols - hang.length).split('\n').map((l, i) => (i ? hang : `${label}  `) + l).join('\n');
}

// ------------------------------------------------------------------ the help page

/**
 * The help text laid out for a terminal. It reads the plain text's own layout, so there is one list of commands to keep:
 * a line at the left edge is a heading, a line two spaces in that starts with the program's name is a command, what a
 * command does follows three spaces or sits on deeper lines, and any other line two spaces in is a note.
 */
export function help(text: string, p: Paint = out, cols = columns()): string {
  if (!p.on) return text;
  type Item = { usage: string; does: string[] } | { note: string };
  const sections: { title: string; aside: string; items: Item[] }[] = [];
  const [first = '', ...rest] = text.replace(/\n+$/, '').split('\n');
  const program = first.split(' ')[0]!;
  let last: { usage: string; does: string[] } | undefined;
  for (const raw of rest) {
    if (!raw.trim()) continue;
    const depth = /^ */.exec(raw)![0].length;
    const [usage = '', does] = raw.trim().split(/ {3,}/);
    if (!depth) {
      const m = /^(.*?)(?: \((.*)\))?$/.exec(raw)!;
      sections.push({ title: m[1]!, aside: m[2] ?? '', items: [] });
      last = undefined;
    } else if (depth === 2 && raw.trim().startsWith(`${program} `)) {
      last = { usage: usage.slice(program.length + 1), does: does ? [does] : [] };
      sections.at(-1)?.items.push(last);
    } else if (depth === 2 || !last) {
      sections.at(-1)?.items.push({ note: raw.trim() });
    } else if (/^[[<-]/.test(usage)) {
      // More of the command. What follows it on that line is about the option it ends with.
      last.usage += ` ${usage}`;
      if (does) last.does.push(`${usage.replace(/^.*\[(?=[^[]*$)|\]$/g, '')}: ${does}`);
    } else {
      last.does.push(raw.trim());
    }
  }

  /** A command's words, with what belongs together kept together: [a group], <a name>, a --flag and its VALUE. */
  const words = (usage: string) => {
    const groups = usage.match(/\[[^\]]*\]|<[^>]*>|\S+/g) ?? [];
    const kept: string[] = [];
    for (const g of groups) {
      const before = kept.at(-1);
      if (before?.startsWith('--') && !before.includes(' ') && !/^[-[]/.test(g)) kept[kept.length - 1] = `${before} ${g}`;
      else kept.push(g);
    }
    return kept;
  };
  const lines = [...banner(first.split(' — ')[1] ?? '', p).slice(0, 2), `  ${p.dim('Usage')}  ${program} ${p.accent('<command>')}`];
  for (const s of sections) {
    const fits = 2 + width(s.title) + 2 + width(s.aside) <= cols;
    lines.push('', `  ${p.bold(s.title)}${s.aside && fits ? `  ${p.dim(s.aside)}` : ''}`);
    if (s.aside && !fits) lines.push(...wrap(`    ${s.aside}`, cols, '    ').map((l) => p.dim(l)));
    for (const item of s.items) {
      if ('note' in item) { lines.push(...wrap(`    ${item.note}`, cols, '    ').map((l) => p.dim(l))); continue; }
      const [name = '', ...args] = words(item.usage);
      const usage = fit([{ gap: '', text: p.bold(p.accent(name)) }, ...args.map((text) => ({ gap: ' ', text }))], cols, '    ', '        ');
      const beside = item.does.length === 1 && usage.length === 1 && width(item.usage) <= 24 && 30 + width(item.does[0]!) <= cols;
      if (beside) { lines.push(pad(usage[0]!, 30) + p.dim(item.does[0]!)); continue; }
      lines.push(...usage);
      for (const d of item.does) lines.push(...wrap(`      ${d}`, cols, '      ').map((l) => p.dim(l)));
    }
  }
  return [...lines, ''].join('\n');
}

// ------------------------------------------------------------------ waiting

const FRAMES = ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];
/** The spinner that is turning now, so whatever ends the command can take it off the screen first. */
let turning: Spinner | undefined;

/**
 * A line that moves while the relay is answering. It is there only on a terminal with colour, appears only when the wait
 * is long enough to notice, and takes its line away when it stops, so what is left on screen is what would be there without it.
 */
export class Spinner {
  readonly on: boolean;
  private timer?: NodeJS.Timeout;
  private frame = 0;
  private drawn = false;

  constructor(private readonly screen: Screen = process.stdout, private readonly p: Paint = screen === process.stdout ? out : paint(colourDepth(screen))) {
    this.on = !!screen.isTTY && p.on;
  }

  start(text: string): this {
    if (!this.on || this.timer) return this;
    this.timer = setInterval(() => {
      // The cursor is hidden while it turns, and put back by stop().
      this.screen.write(`${this.drawn ? '' : '\x1b[?25l'}\r\x1b[2K  ${this.p.accent(FRAMES[this.frame++ % FRAMES.length]!)} ${this.p.dim(text)}`);
      this.drawn = true;
    }, 80);
    process.once('SIGINT', this.interrupted);
    turning = this;
    return this;
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    if (turning === this) turning = undefined;
    process.removeListener('SIGINT', this.interrupted);
    if (this.drawn) this.screen.write('\r\x1b[2K\x1b[?25h');
    this.drawn = false;
  }

  /** Ctrl+C while it turns: leave the terminal as it was found, cursor and all. */
  private readonly interrupted = () => { this.stop(); process.exit(130); };
}

/** Waits for `work` with a spinner beside `text`. Without a terminal it only waits. */
export async function spin<T>(text: string, work: Promise<T>, screen?: Screen): Promise<T> {
  const spinner = new Spinner(screen).start(text);
  try {
    return await work;
  } finally {
    spinner.stop();
  }
}

// ------------------------------------------------------------------ questions

/** Questions on the terminal. Without one, every question answers itself with its default. */
export class Terminal {
  /** Whether there is someone to ask: both ends are a terminal. */
  readonly on = !!process.stdin.isTTY && !!process.stdout.isTTY;
  /** Whether the output is laid out for a terminal. */
  readonly rich = out.on;
  private rl?: Interface;

  bold = out.bold;
  dim = out.dim;
  good = out.good;
  accent = out.accent;

  /** Two spaces in, as everything this prints is. */
  say(line = '') { console.log(line ? format(`  ${line}`, out) : ''); }
  note(line: string) { console.log(format(`  ${line}`, out, columns(), out.dim)); }
  spin<T>(text: string, work: Promise<T>): Promise<T> { return spin(text, work); }

  async ask(question: string, fallback = ''): Promise<string> {
    if (!this.on) return fallback;
    this.rl ??= this.open();
    const answer = (await this.rl.question(`  ${this.rich ? `${out.accent('?')} ` : ''}${question}${fallback ? this.dim(` [${fallback}]`) : ''} `)).trim();
    return answer || fallback;
  }

  async yes(question: string, fallback: boolean): Promise<boolean> {
    const answer = await this.ask(`${question} ${this.dim(fallback ? '[Y/n]' : '[y/N]')}`);
    return answer ? /^y(es)?$/i.test(answer) : fallback;
  }

  close() { this.rl?.close(); }

  private open(): Interface {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    // While this is open the terminal sends Ctrl+C here and not to the process. It stops the command, on a line of its own.
    rl.on('SIGINT', () => { turning?.stop(); rl.close(); process.stdout.write('\n'); process.exit(130); });
    return rl;
  }
}
