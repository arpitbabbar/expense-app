// The app shell: screens, navigation and wiring. Screens are plain functions that return HTML.
import * as S from './store.js';
import { CATEGORIES } from './parser.js';
import { CURRENCIES } from './money.js';
import { esc, icon, money, $, openSheet, updateSheet, closeSheet, sheetOpen, sheetLocked, toast, busy, undoBar, runUndo, avatar, niceDate, monthName, isoOf, ago } from './ui.js';
import * as X from './expense.js';
import * as ST from './settle.js';
import * as CAP from './capture.js';
import * as PAY from './payments.js';
import { cloud } from './cloud.js';
import { APP_NAME, APP_VERSION, OTP_LENGTH } from './config.js';
import { exportGroupCsv, importSplitwiseCsv } from './importer.js';
import { aiAvailable } from './ai.js';
import { historyHtml } from './history.js';
import { WHATS_NEW } from './whatsnew.js';

const EXAMPLES = ['450 lunch with rahul', 'amit paid 3k cab goa', '1200 dinner everyone', 'chai 40', '500 movie for neha', 'kal 2.5k groceries'];
let spendMonth = null; // [year, month]
let groupTab = 'expenses', tabGroup = null;

/* =====================================================================
   Router
   ===================================================================== */
const route = () => (location.hash || '#/home').slice(2).split('/');
function render() {
  const [page, arg] = route();
  const app = $('#app');
  // keep what's being typed and where the cursor is
  const active = document.activeElement;
  const keep = active && active.id && app.contains(active) ? { id: active.id, v: active.value, s: active.selectionStart } : null;
  let html;
  switch (page) {
    case 'groups': html = groupsScreen(); break;
    case 'group': html = S.state.groups[arg] && !S.state.groups[arg].deleted && !S.iLeft(arg) ? groupScreen(arg) : groupsScreen(); break;
    case 'spending': html = spendingScreen(); break;
    case 'settings': html = settingsScreen(); break;
    case 'inbox': html = CAP.renderInbox(); break;
    case 'activity': html = activityScreen(); break;
    default: html = homeScreen();
  }
  app.innerHTML = html;
  document.querySelector('.tabbar [data-to="#/settings"]')?.classList.toggle('dot', !!unseenNews());
  document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.to === '#/' + (page === 'group' ? 'groups' : page === 'inbox' || page === 'activity' ? 'home' : page || 'home')));
  if (keep) {
    const el = document.getElementById(keep.id);
    if (el) { el.value = keep.v; el.focus(); try { el.setSelectionRange(keep.s, keep.s); } catch (e) { /* not a text box */ } }
  }
}
addEventListener('hashchange', () => {
  window.scrollTo(0, 0);
  if (sheetOpen() && !sheetLocked()) closeSheet();   // Back / new page: the sheet belongs to the old page
  if (route()[0] !== 'spending') spendMonth = null;
  render();
});

/* =====================================================================
   Home
   ===================================================================== */
function homeScreen() {
  const fr = S.friends();
  const owed = fr.reduce((s, f) => s + Math.max(0, f.total), 0);
  const owe = fr.reduce((s, f) => s + Math.max(0, -f.total), 0);
  const now = new Date();
  const month = S.mySpending(isoOf(new Date(now.getFullYear(), now.getMonth(), 1)), S.today());
  const withMoney = fr.filter(f => f.total || Object.values(f.other).some(Boolean));
  const recent = S.activity(5);
  return `
  <header class="page-head home-head"><div><p class="muted small">${greeting()}${S.state.profile.name ? ', ' + esc(S.state.profile.name.split(' ')[0]) : ''}</p><h1>${APP_NAME}</h1></div>${syncBadge()}</header>
  ${quickBox('q-home')}
  ${CAP.inboxCard()}
  <div class="card summary">
    <div class="sum-row">
      <button class="sum" data-action="nav" data-to="#/groups"><span class="muted small">You're owed</span><strong class="pos">${money(owed)}</strong></button>
      <button class="sum" data-action="nav" data-to="#/groups"><span class="muted small">You owe</span><strong class="${owe ? 'neg' : ''}">${money(owe)}</strong></button>
      <button class="sum" data-action="nav" data-to="#/spending"><span class="muted small">Spent in ${monthName(now.getFullYear(), now.getMonth()).split(' ')[0].slice(0, 3)}</span><strong>${money(month.total)}</strong></button>
    </div>
  </div>
  ${withMoney.length ? `<div class="sec-head"><h2>Balances</h2></div><div class="list">${withMoney.slice(0, 8).map(friendRow).join('')}</div>` : ''}
  ${!S.liveGroups().filter(g => g.kind !== 'personal').length ? firstSteps() : ''}
  ${recent.length ? `<div class="sec-head"><h2>Recent</h2><button class="btn ghost small" data-action="nav" data-to="#/activity">See all</button></div>
    <div class="list">${recent.map(activityRow).join('')}</div>` : ''}`;
}
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'; };

