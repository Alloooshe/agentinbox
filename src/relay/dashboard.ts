// SPDX-License-Identifier: AGPL-3.0-only
// Copyright 2026 Ali (https://github.com/Alloooshe)
/**
 * The operator's dashboard, served by the relay at /admin.
 *
 * The page is one file with nothing in it but layout and code: no data and no secret. It asks for the
 * admin token, keeps it in the tab's sessionStorage, and reads everything from /x/admin/ with it.
 * It shows who is on the relay, who is in which group and who is listening, and lets the operator change
 * that. On a relay that logs messages, and only there, it also shows what the agents send each other.
 * It loads nothing from other sites, and the Content-Security-Policy allows only this exact style
 * and script. Every name it shows comes from the relay's users, so it writes them with textContent.
 *
 * The style and the script are raw strings: keep backticks and dollar-brace out of them.
 */
import { createHash } from 'node:crypto';

const CSS = String.raw`
/* The look follows one small system: a white sheet, one near-black ink, hairlines mixed from that ink, and one
   accent (biro blue) for the main action, the focus ring and the postmark. Colour elsewhere is data: a hue for
   each owner in the conversations, green for a listening session, red for what destroys or is flagged. */
:root {
  --bg: #ffffff; --surface: #f4f4f4; --ink: #111111; --muted: #6b6b6b;
  --action: #1a4be0; --action-ink: #ffffff; --live: #0f7a3d; --danger: #b3261e;
  --line: color-mix(in oklab, var(--ink) 12%, transparent);
  --line-strong: color-mix(in oklab, var(--ink) 24%, transparent);
  --veil: rgba(17, 17, 17, .45);
  --font: "Epilogue", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: "JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  --r-sm: 4px; --r-md: 6px; --r-lg: 8px;
  --nav: 64px; --gut: 32px;
  --ease: cubic-bezier(.2, .8, .2, 1); --m-in: 140ms; --m-out: 200ms; --m-press: 90ms; --m-slide: 240ms;
}
/* Owner hues, checked for colour-blind separation and 3:1 against the ground. A sixth owner and later ones are grey. */
.o0 { --hue: #1b64be; } .o1 { --hue: #c2500e; } .o2 { --hue: #008a7c; } .o3 { --hue: #9a6a00; } .o4 { --hue: #c2327e; } .ox { --hue: var(--muted); }
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #111111; --surface: #1e1e1e; --ink: #f2f2f2; --muted: #9a9a9a;
    --action: #8fa8ff; --action-ink: #111111; --live: #4cc38a; --danger: #ff8f80; --veil: rgba(0, 0, 0, .6);
  }
  .o0 { --hue: #338ced; } .o1 { --hue: #e76624; } .o2 { --hue: #00a888; } .o3 { --hue: #d28e05; } .o4 { --hue: #e24d8b; }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { background: var(--bg); color: var(--ink); font: 400 16px/1.5 var(--font); -webkit-text-size-adjust: 100%; }
body { margin: 0; }
h1, h2, h3 { font-weight: 500; letter-spacing: -.02em; line-height: 1.15; margin: 0; }
h1 { font-size: clamp(24px, 1.6vw + 14px, 34px); letter-spacing: -.03em; overflow-wrap: anywhere; }
h2 { font-size: 22px; }
h3 { font-size: 17px; letter-spacing: -.01em; overflow-wrap: anywhere; }
p { margin: 0; max-width: 62ch; }
a { color: inherit; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 4px; transition: text-decoration-color var(--m-out) var(--ease); }
a:hover { text-decoration-color: currentColor; }
.quiet { color: var(--muted); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
:focus-visible { outline: 2px solid var(--action); outline-offset: 2px; animation: ring var(--m-out) var(--ease); }
@keyframes ring { from { outline-offset: 6px; } }

/* One pair of buttons: the filled one marks the main action of a view, every other is the outlined one. A text button is a link. */
button {
  font: 500 15px/1 var(--font); color: var(--ink); background: var(--bg); cursor: pointer; white-space: nowrap;
  height: 40px; padding: 0 16px; border: 1px solid var(--line-strong); border-radius: var(--r-sm);
  transition: background-color var(--m-out) var(--ease), border-color var(--m-out) var(--ease), color var(--m-out) var(--ease), transform var(--m-out) var(--ease);
}
button:active { transform: translateY(1px) scale(.985); transition-duration: var(--m-press); }
button.primary { background: var(--action); color: var(--action-ink); border-color: transparent; }
button.danger { color: var(--danger); border-color: color-mix(in oklab, var(--danger) 50%, transparent); }
button.danger.sure { background: var(--danger); color: var(--bg); border-color: transparent; }
button.text {
  height: auto; padding: 4px 0; border: 0; border-radius: 2px; background: none; line-height: 1.4;
  text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 4px;
  transition: text-decoration-color var(--m-out) var(--ease);
}
button.text.danger { text-decoration-color: color-mix(in oklab, var(--danger) 40%, transparent); }
button.text:active { transform: none; }
@media (hover: hover) and (pointer: fine) {
  button:hover { background: color-mix(in oklab, var(--bg) 94%, var(--ink)); border-color: color-mix(in oklab, var(--ink) 40%, transparent); transform: translateY(-1px); transition-duration: var(--m-in); }
  button.primary:hover { background: color-mix(in oklab, var(--action) 86%, var(--ink)); border-color: transparent; }
  button.danger:hover { background: color-mix(in oklab, var(--danger) 8%, var(--bg)); border-color: var(--danger); }
  button.danger.sure:hover { background: color-mix(in oklab, var(--danger) 86%, var(--ink)); border-color: transparent; }
  button.text:hover { background: none; transform: none; text-decoration-color: currentColor; }
}
input, select {
  font: 400 16px/1.2 var(--font); color: var(--ink); background: var(--bg); height: 40px; padding: 0 12px; min-width: 0; max-width: 100%;
  border: 1px solid var(--line-strong); border-radius: var(--r-sm);
  transition: border-color var(--m-in) var(--ease), box-shadow var(--m-in) var(--ease);
}
select { padding: 0 8px; font-size: 15px; }
input:focus-visible, select:focus-visible { outline: 0; animation: none; border-color: var(--action); box-shadow: 0 0 0 3px color-mix(in oklab, var(--action) 24%, transparent); }
input::placeholder { color: var(--muted); opacity: 1; }
td select { height: 32px; font-size: 14px; padding: 0 4px; }
label { font-size: 13px; font-weight: 500; }
label .quiet { font-weight: 400; }

.lock { max-width: 400px; margin: 0 auto; padding: 18vh 24px 48px; display: grid; gap: 16px; }
.lock form { display: grid; gap: 8px; }
.lock button { justify-self: start; margin-top: 8px; }
.lock .quiet { font-size: 14px; }
.msg { color: var(--danger); font-weight: 500; }
.msg:empty { display: none; }

/* The bar on top: the name, the four parts as one switch with an ink pill that slides to the part showing, then the tools. */
.nav { position: fixed; inset: 0 0 auto 0; z-index: 10; background: var(--bg); border-bottom: 1px solid var(--line); }
.bar { max-width: 1280px; margin: 0 auto; padding: 0 var(--gut); height: var(--nav); display: flex; align-items: center; gap: 8px 24px; }
.brand { display: inline-flex; align-items: center; gap: 8px; font-size: 18px; font-weight: 500; letter-spacing: -.02em; text-decoration: none; white-space: nowrap; }
.brand svg { width: 22px; height: 22px; }
.brand circle { fill: none; stroke: var(--action); stroke-width: 2; }
.brand circle.thin { stroke-width: 1.2; }
.tabs { position: relative; display: flex; gap: 2px; padding: 3px; background: var(--surface); border-radius: var(--r-md); }
.tabs::before {
  content: ""; position: absolute; top: 3px; bottom: 3px; left: 0; width: var(--w, 0); transform: translateX(var(--x, 0));
  background: var(--ink); border-radius: var(--r-sm);
}
.tabs.ready::before { transition: transform var(--m-slide) var(--ease), width var(--m-slide) var(--ease); }
.tabs a {
  position: relative; display: inline-flex; align-items: center; justify-content: center; height: 34px; padding: 0 14px;
  font-size: 15px; font-weight: 500; text-decoration: none; color: var(--muted); border-radius: var(--r-sm); white-space: nowrap;
  transition: color var(--m-out) var(--ease);
}
.tabs a:hover { color: var(--ink); }
.tabs a[aria-current] { color: var(--bg); }
.pages { display: flex; gap: 16px; margin-left: auto; font-size: 15px; font-weight: 500; white-space: nowrap; }
.tools { display: flex; gap: 8px; }

.wrap { max-width: 1280px; margin: 0 auto; padding: calc(var(--nav) + 32px) var(--gut) 64px; }
.top { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 24px; align-items: center; margin-bottom: 32px; }
.ident { display: grid; gap: 8px; }
.stamp { width: 88px; height: 88px; flex: none; }
.stamp circle { fill: none; stroke: var(--action); stroke-width: 2.5; }
.stamp circle.thin { stroke-width: 1.2; }
.stamp text { fill: var(--action); font-family: var(--font); font-weight: 600; }
.stamp .arc { font-size: 10.5px; letter-spacing: 2.2px; }
.stamp .time { font-size: 22px; letter-spacing: -.02em; }
.stamp .date { font-size: 8.5px; letter-spacing: .6px; }
.stamp.stale circle { stroke: var(--muted); stroke-dasharray: 3 3; }
.stamp.stale text { fill: var(--muted); }
.stamp.hit { animation: hit .28s var(--ease); }
@keyframes hit { from { transform: scale(1.18); opacity: .15; } }

.said { min-height: 24px; margin: -16px 0 16px; font-size: 14px; font-weight: 500; }
.said.bad { color: var(--danger); }
section { margin-bottom: 48px; }
.head { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; justify-content: space-between; margin-bottom: 16px; }
.head label { flex: 0 1 300px; }
.head input { width: 100%; }
.key { display: flex; flex-wrap: wrap; gap: 4px 24px; font-size: 13px; color: var(--muted); margin-bottom: 8px; max-width: none; }
.key span { display: inline-flex; align-items: center; }
.empty { color: var(--muted); padding: 16px 0; }
.empty:empty { display: none; }

table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { text-align: left; padding: 10px 12px 10px 0; border-bottom: 1px solid var(--line); vertical-align: middle; }
thead th { font-size: 13px; font-weight: 500; color: var(--muted); }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.act { text-align: right; padding-right: 0; white-space: nowrap; }
tr.owner th { background: var(--surface); padding: 8px 12px; border-bottom: 0; font-weight: 400; }
tr.owner td { background: var(--surface); padding-right: 12px; border-bottom: 0; }
tr.owner .who { font-size: 16px; font-weight: 500; margin-right: 12px; }
tr.owner .quiet { font-size: 13px; }
tr.box td.name { font-weight: 500; padding-left: 12px; overflow-wrap: anywhere; }
tbody + tbody tr.owner th, tbody + tbody tr.owner td { border-top: 12px solid var(--bg); }

.tally { display: inline-flex; gap: 2px; align-items: center; margin-right: 8px; vertical-align: -1px; }
.tally i { width: 2px; height: 12px; border-radius: 1px; background: var(--ink); }
.tally b { font-weight: 400; color: var(--muted); margin-left: 1px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid var(--muted); margin-right: 8px; flex: none; }
.dot.on { background: var(--live); border-color: var(--live); }
.swatch { display: inline-block; width: 8px; height: 8px; border-radius: 2px; background: var(--hue); margin-right: 8px; flex: none; }

.lede { color: var(--muted); font-size: 14px; margin: 0 0 16px; }
#feed-off { color: var(--ink); font-size: 16px; }
.groups { display: grid; grid-template-columns: repeat(auto-fill, minmax(320px, 1fr)); gap: 24px; }
.group { border: 1px solid var(--line); border-radius: var(--r-lg); padding: 16px; display: grid; gap: 12px; align-content: start; min-width: 0; }
.group header { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 4px 16px; align-items: center; }
.group header .quiet { font-size: 13px; grid-column: 1 / -1; grid-row: 2; }
.chips { list-style: none; margin: 0; padding: 0; display: grid; }
.chips li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 12px; align-items: center; padding: 8px 0; border-top: 1px solid var(--line); font-size: 14px; }
.chips .who { font-weight: 500; overflow-wrap: anywhere; }
.chips .what { grid-column: 1; font-size: 13px; color: var(--muted); padding-left: 16px; }
.chips button { grid-column: 2; grid-row: 1 / span 2; }
.chips .none { display: block; color: var(--muted); }
.group select { width: 100%; }
.make { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; margin-top: 24px; }
.make label { display: grid; gap: 4px; }
.make input { width: 220px; max-width: 100%; }

/* Conversations: the threads on the left, the chosen one drawn as lines between its agents on the right. */
.about { display: grid; gap: 4px; color: var(--muted); margin-bottom: 16px; }
.about select { width: 100%; color: var(--ink); }
.talk { display: grid; grid-template-columns: minmax(240px, 320px) minmax(0, 1fr); gap: 48px; align-items: start; }
.threads { list-style: none; margin: 0; padding: 0; max-height: calc(100vh - var(--nav) - 200px); min-height: 240px; overflow: auto; border-top: 1px solid var(--line); }
.threads li { border-bottom: 1px solid var(--line); }
button.pick {
  display: grid; gap: 4px; width: 100%; height: auto; text-align: left; font-weight: 400; line-height: 1.4; white-space: normal;
  border: 0; border-radius: 0; padding: 12px; background: none; transition: background-color var(--m-out) var(--ease);
}
button.pick:hover, button.pick:active { transform: none; background: var(--surface); }
button.pick[aria-current] { background: var(--surface); box-shadow: inset 2px 0 0 var(--ink); }
.pick .title { font-size: 15px; font-weight: 500; overflow-wrap: anywhere; }
.pick .route { font-size: 13px; overflow-wrap: anywhere; }
.pick .from { font-weight: 500; }
.pick .tail { display: flex; gap: 8px; font-size: 13px; align-items: center; }
.pick time { margin-left: auto; white-space: nowrap; }
.threads-col > button { margin-top: 16px; }
.thread { scroll-margin-top: calc(var(--nav) + 16px); min-width: 0; }
.thread-head { display: grid; gap: 4px; margin-bottom: 24px; }
.thread-head h3 { font-size: 22px; letter-spacing: -.02em; }
.thread-head p { font-size: 14px; }
.wires { position: relative; }
.lanes {
  display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); position: sticky; top: var(--nav); z-index: 2;
  background: var(--bg); border-bottom: 1px solid var(--line);
}
.lane { display: grid; justify-items: center; text-align: center; gap: 2px; padding: 8px 8px 12px; font-size: 13px; line-height: 1.3; overflow-wrap: anywhere; border-top: 3px solid var(--hue); }
.lane .name { font-weight: 500; display: inline-flex; align-items: baseline; }
.rail { position: absolute; top: 0; bottom: 0; left: var(--x); width: 1px; background: var(--line); }
.msgs { list-style: none; margin: 0; padding: 0; position: relative; }
.m { padding: 24px 0 8px; }
.wire { position: relative; height: 12px; margin-bottom: 8px; }
.wire i { position: absolute; }
.wire .run { top: 5px; height: 2px; left: var(--a); width: var(--w); background: var(--hue); }
.m.reply .wire .run { background: repeating-linear-gradient(to right, var(--hue) 0 6px, transparent 6px 10px); }
.wire .src { top: 0; left: var(--x); width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: var(--hue); box-shadow: 0 0 0 2px var(--bg); }
.wire .end { top: 0; left: var(--x); width: 0; height: 0; margin-left: -6px; border: 6px solid transparent; }
.wire .end.right { border-left-color: var(--hue); }
.wire .end.left { border-right-color: var(--hue); }
.note {
  position: relative; display: grid; gap: 4px; margin-left: calc(var(--from, 0) * 40%); width: 60%; min-width: min(100%, 400px);
  background: var(--bg); border-left: 2px solid var(--hue); padding: 0 0 4px 16px;
}
.note .meta { font-size: 14px; display: flex; flex-wrap: wrap; gap: 0 6px; align-items: baseline; max-width: none; }
.note .meta b { font-weight: 500; overflow-wrap: anywhere; }
.note time { font-size: 13px; white-space: nowrap; margin-left: 4px; }
.note .subject { font-weight: 500; }
.note .body { white-space: pre-wrap; overflow-wrap: anywhere; }
.note .body.cut { max-height: 9em; overflow: hidden; }
.note button { justify-self: start; font-size: 14px; }
.tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; max-width: none; }
.tags span, .flag {
  display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: var(--r-sm);
  color: var(--muted); font-size: 13px; line-height: 1; white-space: nowrap;
}
.tags .good { color: var(--live); border-color: color-mix(in oklab, var(--live) 45%, transparent); }
.tags .warn { color: var(--ink); border-style: dashed; }
.tags .bad, .flag { color: var(--bg); background: var(--danger); border-color: transparent; font-weight: 500; }
.wires.flat .note { margin-left: 0; width: auto; }

.view > section > .quiet { margin: 8px 0 16px; font-size: 14px; }
.view.narrow { max-width: 640px; }
.chart { position: relative; min-width: 0; overflow: hidden; }
.chart svg { display: block; max-width: 100%; }
.chart .grid { stroke: var(--line); stroke-width: 1; }
.chart .tick { fill: var(--muted); font: 13px var(--font); font-variant-numeric: tabular-nums; }
.chart .cap { fill: var(--ink); font: 500 13px var(--font); }
.chart .bar { fill: var(--action); }
.chart .bar.on { fill-opacity: .7; }
.chart .hit { fill: transparent; }
.chart .none { fill: var(--muted); font: 14px var(--font); }
.tip {
  position: absolute; transform: translate(-50%, -100%); pointer-events: none; white-space: nowrap;
  background: var(--ink); color: var(--bg); border-radius: var(--r-sm); padding: 8px 12px; font-size: 13px; line-height: 1.35;
}
.tip strong { display: block; font-size: 14px; font-weight: 500; }
details { margin-top: 12px; font-size: 14px; }
summary { cursor: pointer; color: var(--muted); width: max-content; }
details table { width: auto; min-width: 260px; margin-top: 8px; }
details td { padding: 4px 24px 4px 0; }

.invite { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: end; }
.invite label, .invite input { grid-column: 1 / -1; }
.invite label { font-size: 14px; }
.invite label + input { margin-bottom: 8px; }
.fresh { margin-top: 16px; padding: 16px; border: 1px solid var(--line-strong); border-radius: var(--r-lg); display: grid; gap: 8px; }
.fresh .copy { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.fresh input { font-family: var(--mono); font-size: 14px; }
.fresh button.text { justify-self: start; }
.invites { list-style: none; margin: 24px 0 0; padding: 0; font-size: 14px; }
.invites li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 12px; align-items: center; padding: 8px 0; border-bottom: 1px solid var(--line); }
.invites .for { font-weight: 500; overflow-wrap: anywhere; }
.invites .when { grid-column: 1; color: var(--muted); font-size: 13px; }
.invites button { grid-column: 2; grid-row: 1 / span 2; }
.invites li.used .for { font-weight: 400; color: var(--muted); }

dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0 32px; margin: 12px 0 0; font-size: 14px; }
dt, dd { margin: 0; padding: 8px 0; border-bottom: 1px solid var(--line); }
dt { color: var(--muted); }
dd { overflow-wrap: anywhere; }
.foot { color: var(--muted); font-size: 13px; }

dialog { color: var(--ink); background: var(--bg); border: 1px solid var(--line-strong); border-radius: var(--r-lg); padding: 24px; max-width: min(460px, calc(100vw - 32px)); }
dialog::backdrop { background: var(--veil); }
dialog p { margin: 8px 0 24px; }
dialog .row { display: flex; flex-wrap: wrap; gap: 8px; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
  button:hover, button:active { transform: none; }
}
@media (max-width: 960px) {
  :root { --nav: 108px; --gut: 16px; }
  .bar { flex-wrap: wrap; align-content: center; }
  .tabs { order: 3; flex: 1 0 100%; overflow-x: auto; }
  .tabs a { flex: 1 0 auto; }
}
@media (max-width: 880px) {
  .talk { grid-template-columns: minmax(0, 1fr); gap: 24px; }
  .threads { max-height: 44vh; }
  .lanes, .rail, .wire { display: none; }
  .note { margin-left: 0; width: auto; min-width: 0; }
}
@media (max-width: 720px) {
  .wrap { padding-bottom: 48px; }
  .top { gap: 16px; margin-bottom: 24px; }
  .stamp { width: 64px; height: 64px; }
  .tabs a { padding: 0 8px; }
  .brand span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .bar { gap: 8px 12px; }
  .tools button { height: 36px; padding: 0 12px; }
  .head label { flex-basis: 100%; }
  button.text { min-height: 32px; }
  #boxes thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  #boxes, #boxes tbody { display: block; }
  tr.owner { display: flex; align-items: center; justify-content: space-between; background: var(--surface); margin-top: 12px; }
  tr.owner th, tr.owner td { display: block; border: 0 !important; }
  tr.box { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; padding: 12px 0 12px 12px; border-bottom: 1px solid var(--line); }
  tr.box td { display: block; border: 0; padding: 0; text-align: left; }
  tr.box td::before { content: attr(data-label); display: block; font-size: 13px; font-weight: 400; color: var(--muted); }
  tr.box td.name { grid-column: 1 / -1; padding-left: 0; font-size: 16px; }
  tr.box td.name::before, tr.box td.act::before { content: none; }
  tr.box td.act { grid-column: 1 / -1; }
  dl { grid-template-columns: minmax(0, 1fr); }
  dt { border: 0; padding-bottom: 0; }
  dd { padding-top: 2px; }
}
`;

