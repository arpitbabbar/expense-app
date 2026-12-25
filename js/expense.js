// Add / edit an expense. Opened empty from the + button, or pre-filled from the type-it box,
// the capture inbox or the AI helper.
import * as S from './store.js';
import { parseExpense, parseBankText, guessCategory as guess, CATEGORIES } from './parser.js';
import { computeOwed, CURRENCIES } from './money.js';
import { esc, icon, money, openSheet, updateSheet, closeSheet, toast, undoBar, avatar, parseAmountInput, rupees, $ } from './ui.js';
import { aiAvailable, aiParse } from './ai.js';
import { historyHtml } from './history.js';

let d = null;          // the draft being edited
let onSaved = null;

const MODES = [
  ['equal', 'Equally'], ['exact', '₹ each'], ['percent', '%'], ['shares', 'Shares'], ['adjust', 'Adjust'], ['items', 'Items'],
];

/* ---------------------------------------------------------------------------
   Who can be in this expense
   --------------------------------------------------------------------------- */
function members() {
  if (d.groupId === '__new') return [{ id: '__me', name: S.myName(), me: true }, { id: '__friend', name: d.newDirect }];
  // People who left still show when they're already part of this expense (editing an old one)
  const inIt = m => m.id in d.parts || d.payerId === m.id || (d.payers && m.id in d.payers) || d.items.some(it => it.members.includes(m.id));
  return S.groupMembers(d.groupId, { includeLeft: true }).filter(m => !m.left || inIt(m))
    .map(m => ({ id: m.id, name: m.name, me: S.myMemberId(d.groupId) === m.id }));
}
const meId = () => (d.groupId === '__new' ? '__me' : S.myMemberId(d.groupId));
const group = () => (d.groupId === '__new' ? { kind: 'direct', currency: 'INR', name: d.newDirect } : S.state.groups[d.groupId]);
const isPersonal = () => group()?.kind === 'personal';

/** The split as money.js wants it. */
function splitSpec() {
  if (isPersonal()) return { mode: 'equal', parts: { [meId()]: 1 } };
  if (d.mode === 'items') return { mode: 'items', items: d.items.map(it => ({ name: it.name, amount: it.amount || 0, members: it.members })) };
  return { mode: d.mode, parts: { ...d.parts } };
}

/* ---------------------------------------------------------------------------
   Open the sheet
   --------------------------------------------------------------------------- */
export function openExpense(init = {}, { saved = null } = {}) {
  onSaved = saved;
  if (init.id) {
    const e = S.state.entries[init.id];
    const sp = e.split || { mode: 'equal', parts: {} };
    d = {
      id: e.id, groupId: e.groupId, desc: e.desc, category: e.category, date: e.date, amount: e.amount, currency: e.currency,
      rate: e.rate, payerId: Object.keys(e.paidBy)[0], payers: Object.keys(e.paidBy).length > 1 ? payersInCurrency(e) : null,
      mode: sp.mode, parts: { ...(sp.parts || {}) }, items: (sp.items || []).map(it => ({ ...it, members: [...it.members] })),
      note: e.note || '', source: e.source, unknown: [], heard: '',
    };
  } else {
    d = {
      groupId: null, desc: '', category: 'other', date: S.today(), amount: null, currency: null, rate: 1, payerId: null, payers: null,
      mode: 'equal', parts: {}, items: [], note: '', source: 'manual', unknown: [], heard: '', ...init,
    };
    if (!d.groupId) d.groupId = S.state.settings.lastGroup && S.state.groups[S.state.settings.lastGroup] && !S.state.groups[S.state.settings.lastGroup].deleted
      ? S.state.settings.lastGroup : S.personalGroup().id;
    const g = group();
    d.currency = d.currency || g.currency;
    if (!d.payerId) d.payerId = meId();
    if (!Object.keys(d.parts).length && d.mode === 'equal') everyone();
  }
  openSheet(render(), { onClose: () => { d = null; } });
  refreshPreview();
  if (!d.amount) setTimeout(() => $('#x-amount')?.focus(), 60);
}
function payersInCurrency(e) {
  // paidBy is in group currency; show it back in the entry's currency (the rounding remainder goes to the last payer)
  const out = {};
  const keys = Object.keys(e.paidBy);
  let left = e.amount;
  keys.forEach((k, i) => { out[k] = i === keys.length - 1 ? left : Math.round(e.paidBy[k] / (e.rate || 1)); left -= out[k]; });
  return out;
}
function everyone() { d.parts = Object.fromEntries(members().map(m => [m.id, 1])); }