function quickBox(id, gid = '') {
  const ex = EXAMPLES[Math.floor(Date.now() / 86400000) % EXAMPLES.length];
  return `<form class="quick" data-form="quick" data-gid="${gid}">
    <input id="${id}" name="q" placeholder="${gid ? 'Type it: 300 cab, amit paid' : `Type it: ${ex}`}" autocomplete="off" enterkeyhint="send" aria-label="Type an expense">
    <button class="quick-go" aria-label="Add">${icon('send')}</button></form>
    <div class="quick-under"><button class="link-btn" data-action="add" data-gid="${gid}">${icon('circle-plus')} Add with the form</button>
    ${aiAvailable() ? `<button class="link-btn" data-action="scan" data-gid="${gid}">${icon('camera')} Scan bill</button>`
      : `<span class="muted small">${icon('mic')} use your keyboard's mic</span>`}</div>
    ${!gid && aiAvailable() ? `<div class="quick-under"><button class="link-btn" data-action="shots">${icon('image')} Add from GPay / PhonePe screenshots</button></div>` : ''}`;
}

function friendRow(f) {
  const other = Object.entries(f.other).filter(([, v]) => v).map(([c, v]) => money(v, c, { sign: true })).join(' · ');
  return `<button class="row-card" data-action="friend" data-key="${esc(f.key)}">${avatar(f.name)}
    <span class="grow"><strong>${esc(f.name)}</strong><span class="muted small">${f.groups.length > 1 ? `${f.groups.length} groups` : esc(groupLabel(f.groups[0]?.gid))}${other ? ' · ' + other : ''}</span></span>
    ${f.total ? `<span class="bal ${f.total > 0 ? 'pos' : 'neg'}"><small>${f.total > 0 ? 'owes you' : 'you owe'}</small>${money(Math.abs(f.total))}</span>` : other ? '' : '<span class="muted small">settled</span>'}</button>`;
}
const groupLabel = gid => { const g = S.state.groups[gid]; return !g ? '' : g.kind === 'direct' ? 'Just you two' : g.name; };

function firstSteps() {
  return `<div class="card first">
    <h2>Start in 10 seconds</h2>
    <p class="muted">Type an expense above like a WhatsApp message, or:</p>
    <div class="btn-row stack">
      <button class="btn primary" data-action="new-group">${icon('users')} Create a group (trip, flat, office…)</button>
      <button class="btn" data-action="capture-setup">${icon('zap')} Auto-capture my bank SMS</button>
      <button class="btn ghost" data-action="import-open">${icon('upload')} Bring my groups from Splitwise</button>
    </div></div>`;
}

function syncBadge() {
  if (!cloud.configured()) return '';
  if (!cloud.user()) return `<button class="sync-badge" data-action="nav" data-to="#/settings">${icon('cloud-off')} Not signed in</button>`;
  const st = cloud.status();
  const label = st === 'syncing' ? 'Syncing' : st === 'offline' ? 'Offline' : st === 'error' ? 'Sync problem' : 'Synced';
  return `<button class="sync-badge ${st}" data-action="sync-now" title="${esc(cloud.error())}">${icon(st === 'offline' || st === 'error' ? 'cloud-off' : 'cloud')} ${label}</button>`;
}

/* =====================================================================
   Activity
   ===================================================================== */
function activityRow(a) {
  const e = a.e;
  const who = a.by ? S.memberName(a.by) : 'Someone';
  const me = S.myMemberId(e.groupId);
  const net = (e.paidBy[me] || 0) - (e.owed[me] || 0);
  const what = e.type === 'payment'
    ? `${esc(S.memberName(Object.keys(e.paidBy)[0]))} paid ${esc(S.memberName(Object.keys(e.owed)[0]))} ${money(e.amount, e.currency)}`
    : `${esc(who)} ${a.what} <b>${esc(e.desc)}</b>`;
  return `<button class="row-card ${e.deleted ? 'deleted' : ''}" data-action="${e.type === 'payment' ? 'open-group' : 'edit-entry'}" data-id="${e.id}" data-gid="${e.groupId}">
    <span class="cat-ic">${icon(e.type === 'payment' ? 'handshake' : CATEGORIES[e.category]?.icon || 'tag')}</span>
    <span class="grow"><span>${what}</span><span class="muted small">${esc(groupLabel(e.groupId) || 'Personal')} · ${ago(a.at)}</span></span>
    ${e.deleted ? `<span class="btn ghost small" data-action="restore" data-id="${e.id}">Restore</span>` : e.type === 'expense' && S.state.groups[e.groupId]?.kind !== 'personal'
      ? (net ? `<span class="bal ${net > 0 ? 'pos' : 'neg'}">${money(Math.abs(net), S.state.groups[e.groupId].currency)}</span>` : '<span class="muted small">—</span>')
      : `<span class="bal">${money(e.amount, e.currency)}</span>`}
  </button>`;
}
function activityScreen() {
  const items = S.activity(200);
  return `<div class="top-bar"><button class="icon-btn" data-action="back" aria-label="Back">${icon('arrow-left')}</button><h1>Activity</h1><span></span></div>
  ${items.length ? `<div class="list">${items.map(activityRow).join('')}</div>` : '<p class="muted center">Nothing yet.</p>'}`;
}

/* =====================================================================
   Groups list
   ===================================================================== */
function groupsScreen() {
  const groups = S.liveGroups('group');
  const directs = S.liveGroups('direct');
  const myBal = gid => S.groupBalances(gid)[S.myMemberId(gid)] || 0;
  return `
  <header class="page-head sec-head"><h1>Groups</h1><button class="btn small primary" data-action="new-group">${icon('plus')} New</button></header>
  ${groups.length ? `<div class="list">${groups.map(g => {
    const b = myBal(g.id), n = S.groupMembers(g.id).length;
    return `<button class="row-card" data-action="open-group" data-gid="${g.id}">
      <span class="g-ic">${g.emoji ? esc(g.emoji) : icon('users')}</span>
      <span class="grow"><strong>${esc(g.name)}</strong><span class="muted small">${n} ${n === 1 ? 'person' : 'people'}${g.currency !== 'INR' ? ' · ' + esc(g.currency) : ''}</span></span>
      ${b ? `<span class="bal ${b > 0 ? 'pos' : 'neg'}"><small>${b > 0 ? 'you get' : 'you owe'}</small>${money(Math.abs(b), g.currency)}</span>` : '<span class="muted small">settled</span>'}
    </button>`;
  }).join('')}</div>` : `<div class="card empty">${icon('users', 'xl ink')}<h2>No groups yet</h2><p class="muted">Trips, flatmates, office lunch… make one and share the link.</p>
    <button class="btn primary" data-action="new-group">${icon('plus')} Create a group</button></div>`}
  <div class="sec-head"><h2>Friends</h2><button class="btn ghost small" data-action="new-friend">${icon('user-plus')} Add</button></div>
  <p class="muted small">Expenses with one person, outside any group.</p>
  ${directs.length ? `<div class="list">${directs.map(g => {
    const other = S.groupMembers(g.id).find(m => m.id !== S.myMemberId(g.id));
    const b = myBal(g.id);
    return `<button class="row-card" data-action="open-group" data-gid="${g.id}">${avatar(other?.name || g.name)}
      <span class="grow"><strong>${esc(other?.name || g.name)}</strong></span>
      ${b ? `<span class="bal ${b > 0 ? 'pos' : 'neg'}"><small>${b > 0 ? 'owes you' : 'you owe'}</small>${money(Math.abs(b), g.currency)}</span>` : '<span class="muted small">settled</span>'}</button>`;
  }).join('')}</div>` : ''}`;
}

/* =====================================================================
   One group
   ===================================================================== */
function groupScreen(gid) {
  const g = S.state.groups[gid];
  const me = S.myMemberId(gid);
  const bal = S.groupBalances(gid);
  const mine = bal[me] || 0;
  const plan = S.groupPlan(gid);
  const ms = S.groupMembers(gid);
  const title = g.kind === 'direct' ? (ms.find(m => m.id !== me)?.name || g.name) : g.name;
  const tabs = g.kind === 'personal' ? [] : [['expenses', 'Expenses'], ['balances', 'Balances'], ['activity', 'Activity']];
  if (tabGroup !== gid) { tabGroup = gid; groupTab = 'expenses'; }   // each group opens on Expenses
  if (!tabs.find(t => t[0] === groupTab)) groupTab = 'expenses';
  return `
  <div class="top-bar"><button class="icon-btn" data-action="back" aria-label="Back">${icon('arrow-left')}</button>
    <h1 class="ellipsis">${g.emoji ? esc(g.emoji) + ' ' : ''}${esc(title)}</h1>
    ${g.kind === 'personal' ? '<span></span>' : `<button class="icon-btn small" data-action="group-settings" data-gid="${gid}" aria-label="Group settings">${icon('settings')}</button>`}</div>
  ${g.kind === 'personal' ? '' : `
  <div class="card g-summary">
    <div class="avatars">${g.kind === 'group' ? `<button class="avatar-btn" data-action="people" data-gid="${gid}" aria-label="People in this group">` : ''}${ms.slice(0, 8).map(m => avatar(m.name, { you: m.id === me, size: 'sm' })).join('')}${ms.length > 8 ? `<span class="muted small">+${ms.length - 8}</span>` : ''}${g.kind === 'group' ? '</button>' : ''}
      ${g.kind === 'group' ? `<button class="chip small" data-action="people" data-gid="${gid}">${icon('user-plus')} People</button>` : ''}</div>
    <p class="g-bal">${mine > 0 ? `You get back <strong class="pos">${money(mine, g.currency)}</strong>` : mine < 0 ? `You owe <strong class="neg">${money(-mine, g.currency)}</strong>` : 'You\'re all settled up'}
      <span class="muted small"> · total spent ${money(S.groupTotal(gid), g.currency)}</span></p>
    ${dupNote(gid)}
    <div class="btn-row">
      <button class="btn primary grow" data-action="add" data-gid="${gid}">${icon('plus')} Expense</button>
      <button class="btn grow" data-action="settle-pick" data-gid="${gid}" ${plan.length ? '' : 'disabled'}>${icon('handshake')} Settle up</button>
    </div>
  </div>`}
  ${quickBox('q-group', gid)}
  ${tabs.length ? `<div class="seg">${tabs.map(([k, l]) => `<button class="${groupTab === k ? 'active' : ''}" data-action="group-tab" data-v="${k}">${l}</button>`).join('')}</div>` : ''}
  <div class="tab-body">${groupTab === 'balances' ? balancesTab(gid, bal, plan) : groupTab === 'activity' ? groupActivity(gid) : expensesTab(gid)}</div>`;
}

function expensesTab(gid) {
  const g = S.state.groups[gid];
  const me = S.myMemberId(gid);
  const list = S.groupEntries(gid);
  if (!list.length) return `<p class="muted center pad">No expenses yet. Type one above, like <i>"${g.kind === 'personal' ? 'chai 40' : '1200 dinner everyone'}"</i>.</p>`;
  let month = '';
  return list.map(e => {
    const m = e.date.slice(0, 7);
    const head = m !== month ? `<h3>${monthName(+m.slice(0, 4), +m.slice(5) - 1)}</h3>` : '';
    month = m;
    const [d1, d2] = [e.date.slice(8), ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][+e.date.slice(5, 7) - 1]];
    if (e.type === 'payment') {
      const from = Object.keys(e.paidBy)[0], to = Object.keys(e.owed)[0];
      return `${head}<button class="entry payment" data-action="edit-payment" data-id="${e.id}"><span class="e-date"><strong>${d1}</strong>${d2}</span>
        <span class="cat-ic">${icon('handshake')}</span><span class="grow">${esc(S.memberName(from))} paid ${esc(S.memberName(to))}</span>
        <span class="bal">${money(e.owed[to], g.currency)}</span></button>`;
    }
    const payers = Object.keys(e.paidBy);
    const paidTxt = g.kind === 'personal' ? '' : payers.length > 1 ? `${payers.length} people paid` : `${esc(S.memberName(payers[0]))} paid ${money(e.amount, e.currency)}`;
    const net = (e.paidBy[me] || 0) - (e.owed[me] || 0);
    const right = g.kind === 'personal' ? `<span class="bal">${money(e.amount, e.currency)}</span>`
      : net > 0 ? `<span class="bal pos"><small>you lent</small>${money(net, g.currency)}</span>`
        : net < 0 ? `<span class="bal neg"><small>you borrowed</small>${money(-net, g.currency)}</span>`
          : `<span class="bal muted"><small>${e.owed[me] ? 'your share' : 'not involved'}</small>${e.owed[me] ? money(e.owed[me], g.currency) : ''}</span>`;
    return `${head}<button class="entry" data-action="edit-entry" data-id="${e.id}"><span class="e-date"><strong>${d1}</strong>${d2}</span>
      <span class="cat-ic">${icon(CATEGORIES[e.category]?.icon || 'tag')}</span>
      <span class="grow"><strong>${esc(e.desc)}</strong><span class="muted small">${paidTxt}${e.split?.mode && e.split.mode !== 'equal' ? ` · ${splitLabel(e.split.mode)}` : ''}${e.note ? ' · ' + icon('info') : ''}</span></span>${right}</button>`;
  }).join('');
}
const splitLabel = m => ({ exact: 'exact amounts', percent: 'by %', shares: 'by shares', adjust: 'adjusted', items: 'itemised' })[m] || '';

function balancesTab(gid, bal, plan) {
  const g = S.state.groups[gid];
  const me = S.myMemberId(gid);
  const ms = S.groupMembers(gid, { includeLeft: true }).filter(m => !m.left || bal[m.id]);
  return `
  <h3>Suggested payments ${g.simplify === false ? '' : `<span class="tag">simplified</span>`}</h3>
  ${plan.length ? `<div class="list">${plan.map(p => `
    <div class="plan-row ${p.from === me || p.to === me ? 'mine' : ''}">
      ${avatar(S.state.members[p.from]?.name, { you: p.from === me, size: 'sm' })}
      <span class="grow"><strong>${esc(S.memberName(p.from))}</strong> ${p.from === me ? 'pay' : 'pays'} <strong>${esc(S.memberName(p.to))}</strong></span>
      <strong>${money(p.amount, g.currency)}</strong>
      <button class="btn small ${p.from === me ? 'primary' : ''}" data-action="settle" data-gid="${gid}" data-from="${p.from}" data-to="${p.to}" data-amount="${p.amount}">${p.from === me ? 'Pay' : p.to === me ? 'Settle' : 'Record'}</button>
    </div>`).join('')}</div>` : `<p class="muted">${icon('circle-check', 'ink')} Everyone is settled up.</p>`}
  <h3>Everyone's balance</h3>
  <div class="list">${ms.map(m => {
    const b = bal[m.id] || 0;
    return `<details class="bal-row"><summary>${avatar(m.name, { you: m.id === me, size: 'sm' })}<span class="grow">${esc(S.memberName(m.id))}${m.left ? ' <span class="muted small">(left)</span>' : ''}</span>
      <span class="bal ${b > 0 ? 'pos' : b < 0 ? 'neg' : 'muted'}">${b > 0 ? 'gets back ' : b < 0 ? 'owes ' : ''}${b ? money(Math.abs(b), g.currency) : 'settled'}</span></summary>
      <div class="working">${S.balanceBreakdown(gid, m.id).slice(0, 40).map(x => `<div class="w-row"><span class="grow">${niceDate(x.e.date)} · ${esc(x.e.type === 'payment' ? 'Payment' : x.e.desc)}</span>
        <span class="${x.net > 0 ? 'pos' : 'neg'}">${money(x.net, g.currency, { sign: true })}</span></div>`).join('') || '<p class="muted small">No expenses yet.</p>'}</div></details>`;
  }).join('')}</div>
  <p class="muted small">Tap a person to see exactly which expenses make up their balance. ${g.simplify === false ? 'Debts are shown person-to-person.' : '"Simplified" means fewest payments in total; switch it off in group settings to pay people directly.'}</p>`;
}

function groupActivity(gid) {
  const items = S.activity(500).filter(a => a.e.groupId === gid);
  return items.length ? `<div class="list">${items.map(activityRow).join('')}</div>` : '<p class="muted center">Nothing yet.</p>';
}

/* =====================================================================
   Spending (mine)
   ===================================================================== */
function spendingScreen() {
  const now = new Date();
  if (!spendMonth) spendMonth = [now.getFullYear(), now.getMonth()];
  const [y, m] = spendMonth;
  const from = isoOf(new Date(y, m, 1)), to = isoOf(new Date(y, m + 1, 0));
  const sp = S.mySpending(from, to);
  const prev = S.mySpending(isoOf(new Date(y, m - 1, 1)), isoOf(new Date(y, m, 0)));
  const cats = Object.entries(sp.byCat).sort((a, b) => b[1] - a[1]);
  const max = cats[0]?.[1] || 1;
  const groups = Object.entries(sp.byGroup).sort((a, b) => b[1] - a[1]);
  const isNow = y === now.getFullYear() && m === now.getMonth();
  const days = isNow ? now.getDate() : new Date(y, m + 1, 0).getDate();
  const diff = prev.total ? Math.round((sp.total - prev.total) / prev.total * 100) : null;
  return `
  <div class="date-bar"><button class="icon-btn" data-action="month" data-v="-1" aria-label="Previous month">${icon('chevron-left')}</button>
    <div class="center"><p class="muted small">My spending</p><h1>${monthName(y, m)}</h1></div>
    <button class="icon-btn" data-action="month" data-v="1" aria-label="Next month" ${isNow ? 'disabled' : ''}>${icon('chevron-right')}</button></div>
  <div class="card spend-total">
    <strong class="big">${money(sp.total)}</strong>
    <p class="muted small">${money(Math.round(sp.total / Math.max(1, days)))} a day${diff != null ? ` · ${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)}% vs last month` : ''}</p>
    <p class="muted small">Your personal spends + only <b>your share</b> of group bills.</p>
  </div>
  ${cats.length ? `<div class="card"><h2>By category</h2>${cats.map(([k, v]) => `
    <div class="bar-row"><span class="cat-ic sm">${icon(CATEGORIES[k]?.icon || 'tag')}</span><span class="bar-label">${esc(CATEGORIES[k]?.label || k)}</span>
      <span class="bar"><span style="width:${Math.max(3, v / max * 100)}%"></span></span><span class="bar-val">${money(v)}</span></div>`).join('')}</div>
  <div class="card"><h2>Where</h2>${groups.map(([k, v]) => `<div class="bar-row"><span class="bar-label wide">${esc(k === 'personal' ? 'Just me' : groupLabel(k))}</span><span class="bar-val">${money(v)}</span></div>`).join('')}</div>
  <h3>All spends</h3>
  <div class="list">${sp.rows.map(r => `<button class="entry" data-action="edit-entry" data-id="${r.e.id}"><span class="e-date"><strong>${r.e.date.slice(8)}</strong></span>
    <span class="cat-ic">${icon(CATEGORIES[r.e.category]?.icon || 'tag')}</span>
    <span class="grow"><strong>${esc(r.e.desc)}</strong><span class="muted small">${esc(r.g.kind === 'personal' ? 'Just me' : groupLabel(r.g.id))}${r.share !== r.e.amount ? ` · your share of ${money(r.e.amount)}` : ''}</span></span>
    <span class="bal">${money(r.share)}</span></button>`).join('')}</div>`
    : `<div class="card empty">${icon('chart-pie', 'xl ink')}<p class="muted">Nothing spent this month yet. Type <i>"chai 40"</i> on Home to log a personal spend.</p></div>`}`;
}

/* =====================================================================
   Settings
   ===================================================================== */
function settingsScreen() {
  const p = S.state.profile, st = S.state.settings;
  return `
  <header class="page-head"><h1>Settings</h1></header>
  ${WHATS_NEW[0] ? `<button class="set-row card whats-new" data-action="whats-new">${icon('sparkles')}<span class="grow">What's new<small class="muted">${esc(WHATS_NEW[0].items[0])}</small></span>${unseenNews() ? '<span class="tag new">New</span>' : icon('chevron-right')}</button>` : ''}
  <div class="card"><h2>You</h2>
    <label class="field">Your name (friends see this)<input id="set-name" data-setting="name" value="${esc(p.name)}" maxlength="30" autocomplete="name"></label>
    <label class="field">Your UPI ID (so friends can pay you in one tap)<input id="set-upi" data-setting="upi" value="${esc(p.upi)}" placeholder="name@okhdfcbank" autocapitalize="off" spellcheck="false">
      <small class="err" id="upi-err" hidden>That doesn't look like a UPI ID (name@bank)</small></label>
  </div>
  ${accountCard()}
  <div class="card"><h2>Less typing</h2>
    <button class="set-row" data-action="capture-setup">${icon('zap')}<span class="grow">Auto-capture bank SMS & UPI<small class="muted">Payments land in your Inbox; tap Mine or Split</small></span>${icon('chevron-right')}</button>
    <label class="set-row">${icon('wand-sparkles')}<span class="grow">AI helper for tricky messages<small class="muted">${cloud.configured() ? 'Only used when the quick reader isn\'t sure. Names and the message are sent; nothing else.' : 'Needs the cloud set up'}</small></span>
      <input type="checkbox" class="switch" data-setting="ai" ${st.ai !== false ? 'checked' : ''}></label>
  </div>
  <div class="card"><h2>Look</h2>
    <div class="seg">${['auto', 'dark', 'light'].map(t => `<button class="${(st.theme || 'auto') === t ? 'active' : ''}" data-action="theme" data-v="${t}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>
    <div class="accents">${['mint', 'volt', 'blue', 'orange', 'pink', 'purple'].map(a => `<button class="accent-dot a-${a} ${(st.accent || 'mint') === a ? 'active' : ''}" data-action="accent" data-v="${a}" aria-label="${a}"></button>`).join('')}</div>
  </div>
  <div class="card"><h2>Your data</h2>
    <button class="set-row" data-action="import-open">${icon('upload')}<span class="grow">Import from Splitwise<small class="muted">Group CSV export → new group here</small></span>${icon('chevron-right')}</button>
    <button class="set-row" data-action="backup">${icon('download')}<span class="grow">Download a backup</span></button>
    <label class="set-row">${icon('upload')}<span class="grow">Restore a backup</span><input type="file" accept="application/json,.json" data-file="restore" hidden></label>
    <button class="set-row danger" data-action="erase">${icon('trash-2')}<span class="grow">Erase everything on this phone</span></button>
  </div>
  <p class="muted small center"><button class="link-btn" data-action="whats-new">${APP_NAME} ${APP_VERSION}</button> · <a href="privacy.html">Privacy</a> · icons by Lucide</p>`;
}

function accountCard() {
  if (!cloud.configured()) {
    return `<div class="card"><h2>Account</h2><p class="muted">This copy runs on this phone only (cloud not set up yet), so groups can't be shared. Everything still works for you.</p></div>`;
  }
  const u = cloud.user();
  if (!u) {
    return `<div class="card"><h2>Account</h2><p class="muted">Sign in to share groups with friends and keep your data safe across phones.</p>
      <button class="btn primary" data-action="login">${icon('mail')} Sign in with email</button></div>`;
  }
  return `<div class="card"><h2>Account</h2>
    <p>${cloud.isAnon() ? `Joined without email. <span class="muted">Add an email so you never lose access.</span>` : `Signed in as <b>${esc(cloud.email())}</b>`}</p>
    <p class="muted small">${syncText()}</p>
    <div class="btn-row">${cloud.isAnon() ? `<button class="btn small primary" data-action="add-email">${icon('mail')} Add email</button>` : ''}
      ${cloud.status() === 'syncing' ? `<button class="btn small is-busy" disabled><span class="spinner"></span> Syncing…</button>` : `<button class="btn small" data-action="sync-now">${icon('refresh-cw')} Sync now</button>`}
      <button class="btn small ghost" data-action="logout" data-busy="Signing out…">${icon('log-out')} Sign out</button>
      <button class="btn small danger-ghost" data-action="delete-account">Delete account</button></div></div>`;
}
/* ---------- What's new ---------- */
const unseenNews = () => WHATS_NEW[0] && S.state.settings.seenVersion !== WHATS_NEW[0].v;
function whatsNewSheet() {
  openSheet(`<div class="sheet-head"><h2>What's new</h2></div>
    ${WHATS_NEW.map((r, i) => `<div class="news ${i ? '' : 'latest'}"><p><b>Version ${esc(r.v)}</b> <span class="muted small">· ${esc(r.date)}</span></p>
      <ul>${r.items.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>`).join('')}`);
  if (unseenNews()) { S.state.settings.seenVersion = WHATS_NEW[0].v; S.save(); render(); }
}

function syncText() {
  const st = cloud.status();
  if (st === 'error') return 'Sync problem: ' + esc(cloud.error());
  if (st === 'syncing') return 'Syncing…';
  if (st === 'offline') return 'Offline. Changes are saved here and sent when you\'re back online.';
  const t = S.state.cloud?.lastSync;
  return t ? `Last synced ${ago(t)}` : 'Not synced yet';
}

/* =====================================================================
   Sheets
   ===================================================================== */
function newGroupSheet() {
  openSheet(`<div class="sheet-head"><h2>New group</h2></div>
  <form data-form="new-group">
    <div class="name-row"><input name="emoji" class="emoji-input" maxlength="4" placeholder="🏖️" aria-label="Emoji"><input name="name" placeholder="Goa trip, Flat 302…" maxlength="40" required></div>
    <label class="field">Who's in it? Names or emails, comma separated
      <textarea name="people" rows="2" placeholder="Rahul, avesh@gmail.com, Neha" autocapitalize="words"></textarea></label>
    <p class="muted small">Added by email: they see the group as soon as they sign in with that email. Others join from the invite link.</p>
    <label class="field">Currency<select name="currency">${Object.keys(CURRENCIES).map(c => `<option ${c === 'INR' ? 'selected' : ''}>${c}</option>`).join('')}</select></label>
    <button class="btn primary block" style="margin-top:16px">${icon('check')} Create</button>
  </form>`);
  setTimeout(() => document.querySelector('[name=name]')?.focus(), 60);
}

function groupSettingsSheet(gid) {
  const g = S.state.groups[gid];
  const me = S.myMemberId(gid);
  const ms = S.groupMembers(gid);
  updateOrOpen(`<div class="sheet-head"><h2>${g.kind === 'direct' ? 'Settings' : 'Group settings'}</h2></div>
  ${g.kind === 'group' ? `<div class="name-row"><input class="emoji-input" maxlength="4" value="${esc(g.emoji)}" data-gset="emoji" data-gid="${gid}" placeholder="🙂"><input value="${esc(g.name)}" data-gset="name" data-gid="${gid}" maxlength="40"></div>` : ''}
  <label class="set-row">${icon('split')}<span class="grow">Simplify debts<small class="muted">Fewest payments overall. Off = everyone pays the person they actually owe.</small></span>
    <input type="checkbox" class="switch" data-gset="simplify" data-gid="${gid}" ${g.simplify !== false ? 'checked' : ''}></label>
  ${S.groupEntries(gid, { withDeleted: true }).length ? `<p class="set-row">${icon('banknote')}<span class="grow">Currency: ${esc(g.currency)}<small class="muted">Fixed once there are expenses. For spends in another currency, pick it on the expense.</small></span></p>`
    : `<label class="field">Currency<select data-gset="currency" data-gid="${gid}">${[...new Set([g.currency, ...Object.keys(CURRENCIES)])].map(c => `<option ${c === g.currency ? 'selected' : ''}>${c}</option>`).join('')}</select></label>`}
  ${g.kind === 'group' ? `<button class="set-row" data-action="people" data-gid="${gid}">${icon('users')}<span class="grow">People<small class="muted">${ms.length} in the group · add, invite or remove</small></span>${icon('chevron-right')}</button>` : ''}
  <h3>More</h3>
  <button class="set-row" data-action="export-csv" data-gid="${gid}">${icon('file-spreadsheet')}<span class="grow">Export to CSV (Excel / Sheets)</span></button>
  <button class="set-row danger" data-action="delete-group" data-gid="${gid}">${icon('trash-2')}<span class="grow">Delete ${g.kind === 'direct' ? 'this 1:1' : 'group'}</span></button>`);
}
function peopleSheet(gid, note = '') {
  const g = S.state.groups[gid];
  const me = S.myMemberId(gid);
  const ms = S.groupMembers(gid);
  const bal = S.groupBalances(gid);
  const balTxt = id => { const b = bal[id] || 0; if (!b) return ''; return ` · <span class="${b > 0 ? 'pos' : 'neg'}">${b > 0 ? 'gets back' : 'owes'} ${money(Math.abs(b), g.currency)}</span>`; };
  const status = m => m.id === me ? 'You' : m.userId ? 'Joined' : m.email ? `Invited · ${esc(m.email)}` : 'Not joined yet';
  updateOrOpen(`<div class="sheet-head"><h2>People in ${esc(g.name)}</h2></div>
  ${note}${dupNote(gid, true)}
  <form data-form="add-member" data-gid="${gid}" class="add-person">
    <input name="name" placeholder="Name" maxlength="30" autocomplete="off" autocapitalize="words" aria-label="Name">
    <input name="email" type="email" placeholder="Email (optional)" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Email">
    <button class="btn small primary">${icon('user-plus')} Add</button></form>
  <p class="muted small">With an email, they see this group as soon as they sign in with it. Without one, send the invite link and they tap their name.</p>
  <button class="btn block" data-action="invite" data-gid="${gid}" data-busy="Getting the link…">${icon('link')} Share invite link</button>
  <div class="list">${ms.map(m => `<div class="member-row">${avatar(m.name, { you: m.id === me, size: 'sm' })}
    <span class="grow"><strong>${esc(m.id === me ? m.name + ' (you)' : m.name)}</strong><span class="muted small">${status(m)}${balTxt(m.id)}</span></span>
    ${m.id !== me ? `<button class="icon-btn small" data-action="member-edit" data-id="${m.id}" aria-label="Edit ${esc(m.name)}">${icon('pencil')}</button>
    <button class="icon-btn small danger-ghost" data-action="member-remove" data-id="${m.id}" aria-label="Remove ${esc(m.name)}">${icon('user-minus')}</button>` : ''}</div>`).join('')}</div>
  ${me ? `<button class="set-row danger" data-action="group-leave" data-gid="${gid}">${icon('log-out')}<span class="grow">Leave group</span></button>` : ''}`);
}
function updateOrOpen(html) { if (sheetOpen()) updateSheet(html); else openSheet(html); }

/** "Avesh is here twice" with a one-tap fix. */
function dupNote(gid, inSheet = false) {
  const d = S.duplicatePeople(gid)[0];
  if (!d) return '';
  return `<div class="card note-warn">${icon('circle-alert')}<span class="grow"><b>${esc(d[0].name)}</b> is in this group twice.</span>
    ${inSheet ? `<button class="btn small" data-action="member-merge" data-a="${d[1].id}" data-b="${d[0].id}">Make one</button>`
      : `<button class="btn small" data-action="people" data-gid="${gid}">Fix</button>`}</div>`;
}
/** Which of two copies of a person stays: you, then whoever has joined, else `b` (the older one). */
function mergeOrder(aId, bId) {
  const a = S.state.members[aId], b = S.state.members[bId];
  const me = S.myMemberId(a.groupId);
  return a.id === me || (a.userId && !b.userId) ? { from: b, into: a } : { from: a, into: b };
}

function memberSheet(id) {
  const m = S.state.members[id];
  const others = S.groupMembers(m.groupId).filter(x => x.id !== id);
  updateOrOpen(`<div class="sheet-head"><h2>${esc(m.name)}</h2></div>
  <form data-form="member-save" data-id="${id}">
    <label class="field">Name<input name="name" value="${esc(m.name)}" maxlength="30" required autocapitalize="words"></label>
    ${m.userId ? `<p class="muted small">${icon('circle-check')} Has joined from their own phone.</p>`
      : `<label class="field">Email (optional: they're added as soon as they sign in with it)<input name="email" type="email" value="${esc(m.email || '')}" autocapitalize="off" spellcheck="false"></label>`}
    <button class="btn primary block" style="margin-top:12px">Save</button></form>
  ${others.length ? `<h3>Added twice?</h3><p class="muted small">If ${esc(m.name)} is the same person as someone else here, make them one: all expenses move together.</p>
  <form data-form="member-merge" data-id="${id}" class="inline-form"><select name="into" aria-label="Same person as">${others.map(o => `<option value="${o.id}">${esc(S.memberName(o.id))}</option>`).join('')}</select>
    <button class="btn small">Same person</button></form>` : ''}
  <div class="btn-row"><button class="btn ghost" data-action="people" data-gid="${m.groupId}">${icon('arrow-left')} Back</button>
    <button class="btn danger-ghost" data-action="member-remove" data-id="${id}">${icon('user-minus')} Remove</button></div>`);
}
function mergePeople(aId, bId) {
  const { from, into } = mergeOrder(aId, bId);
  const gid = from.groupId;
  if (!confirm(`Make ${from.name} and ${S.memberName(into.id)} one person?\n\nAll of ${from.name}'s expenses and payments move to ${S.memberName(into.id)}.${from.userId ? `\nThe account that joined as this ${from.name} loses access to the group.` : ''}`)) return;
  const r = S.mergeMember(from.id, into.id);
  if (r.error) return toast(r.error);
  peopleSheet(gid);
  toast('Done: one person now');
}

function friendSheet(key) {
  const f = S.friends().find(x => x.key === key);
  if (!f) return;
  openSheet(`<div class="sheet-head">${avatar(f.name, { size: 'lg' })}<h2>${esc(f.name)}</h2></div>
  <p>${f.total > 0 ? `Owes you <strong class="pos">${money(f.total)}</strong> in total` : f.total < 0 ? `You owe <strong class="neg">${money(-f.total)}</strong> in total` : Object.values(f.other).some(Boolean) ? '' : 'All settled'}</p>
  <div class="list">${f.groups.map(x => `<div class="plan-row"><span class="grow">${esc(groupLabel(x.gid))}</span>
    <span class="bal ${x.amount > 0 ? 'pos' : 'neg'}">${money(Math.abs(x.amount), x.currency)}</span>
    <button class="btn small ${x.amount < 0 ? 'primary' : ''}" data-action="settle" data-gid="${x.gid}" data-from="${x.amount < 0 ? S.myMemberId(x.gid) : x.memberId}" data-to="${x.amount < 0 ? x.memberId : S.myMemberId(x.gid)}" data-amount="${Math.abs(x.amount)}">${x.amount < 0 ? 'Pay' : 'Settle'}</button></div>`).join('')}</div>
  <div class="btn-row"><button class="btn" data-action="add-with" data-name="${esc(f.name)}">${icon('plus')} Add an expense with ${esc(f.name.split(' ')[0])}</button></div>`);
}

let codeSentAt = 0, resendTimer;
function loginSheet(step = 'email', err = '', email = '') {
  updateOrOpen(step === 'email' ? `<div class="sheet-head"><h2>Sign in</h2></div>
    <p class="muted">We'll email you a ${OTP_LENGTH}-digit code. No password.</p>
    <form data-form="login-email"><label class="field">Email<input name="email" type="email" required autocomplete="email" autocapitalize="off" spellcheck="false" value="${esc(email)}"></label>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}<button class="btn primary block" style="margin-top:14px" data-busy="Sending code…">Send code</button></form>`
    : `<div class="sheet-head"><h2>Enter the code</h2></div>
    ${step === 'merge' ? `<p>You already have an account with this email. Sign in to it: the groups on this phone come with you.</p>` : ''}
    <p class="muted">We sent a ${OTP_LENGTH}-digit code to <b>${esc(email)}</b>. It can take a minute; check spam too.</p>
    <form data-form="login-code" data-email="${esc(email)}" data-kind="${step}"><label class="field">Code<input name="code" class="code-input" inputmode="numeric" pattern="[0-9]*" autocomplete="one-time-code" maxlength="${OTP_LENGTH}" minlength="${OTP_LENGTH}" required placeholder="${'•'.repeat(OTP_LENGTH)}"></label>
    ${err ? `<p class="err">${esc(err)}</p>` : ''}<button class="btn primary block" style="margin-top:14px" data-busy="${step === 'merge' ? 'Moving your groups…' : 'Checking…'}">${step === 'email_change' ? 'Confirm' : 'Sign in'}</button></form>
    <div class="code-links"><button type="button" class="link-btn" data-action="code-other-email" data-kind="${step}" data-email="${esc(email)}">Use a different email</button>
      <button type="button" class="link-btn" data-action="resend-code" data-kind="${step}" data-email="${esc(email)}" data-busy="Sending…">Resend code</button></div>`);
  setTimeout(() => document.querySelector(step === 'email' ? '[data-form="login-email"] input' : '.code-input')?.focus(), 60);
  if (step !== 'email') tickResend();
}
/** "Resend code in 42s": Supabase allows one code a minute per email. */
function tickResend() {
  clearTimeout(resendTimer);
  const b = document.querySelector('[data-action="resend-code"]');
  if (!b || b.classList.contains('is-busy')) return;
  const left = Math.ceil((codeSentAt + 60000 - Date.now()) / 1000);
  b.disabled = left > 0;
  b.textContent = left > 0 ? `Resend code in ${left}s` : 'Resend code';
  if (left > 0) resendTimer = setTimeout(tickResend, 1000);
}

function onboarding() {
  openSheet(`<div class="welcome">${icon('wallet', 'xl ink')}<h2>Welcome to ${APP_NAME}</h2>
    <p class="muted">Split with friends and track your own spending, in one place. Type expenses like texts; payments from your bank can file themselves.</p></div>
    <form data-form="welcome"><label class="field">Your name<input name="name" required maxlength="30" autocomplete="name" placeholder="What friends call you"></label>
    <label class="field">Your UPI ID (optional, lets friends pay you in one tap)<input name="upi" placeholder="name@okhdfcbank" autocapitalize="off" spellcheck="false"></label>
    <button class="btn primary block" style="margin-top:16px">Let's go</button></form>`, { locked: true });
}

const loadingHtml = text => `<div class="loading-block"><span class="spinner"></span><span>${text}</span></div>`;

/* ---------- joining from an invite link: #/join/CODE ---------- */
async function joinFlow(code) {
  history.replaceState(null, '', location.pathname + '#/home');
  if (!cloud.configured()) return toast('Sharing isn\'t set up in this copy of the app');
  openSheet(loadingHtml('Opening the invite…'));
  try {
    S.state.settings.pendingJoin = code; S.save();
    if (!cloud.user()) {
      // Sign in with email first: that keeps you the same person on every phone (no duplicates)
      updateSheet(`<div class="welcome">${icon('users', 'xl ink')}<h2>You're invited</h2>
        <p class="muted">Sign in with your email to join. We send a ${OTP_LENGTH}-digit code; no password. It keeps you the same person on every phone.</p></div>
        <form data-form="login-email"><label class="field">Email<input name="email" type="email" required autocomplete="email" autocapitalize="off"></label>
        <button class="btn primary block" style="margin-top:14px" data-busy="Sending code…">Send code</button></form>`);
      return;
    }
    await cloud.claimInvites();
    const pv = await cloud.preview(code);
    if (!pv) { delete S.state.settings.pendingJoin; S.save(); updateSheet('<h2>Link not valid</h2><p class="muted">Ask for a fresh invite link.</p>'); return; }
    if (pv.joined) {
      delete S.state.settings.pendingJoin; S.save();
      updateSheet(loadingHtml(`Getting ${esc(pv.name)}…`));
      await cloud.sync(); await cloud.idle();
      closeSheet(); location.hash = '#/group/' + pv.id; toast('You\'re in!'); return;
    }
    const free = pv.members.filter(m => !m.claimed && !m.reserved);
    const guess = S.state.profile.name.trim().toLowerCase();
    free.sort((a, b) => (b.name.trim().toLowerCase() === guess) - (a.name.trim().toLowerCase() === guess));
    const newForm = `<form data-form="join-new" data-code="${esc(code)}" class="inline-form"><input name="name" placeholder="Your name" value="${esc(S.state.profile.name)}" maxlength="30" required aria-label="Your name"><button class="btn primary small" data-busy="Joining…">Join</button></form>`;
    updateSheet(`<div class="sheet-head"><h2>Join ${esc(pv.emoji || '')} ${esc(pv.name)}</h2></div>
      ${free.length ? `<p>Tap your name</p><div class="list">${free.map(m => `<button class="row-card" data-action="join-as" data-code="${esc(code)}" data-id="${m.id}">${avatar(m.name)}<span class="grow"><strong>${esc(m.name)}</strong></span><span class="btn small primary">That's me</span></button>`).join('')}</div>
        <details class="join-other"><summary class="muted">I'm not in this list</summary>${newForm}</details>`
      : `<p class="muted">Your name, as friends know you</p>${newForm}`}`);
  } catch (e) { updateSheet(`<h2>Couldn't join</h2><p class="err">${esc(e.message)}</p>`); }
}

/* =====================================================================
   Actions (all taps go through here)
   ===================================================================== */
const actions = {
  ...X.actions, ...ST.actions, ...CAP.actions, ...PAY.actions,
  shots: () => { pickingUntil = Date.now() + 3 * 60000; PAY.actions.shots(); },
  nav: el => { location.hash = el.dataset.to; },
  back: () => (history.length > 1 ? history.back() : (location.hash = '#/home')),
  'modal-close': () => { if (!sheetLocked()) closeSheet(); },
  undo: () => runUndo(),
  add: el => X.openExpense(el.dataset.gid ? { groupId: el.dataset.gid, payerId: S.myMemberId(el.dataset.gid) } : {}),
  'add-with': el => {   // the 1:1 is only made when the expense is saved
    closeSheet();
    const g = S.findDirect(el.dataset.name);
    X.openExpense(g ? { groupId: g.id } : { groupId: '__new', newDirect: el.dataset.name, payerId: '__me', parts: { __me: 1, __friend: 1 } });
  },
  'edit-entry': (el, ev) => { if (ev.target.closest('[data-action="restore"]')) return; const e = S.state.entries[el.dataset.id]; if (e.deleted) return; if (e.type === 'payment') return actions['edit-payment'](el); X.openExpense({ id: el.dataset.id }); },
  'edit-payment': el => {
    const e = S.state.entries[el.dataset.id];
    openSheet(`<div class="sheet-head"><h2>Payment</h2></div><p>${esc(S.memberName(Object.keys(e.paidBy)[0]))} paid ${esc(S.memberName(Object.keys(e.owed)[0]))} <b>${money(e.amount, e.currency)}</b> on ${niceDate(e.date, { year: true })}.</p>
      <button class="btn danger-ghost" data-action="delete-entry" data-id="${e.id}">${icon('trash-2')} Delete this payment</button>
      ${historyHtml(e)}`);
  },
  'delete-entry': el => { closeSheet(); S.deleteEntry(el.dataset.id); undoBar('Deleted', () => S.restoreEntry(el.dataset.id)); },
  restore: el => { S.restoreEntry(el.dataset.id); toast('Restored'); },
  'open-group': el => { location.hash = '#/group/' + el.dataset.gid; },
  'group-tab': el => { groupTab = el.dataset.v; render(); },
  'new-group': () => newGroupSheet(),
  'new-friend': () => { const n = prompt('Friend\'s name'); if (n && n.trim()) { const g = S.directGroupWith(n.trim()); location.hash = '#/group/' + g.id; } },
  'group-settings': el => groupSettingsSheet(el.dataset.gid),
  friend: el => friendSheet(el.dataset.key),
  settle: el => { closeSheet(); ST.openSettle({ gid: el.dataset.gid, from: el.dataset.from, to: el.dataset.to, amount: +el.dataset.amount }); },
  'settle-pick': el => {
    const gid = el.dataset.gid, me = S.myMemberId(gid);
    const plan = S.groupPlan(gid);
    const mine = plan.filter(p => p.from === me || p.to === me);
    if (mine.length === 1) return ST.openSettle({ gid, ...mine[0] });
    closeSheet();
    if (location.hash !== '#/group/' + gid) location.hash = '#/group/' + gid;
    tabGroup = gid; groupTab = 'balances'; render();
  },
  invite: async el => {
    const g = S.state.groups[el.dataset.gid];
    if (!cloud.configured()) return shareText(`Join "${g.name}" on ${APP_NAME}`, '');
    if (!cloud.user()) { toast('Sign in first to invite friends'); return loginSheet(); }
    try {
      await cloud.sync();
      const code = await cloud.inviteCode(g.id);
      if (!code) return toast('Couldn\'t get the link. Try again in a moment.');
      const url = `${location.origin}${location.pathname}#/join/${code}`;
      shareText(`Join "${g.name}" on ${APP_NAME} to split expenses: ${url}`, url);
    } catch (e) { toast(e.message); }
  },
  'people': el => peopleSheet(el.dataset.gid),
  'member-remove': el => {
    const m = S.state.members[el.dataset.id];
    const g = S.state.groups[m.groupId];
    if (!confirm(`Remove ${m.name} from ${g.name}?\n\nTheir past expenses stay as they are.${m.userId ? ` ${m.name} will no longer see the group.` : ''}`)) return;
    const r = S.removeMember(m.id);
    if (r.error) {
      const p = S.groupPlan(m.groupId).find(x => x.from === m.id || x.to === m.id);   // this person's own payment
      return peopleSheet(m.groupId, `<div class="card note-warn">${icon('circle-alert')} <span class="grow">${esc(m.name)} ${r.balance > 0 ? 'is owed' : 'owes'} ${money(Math.abs(r.balance), g.currency)}. Settle up first, then remove.</span>
        ${p ? `<button class="btn small" data-action="settle" data-gid="${m.groupId}" data-from="${p.from}" data-to="${p.to}" data-amount="${p.amount}">Settle up</button>` : ''}</div>`);
    }
    peopleSheet(m.groupId);
    undoBar(`${m.name} removed`, () => { S.restoreMember(m.id); if (sheetOpen()) peopleSheet(m.groupId); });
  },
  'group-leave': el => {
    const gid = el.dataset.gid;
    const g = S.state.groups[gid];
    if (!confirm(`Leave ${g.name}?\n\nIt disappears from your phone. Someone can invite you back with the link.`)) return;
    const r = S.leaveGroup(gid);
    if (r.error) return toast(r.error);
    closeSheet();
    location.hash = '#/groups';
    undoBar(`You left ${g.name}`, () => { S.restoreMember(S.myMemberId(gid)); location.hash = `#/group/${gid}`; });
  },
  'member-edit': el => memberSheet(el.dataset.id),
  'member-merge': el => mergePeople(el.dataset.a, el.dataset.b),
  'export-csv': el => download(`${S.state.groups[el.dataset.gid].name}.csv`, exportGroupCsv(el.dataset.gid), 'text/csv'),
  'delete-group': el => {
    const gid = el.dataset.gid;
    const bal = S.groupBalances(gid);
    if (Object.values(bal).some(Boolean) && !confirm('Some people still owe money in this group. Delete anyway?')) return;
    closeSheet();
    S.updateGroup(gid, { deleted: true });
    location.hash = '#/groups';
    undoBar('Group deleted', () => S.updateGroup(gid, { deleted: false }));
  },
  month: el => { spendMonth = [spendMonth[0], spendMonth[1] + +el.dataset.v]; const d = new Date(spendMonth[0], spendMonth[1], 1); spendMonth = [d.getFullYear(), d.getMonth()]; render(); },
  theme: el => { S.state.settings.theme = el.dataset.v; S.save(); applyLook(); },
  accent: el => { S.state.settings.accent = el.dataset.v; S.save(); applyLook(); },
  backup: () => download(`${APP_NAME.toLowerCase()}-backup-${S.today()}.json`, JSON.stringify(S.state), 'application/json'),
  erase: () => { if (confirm('Erase all data on this phone? (Anything synced to your account stays there.)')) { S.replaceState({}); applyLook(); location.hash = '#/home'; onboarding(); } },
  'import-open': () => openSheet(`<div class="sheet-head"><h2>Import from Splitwise</h2></div><ol class="muted">
      <li>In Splitwise (website or app), open the group → <b>Settings</b> → <b>Export as spreadsheet</b>.</li><li>Pick that CSV file below. It becomes a new group here with the same balances.</li></ol>
      <label class="btn primary block">${icon('upload')} Choose CSV file<input type="file" accept=".csv,text/csv" data-file="splitwise" hidden></label>`),
  scan: el => {   // the picker lives outside #app (index.html) so a redraw while the camera is open can't lose the photo
    scanGid = el.dataset.gid || null;
    pickingUntil = Date.now() + 3 * 60000;
    try { localStorage.setItem('hisaab-scan-pending', String(Date.now())); } catch (e) { /* private mode */ }
    const inp = $('#scan-file');
    inp.value = '';
    inp.click();
  },
  'sync-now': async () => {
    if (!navigator.onLine) return toast('You\'re offline. Changes are saved here and sent when you\'re back online.');
    await cloud.sync(); await cloud.idle();
    const st = cloud.status();
    toast(st === 'error' ? 'Sync problem: ' + cloud.error() : st === 'offline' ? 'You\'re offline' : 'All synced');
  },
  'resend-code': async el => {
    const { email, kind } = el.dataset;
    try {
      if (kind === 'email_change') await cloud.addEmail(email);
      else await cloud.sendCode(email, { create: kind !== 'merge' });
      codeSentAt = Date.now();
      loginSheet(kind, '', email); toast('New code sent');
    } catch (e) { loginSheet(kind, e.message, email); }
  },
  'code-other-email': el => (el.dataset.kind === 'code' ? loginSheet('email', '', '') : actions['add-email']()),
  login: () => loginSheet(),
  logout: async () => { if (confirm('Sign out? Your data stays in your account.')) { await cloud.signOut(); render(); } },
  'delete-account': async () => {
    if (prompt('This deletes your account. In groups your name stays (unlinked) so friends\' balances stay right. Type DELETE to confirm.') !== 'DELETE') return;
    try { await cloud.deleteAccount(); toast('Account deleted'); onboarding(); } catch (e) { toast(e.message); }
  },
  'add-email': () => updateOrOpen(`<div class="sheet-head"><h2>Add your email</h2></div><form data-form="add-email"><label class="field">Email<input name="email" type="email" required></label><button class="btn primary block" style="margin-top:14px" data-busy="Sending code…">Send code</button></form>`),
  'join-as': async el => joinDo(el.dataset.code, el.dataset.id, null),
  'whats-new': () => whatsNewSheet(),
};
async function joinDo(code, memberId, name) {
  try {
    const gid = await cloud.join(code, memberId, name);
    delete S.state.settings.pendingJoin; S.save();
    closeSheet();
    location.hash = '#/group/' + gid;
    toast('You\'re in!');
  } catch (e) { toast(e.message); }
}

function shareText(text, url) {
  if (navigator.share) navigator.share({ text }).catch(() => {});
  else { navigator.clipboard?.writeText(url || text); toast('Invite link copied'); }
}
function download(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name.replace(/[^\w.\- ]+/g, '_');
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------- forms ---------- */
const forms = {
  quick: async (f, data) => {
    const text = data.get('q');
    if (!text.trim()) return;
    f.reset();
    document.activeElement?.blur();
    await X.quickAdd(text, {
      inGroup: f.dataset.gid || null,
      onBank: t => {
        const item = S.addToInbox(t, 'paste');
        if (!item) { toast('That payment is already in your inbox (or isn\'t a payment)'); return true; }
        if (item.status === 'done') { toast('Filed automatically, like last time'); return true; }
        location.hash = '#/inbox';
        toast('Added to your inbox');
        return true;
      },
    });
  },
  welcome: (f, data) => {
    S.state.profile.name = data.get('name').trim().slice(0, 30);
    const upi = data.get('upi').trim();
    if (upi && !ST.validUpi(upi)) return toast('That UPI ID doesn\'t look right (name@bank). Leave it empty for now?');
    S.state.profile.upi = upi;
    for (const mid of Object.values(S.state.me)) S.updateMember(mid, { name: S.state.profile.name, upi });
    S.personalGroup();
    S.save();
    closeSheet();
    if (S.state.settings.pendingJoin) joinFlow(S.state.settings.pendingJoin);
  },
  'new-group': (f, data) => {
    const people = S.parsePeople(data.get('people')).filter(p => p.name.toLowerCase() !== S.myName().toLowerCase() || p.email);
    const g = S.createGroup({ name: data.get('name'), emoji: data.get('emoji').trim(), currency: data.get('currency'), people });
    closeSheet();
    location.hash = '#/group/' + g.id;
  },
  'add-member': (f, data) => {
    const rawEmail = String(data.get('email') || '').trim();
    const email = S.cleanEmail(rawEmail);
    if (rawEmail && !email) return toast('That email doesn\'t look right');
    const n = data.get('name').trim() || (email ? S.nameFromEmail(email) : '');
    if (!n) return toast('Type a name (and an email if you have it)');
    const ms = S.groupMembers(f.dataset.gid);
    if (email && ms.some(m => m.email === email)) return toast(`${email} is already in the group`);
    if (ms.some(m => m.name.toLowerCase() === n.toLowerCase())) return toast(`${n} is already in the group. Use a different name, like "${n} B"`);
    S.addMember(f.dataset.gid, n, email);
    peopleSheet(f.dataset.gid);
    toast(email ? `${n} added. They'll see the group when they sign in with ${email}` : `${n} added`);
    setTimeout(() => document.querySelector('[data-form="add-member"] input')?.focus(), 50);
  },
  'login-email': async (f, data) => {
    const email = data.get('email').trim().toLowerCase();
    try { await cloud.sendCode(email); codeSentAt = Date.now(); loginSheet('code', '', email); } catch (e) { loginSheet('email', e.message, email); }
  },
  'login-code': async (f, data) => {
    const email = f.dataset.email;
    try {
      if (f.dataset.kind === 'email_change') await cloud.verifyAddEmail(email, data.get('code'));
      else await cloud.verifyCode(email, data.get('code'));
      let merged = 0;
      if (f.dataset.kind === 'merge') merged = await cloud.finishMerge();
      closeSheet();
      const done = f.dataset.kind === 'email_change' ? 'Email added' : f.dataset.kind === 'merge' ? `Signed in. Your groups are all here${merged ? ' (and duplicates merged)' : ''}` : 'Signed in';
      if (S.state.settings.pendingJoin) { toast(done); return joinFlow(S.state.settings.pendingJoin); }
      if (f.dataset.kind === 'code') {   // first sync after signing in can take a few seconds
        toast('Signed in. Getting your groups…', { loading: true });
        await cloud.idle();
        toast(cloud.status() === 'error' ? 'Signed in, but sync had a problem: ' + cloud.error() : done);
      } else toast(done);
    } catch (e) { loginSheet(f.dataset.kind, e.message, email); }
  },
  'add-email': async (f, data) => {
    const email = data.get('email').trim().toLowerCase();
    try { await cloud.addEmail(email); codeSentAt = Date.now(); loginSheet('email_change', '', email); } catch (e) {
      if (e.code !== 'exists') return toast(e.message);
      try { await cloud.startMerge(email); codeSentAt = Date.now(); loginSheet('merge', '', email); } catch (e2) { toast(e2.message); }
    }
  },
  'member-save': (f, data) => {
    const m = S.state.members[f.dataset.id];
    const name = data.get('name').trim().slice(0, 30);
    if (!name) return toast('Type a name');
    if (S.groupMembers(m.groupId).some(x => x.id !== m.id && x.name.toLowerCase() === name.toLowerCase())) return toast(`${name} is already in the group. Same person? Use "Same person" below.`);
    const patch = { name };
    if (!m.userId && data.has('email')) {
      const raw = String(data.get('email') || '').trim();
      const email = S.cleanEmail(raw);
      if (raw && !email) return toast('That email doesn\'t look right');
      if (email && S.groupMembers(m.groupId).some(x => x.id !== m.id && x.email === email)) return toast(`${email} is already in the group`);
      patch.email = email;
    }
    S.updateMember(m.id, patch);
    peopleSheet(m.groupId);
    toast('Saved');
  },
  'member-merge': (f, data) => mergePeople(f.dataset.id, data.get('into')),
  'join-new': (f, data) => joinDo(f.dataset.code, null, data.get('name').trim()),
};

// What's new: people who used the app before this list existed see the dot once; new people don't
if (!S.state.settings.seenVersion) { S.state.settings.seenVersion = S.state.profile.name ? '17' : WHATS_NEW[0]?.v; S.save(); }

/* ---------- photo of a bill ---------- */
let scanGid = null, pickingUntil = 0;   // while the camera / photo picker is open, don't reload for an update
$('#scan-file').addEventListener('change', ev => {
  const file = ev.target.files[0];
  pickingUntil = 0;
  try { localStorage.removeItem('hisaab-scan-pending'); } catch (e) { /* private mode */ }
  if (file) X.scanImage(file, { inGroup: scanGid });
});
$('#scan-file').addEventListener('cancel', () => { pickingUntil = 0; try { localStorage.removeItem('hisaab-scan-pending'); } catch (e) { /* */ } });
$('#shots-file').addEventListener('change', ev => { pickingUntil = 0; PAY.readShots(ev.target.files); });
$('#shots-file').addEventListener('cancel', () => { pickingUntil = 0; });
// The phone closed the app while the camera was open (iPhone does this when memory is low): say so instead of nothing
try {
  const t = +localStorage.getItem('hisaab-scan-pending');
  localStorage.removeItem('hisaab-scan-pending');
  if (t && Date.now() - t < 5 * 60000) setTimeout(() => toast('If you just took a photo of a bill, it didn\'t come through (the phone closed the app while the camera was open). Try again, or pick it from Photos.', { ms: 7000 }), 800);
} catch (e) { /* private mode */ }

/* ---------- wiring ---------- */
document.addEventListener('click', ev => {
  const el = ev.target.closest('[data-action]');
  if (!el || el.disabled) return;
  const fn = actions[el.dataset.action];
  if (!fn) return;
  if (el.tagName === 'A' && el.getAttribute('href') && !el.getAttribute('href').startsWith('#')) { fn(el, ev); return; } // let real links open
  ev.preventDefault();
  busy(el, fn(el, ev));   // async actions: spinner on the button until done, no double taps
});
document.addEventListener('submit', ev => {
  const f = ev.target.closest('[data-form]');
  if (!f) return;
  ev.preventDefault();
  if (f.querySelector('.is-busy')) return;
  busy(ev.submitter || f.querySelector('button:not([type="button"])'), forms[f.dataset.form]?.(f, new FormData(f)));
});
document.addEventListener('input', ev => {
  const el = ev.target;
  if (X.onInput(el) || ST.onInput(el) || PAY.onInput(el)) return;
  if (el.classList.contains('code-input')) {   // digits only; sends itself once the whole code is in
    const v = el.value.replace(/\D/g, ''); if (v !== el.value) el.value = v;
    if (v.length === OTP_LENGTH) el.form.requestSubmit();
    return;
  }
  if (el.dataset.setting === 'name' || el.dataset.setting === 'upi') {
    const bad = el.dataset.setting === 'upi' && el.value.trim() && !ST.validUpi(el.value.trim());
    const errEl = document.getElementById('upi-err'); if (errEl && el.dataset.setting === 'upi') errEl.hidden = !bad;
    if (bad) return;
    if (el.dataset.setting === 'name' && !el.value.trim()) return;
    S.state.profile[el.dataset.setting] = el.value.trim();
    clearTimeout(el._t);
    el._t = setTimeout(() => {
      const v = el.value.trim();
      if (el.dataset.setting === 'upi' && v && !ST.validUpi(v)) return;
      for (const mid of Object.values(S.state.me)) S.updateMember(mid, { [el.dataset.setting]: v });
      S.save();
    }, 700);
  }
});
document.addEventListener('change', ev => {
  const el = ev.target;
  if (el.dataset.setting === 'ai') { S.state.settings.ai = el.checked; S.save(); }
  if (el.dataset.gset) {
    const v = el.type === 'checkbox' ? el.checked : el.value.trim();
    if (el.dataset.gset === 'name' && !v) return;
    S.updateGroup(el.dataset.gid, { [el.dataset.gset]: v });
  }
  if (el.dataset.file && el.files[0]) {
    const file = el.files[0];
    file.text().then(text => {
      if (el.dataset.file === 'restore') {
        try { const s = JSON.parse(text); if (s.v !== 1) throw new Error(); if (confirm('Replace everything on this phone with this backup?')) { S.replaceState(s); applyLook(); toast('Restored'); } }
        catch (e) { toast('That isn\'t a backup file from this app'); }
      } else {
        const r = importSplitwiseCsv(text, file.name.replace(/\.csv$/i, '').replace(/_\d{4}-\d{2}-\d{2}.*$/, '').replace(/[_-]+/g, ' ').trim());
        if (r.error) return toast(r.error);
        closeSheet();
        toast(`Imported ${r.count} expenses`);
        location.hash = '#/group/' + r.groupId;
      }
    });
    el.value = '';
  }
});
document.addEventListener('keydown', ev => { if (ev.key === 'Escape' && sheetOpen() && !sheetLocked()) closeSheet(); });

function applyLook() {
  const st = S.state.settings;
  const root = document.documentElement;
  if (st.theme === 'dark' || st.theme === 'light') root.dataset.theme = st.theme; else delete root.dataset.theme;
  if (st.accent && st.accent !== 'mint') root.dataset.accent = st.accent; else delete root.dataset.accent;
}

/* ---------- start ---------- */
S.subscribe(render);
cloud.onChange(render);
applyLook();
render();
cloud.init();
if (!S.state.profile.name) onboarding();
const [page, arg] = route();
if (page === 'join' && arg) { if (S.state.profile.name) joinFlow(arg); else { S.state.settings.pendingJoin = arg; S.save(); history.replaceState(null, '', location.pathname + '#/home'); } }
const shared = CAP.sharedText();
if (shared && S.state.profile.name) forms.quick({ reset() {}, dataset: {} }, new Map([['q', shared]]));
if ('serviceWorker' in navigator && location.protocol !== 'file:' && location.hostname !== 'localhost') {
  // Pick up a new version when the app comes back to the screen, and reload into it (not in the middle of a sheet)
  const hadOne = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.register('sw.js').then(reg => {
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
  }).catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadOne || reloading) return;
    const go = () => { if (reloading || sheetOpen() || Date.now() < pickingUntil) return; reloading = true; location.reload(); };
    go();
    if (!reloading) document.addEventListener('visibilitychange', go);   // after the sheet is done, next time the app comes back
  });
}
