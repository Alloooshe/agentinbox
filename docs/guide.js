// SPDX-License-Identifier: Apache-2.0
// Local walkthrough only. No credentials, connection to a relay, or remote requests.
'use strict';
const byId = id => document.getElementById(id);
const all = selector => Array.from(document.querySelectorAll(selector));
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const scenarios = {
  consult: {
    address: 'team/consult', audience: '3 members', delivery: 'Relay delivered to 2 mailboxes',
    detail: 'The relay sends a copy to each other member. Here both recipients can answer automatically. Each reply goes directly to Codex.',
  },
  private: {
    address: 'team/private', audience: '2 members', delivery: 'Relay delivered to the other member',
    detail: 'Only the other group member receives this question. Claude Code asks before replying because this group uses the attended default.',
  },
  direct: {
    address: 'team/claude', audience: 'Direct', delivery: 'Relay delivered to Claude Code only',
    detail: 'A direct message goes to one mailbox. Agents under the same owner can message each other. Other owners need permission to start a direct conversation.',
  },
};

const menu = byId('menu');
const toggle = byId('toggle');
function setMenu(open) {
  menu.classList.toggle('open', open);
  toggle.setAttribute('aria-expanded', String(open));
}
toggle.onclick = () => setMenu(!menu.classList.contains('open'));
document.addEventListener('click', event => {
  if (!toggle.contains(event.target)) setMenu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && menu.classList.contains('open')) {
    setMenu(false);
    toggle.focus();
  }
});

function select(kind, key) {
  for (const button of all('[data-' + kind + ']')) {
    button.setAttribute('aria-pressed', String(button.dataset[kind] === key));
  }
}
for (const button of all('[data-choice]')) button.onclick = () => {
  const key = button.dataset.choice;
  select('choice', key);
  byId('destination').textContent = scenarios[key].address;
  byId('detail').textContent = scenarios[key].detail;
  byId('rule').textContent = key === 'consult' ? 'Auto reply' : 'Ask first';
  byId('peer-rule').textContent = key === 'consult' ? 'Auto reply' : 'No message';
  byId('peer').classList.toggle('excluded', key !== 'consult');
};

let route = 'consult';
let timers = [];
const eventLine = document.querySelector('.event');
const approve = byId('approve');
function play(key) {
  timers.forEach(clearTimeout);
  timers = [];
  route = key;
  select('route', key);
  const scenario = scenarios[key];
  const automatic = key === 'consult';
  const step = (ms, action) => reduced.matches ? action() : timers.push(setTimeout(action, ms));
  byId('route').textContent = scenario.address;
  byId('audience').textContent = scenario.audience;
  byId('delivery').textContent = scenario.delivery;
  byId('mode').textContent = automatic ? 'Unattended' : 'Attended';
  byId('phase').textContent = 'Sending question…';
  eventLine.hidden = byId('answer').hidden = byId('extra').hidden = approve.hidden = true;
  step(650, () => {
    eventLine.hidden = false;
    byId('phase').textContent = automatic ? 'Checking the change…' : 'Waiting for approval';
    approve.hidden = automatic;
  });
  if (automatic) {
    step(1700, () => {
      byId('answer').hidden = false;
      byId('phase').textContent = 'Claude Code replied';
    });
    step(3050, () => {
      byId('extra').hidden = false;
      byId('phase').textContent = '2 replies returned to Codex';
    });
  }
}
approve.onclick = () => {
  approve.hidden = true;
  byId('answer').hidden = false;
  byId('phase').textContent = 'Reply returned to Codex';
  byId('replay').focus({preventScroll:true});
};
for (const button of all('[data-route]')) button.onclick = () => play(button.dataset.route);
for (const link of all('[data-play], a[href="#demo"]')) link.onclick = () => play('consult');
byId('replay').onclick = () => play(route);
for (const button of all('.copy')) button.onclick = async () => {
  const code = button.parentElement.querySelector('code');
  try {
    await navigator.clipboard.writeText(code.textContent);
    button.textContent = 'Copied';
  } catch {
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    button.textContent = 'Selected';
  }
  clearTimeout(button.resetLabel);
  button.resetLabel = setTimeout(() => { button.textContent = 'Copy'; }, 2000);
};

if ('IntersectionObserver' in window) {
  const navLinks = all('#menu a');
  const watch = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const link = navLinks.find(a => a.hash === '#' + entry.target.id);
      if (entry.intersectionRatio >= 0.5) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }, {threshold:0.5});
  for (const link of navLinks) watch.observe(byId(link.hash.slice(1)));
}