/* ---------------------------------------------------------------------------
   Render
   --------------------------------------------------------------------------- */
function render() {
  const g = group();
  const ms = members();
  const cur = d.currency || g.currency;
  const sym = (CURRENCIES[cur] || cur + ' ').trim();
  const targets = targetChips();
  return `
  <div class="sheet-head"><h2>${d.id ? 'Edit expense' : 'Add expense'}</h2></div>
  ${d.heard ? `<p class="heard">${icon(d.ai ? 'wand-sparkles' : 'sparkles')} <span>${esc(d.heard)}</span></p>` : ''}
  <div class="amount-row">
    <button class="cur-btn" data-action="x-currency" aria-label="Currency">${esc(sym)}</button>
    <input id="x-amount" class="amount-input" inputmode="decimal" placeholder="0" value="${esc(rupees(d.amount))}" data-x="amount" autocomplete="off">
  </div>
  ${cur !== g.currency ? `<label class="field inline">1 ${esc(cur)} = <input inputmode="decimal" data-x="rate" value="${esc(d.rate || '')}" placeholder="rate"> ${esc(g.currency)}</label>` : ''}
  <input class="desc-input" placeholder="What was it for?" value="${esc(d.desc)}" data-x="desc" maxlength="80">
  <div class="cat-row">${Object.entries(CATEGORIES).map(([k, c]) =>
    `<button class="cat ${d.category === k ? 'active' : ''}" data-action="x-cat" data-v="${k}" title="${esc(c.label)}">${icon(c.icon)}<span>${esc(c.label.split(' ')[0])}</span></button>`).join('')}</div>

  <h3>Where</h3>
  <div class="chips scroll">${targets}</div>
  ${d.unknown.length && g.kind === 'group' ? `<div class="hint">${d.unknown.map(n =>
    `<button class="chip" data-action="x-add-unknown" data-v="${esc(n)}">${icon('user-plus')} Add ${esc(cap(n))} to ${esc(g.name)}</button>`).join(' ')}</div>` : ''}

  ${isPersonal() ? '' : `
  <h3>Paid by</h3>
  ${d.payers ? multiPayRows(ms, sym) : `<div class="chips">${ms.map(m =>
    `<button class="chip person ${d.payerId === m.id ? 'active' : ''}" data-action="x-payer" data-v="${m.id}">${avatar(m.name, { you: m.me, size: 'xs' })}${esc(m.me ? 'You' : m.name)}</button>`).join('')}
    <button class="chip ghost" data-action="x-multipay">${icon('users')} Several</button></div>`}

  <h3>Split</h3>
  <div class="seg scroll">${MODES.map(([k, l]) => `<button class="${d.mode === k ? 'active' : ''}" data-action="x-mode" data-v="${k}">${l}</button>`).join('')}</div>
  ${d.mode !== 'items' && d.items.some(it => it.amount) ? `<button class="hint-btn" data-action="x-mode" data-v="items">${icon('receipt')} ${d.items.length} item${d.items.length === 1 ? '' : 's'} read from the bill · <b>Split by item</b></button>` : ''}
  <div id="x-split">${splitRows(ms, sym)}</div>`}
  <div id="x-preview" class="preview"></div>

  <div class="grid-2">
    <label class="field">Date<input type="date" data-x="date" value="${esc(d.date)}" max="${S.today()}"></label>
    <label class="field">Note<input data-x="note" value="${esc(d.note)}" placeholder="Optional" maxlength="500"></label>
  </div>
  ${d.id ? historyHtml(S.state.entries[d.id]) : ''}
  <div class="btn-row sticky-save">
    ${d.id ? `<button class="btn danger-ghost" data-action="x-delete">${icon('trash-2')}</button>` : ''}
    <button class="btn primary grow" data-action="x-save">${icon('check')} Save</button>
  </div>`;
}