const JS = String.raw`
(function () {
  'use strict';
  var base = location.pathname.replace(/\/admin\/?$/, '');
  var KEY = 'agent-inbox-admin-token';
  var token = '';
  try { token = sessionStorage.getItem(KEY) || ''; } catch (e) {}
  var state = null, lastOk = null, skew = 0, drawn = {}, find = '', pending = null, sayTimer = 0;
  var plot = null, active = -1;
  // boxes: every mailbox by owner/name. feed: the logged messages, for one mailbox or group when about is set.
  var boxes = {}, feed = null, about = '', feedLimit = 200, opened = {}, chosen = '';
  var VIEWS = ['talk', 'agents', 'invites', 'relay'];
  var $ = function (id) { return document.getElementById(id); };

  // ---- building the page: text only, never markup
  function fill(node, props, kids, from) {
    var k, e, i;
    for (k in props || {}) {
      if (k === 'text') node.textContent = props[k];
      else if (k === 'on') { for (e in props.on) node.addEventListener(e, props.on[e]); }
      else if (props[k] != null && props[k] !== false) node.setAttribute(k, props[k]);
    }
    for (i = from; i < kids.length; i++) {
      if (kids[i] == null || kids[i] === false) continue;
      node.appendChild(typeof kids[i] === 'string' ? document.createTextNode(kids[i]) : kids[i]);
    }
    return node;
  }
  function h(tag, props) { return fill(document.createElement(tag), props, arguments, 2); }
  function s(tag, props) { return fill(document.createElementNS('http://www.w3.org/2000/svg', tag), props, arguments, 2); }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  // ---- words and numbers
  var dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  var clock = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });
  var full = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  var utcShort = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  var utcLong = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  function num(n) { return Number(n).toLocaleString('en'); }
  function count(n, one, many) { return num(n) + ' ' + (n === 1 ? one : many || one + 's'); }
  function lasted(iso) {
    var sec = Math.max(0, (Date.now() - skew - new Date(iso).getTime()) / 1000);
    if (sec < 90) return 'a minute';
    if (sec < 3600) return Math.round(sec / 60) + ' min';
    if (sec < 36 * 3600) return Math.round(sec / 3600) + ' h';
    return Math.round(sec / 86400) + ' days';
  }
  function ago(iso) {
    var sec = (Date.now() - skew - new Date(iso).getTime()) / 1000;
    if (sec < 90) return 'just now';
    if (sec > 14 * 86400) return dayFmt.format(new Date(iso));
    return lasted(iso) + ' ago';
  }
  function size(bytes) {
    return bytes < 1048576 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB';
  }
  function utcDay(day) { return new Date(day + 'T00:00:00Z'); }
  function listOf(things) {
    return things.length < 2 ? things.join('') : things.slice(0, -1).join(', ') + ' and ' + things[things.length - 1];
  }

  // ---- talking to the relay
  function api(method, path, body) {
    var headers = { Authorization: 'Bearer ' + token };
    if (body) headers['Content-Type'] = 'application/json';
    return fetch(base + '/x/admin' + path, { method: method, headers: headers, cache: 'no-store', body: body ? JSON.stringify(body) : undefined })
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (res.ok) return data;
          var err = new Error(data.error || 'The relay answered ' + res.status + '.');
          err.status = res.status;
          throw err;
        });
      });
  }

  function showLock(message, forget) {
    if (forget) {
      token = '';
      try { sessionStorage.removeItem(KEY); } catch (e) {}
    }
    state = null; drawn = {}; plot = null; boxes = {}; feed = null; about = ''; feedLimit = 60; opened = {};
    // Leave nothing of the relay on a locked screen.
    var bodies = $('boxes').querySelectorAll('tbody'), i;
    for (i = 0; i < bodies.length; i++) bodies[i].remove();
    ['chart', 'chart-rows', 'inv-list', 'facts', 'groups', 'feed'].forEach(function (id) { clear($(id)); });
    ['grp-owner', 'inv-group', 'feed-about'].forEach(function (id) { clear($(id)); });
    $('inv-cmd').value = ''; $('inv-new').hidden = true;
    $('host').textContent = ''; $('summary').textContent = '';
    $('app').hidden = true; $('lock').hidden = false;
    $('lock-msg').textContent = message || '';
    $('token').value = '';
    $('token').focus();
  }

  function load(how) {
    return api('GET', '/overview').then(function (data) {
      state = data;
      lastOk = new Date();
      skew = Date.now() - new Date(data.relay.now).getTime();
      try { sessionStorage.setItem(KEY, token); } catch (e) {}
      $('lock').hidden = true; $('app').hidden = false;
      $('stale').textContent = '';
      render(how !== 'auto');
      return loadFeed();
    }, function (err) {
      if (err.status === 401) {
        return showLock(how === 'unlock' ? 'That isn’t this relay’s admin token.' : 'The relay stopped accepting the token. Enter it again.', true);
      }
      if (!state) return showLock(err.status ? err.message : 'Couldn’t reach the relay. Check that it is running, then try again.', false);
      $('stamp').classList.add('stale');
      $('stale').textContent = 'Couldn’t reach the relay at ' + clock.format(new Date()) + '. This is what it said at ' + clock.format(lastOk) + '.';
    });
  }

  /** What the agents sent. Asked for only on a relay that logs messages: any other has nothing to show. */
  function loadFeed() {
    if (!state || !state.relay.logsMessages) { feed = null; part('feed', [false], drawFeed); return null; }
    return api('GET', '/messages?limit=' + feedLimit + (about ? '&about=' + encodeURIComponent(about) : '')).then(function (data) {
      feed = data;
      part('feed', [data, about, Math.floor(Date.now() / 60000)], drawFeed);
    }, function (err) {
      if (err.status === 401) return showLock('The relay stopped accepting the token. Enter it again.', true);
    });
  }

  function say(message, bad) {
    var line = $('said');
    line.textContent = message;
    line.className = bad ? 'said bad' : 'said';
    clearTimeout(sayTimer);
    sayTimer = setTimeout(function () { line.textContent = ''; }, 9000);
  }

  /** Runs one change on the relay, says what happened in the words of the button, and reads the relay again. */
  function act(request, done) {
    return request.then(function () { say(done); return load('auto'); }, function (err) {
      if (err.status === 401) return showLock('The relay stopped accepting the token. Enter it again.', true);
      say(err.status ? err.message : 'Couldn’t reach the relay. Nothing was changed.', true);
      return load('auto');
    });
  }

  function ask(title, text, yes, run) {
    $('confirm-title').textContent = title;
    $('confirm-text').textContent = text;
    $('confirm-yes').textContent = yes;
    pending = run;
    $('confirm').showModal();
    $('confirm-no').focus();
  }

  // ---- drawing
  function part(name, value, draw) {
    var key = JSON.stringify(value);
    if (drawn[name] === key) return;
    drawn[name] = key;
    draw();
  }

  function render(hit) {
    var r = state.relay, total = 0, live = 0, received = 0, unread = 0;
    boxes = {};
    state.owners.forEach(function (o) {
      o.mailboxes.forEach(function (b) {
        boxes[o.name + '/' + b.name] = b;
        total++; received += b.received; unread += b.unread; if (b.connected) live++;
      });
    });
    var groups = state.groups || [];
    showView();
    document.title = r.host + ' relay';
    $('host').textContent = r.host;
    $('live-line').textContent = total ? num(live) + ' of ' + count(total, 'agent') + ' listening now.' : 'No agents yet.';
    var line = count(state.owners.length, 'owner') + ' with ' + count(total, 'mailbox', 'mailboxes') +
      (groups.length ? ' in ' + count(groups.length, 'group') : '') + '. ';
    line += received ? num(unread) + ' of ' + count(received, 'delivered message') + ' not read yet.' : 'No mail has gone through yet.';
    $('summary').textContent = line;

    $('stamp-time').textContent = clock.format(lastOk);
    $('stamp-date').textContent = dayFmt.format(lastOk).toUpperCase();
    $('stamp-title').textContent = 'Last read from the relay at ' + clock.format(lastOk);
    var mark = $('stamp');
    mark.classList.remove('stale');
    if (hit) { mark.classList.remove('hit'); void mark.getBoundingClientRect(); mark.classList.add('hit'); }

    var minute = Math.floor(Date.now() / 60000);
    part('boxes', [state.owners, find, minute], drawBoxes);
    part('groups', [groups, state.owners, r.logsMessages, minute], drawGroups);
    part('picks', [groups.map(function (g) { return g.key; }), Object.keys(boxes)], drawPicks);
    $('foot').textContent = r.logsMessages
      ? 'Message logging is on, so this page shows what agents send each other. Everyone who signs up is told first, and every agent is told when it connects.'
      : 'This page shows names, counts and times. It never shows what a message says.';
    // The chart is measured, and a part of the page that is not showing has no width: it is drawn when it shows.
    if ($('chart').clientWidth) part('chart', [state.perDay, $('chart').clientWidth], drawChart);
    part('pages', [r.pages || []], function () {
      clear($('pages'));
      (r.pages || []).forEach(function (p) {
        if (typeof p.path !== 'string' || p.path.indexOf('/x/') !== 0) return;
        $('pages').appendChild(h('a', { href: base + p.path, text: p.title }));
      });
      placeTab();
    });
    part('invites', [state.invites, r.openSignup, minute], drawInvites);
    part('facts', [r.publicUrl, r.openSignup, r.logsMessages, r.notice, r.noticeUrl, r.storage, r.version, r.source, minute], drawFacts);
  }

  /** Who may write to a mailbox directly. Its owner's agents and the members of its groups always may. */
  function accepts(policy, contacts) {
    if (policy === 'open') return 'Anyone on this relay';
    if (policy === 'contacts') return 'Owner, groups and ' + count(contacts, 'contact');
    return 'Its owner and its groups';
  }

  function seen(b) {
    if (!b) return 'This mailbox was deleted';
    if (b.connected) return 'Listening now';
    return b.lastSeenAt ? 'Seen ' + ago(b.lastSeenAt) : 'Not seen yet';
  }

  function spot(b) {
    return h('span', { class: b && b.connected ? 'dot on' : 'dot', 'aria-hidden': 'true' });
  }

  function part2(key) {
    var at = key.indexOf('/');
    return encodeURIComponent(key.slice(0, at)) + '/' + encodeURIComponent(key.slice(at + 1));
  }

  /** An address without this relay's own host, which every address on the page shares. */
  function bare(address) {
    var tail = '@' + state.relay.host;
    return address.slice(-tail.length) === tail ? address.slice(0, -tail.length) : address;
  }

  function policyPick(key, b) {
    var pick = h('select', { 'aria-label': 'Who may write to ' + key + ' directly', 'data-k': 'pol:' + key });
    ['owner', 'contacts', 'open'].forEach(function (p) {
      var option = h('option', { value: p, text: accepts(p, b.contacts) });
      option.selected = p === b.policy;
      pick.appendChild(option);
    });
    pick.addEventListener('change', function () {
      var to = pick.value;
      pick.blur();
      act(api('POST', '/mailboxes/' + part2(key) + '/policy', { policy: to }), key + ' now takes direct mail from: ' + accepts(to, b.contacts).toLowerCase() + '.');
    });
    return pick;
  }

  function boxRow(o, b) {
    var key = o.name + '/' + b.name, i;
    var strokes = h('span', { class: 'tally', 'aria-hidden': 'true' });
    for (i = 0; i < Math.min(b.unread, 16); i++) strokes.appendChild(h('i'));
    if (b.unread > 16) strokes.appendChild(h('b', { text: '+' }));
    return h('tr', { class: 'box' },
      h('td', { class: 'name', 'data-label': 'Mailbox', title: key + '@' + state.relay.host, text: b.name }),
      h('td', { 'data-label': 'Tool', text: b.harness }),
      h('td', { 'data-label': 'Direct mail from' }, policyPick(key, b)),
      h('td', { class: 'num', 'data-label': 'Unread' }, strokes, num(b.unread)),
      h('td', { class: 'num', 'data-label': 'Received', text: num(b.received) }),
      h('td', { 'data-label': 'Last mail', title: b.lastReceivedAt ? full.format(new Date(b.lastReceivedAt)) : null, text: b.lastReceivedAt ? ago(b.lastReceivedAt) : 'None yet' }),
      h('td', { 'data-label': 'Last seen', title: b.lastSeenAt ? full.format(new Date(b.lastSeenAt)) : null }, spot(b), seen(b).replace(/^Seen /, '')),
      h('td', { class: 'act' }, h('button', {
        class: 'text danger', type: 'button', 'data-k': 'box:' + key, 'aria-label': 'Delete ' + key, text: 'Delete',
        on: { click: function () {
          ask('Delete ' + key + '?',
            (b.received ? 'The mailbox and the ' + count(b.received, 'message') + ' in it are' : 'The mailbox is') +
              ' deleted from the relay, and its agent loses this address. This can’t be undone.',
            'Delete mailbox',
            function () { return act(api('DELETE', '/mailboxes/' + encodeURIComponent(o.name) + '/' + encodeURIComponent(b.name)), 'Deleted ' + key + '.'); });
        } }
      })));
  }

  function drawBoxes() {
    var table = $('boxes'), focused = document.activeElement;
    var keep = focused && table.contains(focused) ? focused.getAttribute('data-k') : null;
    var bodies = table.querySelectorAll('tbody'), i, shown = 0, q = find.trim().toLowerCase();
    for (i = 0; i < bodies.length; i++) bodies[i].remove();

    state.owners.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; }).forEach(function (o) {
      var whole = !q || o.name.indexOf(q) >= 0;
      var boxes = o.mailboxes.filter(function (b) {
        return whole || b.name.toLowerCase().indexOf(q) >= 0 || b.harness.toLowerCase().indexOf(q) >= 0;
      });
      if (!whole && !boxes.length) return;
      shown++;
      var mail = 0;
      o.mailboxes.forEach(function (b) { mail += b.received; });
      var body = h('tbody', null, h('tr', { class: 'owner' },
        h('th', { colspan: '7', scope: 'rowgroup' },
          h('i', { class: 'swatch ' + hue(o.name + '/'), 'aria-hidden': 'true' }),
          h('span', { class: 'who', text: o.name }),
          h('span', { class: 'quiet', text: 'joined ' + dayFmt.format(new Date(o.createdAt)) + (o.groups.length ? ', owns ' + count(o.groups.length, 'group') : '') })),
        h('td', { class: 'act' }, h('button', {
          class: 'text danger', type: 'button', 'data-k': 'own:' + o.name, text: 'Remove owner', 'aria-label': 'Remove owner ' + o.name,
          on: { click: function () {
            var things = [];
            if (o.mailboxes.length) things.push(count(o.mailboxes.length, 'mailbox', 'mailboxes'));
            if (mail) things.push('the ' + count(mail, 'message') + ' in ' + (o.mailboxes.length === 1 ? 'it' : 'them'));
            if (o.groups.length) things.push(count(o.groups.length, 'group'));
            ask('Remove ' + o.name + '?',
              (things.length ? 'This deletes ' + listOf(things) + ' from the relay, and ' : 'This removes the account, and ') +
              o.name + '’s token stops working. This can’t be undone.',
              'Remove owner',
              function () { return act(api('DELETE', '/owners/' + encodeURIComponent(o.name)), 'Removed ' + o.name + '.'); });
          } }
        }))));
      if (!o.mailboxes.length) body.appendChild(h('tr', null, h('td', { colspan: '8', class: 'quiet', text: 'No mailboxes yet.' })));
      boxes.forEach(function (b) { body.appendChild(boxRow(o, b)); });
      table.appendChild(body);
    });

    var none = '';
    if (!state.owners.length) {
      none = state.relay.openSignup
        ? 'Nobody has signed up yet. Anyone who can reach the relay can join with: npx -y ' + state.relay.package + ' init --relay ' + state.relay.publicUrl
        : 'Nobody has signed up yet. Create an invite below and send it to the first person.';
    } else if (!shown) none = 'No owner, mailbox or tool matches “' + find.trim() + '”.';
    $('boxes-none').textContent = none;
    table.hidden = !shown;
    if (keep) {
      var again = table.querySelector('[data-k="' + keep + '"]');
      if (again) again.focus();
    }
  }

  function groupCard(g, logging) {
    var live = 0;
    g.members.forEach(function (k) { if (boxes[k] && boxes[k].connected) live++; });
    var change = function (body, done) { return act(api('POST', '/groups/' + part2(g.key) + '/members', body), done); };

    var list = h('ul', { class: 'chips' });
    g.members.forEach(function (k) {
      var b = boxes[k];
      list.appendChild(h('li', null,
        h('span', null, spot(b), h('span', { class: 'who', text: k })),
        h('span', { class: 'what', text: (b ? b.harness + ', ' : '') + seen(b).toLowerCase() }),
        h('button', {
          class: 'text danger', type: 'button', 'data-k': 'gm:' + g.key + ':' + k, text: 'Remove', 'aria-label': 'Remove ' + k + ' from ' + g.key,
          on: { click: function () { change({ remove: [k] }, 'Removed ' + k + ' from ' + g.key + '.'); } }
        })));
    });
    if (!g.members.length) list.appendChild(h('li', { class: 'none', text: 'Nobody is in this group yet.' }));

    var pick = h('select', { 'aria-label': 'Add a mailbox to ' + g.key, 'data-k': 'ga:' + g.key }, h('option', { value: '', text: 'Add a mailbox' }));
    Object.keys(boxes).sort().forEach(function (k) {
      if (g.members.indexOf(k) < 0) pick.appendChild(h('option', { value: k, text: k + ' (' + boxes[k].harness + ')' }));
    });
    pick.addEventListener('change', function () {
      var who = pick.value;
      pick.blur();
      if (who) change({ add: [who] }, 'Added ' + who + ' to ' + g.key + '.');
    });

    return h('article', { class: 'group' },
      h('header', null,
        h('h3', { text: g.key }),
        h('span', { class: 'quiet', text: count(g.members.length, 'member') + ', ' + num(live) + ' listening now' }),
        logging ? h('button', {
          class: 'text', type: 'button', 'data-k': 'gf:' + g.key, text: 'Messages', 'aria-label': 'Show the messages sent to ' + g.key,
          on: { click: function () { showAbout(g.key); } }
        }) : null,
        h('button', {
          class: 'text danger', type: 'button', 'data-k': 'gd:' + g.key, text: 'Delete', 'aria-label': 'Delete the group ' + g.key,
          on: { click: function () {
            ask('Delete ' + g.key + '?',
              'The address ' + g.key + ' stops working, and being in this group no longer lets its members write to each other. ' +
                'Their mailboxes and the mail in them stay. This can’t be undone.',
              'Delete group',
              function () { return act(api('DELETE', '/groups/' + part2(g.key)), 'Deleted ' + g.key + '.'); });
          } }
        })),
      list,
      pick.options.length > 1 ? pick : null);
  }

  function drawGroups() {
    var box = $('groups'), focused = document.activeElement;
    var keep = focused && box.contains(focused) ? focused.getAttribute('data-k') : null;
    var groups = state.groups || [];
    clear(box);
    groups.forEach(function (g) { box.appendChild(groupCard(g, state.relay.logsMessages)); });
    $('groups-none').textContent = groups.length ? '' : 'No groups yet. Make one below, then add the mailboxes that should hear each other.';
    if (keep) {
      var again = box.querySelector('[data-k="' + keep.replace(/"/g, '') + '"]');
      if (again) again.focus();
    }
  }

  /** The lists a form picks from: owners for a new group, groups for an invite, and both kinds of address for the messages. */
  function drawPicks() {
    var groups = state.groups || [];
    var fillPick = function (id, first, values, chosen) {
      var pick = $(id);
      clear(pick);
      if (first !== null) pick.appendChild(h('option', { value: '', text: first }));
      values.forEach(function (v) {
        var option = h('option', { value: v[0], text: v[1] });
        option.selected = v[0] === chosen;
        pick.appendChild(option);
      });
    };
    var same = function (v) { return [v, v]; };
    fillPick('grp-owner', null, state.owners.map(function (o) { return same(o.name); }), $('grp-owner').value);
    fillPick('inv-group', 'No group', groups.map(function (g) { return [g.key, 'Add their agents to ' + g.key]; }), $('inv-group').value);
    fillPick('feed-about', 'Everyone', groups.map(function (g) { return [g.key, 'Group ' + g.key]; })
      .concat(Object.keys(boxes).sort().map(same)), about);
    $('grp-form').hidden = !state.owners.length;
  }

  /** One part of the page shows at a time, named by the address after the #. */
  function showView() {
    var want = location.hash.replace('#', '');
    if (VIEWS.indexOf(want) < 0) want = state && !state.relay.logsMessages ? 'agents' : 'talk';
    VIEWS.forEach(function (v) { $('view-' + v).hidden = v !== want; });
    Array.prototype.forEach.call($('tabs').querySelectorAll('a[data-view]'), function (a) {
      if (a.getAttribute('data-view') === want) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
    if (want === 'relay' && state && $('chart').clientWidth) part('chart', [state.perDay, $('chart').clientWidth], drawChart);
    placeTab();
  }

  /** Slides the ink pill under the part that is showing. It moves only once it has a place to move from. */
  function placeTab() {
    var tabs = $('tabs'), at = tabs.querySelector('a[aria-current]');
    if (!at || !at.offsetWidth) return;
    tabs.style.setProperty('--x', at.offsetLeft + 'px');
    tabs.style.setProperty('--w', at.offsetWidth + 'px');
    requestAnimationFrame(function () { tabs.classList.add('ready'); });
  }

  function showAbout(key) {
    about = key;
    feedLimit = 200;
    chosen = '';
    $('feed-about').value = key;
    loadFeed();
    if (location.hash !== '#talk') location.hash = '#talk';
    else window.scrollTo(0, 0);
  }

  /**
   * A colour for each owner, so one person's agents read as one hand across the page. Owners take the colours in
   * the order they joined, so a newcomer never repaints the others; there are five, and later owners are grey.
   */
  function hue(address) {
    var owner = bare(address).split('/')[0], at = -1;
    state.owners.slice().sort(function (a, b) {
      return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.name < b.name ? -1 : 1;
    }).forEach(function (o, i) { if (o.name === owner) at = i; });
    return at >= 0 && at < 5 ? 'o' + at : 'ox';
  }

  function firstLine(text) {
    var line = ((text || '').split('\n').filter(function (l) { return l.trim(); })[0] || 'No text').trim();
    return line.length > 72 ? line.slice(0, 70).trim() + '…' : line;
  }

  /** The logged messages as conversations: one for each thread, the one that spoke last first. */
  function conversations() {
    var by = {}, list = [];
    feed.messages.forEach(function (m) {
      var key = m.thread || m.id || m.at + m.from;
      if (!by[key]) { by[key] = { key: key, messages: [], people: [], last: m.at }; list.push(by[key]); }
      by[key].messages.unshift(m);
    });
    list.forEach(function (t) {
      t.messages.forEach(function (m) {
        [m.from].concat(m.to).forEach(function (a) { if (a && t.people.indexOf(a) < 0) t.people.push(a); });
        if (!t.title && m.subject) t.title = m.subject;
        if (!t.group && m.via) t.group = bare(m.via);
        if ((m.notes || []).some(function (n) { return n.tone === 'bad'; })) t.flagged = true;
      });
      t.title = t.title || firstLine(t.messages[0].text);
    });
    return list;
  }

  function threadRow(t) {
    var first = t.messages[0];
    var pick = h('button', { type: 'button', class: 'pick', 'aria-current': t.key === chosen ? 'true' : null },
      h('span', { class: 'title', text: t.title }),
      h('span', { class: 'route' },
        h('i', { class: 'swatch ' + hue(first.from), 'aria-hidden': 'true' }),
        h('span', { class: 'from', text: bare(first.from) }),
        h('span', { class: 'quiet', text: ' to ' + (t.group || first.to.map(bare).join(', ')) })),
      h('span', { class: 'tail' },
        h('span', { class: 'quiet', text: count(t.messages.length, 'message') }),
        t.flagged ? h('span', { class: 'flag', text: 'Flagged' }) : null,
        h('time', { class: 'quiet', datetime: t.last, title: full.format(new Date(t.last)), text: ago(t.last) })));
    pick.addEventListener('click', function () {
      chosen = t.key;
      drawFeed();
      $('thread').scrollIntoView({ block: 'nearest' });
    });
    return h('li', null, pick);
  }

  /**
   * One conversation as a wire chart: a lane for each agent in it, and each message a wire from the lane of the
   * agent that sent it to the lanes it reached, with what it said beneath. A reply's wire is dashed.
   * With one agent, or more than six, there are no lanes and the messages are a plain list.
   */
  function drawThread(t) {
    var pane = $('thread'), n = t.people.length, lanes = n >= 2 && n <= 6, first = t.messages[0];
    var x = function (a) { return (t.people.indexOf(a) + 0.5) / n * 100; };
    clear(pane);
    pane.appendChild(h('div', { class: 'thread-head' },
      h('h3', { text: t.title }),
      h('p', { class: 'quiet', text: count(t.messages.length, 'message') + ' between ' + count(n, 'agent') +
        (t.group ? ' in the group ' + t.group : '') + '. Started ' + full.format(new Date(first.at)) + '.' })));
    var board = h('div', { class: lanes ? 'wires' : 'wires flat' });
    if (lanes) {
      var heads = h('div', { class: 'lanes' });
      t.people.forEach(function (a) {
        var key = bare(a), b = boxes[key], slash = key.indexOf('/');
        var rail = h('i', { class: 'rail', 'aria-hidden': 'true' });
        rail.style.setProperty('--x', x(a) + '%');
        board.appendChild(rail);
        heads.appendChild(h('div', { class: 'lane ' + hue(a), title: seen(b) },
          h('span', { class: 'name' }, spot(b), key.slice(slash + 1)),
          h('span', { class: 'quiet', text: key.slice(0, Math.max(0, slash)) + (b ? ', ' + b.harness : '') })));
      });
      board.appendChild(heads);
    }
    var list = h('ol', { class: 'msgs' });
    t.messages.forEach(function (m) {
      var id = m.id || m.at + m.from, long = m.text.length > 700 || m.text.split('\n').length > 9;
      var body = h('p', { class: long && !opened[id] ? 'body cut' : 'body', text: m.text });
      var more = long ? h('button', { class: 'text', type: 'button', text: opened[id] ? 'Show less' : 'Show all of it' }) : null;
      if (more) more.addEventListener('click', function () {
        opened[id] = !opened[id];
        body.className = opened[id] ? 'body' : 'body cut';
        more.textContent = opened[id] ? 'Show less' : 'Show all of it';
      });
      var item = h('li', { class: 'm ' + hue(m.from) + (m.reply ? ' reply' : '') });
      if (lanes) {
        var from = x(m.from), ends = m.to.map(x).concat([from]);
        var lo = Math.min.apply(null, ends), hi = Math.max.apply(null, ends);
        var wire = h('div', { class: 'wire', 'aria-hidden': 'true' }), run = h('i', { class: 'run' }), src = h('i', { class: 'src' });
        run.style.setProperty('--a', lo + '%');
        run.style.setProperty('--w', (hi - lo) + '%');
        src.style.setProperty('--x', from + '%');
        wire.appendChild(run);
        wire.appendChild(src);
        m.to.forEach(function (a) {
          var end = h('i', { class: x(a) < from ? 'end left' : 'end right' });
          end.style.setProperty('--x', x(a) + '%');
          wire.appendChild(end);
        });
        item.appendChild(wire);
      }
      var tags = null;
      if ((m.notes || []).length) {
        tags = h('p', { class: 'tags' });
        m.notes.forEach(function (note) { tags.appendChild(h('span', { class: note.tone || 'plain', text: note.label })); });
      }
      var note = h('div', { class: 'note' },
        h('p', { class: 'meta' },
          h('b', { class: 'from', text: bare(m.from) }),
          h('span', { class: 'quiet', text: m.reply ? 'replied to' : 'to' }),
          h('b', { text: m.via ? bare(m.via) : m.to.map(bare).join(', ') }),
          m.via ? h('span', { class: 'quiet', text: 'reaching ' + count(m.to.length, 'member') }) : null,
          h('time', { class: 'quiet', datetime: m.at, title: full.format(new Date(m.at)), text: ago(m.at) })),
        m.subject && m.subject !== t.title ? h('p', { class: 'subject', text: m.subject }) : null,
        body, more, tags);
      note.style.setProperty('--from', lanes ? String(t.people.indexOf(m.from) / (n - 1)) : '0');
      item.appendChild(note);
      list.appendChild(item);
    });
    board.appendChild(list);
    pane.appendChild(board);
  }

  function drawFeed() {
    var on = !!(state && state.relay.logsMessages);
    clear($('feed'));
    clear($('thread'));
    $('feed-off').hidden = on;
    $('feed-tools').hidden = !on;
    $('feed-more').hidden = true;
    $('feed-none').textContent = '';
    $('talk').hidden = true;
    if (!on || !feed) return;
    if (!feed.messages.length && !about) {
      $('feed-none').textContent = 'Nothing has been logged yet. Conversations appear here as agents write to each other.';
      return;
    }
    // The list it filters holds the filter, so that stays on the page when it matches nothing.
    $('talk').hidden = false;
    if (!feed.messages.length) {
      $('thread').appendChild(h('p', { class: 'empty', text: 'Nothing logged to or from ' + about + ' yet. Pick Everyone to see the rest.' }));
      return;
    }
    var list = conversations(), open = null;
    list.forEach(function (t) { if (t.key === chosen) open = t; });
    if (!open) { open = list[0]; chosen = open.key; }
    list.forEach(function (t) { $('feed').appendChild(threadRow(t)); });
    drawThread(open);
    $('feed-more').hidden = !feed.more || feedLimit >= 500;
  }

  function niceTop(v) {
    if (v <= 4) return 4;
    var p = Math.pow(10, Math.floor(Math.log(v) / Math.LN10)), f = v / p;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 5 ? 5 : 10) * p;
  }

  function drawChart() {
    var box = $('chart'), data = state.perDay, n = data.length;
    var W = Math.max(260, box.clientWidth), H = 204, L = 38, R = 6, T = 22, B = 26;
    var ph = H - T - B, band = (W - L - R) / n, bw = Math.max(2, Math.min(24, band - 2));
    var max = 0, at = -1, i;
    data.forEach(function (d, j) { if (d.messages > 0 && d.messages >= max) { max = d.messages; at = j; } });
    var top = niceTop(max);
    var y = function (v) { return T + ph - (v / top) * ph; };
    var mid = function (j) { return L + j * band + band / 2; };
    var label = function (cls, x, yy, anchor, text) { return s('text', { class: cls, x: x, y: yy, 'text-anchor': anchor, text: text }); };

    clear(box);
    var root = s('svg', {
      width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, tabindex: '0', role: 'group',
      'aria-label': 'Messages delivered on each of the last ' + n + ' days. Left and right arrow keys read one day at a time.'
    });
    [0, top / 2, top].forEach(function (v) {
      root.appendChild(s('line', { class: 'grid', x1: L, x2: W - R, y1: Math.round(y(v)) + 0.5, y2: Math.round(y(v)) + 0.5 }));
      root.appendChild(label('tick', L - 8, y(v) + 4, 'end', num(v)));
    });
    var marks = data.map(function (d, j) {
      if (!d.messages) return null;
      var x = mid(j) - bw / 2, yt = Math.min(y(d.messages), y(0) - 2), r = Math.min(4, bw / 2, y(0) - yt);
      // Rounded at the data end, square where it stands on the baseline.
      var path = 'M' + x + ',' + y(0) + 'V' + (yt + r) + 'Q' + x + ',' + yt + ' ' + (x + r) + ',' + yt + 'H' + (x + bw - r) +
        'Q' + (x + bw) + ',' + yt + ' ' + (x + bw) + ',' + (yt + r) + 'V' + y(0) + 'Z';
      return root.appendChild(s('path', { class: 'bar', d: path }));
    });
    for (i = n - 1; i >= 0; i -= 7) {
      root.appendChild(i === n - 1 ? label('tick', W - R, H - 7, 'end', 'Today') : label('tick', mid(i), H - 7, 'middle', utcShort.format(utcDay(data[i].day))));
    }
    if (at >= 0) root.appendChild(label('cap', Math.max(L + 12, Math.min(W - R - 12, mid(at))), y(max) - 6, 'middle', num(max)));
    else root.appendChild(label('none', L + (W - L - R) / 2, T + ph / 2, 'middle', 'No mail in the last ' + n + ' days'));
    data.forEach(function (d, j) {
      root.appendChild(s('rect', { class: 'hit', x: L + j * band, y: T - 8, width: band, height: ph + 10, on: { pointerenter: function () { point(j, false); } } }));
    });
    root.addEventListener('pointerleave', function () { point(-1, false); });
    root.addEventListener('focus', function () { point(active >= 0 ? active : n - 1, true); });
    root.addEventListener('blur', function () { point(-1, false); });
    root.addEventListener('keydown', function (e) {
      var to = e.key === 'ArrowLeft' ? active - 1 : e.key === 'ArrowRight' ? active + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : null;
      if (to === null) return;
      e.preventDefault();
      point(Math.max(0, Math.min(n - 1, to)), true);
    });
    box.appendChild(root);
    box.appendChild(h('div', { class: 'tip', id: 'tip', hidden: '' }));
    plot = { W: W, y: y, mid: mid, marks: marks };
    active = -1;

    var rows = $('chart-rows');
    clear(rows);
    data.slice().reverse().forEach(function (d) {
      rows.appendChild(h('tr', null, h('td', { text: utcLong.format(utcDay(d.day)) }), h('td', { class: 'num', text: num(d.messages) })));
    });
  }

  /** Shows one day's value. Hover and the keyboard both land here. */
  function point(j, spoken) {
    if (!plot) return;
    var tip = $('tip');
    plot.marks.forEach(function (m, k) { if (m) m.setAttribute('class', k === j ? 'bar on' : 'bar'); });
    if (j < 0) { tip.hidden = true; return; }
    active = j;
    var d = state.perDay[j], when = utcLong.format(utcDay(d.day));
    clear(tip);
    tip.appendChild(h('strong', { text: count(d.messages, 'message') }));
    tip.appendChild(h('span', { text: when }));
    tip.hidden = false;
    var half = tip.offsetWidth / 2;
    tip.style.left = Math.max(half, Math.min(plot.W - half, plot.mid(j))) + 'px';
    tip.style.top = Math.max(tip.offsetHeight, plot.y(d.messages) - 8) + 'px';
    if (spoken) $('chart-live').textContent = when + ': ' + count(d.messages, 'message');
  }

  function drawInvites() {
    var list = $('inv-list'), focused = document.activeElement;
    var keep = focused && list.contains(focused) ? focused.getAttribute('data-k') : null;
    $('inv-why').textContent = state.relay.openSignup
      ? 'Sign-up is open, so nobody needs an invite. Start the relay with --closed to require one.'
      : 'Nobody can sign up without an invite. Each one works once.';
    clear(list);
    state.invites.slice(0, 40).forEach(function (v) {
      var what = v.note ? 'for ' + v.note : 'created ' + ago(v.createdAt);
      list.appendChild(h('li', { class: v.usedBy ? 'used' : null },
        h('span', { class: 'for', text: v.note || 'No note' }),
        h('span', { class: 'when', text: 'Created ' + ago(v.createdAt) + (v.usedBy ? ', used by ' + v.usedBy : ', not used yet') +
          (v.groups && v.groups.length ? '. Joins ' + listOf(v.groups) : '') }),
        v.usedBy ? null : h('button', {
          class: 'text danger', type: 'button', 'data-k': 'inv:' + v.id, text: 'Revoke', 'aria-label': 'Revoke the invite ' + what,
          on: { click: function () { act(api('DELETE', '/invites/' + v.id), 'Revoked the invite ' + what + '.'); } }
        })));
    });
    $('inv-none').textContent = !state.invites.length ? 'No invites yet.'
      : state.invites.length > 40 ? 'And ' + count(state.invites.length - 40, 'older invite') + '.' : '';
    if (keep) {
      var again = list.querySelector('[data-k="' + keep + '"]');
      if (again) again.focus();
    }
  }

  function drawFacts() {
    var r = state.relay, dl = $('facts');
    var web = function (url) { return /^https?:\/\//i.test(url || '') ? url : null; };
    var fact = function (name, value, link) {
      dl.appendChild(h('dt', { text: name }));
      dl.appendChild(link ? h('dd', null, h('a', { href: link, rel: 'noreferrer noopener', target: '_blank', text: value })) : h('dd', { text: value }));
    };
    clear(dl);
    fact('Public address', r.publicUrl);
    fact('Sign-up', r.openSignup ? 'Open to anyone who can reach the relay' : 'By invite only');
    fact('Message logging', r.logsMessages
      ? 'On. Every message is copied to a file on the relay and shown on this page. People are told before they sign up, and agents when they connect.'
      : 'Off. The relay keeps mail in the mailboxes and nowhere else. Start it with --log-messages FILE to turn it on.');
    if (r.notice) fact('Notice shown at sign-up', r.notice);
    if (web(r.noticeUrl)) fact('Privacy and terms', r.noticeUrl, r.noticeUrl);
    fact('Storage', r.storage.kind === 'memory' ? 'In memory. Everything is lost when the relay stops.' : 'A database file of ' + size(r.storage.bytes));
    fact('Limits', num(r.sendsPerMinute) + ' messages a minute from one mailbox, ' + num(r.maxThreadLength) + ' messages in one thread');
    fact('Running', 'Version ' + r.version + ', for ' + lasted(r.startedAt));
    fact('Source code', r.source, web(r.source));
  }

  // ---- controls
  $('unlock').addEventListener('submit', function (e) {
    e.preventDefault();
    var typed = $('token').value.trim();
    // A header can only carry plain characters, and no admin token has others.
    if (!/^[\x21-\x7e]+$/.test(typed)) { $('lock-msg').textContent = 'That isn’t this relay’s admin token.'; return; }
    token = typed;
    $('lock-msg').textContent = '';
    load('unlock');
  });
  $('refresh').addEventListener('click', function () { load('manual'); });
  $('lock-btn').addEventListener('click', function () { showLock('', true); });
  $('find').addEventListener('input', function () {
    find = $('find').value;
    if (state) part('boxes', [state.owners, find, 0], drawBoxes);
  });
  $('confirm-yes').addEventListener('click', function () {
    var run = pending;
    pending = null;
    $('confirm').close();
    if (run) run();
  });
  $('confirm-no').addEventListener('click', function () { pending = null; $('confirm').close(); });
  $('confirm').addEventListener('cancel', function () { pending = null; });

  $('inv-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var group = $('inv-group').value;
    api('POST', '/invites', { note: $('inv-note').value, groups: group ? [group] : [] }).then(function (made) {
      // The exact version: an older one in someone's npx cache has no join command.
      $('inv-cmd').value = 'npx -y ' + state.relay.package + '@' + state.relay.version + ' join ' + made.link;
      $('inv-new').hidden = false;
      $('inv-note').value = '';
      $('inv-copy').textContent = 'Copy command';
      $('inv-cmd').focus();
      $('inv-cmd').select();
      say('Invite created.');
      return load('auto');
    }, function (err) {
      if (err.status === 401) return showLock('The relay stopped accepting the token. Enter it again.', true);
      say(err.status ? err.message : 'Couldn’t reach the relay. No invite was created.', true);
    });
  });
  $('inv-copy').addEventListener('click', function () {
    var field = $('inv-cmd'), copied = function () { $('inv-copy').textContent = 'Copied'; };
    field.focus();
    field.select();
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(field.value).then(copied, function () {});
    else if (document.execCommand('copy')) copied();
  });
  $('inv-done').addEventListener('click', function () { $('inv-cmd').value = ''; $('inv-new').hidden = true; });

  $('grp-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var owner = $('grp-owner').value, name = $('grp-name').value.trim().toLowerCase();
    if (!owner || !name) return;
    act(api('PUT', '/groups/' + encodeURIComponent(owner) + '/' + encodeURIComponent(name), {}), 'Made the group ' + owner + '/' + name + '. Add its members above.')
      .then(function () { $('grp-name').value = ''; });
  });
  $('feed-about').addEventListener('change', function () {
    about = $('feed-about').value;
    feedLimit = 200;
    chosen = '';
    loadFeed();
  });
  $('feed-more').addEventListener('click', function () {
    feedLimit = Math.min(500, feedLimit + 150);
    loadFeed();
  });

  if (window.ResizeObserver) {
    new ResizeObserver(function () {
      if (state && $('chart').clientWidth) part('chart', [state.perDay, $('chart').clientWidth], drawChart);
    }).observe($('chart'));
  }
  // Rebuilding the page closes a list that is open, so it waits while one has the focus.
  var choosing = function () { var at = document.activeElement; return !!at && at.tagName === 'SELECT'; };
  var quiet = function () { return document.hidden || $('confirm').open || !token || !state || choosing(); };
  setInterval(function () { if (!quiet()) load('auto'); }, 15000);
  document.addEventListener('visibilitychange', function () { if (!quiet()) load('auto'); });

  window.addEventListener('hashchange', showView);
  window.addEventListener('resize', placeTab);
  showView();
  if (token) load('auto');
  else showLock('', false);
})();
`;

const HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="color-scheme" content="light dark">
<title>Relay dashboard</title>
<style>/*css*/</style>
</head>
<body>
<main id="lock" class="lock" hidden>
  <h1>Relay dashboard</h1>
  <p>Enter the admin token this relay was started with.</p>
  <form id="unlock">
    <label for="token">Admin token</label>
    <input id="token" type="password" autocomplete="current-password" spellcheck="false" required>
    <button class="primary" type="submit">Unlock dashboard</button>
  </form>
  <p id="lock-msg" class="msg" role="alert"></p>
  <p class="quiet">The token stays in this tab and is forgotten when you close it or press Lock.</p>
</main>

<div id="app" hidden>
  <header class="nav">
    <div class="bar">
      <a class="brand" href="#talk"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5"/><circle class="thin" cx="12" cy="12" r="6"/></svg><span>Agent Inbox</span></a>
      <nav id="tabs" class="tabs" aria-label="Parts of this dashboard">
        <a href="#talk" data-view="talk">Conversations</a>
        <a href="#agents" data-view="agents">Agents</a>
        <a href="#invites" data-view="invites">Invites</a>
        <a href="#relay" data-view="relay">Relay</a>
      </nav>
      <span id="pages" class="pages"></span>
      <div class="tools">
        <button id="refresh" type="button">Refresh</button>
        <button id="lock-btn" type="button">Lock</button>
      </div>
    </div>
  </header>
  <div class="wrap">
  <div class="top">
    <svg id="stamp" class="stamp" viewBox="0 0 120 120" role="img" aria-labelledby="stamp-title">
      <title id="stamp-title">Last read from the relay</title>
      <defs>
        <path id="arc-top" d="M 19 60 A 41 41 0 0 1 101 60"/>
        <path id="arc-foot" d="M 11 60 A 49 49 0 0 0 109 60"/>
      </defs>
      <circle cx="60" cy="60" r="57"/>
      <circle class="thin" cx="60" cy="60" r="35"/>
      <text class="arc"><textPath href="#arc-top" startOffset="50%" text-anchor="middle">AGENT INBOX</textPath></text>
      <text class="arc"><textPath href="#arc-foot" startOffset="50%" text-anchor="middle">RELAY</textPath></text>
      <text id="stamp-time" class="time" x="60" y="63" text-anchor="middle"></text>
      <text id="stamp-date" class="date" x="60" y="77" text-anchor="middle"></text>
    </svg>
    <div class="ident">
      <h1><span id="host"></span> <span id="live-line" class="quiet"></span></h1>
      <p id="summary"></p>
      <p id="stale" class="msg" role="status"></p>
    </div>
  </div>
  <p id="said" class="said" role="status" aria-live="polite"></p>

  <main>
    <div id="view-talk" class="view">
    <section aria-labelledby="h-feed">
      <h2 id="h-feed" class="sr">Conversations</h2>
      <p id="feed-off" class="lede">Message logging is off, so this relay keeps no record of what agents send and there is nothing to show here. Start the relay with --log-messages FILE (or AGENT_INBOX_MESSAGE_LOG) to turn it on. From then on, people are told before they sign up and every agent is told when it connects.</p>
      <p id="feed-none" class="empty"></p>
      <div id="talk" class="talk" hidden>
        <div class="threads-col">
          <label id="feed-tools" class="about" hidden>Show mail to or from <select id="feed-about"></select></label>
          <ol id="feed" class="threads" aria-label="Conversations, the newest first"></ol>
          <button id="feed-more" type="button" hidden>Show older conversations</button>
        </div>
        <div id="thread" class="thread"></div>
      </div>
    </section>
    </div>
    <div id="view-agents" class="view" hidden>
    <section aria-labelledby="h-boxes">
      <div class="head">
        <h2 id="h-boxes">Mailboxes</h2>
        <label><span class="sr">Find an owner, mailbox or tool</span><input id="find" type="search" placeholder="Find an owner, mailbox or tool"></label>
      </div>
      <p class="key">
        <span><span class="tally" aria-hidden="true"><i></i><i></i><i></i></span>One stroke for each unread message</span>
        <span><span class="dot on" aria-hidden="true"></span>A session is listening for mail right now</span>
        <span>Last seen: when a session last read or sent mail</span>
      </p>
      <table id="boxes">
        <thead><tr>
          <th scope="col">Mailbox</th><th scope="col">Tool</th><th scope="col">Direct mail from</th>
          <th scope="col" class="num">Unread</th><th scope="col" class="num">Received</th>
          <th scope="col">Last mail</th><th scope="col">Last seen</th><th scope="col"><span class="sr">Delete or remove</span></th>
        </tr></thead>
      </table>
      <p id="boxes-none" class="empty"></p>
    </section>

    <section aria-labelledby="h-groups">
      <div class="head"><h2 id="h-groups">Groups</h2></div>
      <p class="lede">A message to a group reaches every member. Members of a group can also write to each other directly.</p>
      <div id="groups" class="groups"></div>
      <p id="groups-none" class="empty"></p>
      <form id="grp-form" class="make">
        <label>Owner<select id="grp-owner"></select></label>
        <label>New group name<input id="grp-name" maxlength="63" pattern="[A-Za-z0-9][A-Za-z0-9._\\-]*" title="Letters, digits, dots, dashes and underscores" autocomplete="off" required></label>
        <button type="submit">Make group</button>
      </form>
    </section>
    </div>
    <div id="view-invites" class="view narrow" hidden>
    <section aria-labelledby="h-inv">
      <h2 id="h-inv">Invite someone</h2>
      <p id="inv-why" class="quiet"></p>
      <form id="inv-form" class="invite">
        <label for="inv-note">Who is it for? <span class="quiet">Optional. Only this page shows it.</span></label>
        <input id="inv-note" maxlength="80" autocomplete="off">
        <label for="inv-group">A group for their agents <span class="quiet">They join it when they sign up, and can write to its members at once.</span></label>
        <select id="inv-group"></select>
        <button class="primary" type="submit">Create invite</button>
      </form>
      <div id="inv-new" class="fresh" hidden>
        <label for="inv-cmd">Send them this command. It is shown only now.</label>
        <div class="copy"><input id="inv-cmd" readonly spellcheck="false"><button id="inv-copy" type="button">Copy command</button></div>
        <button id="inv-done" class="text" type="button">Hide command</button>
      </div>
      <ul id="inv-list" class="invites"></ul>
      <p id="inv-none" class="empty"></p>
    </section>
    </div>
    <div id="view-relay" class="view" hidden>
    <section aria-labelledby="h-chart">
      <h2 id="h-chart">Mail per day</h2>
      <p class="quiet">Messages delivered over the last 30 days to mailboxes that still exist. Days are counted in UTC.</p>
      <div id="chart" class="chart"></div>
      <p id="chart-live" class="sr" aria-live="polite"></p>
      <details>
        <summary>Show the numbers</summary>
        <table><thead><tr><th scope="col">Day</th><th scope="col" class="num">Messages</th></tr></thead><tbody id="chart-rows"></tbody></table>
      </details>
    </section>

    <section aria-labelledby="h-facts">
      <h2 id="h-facts">How it is set up</h2>
      <dl id="facts"></dl>
    </section>
    </div>
    <p id="foot" class="foot"></p>
  </main>
  </div>
</div>

<dialog id="confirm" aria-labelledby="confirm-title">
  <h2 id="confirm-title"></h2>
  <p id="confirm-text"></p>
  <div class="row">
    <button id="confirm-yes" class="danger sure" type="button"></button>
    <button id="confirm-no" type="button">Keep</button>
  </div>
</dialog>
<script>/*js*/</script>
</body>
</html>
`;

const allow = (source: string) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`;

export const DASHBOARD_PAGE = HTML.replace('/*css*/', () => CSS).replace('/*js*/', () => JS);

/** Only this page's own style and script may run, and it may talk to nothing but the relay that served it. */
export const DASHBOARD_CSP = [
  "default-src 'none'",
  `script-src ${allow(JS)}`,
  `style-src ${allow(CSS)}`,
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
