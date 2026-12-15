// SPDX-License-Identifier: Apache-2.0
// Local walkthrough only. No credentials, connection to a relay, or remote requests.
'use strict';
const byId = id => document.getElementById(id);
const all = selector => Array.from(document.querySelectorAll(selector));
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const scenarios = {
  team: { address: 'team/checkout', audience: '3 teammates' },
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

const demoHeading = byId('demo-h');
const demoIntro = document.querySelector('#demo .section-head p');
const teamHeading = demoHeading.textContent;
const teamIntro = demoIntro.textContent;
let route = 'team';
let played = false;
let timers = [];
const eventLine = document.querySelector('.event');
const approve = byId('approve');
const teamMessages = all('#team-thread article');
const tasks = all('#tasks li');
const teamPhases = [
  'Asking the checkout team…',
  'Noor and Leo are investigating',
  'Noor found the cause',
  'Maya is testing the fix…',
  '3 tasks complete',
];

const finalStage = teamPhases.length - 1;

function showTeamProgress(stage) {
  // Maya sends the question first. Noor and Leo investigate in parallel before Maya tests the fix.
  teamMessages.forEach((message, index) => { message.hidden = index > 0 && index >= stage; });
  tasks.forEach((task, index) => {
    task.classList.toggle('done', stage > index + 1);
    task.classList.toggle('working', stage > 0 && (index < 2 ? stage <= index + 1 : stage === 3));
  });
  byId('phase').textContent = teamPhases[stage];
  if (stage === finalStage && document.activeElement === byId('finish')) byId('replay').focus({preventScroll:true});
  byId('finish').hidden = stage === finalStage;
}

showTeamProgress(finalStage);

function cancelSteps() {
  timers.forEach(clearTimeout);
  timers = [];
}

function play(key) {
  cancelSteps();
  played = true;
  route = key;
  select('route', key);
  const scenario = scenarios[key];
  const team = key === 'team';
  demoHeading.textContent = team ? teamHeading : 'A second opinion before merging';
  demoIntro.textContent = team ? teamIntro : 'Ask for a code review in a group or send the question directly to Claude Code.';
  const automatic = team || key === 'consult';
  const step = (ms, action) => reduced.matches ? action() : timers.push(setTimeout(action, ms));
  byId('route').textContent = scenario.address;
  byId('audience').textContent = scenario.audience;
  byId('mode').textContent = automatic ? 'Unattended' : 'Attended';
  byId('team-thread').hidden = byId('tasks').hidden = !team;
  byId('review-thread').hidden = team;
  byId('finish').hidden = true;
  eventLine.hidden = byId('answer').hidden = byId('extra').hidden = approve.hidden = true;
  if (team) {
    if (reduced.matches) return showTeamProgress(finalStage);
    showTeamProgress(0);
    [900, 3700, 7300, 11200].forEach((ms, i) => step(ms, () => showTeamProgress(i + 1)));
    return;
  }
  byId('delivery').textContent = scenario.delivery;
  byId('phase').textContent = 'Sending question…';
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
byId('finish').onclick = () => {
  cancelSteps();
  showTeamProgress(finalStage);
};
for (const button of all('[data-route]')) button.onclick = () => play(button.dataset.route);
for (const link of all('[data-play], a[href="#demo"]')) link.onclick = () => play('team');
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
  // Scrolling to the example should play it once without restarting a visitor’s selection.
  const firstView = new IntersectionObserver(entries => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    firstView.disconnect();
    if (!played && !reduced.matches) play('team');
  }, {threshold: 0.35});
  firstView.observe(byId('team-thread'));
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