function targetChips() {
  const out = [];
  const pg = S.personalGroup();
  const chip = (id, label, ic) => `<button class="chip ${d.groupId === id ? 'active' : ''}" data-action="x-group" data-v="${id}" ${d.id && d.groupId !== id ? 'disabled' : ''}>${ic}${esc(label)}</button>`;
  out.push(chip(pg.id, 'Just me', icon('user')));
  if (d.groupId === '__new') out.push(chip('__new', `${cap(d.newDirect)} (new)`, icon('user-plus')));
  for (const g of S.liveGroups('group')) out.push(chip(g.id, g.name, g.emoji ? `<span class="emo">${esc(g.emoji)}</span>` : icon('users')));
  for (const g of S.liveGroups('direct')) {
    const other = S.groupMembers(g.id).find(m => m.id !== S.myMemberId(g.id));
    out.push(chip(g.id, other ? other.name : g.name, avatar(other?.name || g.name, { size: 'xs' })));
  }
  if (!d.id) out.push(`<button class="chip ghost" data-action="x-new-friend">${icon('plus')} Friend</button>`);
  return out.join('');
}

function multiPayRows(ms, sym) {
  return `<div class="rows">${ms.map(m => `
    <label class="row">${avatar(m.name, { you: m.me, size: 'sm' })}<span class="grow">${esc(m.me ? 'You' : m.name)}</span>
      <span class="unit">${esc(sym)}</span><input class="num" inputmode="decimal" data-xpay="${m.id}" value="${esc(rupees(d.payers[m.id] || null))}" placeholder="0"></label>`).join('')}
    <button class="btn ghost small" data-action="x-singlepay">One person paid</button></div>`;
}

function splitRows(ms, sym) {
  const owed = computeOwed(d.amount || 0, splitSpec()).owed || {};
  const share = id => (d.amount ? `<span class="share">${money(owed[id] || 0, d.currency)}</span>` : '');
  switch (d.mode) {
    case 'equal':
      return `<div class="rows">${ms.map(m => `
        <button class="row tick ${d.parts[m.id] ? 'on' : ''}" data-action="x-toggle" data-v="${m.id}">
          <span class="box">${icon('check')}</span>${avatar(m.name, { you: m.me, size: 'sm' })}<span class="grow">${esc(m.me ? 'You' : m.name)}</span>${d.parts[m.id] ? share(m.id) : ''}</button>`).join('')}</div>
        <div class="btn-row tight"><button class="btn ghost small" data-action="x-all">Everyone</button><button class="btn ghost small" data-action="x-for">Only others (I paid for them)</button></div>`;
    case 'exact': case 'percent': case 'adjust': case 'shares':
      return `<div class="rows">${ms.map(m => {
        const v = d.parts[m.id];
        const shown = d.mode === 'exact' || d.mode === 'adjust' ? rupees(v || null) : v ?? '';
        const unit = d.mode === 'percent' ? '%' : d.mode === 'shares' ? '×' : d.mode === 'adjust' ? '+' + sym : sym;
        return `<label class="row">${avatar(m.name, { you: m.me, size: 'sm' })}<span class="grow">${esc(m.me ? 'You' : m.name)}<small class="share-line">${d.amount ? share(m.id) : ''}</small></span>
          <span class="unit">${esc(unit)}</span><input class="num" inputmode="decimal" data-xpart="${m.id}" value="${esc(shown)}" placeholder="${d.mode === 'shares' ? '0' : d.mode === 'adjust' ? '0' : ''}"></label>`;
      }).join('')}</div>
      <p class="muted small">${{ exact: 'Type what each person owes.', percent: 'Percentages must add up to 100.', shares: 'E.g. a couple = 2, kids = 0.5.', adjust: 'Split equally, then add extras (e.g. +200 for the person who had drinks).' }[d.mode]}</p>`;
    case 'items':
      return `<div class="items">${d.items.map((it, i) => `
        <div class="item">
          <div class="item-top"><input placeholder="Item (e.g. Beer)" data-xitem="${i}" data-f="name" value="${esc(it.name)}">
            <span class="unit">${esc(sym)}</span><input class="num" inputmode="decimal" data-xitem="${i}" data-f="amount" value="${esc(rupees(it.amount || null))}" placeholder="0">
            <button class="icon-btn small" data-action="x-item-del" data-v="${i}" aria-label="Remove item">${icon('x')}</button></div>
          <div class="chips mini">${ms.map(m => `<button class="chip ${it.members.includes(m.id) ? 'active' : ''}" data-action="x-item-who" data-v="${i}" data-m="${m.id}">${esc(m.me ? 'You' : m.name)}</button>`).join('')}</div>
        </div>`).join('')}
        <button class="btn ghost small" data-action="x-item-add">${icon('plus')} Add item</button>
        ${itemsFooter(sym)}</div>`;
  }
  return '';
}
function itemsFooter() {
  const items = d.items.reduce((s, it) => s + (it.amount || 0), 0);
  if (!d.amount || !items) return '<p class="muted small">Add what each person had. Tax, tip and service charge are shared in proportion.</p>';
  const left = d.amount - items;
  return `<p class="muted small">Items ${money(items, d.currency)} · ${left >= 0 ? `tax/tip/service ${money(left, d.currency)}` : `discount ${money(-left, d.currency)}`} shared by what each person had.</p>`;
}

