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
/* The look: an enamel sign on top, white paper below.
   The sign is the relay's own: its address in signage lettering (DIN, or Bahnschrift on Windows; the page loads no font),
   and a lamp for every mailbox, lit while a session listens to it. The part showing is a tab cut from the sign into the paper.
   The paper has one blue-black ink and hairlines mixed from it. Colour on the paper is data: a hue for each owner, green for a
   listening session, red for what destroys or is flagged. The enamel blue is also the main action and the focus ring. */
:root {
  --paper: #ffffff; --shelf: #f0f2f7; --ink: #0e1630; --muted: #535d77;
  --enamel: #1b2fa3; --on-enamel: #ffffff; --on-enamel-quiet: #c5ccef; --enamel-line: rgba(255, 255, 255, .3); --enamel-hover: rgba(255, 255, 255, .1);
  --lamp: #62e6a0; --lamp-off: rgba(255, 255, 255, .55); --alarm: #ffd2cb;
  --action: #1b2fa3; --action-ink: #ffffff; --live: #0b7d44; --danger: #c22a1d;
  --line: color-mix(in oklab, var(--ink) 11%, transparent);
  --line-strong: color-mix(in oklab, var(--ink) 24%, transparent);
  --veil: rgba(14, 22, 48, .5);
  --sign: "DIN Alternate", "DIN Next", "DIN 2014", Bahnschrift, "D-DIN", system-ui, -apple-system, "Segoe UI", sans-serif;
  --font: system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --mono: ui-monospace, "SFMono-Regular", Menlo, Consolas, monospace;
  --r-sm: 4px; --r-md: 6px; --r-lg: 10px;
  --strip: 48px; --gut: 32px; --max: 1280px;
  --ease: cubic-bezier(.2, .8, .2, 1); --m-in: 140ms; --m-out: 200ms; --m-press: 90ms;
}
/* Owner hues, checked for colour-blind separation and 3:1 against the paper. A sixth owner and later ones are grey. */
.o0 { --hue: #1b64be; } .o1 { --hue: #c2500e; } .o2 { --hue: #008a7c; } .o3 { --hue: #9a6a00; } .o4 { --hue: #c2327e; } .ox { --hue: var(--muted); }
.og { --hue: var(--ink); }
@media (prefers-color-scheme: dark) {
  :root {
    --paper: #0c1224; --shelf: #161d36; --ink: #e8ecf7; --muted: #9ea7c0;
    --enamel: #1a2a86; --on-enamel-quiet: #bcc4ea;
    --action: #9fb2ff; --action-ink: #0c1224; --live: #4fd08e; --danger: #ff8f82; --veil: rgba(0, 0, 0, .6);
  }
  .o0 { --hue: #338ced; } .o1 { --hue: #e76624; } .o2 { --hue: #00a888; } .o3 { --hue: #d28e05; } .o4 { --hue: #e24d8b; }
}
* { box-sizing: border-box; }
[hidden] { display: none !important; }
html { background: var(--paper); color: var(--ink); font: 400 16px/1.5 var(--font); -webkit-text-size-adjust: 100%; }
body { margin: 0; }
h1, h2, h3 { margin: 0; font-family: var(--sign); font-weight: 700; line-height: 1.1; }
h1 { font-size: clamp(30px, 1.6vw + 16px, 40px); overflow-wrap: anywhere; }
h2 { font-size: 24px; }
h3 { font-size: 18px; overflow-wrap: anywhere; }
p { margin: 0; max-width: 64ch; }
a { color: inherit; text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 4px; transition: text-decoration-color var(--m-out) var(--ease); }
a:hover { text-decoration-color: currentColor; }
.quiet { color: var(--muted); }
.sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
:focus-visible { outline: 2px solid var(--action); outline-offset: 2px; }
.board :focus-visible, .strip :focus-visible, .lock :focus-visible { outline-color: var(--on-enamel); }

/* One pair of buttons: the filled one marks the main action of a view, every other is the outlined one. A text button is a link. */
button {
  font: 500 15px/1 var(--font); color: var(--ink); background: var(--paper); cursor: pointer; white-space: nowrap;
  height: 40px; padding: 0 16px; border: 1px solid var(--line-strong); border-radius: var(--r-md);
  transition: background-color var(--m-out) var(--ease), border-color var(--m-out) var(--ease), color var(--m-out) var(--ease), transform var(--m-out) var(--ease);
}
button:active { transform: translateY(1px); transition-duration: var(--m-press); }
button.primary { background: var(--action); color: var(--action-ink); border-color: transparent; }
button.danger { color: var(--danger); border-color: color-mix(in oklab, var(--danger) 50%, transparent); }
button.danger.sure { background: var(--danger); color: var(--paper); border-color: transparent; }
button.text {
  height: auto; padding: 4px 0; border: 0; border-radius: 2px; background: none; line-height: 1.4;
  text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 4px;
  transition: text-decoration-color var(--m-out) var(--ease);
}
button.text.danger { text-decoration-color: color-mix(in oklab, var(--danger) 40%, transparent); }
button.text:active { transform: none; }
@media (hover: hover) and (pointer: fine) {
  button:hover { background: var(--shelf); border-color: color-mix(in oklab, var(--ink) 40%, transparent); }
  button.primary:hover { background: color-mix(in oklab, var(--action) 86%, var(--ink)); border-color: transparent; }
  button.danger:hover { background: color-mix(in oklab, var(--danger) 8%, var(--paper)); border-color: var(--danger); }
  button.danger.sure:hover { background: color-mix(in oklab, var(--danger) 86%, var(--ink)); border-color: transparent; }
  button.text:hover { background: none; text-decoration-color: currentColor; }
}
input, select {
  font: 400 16px/1.2 var(--font); color: var(--ink); background: var(--paper); height: 40px; padding: 0 12px; min-width: 0; max-width: 100%;
  border: 1px solid var(--line-strong); border-radius: var(--r-md);
  transition: border-color var(--m-in) var(--ease), box-shadow var(--m-in) var(--ease);
}
select { padding: 0 8px; font-size: 15px; }
input:focus-visible, select:focus-visible { outline: 0; border-color: var(--action); box-shadow: 0 0 0 3px color-mix(in oklab, var(--action) 24%, transparent); }
input::placeholder { color: var(--muted); opacity: 1; }
label { font-size: 13px; font-weight: 500; }
label .quiet { font-weight: 400; }
.msg { color: var(--danger); font-weight: 500; }
.msg:empty { display: none; }

/* ---- locked: the whole screen is the sign */
.lock { min-height: 100vh; background: var(--enamel); color: var(--on-enamel); display: grid; align-content: center; padding: 48px var(--gut) 18vh; }
.lock-in { width: min(400px, 100%); margin: 0 auto; display: grid; gap: 16px; }
.lock h1 { font-size: 40px; margin-top: 8px; }
.lock p { color: var(--on-enamel-quiet); }
.lock form { display: grid; gap: 8px; margin-top: 8px; }
.lock label { color: var(--on-enamel); }
.lock input { border-color: transparent; }
.lock input:focus-visible { border-color: transparent; box-shadow: 0 0 0 3px var(--lamp); }
.lock button.primary { justify-self: start; margin-top: 8px; background: #ffffff; color: #1b2fa3; }
.lock .msg { color: var(--alarm); }
.lock .quiet { font-size: 14px; }

/* ---- the sign: the relay's name, what it is doing, and a lamp for every mailbox */
.board { background: var(--enamel); color: var(--on-enamel); }
.board-in {
  max-width: var(--max); margin: 0 auto; padding: 16px var(--gut) 12px;
  display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "mark clock" "host host" "status status" "lamps lamps";
  gap: 0 24px; align-items: center;
}
.board-in > .mark { grid-area: mark; }
.mark { display: inline-flex; align-items: center; gap: 8px; font-size: 14px; color: var(--on-enamel-quiet); max-width: none; }
.mark svg { width: 20px; height: 20px; flex: none; }
.mark circle { fill: none; stroke: currentColor; stroke-width: 2; }
.mark circle.thin { stroke-width: 1.2; }
.clock { grid-area: clock; display: flex; align-items: center; gap: 8px; }
.read { font-size: 14px; color: var(--on-enamel-quiet); margin-right: 8px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.board.stale .read { color: var(--alarm); }
.board button { height: 36px; padding: 0 14px; background: transparent; color: var(--on-enamel); border-color: var(--enamel-line); }
.host { grid-area: host; margin-top: 20px; }
.status { grid-area: status; margin-top: 8px; color: var(--on-enamel-quiet); max-width: none; }
#live-line { color: var(--on-enamel); }
.lamps { grid-area: lamps; display: flex; flex-wrap: wrap; align-items: start; gap: 12px 20px; margin: 20px 0 0 -7px; }
.lamps:empty { display: none; }
.cluster { display: grid; gap: 0; justify-items: start; min-width: 0; }
.cluster .row { display: flex; flex-wrap: wrap; }
.cluster .who { font-size: 13px; line-height: 1.3; color: var(--on-enamel-quiet); padding-left: 7px; max-width: 180px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lamps .more { font-size: 13px; color: var(--on-enamel-quiet); align-self: center; padding-left: 7px; }
.board button.lamp { width: 28px; height: 28px; padding: 0; border: 0; border-radius: 50%; display: inline-grid; place-items: center; }
.lamp::before {
  content: ""; width: 14px; height: 14px; border-radius: 50%; box-shadow: inset 0 0 0 1.5px var(--lamp-off);
  transition: background-color var(--m-out) var(--ease), box-shadow var(--m-out) var(--ease);
}
.lamp.on::before { background: var(--lamp); box-shadow: inset 0 0 0 1.5px var(--lamp); }
.board button.lamp:active { transform: none; }
/* When the board is read by hand, its lamps come on in order. A session that starts listening lights its lamp. */
.lamps.wake .lamp.on::before { animation: wake .6s var(--ease) backwards; animation-delay: min(calc(var(--i, 0) * 30ms), 720ms); }
.lamp.new::before { animation: wake .8s var(--ease); }
@keyframes wake { 0% { background: transparent; box-shadow: inset 0 0 0 1.5px var(--lamp-off); } 55% { transform: scale(1.3); } }
.board.stale .lamps { opacity: .45; }
@media (hover: hover) and (pointer: fine) {
  .board button:hover { background: var(--enamel-hover); border-color: rgba(255, 255, 255, .6); }
  .board button.lamp:hover { background: var(--enamel-hover); }
}

/* The parts of the page, as tabs at the foot of the sign. The one showing is cut into the paper. It stays at the top as the page scrolls. */
.strip { position: sticky; top: 0; z-index: 10; background: var(--enamel); }
.strip-in { max-width: var(--max); margin: 0 auto; padding: 0 var(--gut); height: var(--strip); display: flex; align-items: flex-end; gap: 16px; }
.tabs { display: flex; gap: 4px; min-width: 0; overflow-x: auto; scrollbar-width: none; margin-left: -16px; }
.tabs a {
  display: inline-flex; align-items: center; flex: none; height: 40px; padding: 0 16px; border-radius: 8px 8px 0 0;
  color: var(--on-enamel-quiet); font-size: 15px; font-weight: 500; text-decoration: none; white-space: nowrap;
  transition: color var(--m-out) var(--ease), background-color var(--m-out) var(--ease);
}
.tabs a:hover { color: var(--on-enamel); background: var(--enamel-hover); }
.tabs a[aria-current] { background: var(--paper); color: var(--ink); }
.tabs a:focus-visible { outline-offset: -5px; }
.tabs a[aria-current]:focus-visible { outline-color: var(--action); }
.pages { margin-left: auto; align-self: center; display: flex; gap: 16px; font-size: 14px; white-space: nowrap; }
.pages a { color: var(--on-enamel); text-decoration-color: var(--enamel-line); }

.wrap { max-width: var(--max); margin: 0 auto; padding: 40px var(--gut) 64px; }
#stale { margin: -8px 0 32px; padding: 12px 16px; border: 1px solid color-mix(in oklab, var(--danger) 45%, transparent); border-radius: var(--r-md); }

/* What a button did, said once at the foot of the screen, where it can be read wherever the page is scrolled. */
.said {
  position: fixed; z-index: 20; left: 50%; bottom: 24px; transform: translateX(-50%); width: max-content; max-width: min(560px, calc(100vw - 32px));
  background: var(--ink); color: var(--paper); border-radius: var(--r-lg); padding: 12px 18px; font-size: 15px; font-weight: 500; line-height: 1.4;
}
.said:empty { display: none; }
.said.bad { background: var(--danger); color: #ffffff; }
.said.show { animation: rise var(--m-out) var(--ease); }
@keyframes rise { from { opacity: 0; transform: translate(-50%, 8px); } }

section { margin-bottom: 64px; }
.head { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: end; justify-content: space-between; margin-bottom: 16px; }
.head label { flex: 0 1 300px; }
.head input { width: 100%; }
.lede { color: var(--muted); font-size: 15px; margin: 8px 0 24px; }
.off { padding: 4px 0 4px 20px; border-left: 3px solid var(--action); font-size: 16px; }
.key { display: flex; flex-wrap: wrap; gap: 4px 24px; font-size: 13px; color: var(--muted); margin-bottom: 8px; max-width: none; }
.key span { display: inline-flex; align-items: center; }
.empty { color: var(--muted); padding: 16px 0; }
.empty:empty { display: none; }

/* ---- mailboxes: a plate for each owner, a row for each of their mailboxes */
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { text-align: left; padding: 10px 12px 10px 0; border-bottom: 1px solid var(--line); vertical-align: middle; }
thead th { font-size: 13px; font-weight: 500; color: var(--muted); }
.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
td.act { text-align: right; padding-right: 0; white-space: nowrap; }
tr.owner th { background: var(--shelf); padding: 10px 12px; border-bottom: 0; font-weight: 400; border-radius: var(--r-md) 0 0 var(--r-md); }
tr.owner td { background: var(--shelf); padding-right: 12px; border-bottom: 0; border-radius: 0 var(--r-md) var(--r-md) 0; }
tr.owner .who { font: 700 18px/1 var(--sign); margin-right: 12px; }
tr.owner .quiet { font-size: 13px; }
tr.box td.name { font-weight: 500; padding-left: 12px; overflow-wrap: anywhere; }
tbody + tbody tr.owner th, tbody + tbody tr.owner td { border-top: 16px solid var(--paper); }
td select { height: 32px; font-size: 14px; padding: 0 4px; border-color: transparent; background: transparent; margin-left: -4px; }
@media (hover: hover) and (pointer: fine) { td select:hover { border-color: var(--line-strong); } }

.tally { display: inline-flex; gap: 2px; align-items: center; margin-right: 8px; vertical-align: -1px; }
.tally i { width: 2px; height: 12px; border-radius: 1px; background: var(--ink); }
.tally b { font-weight: 400; color: var(--muted); margin-left: 1px; }
.dot { display: inline-block; width: 8px; height: 8px; border-radius: 50%; border: 1.5px solid var(--muted); margin-right: 8px; flex: none; }
.dot.on { background: var(--live); border-color: var(--live); }
.swatch { display: inline-block; width: 8px; height: 8px; border-radius: 2px; background: var(--hue); margin-right: 8px; flex: none; }

/* ---- groups: a row for each, its members as the addresses on an envelope */
.groups { border-top: 1px solid var(--line); }
.group { display: grid; grid-template-columns: minmax(180px, 260px) minmax(0, 1fr); gap: 12px 32px; padding: 20px 0; border-bottom: 1px solid var(--line); }
.group header { display: grid; gap: 4px; align-content: start; }
.group header .quiet { font-size: 14px; }
.group .acts { display: flex; gap: 16px; margin-top: 4px; font-size: 14px; }
.members { list-style: none; margin: 0; padding: 0; display: flex; flex-wrap: wrap; gap: 8px; align-items: center; align-content: start; }
.member { display: inline-flex; align-items: center; height: 32px; padding: 0 2px 0 12px; border: 1px solid var(--line-strong); border-radius: 16px; font-size: 14px; max-width: 100%; }
.member .who { font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.member .dot { margin-right: 6px; }
button.drop { width: 28px; height: 28px; margin-left: 2px; padding: 0; border: 0; border-radius: 50%; background: none; color: var(--muted); display: inline-grid; place-items: center; flex: none; }
button.drop svg { width: 10px; height: 10px; stroke: currentColor; stroke-width: 1.6; stroke-linecap: round; }
button.drop:active { transform: none; }
@media (hover: hover) and (pointer: fine) { button.drop:hover { color: var(--danger); background: color-mix(in oklab, var(--danger) 10%, var(--paper)); } }
.members .none { color: var(--muted); font-size: 14px; }
.members select { height: 32px; width: 200px; border-radius: 16px; font-size: 14px; padding: 0 8px 0 12px; border-style: dashed; color: var(--muted); }
.make { display: flex; flex-wrap: wrap; gap: 12px; align-items: end; margin-top: 24px; }
.make label { display: grid; gap: 4px; }
.make input { width: 220px; max-width: 100%; }

/* ---- conversations: the threads on the left, the chosen one drawn as wires between its agents on the right */
.filters { display: flex; flex-wrap: wrap; gap: 12px 16px; align-items: end; margin-bottom: 24px; }
.filters label { display: grid; gap: 4px; color: var(--muted); }
.filters select { min-width: 260px; color: var(--ink); }
.filters input { width: 320px; }
.with { flex-basis: 100%; font-size: 14px; max-width: none; }
.talk { display: grid; grid-template-columns: minmax(260px, 340px) minmax(0, 1fr); gap: 40px; align-items: start; }
.threads-col { position: sticky; top: calc(var(--strip) + 16px); }
.threads { list-style: none; margin: 0; padding: 0; max-height: calc(100vh - var(--strip) - 104px); min-height: 240px; overflow: auto; overscroll-behavior: contain; border-top: 1px solid var(--line); }
.threads li { border-bottom: 1px solid var(--line); }
button.pick {
  display: grid; gap: 4px; width: 100%; height: auto; text-align: left; font-weight: 400; line-height: 1.4; white-space: normal;
  border: 0; border-radius: 0; padding: 12px 12px 12px 16px; background: none;
}
button.pick:hover, button.pick:active { transform: none; background: var(--shelf); }
button.pick[aria-current] { background: var(--shelf); box-shadow: inset 3px 0 0 var(--action); }
.pick .title { font-size: 15px; font-weight: 600; overflow-wrap: anywhere; }
.pick .route { font-size: 13px; overflow-wrap: anywhere; }
.pick .from { font-weight: 500; }
.pick .tail { display: flex; gap: 8px; font-size: 13px; align-items: center; }
.pick time { margin-left: auto; white-space: nowrap; }
.threads-col > button { margin-top: 16px; }
.thread { scroll-margin-top: calc(var(--strip) + 16px); min-width: 0; }
.thread-head { display: grid; gap: 8px; margin-bottom: 24px; }
.thread-head h3 { font-size: 26px; line-height: 1.15; }
.thread-head p { font-size: 14px; }
.wires { position: relative; }
.lanes {
  display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); position: sticky; top: var(--strip); z-index: 2;
  background: var(--paper); border-bottom: 1px solid var(--line);
}
.lane { display: grid; justify-items: center; text-align: center; gap: 2px; padding: 10px 8px 12px; font-size: 13px; line-height: 1.3; overflow-wrap: anywhere; border-top: 3px solid var(--hue); }
.lane .name { font-weight: 600; display: inline-flex; align-items: baseline; }
.rail { position: absolute; top: 0; bottom: 0; left: var(--x); width: 1px; background: var(--line); }
.msgs { list-style: none; margin: 0; padding: 0; position: relative; }
.m { padding: 24px 0 4px; }
.wire { position: relative; height: 12px; margin-bottom: 10px; }
.wire i { position: absolute; }
.wire .run { top: 5px; height: 2px; left: var(--a); width: var(--w); background: var(--hue); }
.m.reply .wire .run { background: repeating-linear-gradient(to right, var(--hue) 0 6px, transparent 6px 10px); }
.wire .src { top: 0; left: var(--x); width: 12px; height: 12px; margin-left: -6px; border-radius: 50%; background: var(--hue); box-shadow: 0 0 0 2px var(--paper); }
.wire .end { top: 0; left: var(--x); width: 0; height: 0; margin-left: -6px; border: 6px solid transparent; }
.wire .end.right { border-left-color: var(--hue); }
.wire .end.left { border-right-color: var(--hue); }
.note {
  position: relative; display: grid; gap: 6px; margin-left: calc(var(--from, 0) * 40%); width: 60%; min-width: min(100%, 400px);
  background: var(--paper); border: 1px solid var(--line); border-left: 3px solid var(--hue); border-radius: 2px var(--r-lg) var(--r-lg) 2px; padding: 12px 16px 14px;
}
.note .meta { font-size: 14px; display: flex; flex-wrap: wrap; gap: 0 6px; align-items: baseline; max-width: none; }
.note .meta b { font-weight: 600; overflow-wrap: anywhere; }
.note time { font-size: 13px; white-space: nowrap; margin-left: auto; padding-left: 8px; }
.note .subject { font-weight: 600; }
.note .body { white-space: pre-wrap; overflow-wrap: anywhere; }
.note .body.cut { max-height: 9em; overflow: hidden; -webkit-mask-image: linear-gradient(#000 70%, transparent); mask-image: linear-gradient(#000 70%, transparent); }
.note button { justify-self: start; font-size: 14px; }
.tags { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; max-width: none; }
.tags span, .flag {
  display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border: 1px solid var(--line-strong); border-radius: 11px;
  color: var(--muted); font-size: 13px; line-height: 1; white-space: nowrap;
}
.tags .good { color: var(--live); border-color: color-mix(in oklab, var(--live) 45%, transparent); }
.tags .warn { color: var(--ink); border-style: dashed; }
.tags .bad, .flag { color: var(--paper); background: var(--danger); border-color: transparent; font-weight: 500; }
.wires.flat .note { margin-left: 0; width: auto; }
.turns { display: inline-flex; gap: 2px; align-items: center; }
.turns i { width: 4px; height: 12px; border-radius: 1px; background: var(--hue); }
.turns b { font-weight: 400; color: var(--muted); margin-left: 2px; line-height: 1; }
.gap { padding: 24px 0 0; text-align: center; font-size: 13px; color: var(--muted); }
.gap span { position: relative; background: var(--paper); padding: 0 12px; }

/* ---- traffic: one range for everything below it, then who writes to whom as bands between two columns, then when, as squares */
.scope { display: flex; flex-wrap: wrap; gap: 12px 24px; align-items: center; margin-bottom: 8px; }
.scope p { max-width: 72ch; flex: 1 1 320px; }
.seg { display: inline-flex; gap: 2px; padding: 3px; border: 1px solid var(--line-strong); border-radius: var(--r-lg); }
.seg button { height: 34px; padding: 0 14px; border: 0; border-radius: 7px; background: none; color: var(--muted); }
.seg button:hover, .seg button:active { transform: none; background: var(--shelf); color: var(--ink); }
.seg button[aria-pressed="true"], .seg button[aria-pressed="true"]:hover { background: var(--action); color: var(--action-ink); }
.scope-note { font-size: 14px; max-width: none; min-height: 21px; margin-bottom: 32px; }
.plot-head { display: grid; gap: 8px; margin-bottom: 16px; }
.plot-head p { font-size: 15px; }
#traffic-body { transition: opacity var(--m-out) var(--ease); }
#traffic-body.wait { opacity: .45; }
.routes svg:focus-visible, .squares svg:focus-visible { outline-offset: 6px; }
.band { fill: var(--hue); fill-opacity: .3; stroke: transparent; stroke-width: 6; cursor: pointer; transition: fill-opacity var(--m-out) var(--ease); }
.routes.pick .band { fill-opacity: .06; }
.routes.pick .band.on { fill-opacity: .78; }
.band.fresh { animation: fresh 1.6s var(--ease); }
@keyframes fresh { 25% { fill-opacity: .95; } }
.node { fill: var(--hue); }
.mote { fill: var(--hue); stroke: var(--paper); stroke-width: 2; pointer-events: none; }
.rl { font: 13px var(--font); fill: var(--ink); transition: opacity var(--m-out) var(--ease); }
.rl.go { cursor: pointer; }
.rl .by, .rl .n { fill: var(--muted); }
.rl .n { font-variant-numeric: tabular-nums; }
.routes.pick .rl { opacity: .4; }
.routes.pick .rl.on { opacity: 1; }
.cell { fill: var(--action); }
.cell.h0 { fill: var(--shelf); }
.cell.h1 { fill-opacity: .18; }
.cell.h2 { fill-opacity: .4; }
.cell.h3 { fill-opacity: .65; }
.cell.h4 { fill-opacity: 1; }
.cursor { fill: none; stroke: var(--ink); stroke-width: 2; pointer-events: none; }
.tip span { display: block; }
.key .scale { gap: 2px; margin: 0 8px; }
.scale i { width: 16px; height: 10px; border-radius: 2px; background: var(--action); }
.scale .h1 { opacity: .18; }
.scale .h2 { opacity: .4; }
.scale .h3 { opacity: .65; }
.scale .h4 { opacity: 1; }
.chart + .key { margin: 12px 0 0; }
.rlist { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--line); }
.rlist li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 4px 12px; align-items: baseline; padding: 8px 0; border-bottom: 1px solid var(--line); font-size: 14px; }
.rlist button { justify-self: start; text-align: left; white-space: normal; overflow-wrap: anywhere; font-size: 14px; }
.rlist .len { grid-column: 1 / -1; height: 4px; border-radius: 2px; background: var(--hue); width: var(--w); }
.rlist + .quiet { font-size: 14px; margin-top: 8px; }

.view > section > .quiet { margin: 8px 0 16px; font-size: 15px; }
.view.narrow { max-width: 640px; }
.chart { position: relative; min-width: 0; overflow: hidden; }
.chart svg { display: block; max-width: 100%; }
.chart .grid { stroke: var(--line); stroke-width: 1; }
.chart .tick { fill: var(--muted); font: 13px var(--font); font-variant-numeric: tabular-nums; }
.chart .cap { fill: var(--ink); font: 700 14px var(--sign); }
.chart .bar { fill: var(--action); }
.chart .bar.on { fill-opacity: .7; }
.chart .hit { fill: transparent; }
.chart .none { fill: var(--muted); font: 14px var(--font); }
.tip {
  position: absolute; transform: translate(-50%, -100%); pointer-events: none; white-space: nowrap;
  background: var(--ink); color: var(--paper); border-radius: var(--r-md); padding: 8px 12px; font-size: 13px; line-height: 1.35;
}
.tip strong { display: block; font-size: 14px; font-weight: 600; }
details { margin-top: 12px; font-size: 14px; }
summary { cursor: pointer; color: var(--muted); width: max-content; }
details table { width: auto; min-width: 260px; margin-top: 8px; }
details td { padding: 4px 24px 4px 0; }

/* ---- invites */
.invite { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; align-items: end; margin-top: 20px; }
.invite label, .invite input, .invite select { grid-column: 1 / -1; }
.invite label { font-size: 14px; }
.invite label + input { margin-bottom: 8px; }
.invite button { margin-top: 8px; justify-self: start; grid-column: 1; }
.issued { margin-top: 20px; padding: 16px; border: 1px solid var(--action); border-radius: var(--r-lg); display: grid; gap: 8px; }
.issued .copy { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px; }
.issued input { font-family: var(--mono); font-size: 14px; }
.issued button.text { justify-self: start; }
.invites { list-style: none; margin: 32px 0 0; padding: 0; font-size: 14px; border-top: 1px solid var(--line); }
.invites li { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0 12px; align-items: center; padding: 10px 0; border-bottom: 1px solid var(--line); }
.invites .for { font-weight: 600; overflow-wrap: anywhere; }
.invites .when { grid-column: 1; color: var(--muted); font-size: 13px; }
.invites button { grid-column: 2; grid-row: 1 / span 2; }
.invites li.used .for { font-weight: 400; color: var(--muted); }

dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0 32px; margin: 16px 0 0; font-size: 14px; }
dt, dd { margin: 0; padding: 10px 0; border-bottom: 1px solid var(--line); }
dt { color: var(--muted); }
dd { overflow-wrap: anywhere; }
.foot { color: var(--muted); font-size: 13px; }

dialog { color: var(--ink); background: var(--paper); border: 0; border-radius: 12px; padding: 24px; max-width: min(460px, calc(100vw - 32px)); box-shadow: 0 24px 64px rgba(14, 22, 48, .3); }
dialog::backdrop { background: var(--veil); }
dialog h2 { font-size: 22px; }
dialog p { margin: 8px 0 24px; }
dialog .row { display: flex; flex-wrap: wrap; gap: 8px; }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; }
  button:active { transform: none; }
}
@media (max-width: 960px) {
  :root { --gut: 20px; }
  .talk { grid-template-columns: minmax(220px, 300px) minmax(0, 1fr); gap: 24px; }
}
@media (max-width: 880px) {
  .talk { grid-template-columns: minmax(0, 1fr); gap: 24px; }
  .threads-col { position: static; }
  .threads { max-height: 44vh; }
  .lanes, .rail, .wire { display: none; }
  .note { margin-left: 0; width: auto; min-width: 0; }
}
@media (max-width: 720px) {
  :root { --gut: 16px; }
  .wrap { padding: 28px var(--gut) 48px; }
  .board-in { padding-top: 12px; }
  .host { margin-top: 16px; font-size: 28px; }
  .lamps { margin-top: 16px; }
  .board button { height: 32px; padding: 0 10px; font-size: 14px; }
  .tabs a { padding: 0 12px; font-size: 14px; }
  .tabs { margin-left: -12px; }
  .pages { display: none; }
  .head label { flex-basis: 100%; }
  .filters label, .filters select, .filters input { width: 100%; min-width: 0; }
  button.text { min-height: 32px; }
  .group { grid-template-columns: minmax(0, 1fr); }
  #boxes thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  #boxes, #boxes tbody { display: block; }
  tr.owner { display: flex; align-items: center; justify-content: space-between; background: var(--shelf); border-radius: var(--r-md); margin-top: 16px; }
  tr.owner th, tr.owner td { display: block; border: 0 !important; background: none; }
  tr.box { display: grid; grid-template-columns: 1fr 1fr; gap: 8px 16px; padding: 12px 0 12px 12px; border-bottom: 1px solid var(--line); }
  tr.box td { display: block; border: 0; padding: 0; text-align: left; }
  tr.box td::before { content: attr(data-label); display: block; font-size: 13px; font-weight: 400; color: var(--muted); }
  tr.box td.name { grid-column: 1 / -1; padding-left: 0; font-size: 16px; }
  tr.box td.name::before, tr.box td.act::before { content: none; }
  tr.box td.act { grid-column: 1 / -1; }
  td select { margin-left: 0; border-color: var(--line-strong); }
  dl { grid-template-columns: minmax(0, 1fr); }
  dt { border: 0; padding-bottom: 0; }
  dd { padding-top: 2px; }
}
@media (max-width: 480px) {
  .read { display: none; }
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
  // withWho narrows the conversations of about to those a second address is in too. findTalk is what is typed to find one.
  var boxes = {}, feed = null, about = '', withWho = '', findTalk = '', feedLimit = 200, opened = {}, chosen = '';
  // traffic: who wrote to whom over the chosen range. before: the counts of the last drawing, to see what is new. geo and cells: what is drawn.
  var traffic = null, range = 168, before = null, geo = null, cells = null;
  // lit: which mailboxes had a session listening at the last drawing of the lamps, so one that starts listening lights up.
  var lit = null;
  var RANGES = { 24: '24 hours', 168: '7 days', 720: '30 days' };
  var VIEWS = ['talk', 'traffic', 'agents', 'invites', 'relay'], showing = '';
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
  var weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric' });
  var dayClock = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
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
  function later(ms) {
    var min = ms / 60000;
    if (min < 90) return Math.max(1, Math.round(min)) + ' min later';
    if (min < 36 * 60) return Math.round(min / 60) + ' h later';
    return Math.round(min / 1440) + ' days later';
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
    state = null; drawn = {}; plot = null; boxes = {}; feed = null; about = ''; withWho = ''; findTalk = ''; feedLimit = 200; opened = {};
    traffic = null; before = null; geo = null; cells = null; lit = null;
    // Leave nothing of the relay on a locked screen.
    var bodies = $('boxes').querySelectorAll('tbody'), i;
    for (i = 0; i < bodies.length; i++) bodies[i].remove();
    ['chart', 'chart-rows', 'inv-list', 'facts', 'groups', 'feed', 'thread', 'routes', 'routes-key', 'routes-rows', 'grid', 'grid-key', 'agents-rows', 'lamps', 'pages'].forEach(function (id) { clear($(id)); });
    $('traffic-line').textContent = ''; $('traffic-note').textContent = ''; $('feed-find').value = '';
    ['grp-owner', 'inv-group', 'feed-about'].forEach(function (id) { clear($(id)); });
    $('inv-cmd').value = ''; $('inv-new').hidden = true;
    ['host', 'live-line', 'summary', 'read', 'stale', 'said'].forEach(function (id) { $(id).textContent = ''; });
    $('board').classList.remove('stale');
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
      if (showing === 'traffic') loadTraffic();
      return loadFeed();
    }, function (err) {
      if (err.status === 401) {
        return showLock(how === 'unlock' ? 'That isn’t this relay’s admin token.' : 'The relay stopped accepting the token. Enter it again.', true);
      }
      if (!state) return showLock(err.status ? err.message : 'Couldn’t reach the relay. Check that it is running, then try again.', false);
      $('board').classList.add('stale');
      $('read').textContent = 'Not reached since ' + clock.format(lastOk);
      $('stale').textContent = 'Couldn’t reach the relay at ' + clock.format(new Date()) + '. This is what it said at ' + clock.format(lastOk) + '.';
    });
  }

  /** What the agents sent. Asked for only on a relay that logs messages: any other has nothing to show. */
  function loadFeed() {
    if (!state || !state.relay.logsMessages) { feed = null; part('feed', [false], drawFeed); return null; }
    var narrow = about ? '&about=' + encodeURIComponent(about) + (withWho ? '&with=' + encodeURIComponent(withWho) : '') : '';
    return api('GET', '/messages?limit=' + feedLimit + narrow).then(function (data) {
      feed = data;
      part('feed', [data, about, withWho, findTalk, Math.floor(Date.now() / 60000)], drawFeed);
    }, function (err) {
      if (err.status === 401) return showLock('The relay stopped accepting the token. Enter it again.', true);
    });
  }

  function say(message, bad) {
    var line = $('said');
    line.textContent = message;
    line.className = bad ? 'said bad' : 'said';
    void line.offsetWidth;
    line.classList.add('show');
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

    $('read').textContent = 'Updated ' + clock.format(lastOk);
    $('board').classList.remove('stale');

    var minute = Math.floor(Date.now() / 60000);
    part('lamps', [state.owners.map(function (o) {
      return [o.name, o.createdAt, o.mailboxes.map(function (b) { return [b.name, b.harness, b.connected, b.lastSeenAt || '']; })];
    }), r.logsMessages, minute], drawLamps);
    if (hit) {
      var board = $('lamps');
      board.classList.remove('wake');
      void board.offsetWidth;
      board.classList.add('wake');
    }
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

  /** Owners in the order they joined: the order of their colours, and of their lamps. */
  function byJoining() {
    return state.owners.slice().sort(function (a, b) {
      return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.name < b.name ? -1 : 1;
    });
  }

  /**
   * The lamps on the sign: one for each mailbox, its owner's together, lit while a session listens to it.
   * They are one stop for the Tab key, and the arrow keys walk them. Selecting one shows its conversations on a
   * relay that logs messages, and its row among the mailboxes on any other.
   */
  function drawLamps() {
    var box = $('lamps'), focused = document.activeElement, MOST = 160, all = [], now = {}, left = 0;
    var keep = focused && box.contains(focused) ? focused.getAttribute('data-k') : null;
    clear(box);
    byJoining().forEach(function (o) {
      var row = h('span', { class: 'row' });
      o.mailboxes.slice().sort(function (a, b) { return a.name < b.name ? -1 : 1; }).forEach(function (b) {
        var key = o.name + '/' + b.name;
        now[key] = b.connected;
        if (all.length >= MOST) { left++; return; }
        var lamp = h('button', {
          type: 'button', tabindex: '-1', 'data-k': 'lamp:' + key,
          class: 'lamp' + (b.connected ? ' on' : '') + (lit && b.connected && !lit[key] ? ' new' : ''),
          'aria-label': key + ', ' + b.harness + '. ' + seen(b) + '.', title: key + '\n' + b.harness + ', ' + seen(b).toLowerCase(),
          on: { click: function () { openBox(key); } }
        });
        lamp.style.setProperty('--i', String(all.length));
        all.push(lamp);
        row.appendChild(lamp);
      });
      if (row.firstChild) box.appendChild(h('span', { class: 'cluster' }, row, h('span', { class: 'who', title: o.name, text: o.name })));
    });
    if (left) box.appendChild(h('span', { class: 'more', text: 'and ' + count(left, 'more mailbox', 'more mailboxes') }));
    lit = now;
    if (!all.length) return;
    var at = 0;
    all.forEach(function (lamp, i) { if (lamp.getAttribute('data-k') === keep) at = i; });
    all[at].tabIndex = 0;
    box.onkeydown = function (e) {
      var from = all.indexOf(document.activeElement);
      if (from < 0) return;
      var to = e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? from - 1 : e.key === 'ArrowRight' || e.key === 'ArrowDown' ? from + 1
        : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : null;
      if (to === null) return;
      e.preventDefault();
      to = Math.max(0, Math.min(all.length - 1, to));
      all[from].tabIndex = -1;
      all[to].tabIndex = 0;
      all[to].focus();
    };
    if (keep) all[at].focus();
  }

  /** One mailbox: its conversations where they are logged, its row among the mailboxes where they are not. */
  function openBox(key) {
    if (state.relay.logsMessages) return showAbout(key);
    find = key;
    $('find').value = key;
    part('boxes', [state.owners, find, 0], drawBoxes);
    if (location.hash !== '#agents') location.hash = '#agents';
    else window.scrollTo(0, 0);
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
        return whole || b.name.toLowerCase().indexOf(q) >= 0 || b.harness.toLowerCase().indexOf(q) >= 0 || (o.name + '/' + b.name).toLowerCase().indexOf(q) >= 0;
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

    // Its members as the addresses on an envelope: whether a session listens, the address, and a cross to take it off.
    var list = h('ul', { class: 'members', 'aria-label': 'Members of ' + g.key });
    g.members.forEach(function (k) {
      var b = boxes[k];
      list.appendChild(h('li', { class: 'member', title: k + '\n' + (b ? b.harness + ', ' : '') + seen(b).toLowerCase() },
        spot(b),
        h('span', { class: 'who', text: k }),
        h('span', { class: 'sr', text: ', ' + seen(b).toLowerCase() }),
        h('button', {
          class: 'drop', type: 'button', 'data-k': 'gm:' + g.key + ':' + k, title: 'Remove from ' + g.key, 'aria-label': 'Remove ' + k + ' from ' + g.key,
          on: { click: function () { change({ remove: [k] }, 'Removed ' + k + ' from ' + g.key + '.'); } }
        }, s('svg', { viewBox: '0 0 10 10', 'aria-hidden': 'true' }, s('path', { d: 'M1 1 9 9M9 1 1 9' })))));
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

    if (pick.options.length > 1) list.appendChild(h('li', null, pick));

    return h('article', { class: 'group' },
      h('header', null,
        h('h3', { text: g.key }),
        h('span', { class: 'quiet', text: count(g.members.length, 'member') + ', ' + num(live) + ' listening now' }),
        h('span', { class: 'acts' },
          logging ? h('button', {
            class: 'text', type: 'button', 'data-k': 'gf:' + g.key, text: 'Messages', 'aria-label': 'Show the messages sent to ' + g.key,
            on: { click: function () { showAbout(g.key); } }
          }) : null,
          h('button', {
            class: 'text danger', type: 'button', 'data-k': 'gd:' + g.key, text: 'Delete group', 'aria-label': 'Delete the group ' + g.key,
            on: { click: function () {
              ask('Delete ' + g.key + '?',
                'The address ' + g.key + ' stops working, and being in this group no longer lets its members write to each other. ' +
                  'Their mailboxes and the mail in them stay. This can’t be undone.',
                'Delete group',
                function () { return act(api('DELETE', '/groups/' + part2(g.key)), 'Deleted ' + g.key + '.'); });
            } }
          }))),
      list);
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
    // A new part starts at its top. If the sign had scrolled away, it stays away.
    var moved = showing && showing !== want, top = Math.min(window.scrollY, $('board').offsetHeight);
    // The parts are named view-talk and so on, so the address #talk names no element and the browser does not jump to it.
    VIEWS.forEach(function (v) { $('view-' + v).hidden = v !== want; });
    showing = want;
    var tabs = $('tabs');
    Array.prototype.forEach.call(tabs.querySelectorAll('a[data-view]'), function (a) {
      if (a.getAttribute('data-view') !== want) return a.removeAttribute('aria-current');
      a.setAttribute('aria-current', 'page');
      // On a narrow screen the tabs scroll sideways: keep the one showing in view.
      if (a.offsetLeft < tabs.scrollLeft || a.offsetLeft + a.offsetWidth > tabs.scrollLeft + tabs.clientWidth) tabs.scrollLeft = a.offsetLeft - 16;
    });
    if (want === 'relay' && state && $('chart').clientWidth) part('chart', [state.perDay, $('chart').clientWidth], drawChart);
    if (want === 'traffic') showTraffic();
    // Scrolled only once what the part draws is in place, so the browser has nothing left to shift.
    if (moved) window.scrollTo(0, top);
  }

  function showAbout(key, other) {
    about = key;
    withWho = other || '';
    feedLimit = 200;
    chosen = '';
    $('feed-about').value = key;
    loadFeed();
    if (location.hash !== '#talk') location.hash = '#talk';
    else window.scrollTo(0, Math.min(window.scrollY, $('board').offsetHeight));
  }

  /**
   * A colour for each owner, so one person's agents read as one hand across the page. Owners take the colours in
   * the order they joined, so a newcomer never repaints the others; there are five, and later owners are grey.
   */
  function ownerRank(address) {
    var owner = bare(address).split('/')[0], at = -1;
    byJoining().forEach(function (o, i) { if (o.name === owner) at = i; });
    return at;
  }
  function hue(address) {
    var at = ownerRank(address);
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
      // A lane for each agent that wrote or was written to by name, and one for a group: its members are not drawn one by one.
      var lanes = [], halls = [];
      var lane = function (list, a) { if (a && list.indexOf(a) < 0) list.push(a); };
      t.messages.forEach(function (m) {
        [m.from].concat(m.to).forEach(function (a) { if (a && t.people.indexOf(a) < 0) t.people.push(a); });
        lane(lanes, m.from);
        if (m.via) lane(halls, m.via);
        else m.to.forEach(function (a) { lane(lanes, a); });
        if (!t.title && m.subject) t.title = m.subject;
        if (!t.group && m.via) t.group = bare(m.via);
        if ((m.notes || []).some(function (n) { return n.tone === 'bad'; })) t.flagged = true;
      });
      t.title = t.title || firstLine(t.messages[0].text);
      t.lanes = lanes.concat(halls);
      t.halls = halls;
    });
    return list;
  }

  function threadRow(t) {
    var first = t.messages[0];
    // Who spoke, in order: one stroke for each message, in its owner's colour.
    var turns = h('span', { class: 'turns', 'aria-hidden': 'true' });
    t.messages.slice(0, 24).forEach(function (m) { turns.appendChild(h('i', { class: hue(m.from) })); });
    if (t.messages.length > 24) turns.appendChild(h('b', { text: '+' }));
    var pick = h('button', { type: 'button', class: 'pick', 'aria-current': t.key === chosen ? 'true' : null },
      h('span', { class: 'title', text: t.title }),
      h('span', { class: 'route' },
        h('i', { class: 'swatch ' + hue(first.from), 'aria-hidden': 'true' }),
        h('span', { class: 'from', text: bare(first.from) }),
        h('span', { class: 'quiet', text: ' to ' + (t.group || first.to.map(bare).join(', ')) })),
      h('span', { class: 'tail' },
        h('span', { class: 'quiet', text: count(t.messages.length, 'message') }),
        turns,
        t.flagged ? h('span', { class: 'flag', text: 'Flagged' }) : null,
        h('time', { class: 'quiet', datetime: t.last, title: full.format(new Date(t.last)), text: ago(t.last) })));
    pick.addEventListener('click', function () {
      chosen = t.key;
      drawFeed();
      // Side by side, the conversation is already in view. Stacked, it is below the list: go to it.
      if (window.matchMedia('(max-width: 880px)').matches) $('thread').scrollIntoView({ block: 'start' });
    });
    return h('li', null, pick);
  }

  /**
   * One conversation as a wire chart: a lane for each agent in it, and each message a wire from the lane of the
   * agent that sent it to the lanes it reached, with what it said beneath. A reply's wire is dashed.
   * A group has one lane, on the right, however many members it has. With one lane, or more than six, the messages are a plain list.
   */
  function drawThread(t) {
    var pane = $('thread'), n = t.lanes.length, lanes = n >= 2 && n <= 6, first = t.messages[0], last = t.messages[t.messages.length - 1];
    var x = function (a) { return (t.lanes.indexOf(a) + 0.5) / n * 100; };
    var took = new Date(last.at) - new Date(first.at);
    clear(pane);
    pane.appendChild(h('div', { class: 'thread-head' },
      h('h3', { text: t.title }),
      h('p', { class: 'quiet', text: count(t.messages.length, 'message') + ' between ' + count(t.people.length, 'agent') +
        (t.group ? ' in the group ' + t.group : '') + '. Started ' + full.format(new Date(first.at)) +
        (took >= 60000 ? ', and the last one came ' + later(took) + '.' : '.') })));
    var board = h('div', { class: lanes ? 'wires' : 'wires flat' });
    if (lanes) {
      var heads = h('div', { class: 'lanes' });
      t.lanes.forEach(function (a) {
        var key = bare(a), b = boxes[key], slash = key.indexOf('/'), hall = t.halls.indexOf(a) >= 0, members = 0;
        (state.groups || []).forEach(function (g) { if (g.key === key) members = g.members.length; });
        var rail = h('i', { class: 'rail', 'aria-hidden': 'true' });
        rail.style.setProperty('--x', x(a) + '%');
        board.appendChild(rail);
        heads.appendChild(h('div', { class: 'lane ' + (hall ? 'og' : hue(a)), title: hall ? 'A group: one message reaches every member' : seen(b) },
          h('span', { class: 'name' }, hall ? null : spot(b), key.slice(slash + 1)),
          h('span', { class: 'quiet', text: key.slice(0, Math.max(0, slash)) + (hall ? ', group' + (members ? ' of ' + members : '') : b ? ', ' + b.harness : '') })));
      });
      board.appendChild(heads);
    }
    var list = h('ol', { class: 'msgs' });
    t.messages.forEach(function (m, at) {
      var id = m.id || m.at + m.from, long = m.text.length > 700 || m.text.split('\n').length > 9;
      // A pause of half an hour or more is said, so a fast exchange and a slow one do not look alike.
      var pause = at ? new Date(m.at) - new Date(t.messages[at - 1].at) : 0;
      if (pause >= 30 * 60000) list.appendChild(h('li', { class: 'gap' }, h('span', { text: later(pause) })));
      var body = h('p', { class: long && !opened[id] ? 'body cut' : 'body', text: m.text });
      var more = long ? h('button', { class: 'text', type: 'button', text: opened[id] ? 'Show less' : 'Show all of it' }) : null;
      if (more) more.addEventListener('click', function () {
        opened[id] = !opened[id];
        body.className = opened[id] ? 'body' : 'body cut';
        more.textContent = opened[id] ? 'Show less' : 'Show all of it';
      });
      var item = h('li', { class: 'm ' + hue(m.from) + (m.reply ? ' reply' : '') });
      if (lanes) {
        var reached = m.via ? [m.via] : m.to;
        var from = x(m.from), ends = reached.map(x).concat([from]);
        var lo = Math.min.apply(null, ends), hi = Math.max.apply(null, ends);
        var wire = h('div', { class: 'wire', 'aria-hidden': 'true' }), run = h('i', { class: 'run' }), src = h('i', { class: 'src' });
        run.style.setProperty('--a', lo + '%');
        run.style.setProperty('--w', (hi - lo) + '%');
        src.style.setProperty('--x', from + '%');
        wire.appendChild(run);
        wire.appendChild(src);
        reached.forEach(function (a) {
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
      note.style.setProperty('--from', lanes ? String(t.lanes.indexOf(m.from) / (n - 1)) : '0');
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
    $('talk-pane').hidden = true;
    if (!on || !feed) return;
    if (!feed.messages.length && !about) {
      $('feed-none').textContent = 'Nothing has been logged yet. Conversations appear here as agents write to each other.';
      return;
    }
    // The list it filters holds the filter, so that stays on the page when it matches nothing.
    $('talk-pane').hidden = false;
    clear($('feed-with'));
    $('feed-with').hidden = !withWho;
    if (withWho) {
      $('feed-with').appendChild(h('span', { text: 'Only the conversations ' + withWho + ' is in too. ' }));
      $('feed-with').appendChild(h('button', { class: 'text', type: 'button', text: 'Show all of ' + about, on: { click: function () { showAbout(about); } } }));
    }
    if (!feed.messages.length) {
      $('thread').appendChild(h('p', { class: 'empty', text: withWho
        ? 'Nothing logged between ' + about + ' and ' + withWho + ' yet.'
        : 'Nothing logged to or from ' + about + ' yet. Pick Everyone to see the rest.' }));
      return;
    }
    var q = findTalk.trim().toLowerCase();
    var list = conversations().filter(function (t) {
      return !q || t.title.toLowerCase().indexOf(q) >= 0 || t.messages.some(function (m) {
        return (bare(m.from) + ' ' + (m.via ? bare(m.via) : '') + ' ' + m.to.map(bare).join(' ') + ' ' + (m.subject || '') + ' ' + m.text).toLowerCase().indexOf(q) >= 0;
      });
    }), open = null;
    if (!list.length) {
      $('thread').appendChild(h('p', { class: 'empty', text: 'No conversation here says “' + findTalk.trim() + '”. The newest ' + count(feed.messages.length, 'message') + ' were searched.' }));
      return;
    }
    list.forEach(function (t) { if (t.key === chosen) open = t; });
    if (!open) { open = list[0]; chosen = open.key; }
    list.forEach(function (t) { $('feed').appendChild(threadRow(t)); });
    drawThread(open);
    $('feed-more').hidden = !feed.more || feedLimit >= 500;
  }

  // ---- traffic: who writes to whom, and when

  /** Asked for only on a relay that logs messages: no other keeps a record of who wrote to whom. */
  function loadTraffic() {
    if (!state || !state.relay.logsMessages) { traffic = null; showTraffic(); return null; }
    var asked = range;
    return api('GET', '/traffic?hours=' + asked).then(function (data) {
      if (asked !== range) return;
      traffic = data;
      showTraffic();
    }, function (err) {
      if (err.status === 401) return showLock('The relay stopped accepting the token. Enter it again.', true);
      $('traffic-body').classList.remove('wait');
    });
  }

  function pressRange() {
    Array.prototype.forEach.call($('range').querySelectorAll('button'), function (b) {
      b.setAttribute('aria-pressed', String(Number(b.getAttribute('data-hours')) === range));
    });
  }

  /** The drawings are measured, and a part of the page that is not showing has no width: they are made when it shows. */
  function showTraffic() {
    if (showing !== 'traffic' || !state) return;
    var on = !!state.relay.logsMessages;
    $('traffic-off').hidden = on;
    $('traffic-on').hidden = !on;
    pressRange();
    if (!on || !traffic || traffic.hours !== range) return;
    part('traffic', [traffic.since, traffic.coveredFrom, traffic.conversations, traffic.links, traffic.agents, $('routes').clientWidth,
      state.owners.map(function (o) { return o.name; }), (state.groups || []).map(function (g) { return g.key + g.members.length; })], drawTraffic);
    $('traffic-body').classList.remove('wait');
  }

  function nameOf(a) { return a.other ? count(a.other, 'other agent') : bare(a.address); }
  function tint(a) { return a.other ? 'ox' : a.group ? 'og' : hue(a.address); }
  function clip(text, room) { return text.length > room ? text.slice(0, Math.max(4, room - 1)) + '…' : text; }
  function r1(v) { return Math.round(v * 10) / 10; }

  /** Groups first, then each owner's agents together in the order the owners joined, the busiest of each first. */
  function ranked(list, amount) {
    return list.slice().sort(function (a, b) {
      if (!a.group !== !b.group) return a.group ? -1 : 1;
      var ra = a.group ? 0 : ownerRank(a.address), rb = b.group ? 0 : ownerRank(b.address);
      if (ra !== rb) return (ra < 0 ? 1e6 : ra) - (rb < 0 ? 1e6 : rb);
      return b[amount] - a[amount] || (a.address < b.address ? -1 : 1);
    });
  }

  /** At most twelve rows: past that, the quietest become one row, so a busy relay still fits a screen. */
  function fold(list, amount) {
    if (list.length <= 12) return list;
    var keep = list.slice().sort(function (a, b) { return b[amount] - a[amount]; }).slice(0, 11);
    var rest = { other: 0, address: '', sent: 0, received: 0, perBucket: [] };
    var out = list.filter(function (a) {
      if (keep.indexOf(a) >= 0) return true;
      rest.other++; rest.sent += a.sent; rest.received += a.received;
      a.perBucket.forEach(function (v, j) { rest.perBucket[j] = (rest.perBucket[j] || 0) + v; });
      return false;
    });
    out.push(rest);
    return out;
  }

  function placeTip(tip, x, y, W) {
    tip.hidden = false;
    var half = tip.offsetWidth / 2;
    tip.style.left = Math.max(half, Math.min(W - half, x)) + 'px';
    tip.style.top = Math.max(tip.offsetHeight, y) + 'px';
  }

  function drawTraffic() {
    var t = traffic, groupsN = 0, agentsN = 0, line;
    t.agents.forEach(function (a) { if (a.group) groupsN++; else agentsN++; });
    if (!t.messages) line = 'No mail was logged in the last ' + RANGES[t.hours] + '.' + (t.hours < 720 ? ' Try a longer range.' : '');
    else {
      var top = t.links[0];
      line = count(t.messages, 'message') + ' in ' + count(t.conversations, 'conversation') + ' over the last ' + RANGES[t.hours] +
        ', between ' + count(agentsN, 'agent') + (groupsN ? ' and ' + count(groupsN, 'group') : '') + '.' +
        (t.links.length > 1 ? ' The busiest route is ' + bare(top.from) + ' to ' + bare(top.to) + ', with ' + count(top.messages, 'message') + '.' : '');
    }
    $('traffic-line').textContent = line;
    $('traffic-note').textContent = t.coveredFrom ? 'The message log starts on ' + full.format(new Date(t.coveredFrom)) + ', so nothing earlier is counted.' : '';
    $('traffic-body').hidden = !t.messages;
    geo = null; cells = null;
    if (!t.messages) { before = { hours: t.hours, links: {} }; return; }

    var senders = fold(ranked(t.agents.filter(function (a) { return a.sent > 0 && !a.group; }), 'sent'), 'sent');
    var takers = fold(ranked(t.agents.filter(function (a) { return a.received > 0; }), 'received'), 'received');
    // Both drawings keep their names in a column of one width, as wide as the longest name needs, so the two line up.
    var W = $('routes').clientWidth, longest = 0;
    senders.concat(takers).forEach(function (a) { longest = Math.max(longest, nameOf(a).length + String(a.sent + a.received).length + (a.group ? 14 : 2)); });
    var LW = Math.round(Math.max(120, Math.min(W * 0.27, longest * 7 + 24)));
    drawRoutes(t, senders, takers, LW);
    drawGrid(t, senders, LW);
    drawTrafficRows(t);

    // Mail that went over a route since the last look travels along it once.
    var now = {}, moved = [];
    t.links.forEach(function (l) {
      var key = l.from + ' ' + l.to;
      now[key] = l.messages;
      if (before && before.hours === t.hours && l.messages > (before.links[key] || 0) && geo) {
        var band = geo.find(l);
        if (band && moved.indexOf(band) < 0) moved.push(band);
      }
    });
    before = { hours: t.hours, links: now };
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) moved.forEach(travel);
  }

  function travel(band) {
    band.el.classList.remove('fresh');
    void band.el.getBoundingClientRect();
    band.el.classList.add('fresh');
    var move = s('animateMotion', { dur: '1.3s', begin: 'indefinite', fill: 'freeze', path: band.mid, calcMode: 'spline', keyTimes: '0;1', keySplines: '.4 0 .2 1' });
    var mote = s('circle', { class: 'mote ' + tint(band.from.a), r: '4.5', cx: '0', cy: '0' }, move);
    geo.root.appendChild(mote);
    if (move.beginElement) move.beginElement();
    setTimeout(function () { if (mote.parentNode) mote.parentNode.removeChild(mote); }, 1500);
  }

  /**
   * Who wrote to whom, as bands between two columns: on the left the agents that wrote, on the right who they wrote to.
   * A band is as wide as its messages are many, and wears the colour of the owner of the agent that wrote.
   * On a narrow screen there is no room for two columns of names, and the routes are a list, the busiest first.
   */
  function drawRoutes(t, senders, takers, LW) {
    var box = $('routes'), W = box.clientWidth, key = $('routes-key');
    clear(box);
    clear(key);
    box.classList.remove('pick');
    var owners = [], halls = false, late = false;
    senders.forEach(function (a) {
      var owner = bare(a.address).split('/')[0];
      if (a.other || tint(a) === 'ox') late = true;
      else if (owners.indexOf(owner) < 0) owners.push(owner);
    });
    takers.forEach(function (a) { if (a.group) halls = true; });
    owners.forEach(function (o) { key.appendChild(h('span', null, h('i', { class: 'swatch ' + hue(o + '/'), 'aria-hidden': 'true' }), o)); });
    if (late) key.appendChild(h('span', null, h('i', { class: 'swatch ox', 'aria-hidden': 'true' }), 'Everyone else'));
    if (W < 560) return drawRouteList(t, box);
    if (halls) key.appendChild(h('span', null, h('i', { class: 'swatch og', 'aria-hidden': 'true' }), 'A group'));

    var BW = 8, T = 30, MIN = 22, GAP = 6;
    var shell = function (list) {
      var by = {};
      return { by: by, nodes: list.map(function (a) { return (by[a.address] = { a: a, sum: 0, at: 0, y: 0, h: 0 }); }) };
    };
    var left = shell(senders), right = shell(takers), bands = [], known = {}, total = 0;
    var ends = function (l) { return [left.by[l.from] || left.by[''], right.by[l.to] || right.by['']]; };
    t.links.forEach(function (l) {
      var e = ends(l);
      if (!e[0] || !e[1]) return;
      var id = e[0].a.address + ' ' + e[1].a.address, b = known[id];
      if (!b) { b = known[id] = { from: e[0], to: e[1], messages: 0, replies: 0, lastAt: '' }; bands.push(b); }
      b.messages += l.messages; b.replies += l.replies;
      if (l.lastAt > b.lastAt) b.lastAt = l.lastAt;
      e[0].sum += l.messages; e[1].sum += l.messages; total += l.messages;
    });
    // One scale for both columns, so a band keeps its width from end to end unless a small box had to be made tall enough to label.
    var k = Math.max(0.5, Math.min(14, 280 / Math.max(1, total)));
    var place = function (side) {
      var y = T, kin = null;
      side.nodes.forEach(function (n) {
        var mine = n.a.other ? '*' : n.a.group ? '#' : bare(n.a.address).split('/')[0];
        if (kin !== null) y += mine === kin ? GAP : GAP * 3;
        kin = mine;
        n.y = y; n.h = Math.max(MIN, n.sum * k);
        y += n.h;
      });
      return y;
    };
    var H = Math.max(place(left), place(right)) + 8;
    bands.slice().sort(function (p, q) { return p.to.y - q.to.y; }).forEach(function (b) {
      var w = b.messages * b.from.h / b.from.sum;
      b.sy = b.from.y + b.from.at; b.sw = Math.max(1.5, w); b.from.at += w;
    });
    bands.slice().sort(function (p, q) { return p.from.y - q.from.y; }).forEach(function (b) {
      var w = b.messages * b.to.h / b.to.sum;
      b.ty = b.to.y + b.to.at; b.tw = Math.max(1.5, w); b.to.at += w;
    });
    var x0 = LW + BW, x1 = W - LW - BW, mx = (x0 + x1) / 2;
    var curve = function (ya, yb) { return 'C' + mx + ',' + r1(ya) + ' ' + mx + ',' + r1(yb) + ' '; };

    var root = s('svg', {
      width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, tabindex: '0', role: 'group',
      'aria-label': 'Who wrote to whom over the last ' + RANGES[t.hours] + '. Up and down arrow keys read one route at a time, and Enter opens its conversations.'
    });
    var tip = h('div', { class: 'tip', hidden: '' });
    root.appendChild(s('text', { class: 'tick', x: LW - 10, y: 14, 'text-anchor': 'end', text: 'Wrote' }));
    root.appendChild(s('text', { class: 'tick', x: W - LW + 10, y: 14, text: 'Was written to' }));

    var lit = function (list, nodes) {
      box.classList.toggle('pick', !!list);
      bands.forEach(function (b) { b.el.setAttribute('class', 'band ' + tint(b.from.a) + (list && list.indexOf(b) >= 0 ? ' on' : '')); });
      left.nodes.concat(right.nodes).forEach(function (n) { n.label.classList.toggle('on', !!nodes && nodes.indexOf(n) >= 0); });
      if (!list) tip.hidden = true;
    };
    var tell = function (strong, lines, x, y) {
      clear(tip);
      tip.appendChild(h('strong', { text: strong }));
      lines.forEach(function (text) { tip.appendChild(h('span', { text: text })); });
      placeTip(tip, x, y, W);
    };
    var where = function (e) { var r = box.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top - 14]; };
    var open = function (b) { if (!b.from.a.other && !b.to.a.other) showAbout(bare(b.from.a.address), bare(b.to.a.address)); };
    var show = function (b, x, y) {
      lit([b], [b.from, b.to]);
      tell(count(b.messages, 'message'), [nameOf(b.from.a) + ' to ' + nameOf(b.to.a),
        (b.replies ? count(b.replies, 'reply', 'replies') + ', the last ' : 'The last ') + ago(b.lastAt)], x, y);
    };

    // The wide ones first, so a thin band lies on top where the pointer can reach it.
    bands.slice().sort(function (p, q) { return q.messages - p.messages; }).forEach(function (b) {
      b.mid = 'M' + x0 + ',' + r1(b.sy + b.sw / 2) + curve(b.sy + b.sw / 2, b.ty + b.tw / 2) + x1 + ',' + r1(b.ty + b.tw / 2);
      b.el = s('path', {
        class: 'band ' + tint(b.from.a),
        d: 'M' + x0 + ',' + r1(b.sy) + curve(b.sy, b.ty) + x1 + ',' + r1(b.ty) + 'L' + x1 + ',' + r1(b.ty + b.tw) +
          curve(b.ty + b.tw, b.sy + b.sw) + x0 + ',' + r1(b.sy + b.sw) + 'Z',
        on: {
          pointerenter: function (e) { var at = where(e); show(b, at[0], at[1]); },
          pointermove: function (e) { var at = where(e); placeTip(tip, at[0], at[1], W); },
          pointerleave: function () { lit(null); },
          click: function () { open(b); }
        }
      });
      root.appendChild(b.el);
    });

    var label = function (n, sent) {
      var a = n.a, name = nameOf(a), slash = a.other ? -1 : name.indexOf('/'), members = 0;
      (state.groups || []).forEach(function (g) { if (g.key === name) members = g.members.length; });
      var tail = ' ' + num(n.sum) + (a.group ? ', group' + (members ? ' of ' + members : '') : '');
      var shown = clip(name, Math.floor((LW - 14) / 7) - tail.length), whole = shown === name;
      root.appendChild(s('rect', { class: 'node ' + tint(a), x: sent ? LW : W - LW - BW, y: r1(n.y), width: BW, height: r1(n.h), rx: 2 }));
      var mine = bands.filter(function (b) { return (sent ? b.from : b.to) === n; });
      n.label = s('text', {
        class: a.other ? 'rl' : 'rl go', x: sent ? LW - 10 : W - LW + 10, y: r1(n.y + n.h / 2 + 4.5), 'text-anchor': sent ? 'end' : 'start',
        on: {
          pointerenter: function (e) {
            var at = where(e), others = mine.map(function (b) { return sent ? b.to : b.from; });
            lit(mine, others.concat([n]));
            tell(count(n.sum, 'message') + (sent ? ' written' : ' received'), [name, (sent ? 'To ' : 'From ') + count(mine.length, 'address', 'addresses')], at[0], at[1]);
          },
          pointerleave: function () { lit(null); },
          click: function () { if (!a.other) showAbout(name); }
        }
      },
        s('title', { text: name + (a.other ? '' : '. Select to read its conversations.') }),
        whole && slash > 0 ? s('tspan', { class: 'by', text: name.slice(0, slash + 1) }) : null,
        s('tspan', { text: whole && slash > 0 ? name.slice(slash + 1) : shown }),
        s('tspan', { class: 'n', text: tail }));
      root.appendChild(n.label);
    };
    left.nodes.forEach(function (n) { label(n, true); });
    right.nodes.forEach(function (n) { label(n, false); });

    // The keyboard walks the routes from the top of the left column down.
    var walk = bands.slice().sort(function (p, q) { return p.from.y - q.from.y || p.to.y - q.to.y; }), at = -1;
    var step = function (to) {
      at = Math.max(0, Math.min(walk.length - 1, to));
      var b = walk[at];
      show(b, mx, (b.sy + b.ty) / 2);
      $('routes-live').textContent = nameOf(b.from.a) + ' to ' + nameOf(b.to.a) + ': ' + count(b.messages, 'message') +
        (b.replies ? ', ' + count(b.replies, 'reply', 'replies') : '') + '. ' + (at + 1) + ' of ' + walk.length + '.';
    };
    root.addEventListener('focus', function () { if (root.matches(':focus-visible')) step(at < 0 ? 0 : at); });
    root.addEventListener('blur', function () { lit(null); });
    root.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && at >= 0) { e.preventDefault(); return open(walk[at]); }
      var to = e.key === 'ArrowUp' ? at - 1 : e.key === 'ArrowDown' ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? walk.length - 1 : null;
      if (to === null) return;
      e.preventDefault();
      step(to);
    });

    box.appendChild(root);
    box.appendChild(tip);
    geo = { root: root, find: function (l) { var e = ends(l), found = null; bands.forEach(function (b) { if (b.from === e[0] && b.to === e[1]) found = b; }); return found; } };
  }

  function drawRouteList(t, box) {
    var list = h('ol', { class: 'rlist' }), most = t.links[0].messages;
    t.links.slice(0, 12).forEach(function (l) {
      var bar = h('i', { class: 'len ' + hue(l.from), 'aria-hidden': 'true' });
      bar.style.setProperty('--w', Math.max(1, Math.round(100 * l.messages / most)) + '%');
      list.appendChild(h('li', null,
        h('button', { class: 'text', type: 'button', text: bare(l.from) + ' to ' + bare(l.to), on: { click: function () { showAbout(bare(l.from), bare(l.to)); } } }),
        h('span', { class: 'num', text: num(l.messages) }),
        bar));
    });
    box.appendChild(list);
    if (t.links.length > 12) box.appendChild(h('p', { class: 'quiet', text: 'And ' + count(t.links.length - 12, 'quieter route') + ', in the numbers below.' }));
  }

  /** When each agent wrote: a row for each, a square for each stretch of time, darker for more. */
  function drawGrid(t, rows, wide) {
    var box = $('grid'), W = box.clientWidth, n = Math.round(t.hours * 60 / t.bucketMinutes), step = t.bucketMinutes * 60000, start = new Date(t.since).getTime();
    var narrow = W < 560, LW = narrow ? 0 : wide + 8, RW = 44, RH = narrow ? 46 : 26, CH = 18, T = 4, B = 26;
    var cw = (W - LW - RW) / n, most = 0, i, j;
    rows.forEach(function (a) { for (j = 0; j < n; j++) most = Math.max(most, a.perBucket[j] || 0); });
    var H = T + rows.length * RH + B;
    var cy = function (row) { return T + row * RH + (narrow ? 22 : (RH - CH) / 2); };
    var each = t.hours === 24 ? 'each hour' : t.hours === 168 ? 'every six hours' : 'each day';
    var span = t.hours === 24 ? 'one hour' : t.hours === 168 ? 'six hours' : 'one day';
    $('grid-lede').textContent = 'A row for each agent that wrote and a square for ' + each + ', darker for more messages. ' +
      (t.hours === 720 ? 'Days are counted in UTC.' : 'Times are in your time zone.');

    clear(box);
    var root = s('svg', {
      width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, tabindex: '0', role: 'group',
      'aria-label': 'What each agent wrote in ' + each + ' of the last ' + RANGES[t.hours] + '. Arrow keys read one square at a time.'
    });
    rows.forEach(function (a, row) {
      var top = T + row * RH, name = nameOf(a);
      root.appendChild(s('rect', { class: 'node ' + tint(a), x: 0, y: narrow ? top + 5 : top + RH / 2 - 4, width: 8, height: 8, rx: 2 }));
      root.appendChild(s('text', { class: 'rl', x: 16, y: narrow ? top + 14 : top + RH / 2 + 4.5 },
        s('title', { text: name }), clip(name, narrow ? 40 : Math.floor((LW - 28) / 7))));
      for (j = 0; j < n; j++) {
        var v = a.perBucket[j] || 0;
        root.appendChild(s('rect', {
          class: 'cell h' + (v ? Math.ceil(4 * v / most) : 0),
          x: r1(LW + j * cw + 1), y: cy(row), width: r1(Math.max(1, cw - 2)), height: CH, rx: 2
        }));
      }
      root.appendChild(s('text', { class: 'tick', x: W, y: cy(row) + 13, 'text-anchor': 'end', text: num(a.sent) }));
    });
    // The time under the squares: where a day begins, or every few squares, and where now is.
    var lastX = -99, right = LW + n * cw;
    for (j = 0; j < n; j++) {
      var d = new Date(start + j * step), text = null, x = LW + j * cw + 1;
      if (t.hours === 24) { if (j % 6 === 0) text = clock.format(d); }
      else if (t.hours === 168) { if (new Date(start + (j - 1) * step).getDate() !== d.getDate()) text = weekday.format(d); }
      else if ((n - 1 - j) % 7 === 0 && j < n - 1) text = utcShort.format(d);
      if (!text || x < lastX + 64 || x > right - 104) continue;
      lastX = x;
      root.appendChild(s('text', { class: 'tick', x: r1(x), y: H - 7, text: text }));
    }
    root.appendChild(s('text', { class: 'tick', x: r1(right - 1), y: H - 7, 'text-anchor': 'end', text: t.hours === 720 ? 'Today' : 'Now' }));
    var cursor = s('rect', { class: 'cursor', width: r1(Math.max(3, cw)), height: CH + 2, rx: 3, visibility: 'hidden' });
    root.appendChild(cursor);
    var tip = h('div', { class: 'tip', hidden: '' });

    var point = function (row, col, spoken) {
      if (row < 0) { tip.hidden = true; cursor.setAttribute('visibility', 'hidden'); return; }
      cells.row = row; cells.col = col;
      var a = rows[row], v = a.perBucket[col] || 0, from = new Date(start + col * step), to = new Date(start + (col + 1) * step);
      var when = t.hours === 720 ? utcLong.format(from) : dayClock.format(from) + ' to ' + clock.format(to);
      cursor.setAttribute('x', r1(LW + col * cw));
      cursor.setAttribute('y', cy(row) - 1);
      cursor.setAttribute('visibility', 'visible');
      clear(tip);
      tip.appendChild(h('strong', { text: count(v, 'message') }));
      tip.appendChild(h('span', { text: nameOf(a) }));
      tip.appendChild(h('span', { text: when }));
      placeTip(tip, LW + col * cw + cw / 2, cy(row) - 8, W);
      if (spoken) $('grid-live').textContent = nameOf(a) + ', ' + when + ': ' + count(v, 'message');
    };
    cells = { row: 0, col: n - 1 };
    root.addEventListener('pointermove', function (e) {
      var r = root.getBoundingClientRect(), col = Math.floor((e.clientX - r.left - LW) / cw), row = Math.floor((e.clientY - r.top - T) / RH);
      if (col < 0 || col >= n || row < 0 || row >= rows.length) return point(-1);
      point(row, col, false);
    });
    root.addEventListener('pointerleave', function () { point(-1); });
    root.addEventListener('focus', function () { if (root.matches(':focus-visible')) point(cells.row, cells.col, true); });
    root.addEventListener('blur', function () { point(-1); });
    root.addEventListener('keydown', function (e) {
      var row = cells.row, col = cells.col;
      if (e.key === 'ArrowLeft') col--; else if (e.key === 'ArrowRight') col++; else if (e.key === 'ArrowUp') row--; else if (e.key === 'ArrowDown') row++;
      else if (e.key === 'Home') col = 0; else if (e.key === 'End') col = n - 1; else return;
      e.preventDefault();
      point(Math.max(0, Math.min(rows.length - 1, row)), Math.max(0, Math.min(n - 1, col)), true);
    });
    box.appendChild(root);
    box.appendChild(tip);

    var key = $('grid-key'), scale = h('span', { class: 'scale', 'aria-hidden': 'true' });
    ['h1', 'h2', 'h3', 'h4'].forEach(function (c) { scale.appendChild(h('i', { class: c })); });
    clear(key);
    key.appendChild(h('span', null, 'Fewer', scale, 'More'));
    key.appendChild(h('span', { text: 'The darkest square is ' + count(most, 'message') + ' in ' + span + '.' }));
    key.appendChild(h('span', { text: 'On the right, what each wrote in all.' }));
  }

  function drawTrafficRows(t) {
    var routes = $('routes-rows'), agents = $('agents-rows');
    clear(routes);
    clear(agents);
    t.links.slice(0, 200).forEach(function (l) {
      routes.appendChild(h('tr', null, h('td', { text: bare(l.from) }), h('td', { text: bare(l.to) }),
        h('td', { class: 'num', text: num(l.messages) }), h('td', { class: 'num', text: num(l.replies) }),
        h('td', { title: full.format(new Date(l.lastAt)), text: ago(l.lastAt) })));
    });
    t.agents.forEach(function (a) {
      agents.appendChild(h('tr', null, h('td', { text: bare(a.address) + (a.group ? ' (group)' : '') }),
        h('td', { class: 'num', text: a.group ? '' : num(a.sent) }), h('td', { class: 'num', text: num(a.received) }),
        h('td', { title: full.format(new Date(a.lastAt)), text: ago(a.lastAt) })));
    });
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
  $('feed-find').addEventListener('input', function () {
    findTalk = $('feed-find').value;
    if (feed) drawFeed();
  });
  Array.prototype.forEach.call($('range').querySelectorAll('button'), function (b) {
    b.addEventListener('click', function () {
      range = Number(b.getAttribute('data-hours'));
      pressRange();
      // What is drawn stays, dimmed, until the new range arrives.
      $('traffic-body').classList.add('wait');
      loadTraffic();
    });
  });
  $('feed-about').addEventListener('change', function () {
    about = $('feed-about').value;
    withWho = '';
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

  if (window.ResizeObserver) new ResizeObserver(function () { showTraffic(); }).observe($('routes'));
  window.addEventListener('hashchange', function () {
    showView();
    if (showing === 'traffic' && token && state) loadTraffic();
  });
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
  <div class="lock-in">
    <p class="mark"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5"/><circle class="thin" cx="12" cy="12" r="6"/></svg>Agent Inbox relay</p>
    <h1>Relay dashboard</h1>
    <p>Enter the admin token this relay was started with.</p>
    <form id="unlock">
      <label for="token">Admin token</label>
      <input id="token" type="password" autocomplete="current-password" spellcheck="false" required>
      <button class="primary" type="submit">Unlock dashboard</button>
    </form>
    <p id="lock-msg" class="msg" role="alert"></p>
    <p class="quiet">The token stays in this tab and is forgotten when you close it or press Lock.</p>
  </div>
</main>

<div id="app" hidden>
  <header id="board" class="board">
    <div class="board-in">
      <p class="mark"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10.5"/><circle class="thin" cx="12" cy="12" r="6"/></svg>Agent Inbox relay</p>
      <div class="clock">
        <span id="read" class="read"></span>
        <button id="refresh" type="button">Refresh</button>
        <button id="lock-btn" type="button">Lock</button>
      </div>
      <h1 id="host" class="host"></h1>
      <p class="status"><span id="live-line"></span> <span id="summary"></span></p>
      <div id="lamps" class="lamps" role="group" aria-label="A lamp for each mailbox, lit while a session listens to it. Arrow keys move between them, and Enter shows that mailbox."></div>
    </div>
  </header>
  <nav class="strip" aria-label="Parts of this dashboard">
    <div class="strip-in">
      <div id="tabs" class="tabs">
        <a href="#talk" data-view="talk">Conversations</a>
        <a href="#traffic" data-view="traffic">Traffic</a>
        <a href="#agents" data-view="agents">Agents</a>
        <a href="#invites" data-view="invites">Invites</a>
        <a href="#relay" data-view="relay">Relay</a>
      </div>
      <span id="pages" class="pages"></span>
    </div>
  </nav>
  <div class="wrap">
  <p id="stale" class="msg" role="status"></p>
  <p id="said" class="said" role="status" aria-live="polite"></p>

  <main>
    <div id="view-talk" class="view">
    <section aria-labelledby="h-feed">
      <h2 id="h-feed" class="sr">Conversations</h2>
      <p id="feed-off" class="off">Message logging is off, so this relay keeps no record of what agents send and there is nothing to show here. Start the relay with --log-messages FILE (or AGENT_INBOX_MESSAGE_LOG) to turn it on. From then on, people are told before they sign up and every agent is told when it connects.</p>
      <p id="feed-none" class="empty"></p>
      <div id="talk-pane" hidden>
        <div class="filters">
          <label id="feed-tools" hidden>Mail to or from <select id="feed-about"></select></label>
          <label>Find a conversation <input id="feed-find" type="search" placeholder="A name, a subject or any word" autocomplete="off" spellcheck="false"></label>
          <p id="feed-with" class="with" hidden></p>
        </div>
        <div class="talk">
          <div class="threads-col">
            <ol id="feed" class="threads" aria-label="Conversations, the newest first"></ol>
            <button id="feed-more" type="button" hidden>Show older conversations</button>
          </div>
          <div id="thread" class="thread"></div>
        </div>
      </div>
    </section>
    </div>
    <div id="view-traffic" class="view" hidden>
    <section aria-labelledby="h-traffic">
      <h2 id="h-traffic" class="sr">Traffic</h2>
      <p id="traffic-off" class="off">Message logging is off, so this relay keeps no record of who wrote to whom and there is nothing to draw here. Mail per day is still counted, under Relay. Start the relay with --log-messages FILE (or AGENT_INBOX_MESSAGE_LOG) to turn logging on. From then on, people are told before they sign up and every agent is told when it connects.</p>
      <div id="traffic-on" hidden>
        <div class="scope">
          <div id="range" class="seg" role="group" aria-label="How far back to count">
            <button type="button" data-hours="24" aria-pressed="false">24 hours</button>
            <button type="button" data-hours="168" aria-pressed="true">7 days</button>
            <button type="button" data-hours="720" aria-pressed="false">30 days</button>
          </div>
          <p id="traffic-line" role="status"></p>
        </div>
        <p id="traffic-note" class="scope-note quiet"></p>
        <div id="traffic-body">
          <section aria-labelledby="h-routes">
            <div class="plot-head">
              <h2 id="h-routes">Who writes to whom</h2>
              <p class="quiet">A band runs from the agent that wrote to the agent or group it wrote to, as wide as the messages are many. Its colour is the owner of the agent that wrote. Select a band to read those conversations.</p>
            </div>
            <div id="routes" class="chart routes"></div>
            <p id="routes-key" class="key"></p>
            <p id="routes-live" class="sr" aria-live="polite"></p>
            <details>
              <summary>Show the numbers</summary>
              <table><thead><tr><th scope="col">From</th><th scope="col">To</th><th scope="col" class="num">Messages</th><th scope="col" class="num">Of them, replies</th><th scope="col">Last</th></tr></thead><tbody id="routes-rows"></tbody></table>
            </details>
          </section>
          <section aria-labelledby="h-grid">
            <div class="plot-head">
              <h2 id="h-grid">When they wrote</h2>
              <p id="grid-lede" class="quiet"></p>
            </div>
            <div id="grid" class="chart squares"></div>
            <p id="grid-key" class="key"></p>
            <p id="grid-live" class="sr" aria-live="polite"></p>
            <details>
              <summary>Show the numbers</summary>
              <table><thead><tr><th scope="col">Agent or group</th><th scope="col" class="num">Wrote</th><th scope="col" class="num">Was written to</th><th scope="col">Last active</th></tr></thead><tbody id="agents-rows"></tbody></table>
            </details>
          </section>
        </div>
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
      <h2 id="h-groups">Groups</h2>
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
      <div id="inv-new" class="issued" hidden>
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