/** Live preview line + per-person amounts, without re-rendering inputs (keeps the keyboard up). */
function refreshPreview() {
  const box = $('#x-preview');
  if (!box || !d) return;
  const g = group();
  if (!d.amount) { box.innerHTML = ''; return; }
  if (isPersonal()) { box.innerHTML = `<span class="muted">${icon('user')} Personal · counts in your spending</span>`; return; }
  const r = computeOwed(d.amount, splitSpec());
  if (r.error) { box.innerHTML = `<span class="err">${icon('circle-alert')} ${esc(r.error)}</span>`; return; }
  document.querySelectorAll('#x-split .share, #x-split .share-line').forEach(el => {
    const row = el.closest('[data-action="x-toggle"]') || el.closest('label');
    const id = row?.dataset.v || row?.querySelector('[data-xpart]')?.dataset.xpart;
    if (id) el.textContent = money(r.owed[id] || 0, d.currency);
  });
  const me = meId();
  const paid = d.payers ? (d.payers[me] || 0) : d.payerId === me ? d.amount : 0;
  const net = paid - (r.owed[me] || 0);
  const name = id => members().find(m => m.id === id)?.name || 'Someone';
  const who = Object.keys(r.owed).length;
  box.innerHTML = net > 0 ? `<span class="pos">${icon('arrow-right-left')} You get back ${money(net, d.currency)}</span> <span class="muted">· split ${who} ways</span>`
    : net < 0 ? `<span class="neg">${icon('arrow-right-left')} You owe ${money(-net, d.currency)}${!d.payers ? ' to ' + esc(name(d.payerId)) : ''}</span>`
      : `<span class="muted">${icon('check')} Nothing owed by you</span>`;
  if (g.currency !== d.currency) box.innerHTML += ` <span class="muted">· ${esc(d.currency)}→${esc(g.currency)}</span>`;
}

function rerender() { if (!d) return; const y = $('.modal-sheet')?.scrollTop; updateSheet(render()); refreshPreview(); if (y) $('.modal-sheet').scrollTop = y; }

/* ---------------------------------------------------------------------------
   Events (wired up by app.js)
   --------------------------------------------------------------------------- */
export function onInput(el) {
  if (!d) return false;
  if (el.dataset.x) {
    const k = el.dataset.x;
    if (k === 'amount') {
      d.amount = parseAmountInput(el.value);
      if (d.mode === 'equal') refreshSplit(); else refreshPreview();
      const f = document.querySelector('.items > p'); if (f) f.outerHTML = itemsFooter();
      return true;
    }
    if (k === 'rate') d.rate = parseFloat(el.value) || 0;
    else d[k] = el.value;
    if (k === 'desc' && d.category === 'other') {
      const c = guess(el.value);
      if (c !== 'other') { d.category = c; document.querySelectorAll('.cat').forEach(b => b.classList.toggle('active', b.dataset.v === c)); }
    }
    refreshPreview();
    return true;
  }
  if (el.dataset.xpart) {
    const v = el.value;
    d.parts[el.dataset.xpart] = d.mode === 'exact' || d.mode === 'adjust' ? parseAmountInput(v) || 0 : parseFloat(v) || 0;
    refreshPreview();
    return true;
  }
  if (el.dataset.xpay) {
    d.payers[el.dataset.xpay] = parseAmountInput(el.value) || 0;
    refreshPreview();
    return true;
  }
  if (el.dataset.xitem) {
    const it = d.items[+el.dataset.xitem];
    if (el.dataset.f === 'amount') it.amount = parseAmountInput(el.value) || 0; else it.name = el.value;
    const f = document.querySelector('.items > p'); if (f) f.outerHTML = itemsFooter();
    refreshPreview();
    return true;
  }
  return false;
}
function refreshSplit() { const box = $('#x-split'); if (box) box.innerHTML = splitRows(members(), symbol()); refreshPreview(); }
const symbol = () => { const c = d.currency || group().currency; return (CURRENCIES[c] || c + ' ').trim(); };

export const actions = {
  'x-cat': el => { d.category = el.dataset.v; document.querySelectorAll('.cat').forEach(b => b.classList.toggle('active', b === el)); },
  'x-group': el => switchGroup(el.dataset.v),
  'x-new-friend': () => {
    const name = prompt('Friend\'s name');
    if (name && name.trim()) { d.newDirect = name.trim(); switchGroup('__new'); }
  },
  'x-payer': el => { d.payerId = el.dataset.v; rerender(); },
  'x-multipay': () => { d.payers = { [d.payerId || meId()]: d.amount || 0 }; rerender(); },
  'x-singlepay': () => { d.payers = null; rerender(); },
  'x-mode': el => {
    const mode = el.dataset.v;
    const ms = members();
    // in "Adjust", 0 extra still means "in the split"
    const included = ms.filter(m => (d.mode === 'adjust' ? m.id in d.parts : d.parts[m.id])).map(m => m.id);
    const ids = included.length ? included : ms.map(m => m.id);
    d.mode = mode;
    if (mode === 'equal') d.parts = Object.fromEntries(ids.map(id => [id, 1]));
    else if (mode === 'shares') d.parts = Object.fromEntries(ms.map(m => [m.id, ids.includes(m.id) ? 1 : 0]));
    else if (mode === 'percent') { const each = Math.floor(10000 / ids.length) / 100; d.parts = Object.fromEntries(ids.map((id, i) => [id, i === 0 ? Math.round((100 - each * (ids.length - 1)) * 100) / 100 : each])); }
    else if (mode === 'exact') d.parts = d.amount ? computeOwed(d.amount, { mode: 'equal', parts: Object.fromEntries(ids.map(id => [id, 1])) }).owed : {};
    else if (mode === 'adjust') d.parts = Object.fromEntries(ids.map(id => [id, 0]));
    else if (mode === 'items' && !d.items.length) d.items = [{ name: '', amount: 0, members: ids.slice() }];
    rerender();
  },
  'x-toggle': el => { const id = el.dataset.v; d.parts[id] = d.parts[id] ? 0 : 1; refreshSplit(); },
  'x-all': () => { everyone(); refreshSplit(); },
  'x-for': () => { d.parts = Object.fromEntries(members().filter(m => m.id !== d.payerId).map(m => [m.id, 1])); refreshSplit(); },
  'x-item-add': () => { d.items.push({ name: '', amount: 0, members: members().map(m => m.id) }); rerender(); },
  'x-item-del': el => { d.items.splice(+el.dataset.v, 1); rerender(); },
  'x-item-who': el => {
    const it = d.items[+el.dataset.v], m = el.dataset.m;
    it.members = it.members.includes(m) ? it.members.filter(x => x !== m) : [...it.members, m];
    el.classList.toggle('active');
    refreshPreview();
  },
  'x-add-unknown': el => {
    const m = S.addMember(d.groupId, cap(el.dataset.v));
    d.unknown = d.unknown.filter(n => n !== el.dataset.v);
    if (d.mode === 'equal') d.parts[m.id] = 1;
    rerender();
  },
  'x-currency': () => {
    const list = Object.keys(CURRENCIES);
    const pick = prompt(`Currency code (${list.join(', ')})`, d.currency || 'INR');
    if (!pick) return;
    const c = pick.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(c)) return toast('Use a 3-letter code like USD');
    d.currency = c;
    if (c === group().currency) d.rate = 1; else if (d.rate === 1) d.rate = 0;
    rerender();
  },
  'x-save': () => save(),
  'x-delete': () => {
    const id = d.id;
    closeSheet();
    S.deleteEntry(id);
    undoBar('Expense deleted', () => S.restoreEntry(id));
  },
};

function switchGroup(gid) {
  if (gid === d.groupId) return;
  const oldNames = Object.fromEntries(members().map(m => [m.id, m.name.toLowerCase()]));
  const keep = new Set(Object.entries(d.parts).filter(([, v]) => v).map(([id]) => oldNames[id]));
  const payerName = oldNames[d.payerId];
  d.groupId = gid;
  const ms = members();
  const g = group();
  d.currency = g.currency;
  d.rate = 1;
  d.payers = null;
  d.payerId = (ms.find(m => m.name.toLowerCase() === payerName && !m.me) || ms.find(m => m.me) || ms[0]).id;
  if (d.mode !== 'equal') d.mode = 'equal';
  const mapped = ms.filter(m => keep.has(m.name.toLowerCase()) || (m.me && keep.has(S.myName().toLowerCase())));
  d.parts = Object.fromEntries((mapped.length > 1 ? mapped : ms).map(m => [m.id, 1]));
  // keep the bill's items (names and prices), shared by everyone in the new group
  d.items = d.items.filter(it => it.name || it.amount).map(it => ({ ...it, members: ms.map(m => m.id) }));
  rerender();
}

function save() {
  if (!d.amount) return toast('Enter an amount');
  let gid = d.groupId;
  let idMap = x => x;
  if (gid === '__new') {
    const g = S.directGroupWith(d.newDirect);
    const me = S.myMemberId(g.id);
    const friend = S.groupMembers(g.id).find(m => m.id !== me).id;
    idMap = x => (x === '__me' ? me : x === '__friend' ? friend : x);
    gid = g.id;
  }
  const mapKeys = o => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [idMap(k), v])) : o);
  const spec = splitSpec();
  const split = spec.mode === 'items'
    ? { mode: 'items', items: spec.items.map(it => ({ ...it, members: it.members.map(idMap) })) }
    : { mode: spec.mode, parts: mapKeys(spec.parts) };
  const r = S.saveEntry({
    id: d.id, groupId: gid, type: 'expense', desc: d.desc || CATEGORIES[d.category].label.split(' ')[0], category: d.category, date: d.date,
    amount: d.amount, currency: d.currency, rate: d.rate, payerId: idMap(d.payerId), payers: d.payers ? mapKeys(d.payers) : null,
    split, note: d.note, source: d.source,
  });
  if (r.error) return toast(r.error);
  if (!d.id) S.state.settings.lastGroup = S.state.groups[gid].kind === 'personal' ? null : gid;
  S.save();
  const was = d.id;
  const cb = onSaved;
  closeSheet();
  toast(was ? 'Saved' : `Added ${money(r.entry.amount, r.entry.currency)} · ${r.entry.desc}`);
  if (cb) cb(r.entry);
}

const cap = s => String(s).replace(/\b\p{L}/gu, c => c.toUpperCase());

/* ---------------------------------------------------------------------------
   The type-it box: "1200 dinner with rahul and amit"
   --------------------------------------------------------------------------- */
export function parseContext(extra = {}) {
  const groups = S.liveGroups().filter(g => g.kind !== 'personal').map(g => ({
    id: g.id, name: g.kind === 'direct' ? '' : g.name, kind: g.kind, currency: g.currency,
    members: S.groupMembers(g.id).map(m => ({ id: m.id, name: m.name, isMe: S.myMemberId(g.id) === m.id })),
  }));
  // "everyone" with no group named = the last group used, or the most recent one
  const last = groups.find(g => g.id === S.state.settings.lastGroup && g.kind === 'group');
  return { groups, today: new Date(), defaultGroupId: (last || S.liveGroups('group')[0])?.id || null, ...extra };
}

/** Returns true if the text was handled (sheet opened / inbox). `inGroup` = typed on a group's page. */
export async function quickAdd(text, { inGroup = null, onBank = null } = {}) {
  text = String(text || '').trim();
  if (!text) return false;
  // Pasted a bank SMS / UPI message?
  if (text.length > 30 && parseBankText(text) && /debited|sent|spent|paid|txn|upi/i.test(text)) {
    if (onBank) return onBank(text);
  }
  const ctx = parseContext(inGroup ? { defaultGroupId: inGroup } : {});
  let p = parseExpense(text, ctx);
  let viaAi = false;
  const shaky = p.complex || !p.amount || p.unknown.length || p.confidence < 0.7;
  if (shaky && aiAvailable()) {
    const hide = toast('Reading it with the AI helper…', { loading: true });
    try {
      const a = await aiParse(text, ctx);
      if (a && a.amount) { p = a; viaAi = true; }
    } catch (e) { /* keep the local guess */ }
    hide();
  }
  if (inGroup && !p.groupId) { p.groupId = inGroup; p.split = 'equal'; p.memberIds = S.groupMembers(inGroup).map(m => m.id); p.payerId = S.myMemberId(inGroup); }
  openExpense(draftFrom(p, text, viaAi));
  return true;
}

/** Receipt photo / UPI screenshot / bill PDF → (photos shrunk on the phone) → AI helper → pre-filled sheet.
 *  While it reads, a sheet shows the photo (or the PDF's name) with a moving scan line; closing it cancels. */
let scanRun = 0;
const MAX_PDF = 3 * 1024 * 1024;
const isPdf = f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name || '');
export async function scanImage(file, { inGroup = null } = {}) {
  if (!aiAvailable()) return toast('Sign in (Settings) to scan bills');
  const run = ++scanRun;
  const pdf = isPdf(file);
  const pic = pdf ? '' : URL.createObjectURL(file);
  const live = () => run === scanRun && document.querySelector('.scan-wait');   // sheet still open, no newer scan
  const say = t => { const m = document.querySelector('.scan-wait .scan-msg'); if (m && live()) m.textContent = t; };
  const preview = pdf
    ? `<div class="scan-pic scan-doc">${icon('file-text', 'xl')}<span>${esc(file.name || 'Bill.pdf')}</span><span class="muted small">${Math.max(1, Math.round(file.size / 1024))} KB</span></div>`
    : `<div class="scan-pic"><img src="${pic}" alt="Your bill"></div>`;
  openSheet(`<div class="scan-wait"><div class="sheet-head"><h2>Reading your bill</h2></div>${preview.replace(/<\/div>$/, '<span class="scan-line"></span></div>')}
    <div class="loading-block"><span class="spinner"></span><span class="scan-msg">${pdf ? 'Opening the PDF…' : 'Getting the picture ready…'}</span></div>
    <p class="muted small" style="text-align:center">You can check and change everything before saving.</p></div>`);
  const slow = setTimeout(() => say('Still reading… long bills take a few seconds'), 7000);
  const fail = msg => {
    if (!live()) return;
    updateSheet(`<div class="scan-wait failed"><div class="sheet-head"><h2>Couldn't read it</h2></div>${preview}
      <p class="err" style="text-align:center">${esc(msg)}</p>
      <div class="btn-row stack"><button class="btn primary block" data-action="scan" data-gid="${esc(inGroup || '')}">${icon('camera')} Try another photo or PDF</button>
      <button class="btn block" data-action="add" data-gid="${esc(inGroup || '')}">${icon('circle-plus')} Type it instead</button></div></div>`);
  };
  try {
    if (pdf && file.size > MAX_PDF) return fail('That PDF is over 3 MB. Take a screenshot of the bill and scan that instead.');
    const dataUrl = pdf ? await asDataUrl(file, 'application/pdf') : await shrink(file, 1280);
    say('Reading the bill…');
    const ctx = parseContext(inGroup ? { defaultGroupId: inGroup } : {});
    const p = await aiParse(pdf ? 'Read this bill / receipt PDF.' : 'Read this receipt or payment screenshot.', ctx, dataUrl);
    if (!live()) return;   // closed while it was reading
    if (!p || !p.amount) return fail(`Couldn't find an amount in that ${pdf ? 'PDF' : 'picture'}.${pdf ? '' : ' Try a sharper, straight photo.'}`);
    if (inGroup && !p.groupId) { p.groupId = inGroup; p.split = 'equal'; p.memberIds = S.groupMembers(inGroup).map(m => m.id); p.payerId = S.myMemberId(inGroup); }
    openExpense(draftFrom(p, '', true));
  } catch (e) { fail(e.message || `Couldn't read that ${pdf ? 'PDF' : 'picture'}`); }
  finally { clearTimeout(slow); if (pic) setTimeout(() => URL.revokeObjectURL(pic), 60000); }
}
/** File → data: URL with the given type (some phones hand PDFs over without a type). */
function asDataUrl(file, type) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^;,]*;base64,/, `data:${type};base64,`));
    r.onerror = () => reject(new Error('Couldn\'t open that file'));
    r.readAsDataURL(file);
  });
}
function shrink(file, max) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      URL.revokeObjectURL(img.src);
      resolve(c.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = () => reject(new Error('That file isn\'t a picture'));
    img.src = URL.createObjectURL(file);
  });
}

export function draftFrom(p, text, viaAi = false) {
  const init = {
    amount: p.amount, desc: p.desc || '', category: p.category || 'other', date: p.date || S.today(),
    source: viaAi ? 'ai' : 'quick', unknown: p.unknown || [], ai: viaAi,
  };
  if (p.groupId && S.state.groups[p.groupId]) {
    init.groupId = p.groupId;
    const ids = p.memberIds && p.memberIds.length ? p.memberIds : S.groupMembers(p.groupId).map(m => m.id);
    init.payerId = p.payerId || S.myMemberId(p.groupId);
    if (p.split === 'for') init.parts = Object.fromEntries(ids.filter(id => id !== init.payerId).map(id => [id, 1]));
    else if (p.exact) { init.mode = 'exact'; init.parts = p.exact; }
    else init.parts = Object.fromEntries(ids.map(id => [id, 1]));
    if (p.payers) init.payers = p.payers;
  } else if (p.unknown && p.unknown.length === 1 && p.split !== 'personal') {
    init.groupId = '__new'; init.newDirect = cap(p.unknown[0]); init.unknown = [];
    init.payerId = '__me';
    init.parts = p.split === 'for' ? { __friend: 1 } : { __me: 1, __friend: 1 };
  } else {
    init.groupId = S.personalGroup().id;
  }
  if (p.currency && init.groupId !== '__new') {
    const g = S.state.groups[init.groupId];
    if (g && p.currency !== g.currency) { init.currency = p.currency; init.rate = 0; }
  }
  // Items read from a bill: everyone in the split shares each one until you tap who had what
  if (p.items && p.items.length) {
    const who = init.groupId === '__new' ? ['__me', '__friend'] : Object.keys(init.parts || {}).length ? Object.keys(init.parts) : [S.myMemberId(init.groupId)].filter(Boolean);
    init.items = p.items.map(it => ({ name: it.name, amount: it.amount, members: [...who] }));
  }
  init.heard = summary(p, init);
  return init;
}

function summary(p, init) {
  const bits = [];
  if (p.amount) bits.push(money(p.amount, p.currency || 'INR'));
  if (p.desc) bits.push(p.desc);
  if (init.groupId === '__new') bits.push(`with ${init.newDirect} (new friend)`);
  else if (init.groupId && S.state.groups[init.groupId]?.kind !== 'personal') {
    const g = S.state.groups[init.groupId];
    const names = Object.keys(init.parts || {}).map(id => S.memberName(id));
    bits.push(g.kind === 'direct' ? `with ${S.groupMembers(g.id).find(m => m.id !== S.myMemberId(g.id))?.name}` : g.name);
    if (init.payerId && init.payerId !== S.myMemberId(g.id)) bits.push(`${S.memberName(init.payerId)} paid`);
    bits.push(p.split === 'for' ? `for ${names.join(', ')}` : `split ${names.length} ways`);
  } else bits.push('just you');
  if (p.date && p.date !== S.today()) bits.push(p.date);
  return bits.join(' · ');
}
