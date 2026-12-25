// The app's data on this device, and everything you can do to it.
// The phone is the source of truth for the screen; cloud.js copies changes to/from the account.
//
// Shape:
//   groups  { id: { id, kind: 'group'|'direct'|'personal', name, emoji, currency, simplify, createdAt, updatedAt, deleted } }
//   members { id: { id, groupId, name, email, userId, upi, left, deleted, updatedAt } }   email = invited by email (they join by signing in with it)
//   entries { id: { id, groupId, type: 'expense'|'payment', desc, category, date, amount, currency, rate,
//                   paidBy, owed, split, note, source, createdBy, createdAt, updatedAt, updatedBy, deleted, log } }
//   me      { groupId: memberId }   which member is you in each group (on this device)
//   inbox   { id: { id, text, source, at, status: 'new'|'done'|'ignored', entryId, parsed } }
//   payees  { key: { action: 'mine'|'ignore', category } }  remembered choices for captured payments
//   profile { name, upi }   settings { theme, accent, ai }
import { computeOwed, convert, balances, simplify, pairwise, shareOf } from './money.js';
import { parseBankText, guessCategory, isPersonLike } from './parser.js';

const KEY = 'hisaab-v1';
const listeners = new Set();
export let state = load();

function blank() {
  return {
    v: 1, profile: { name: '', upi: '' }, settings: { theme: 'auto', accent: 'mint', ai: true },
    groups: {}, members: {}, entries: {}, me: {}, inbox: {}, payees: {}, dirty: {}, cloud: null,
  };
}
function load() {
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && s.v === 1) return { ...blank(), ...s }; } catch (e) { /* first run / private mode */ }
  return blank();
}
export function save() {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* storage full or blocked */ }
  listeners.forEach(fn => fn());
}
export const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export function replaceState(next) { state = { ...blank(), ...next }; save(); }

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
  const r = (Math.random() * 16) | 0; return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
}));
const now = () => Date.now();
/** Mark a row as changed here so cloud.js sends it. */
function touch(kind, id) { state.dirty[`${kind}|${id}`] = now(); }
export const markDirty = touch;

/* ------------------------------ Groups & people ------------------------------ */

export const myName = () => state.profile.name || 'Me';
export const myMemberId = gid => state.me[gid] || null;
export const groupMembers = (gid, { includeLeft = false } = {}) =>
  Object.values(state.members).filter(m => m.groupId === gid && !m.deleted && (includeLeft || !m.left));
export const memberName = (id, { you = true } = {}) => {
  const m = state.members[id];
  if (!m) return 'Someone';
  return you && state.me[m.groupId] === id ? 'You' : m.name;
};
/** Did I leave this group (or get removed from it)? Then it's hidden here. */
export const iLeft = gid => { const m = state.members[state.me[gid]]; return !!m && !!(m.left || m.deleted); };
export const liveGroups = kind => Object.values(state.groups)
  .filter(g => !g.deleted && (!kind || g.kind === kind) && !iLeft(g.id))
  .sort((a, b) => (lastActivity(b.id) - lastActivity(a.id)) || a.name.localeCompare(b.name));
function lastActivity(gid) {
  let t = state.groups[gid]?.createdAt || 0;
  for (const e of Object.values(state.entries)) if (e.groupId === gid && e.updatedAt > t) t = e.updatedAt;
  return t;
}

function newMember(groupId, name, extra = {}) {
  const email = cleanEmail(extra.email);
  const m = { id: uid(), groupId, name: String(name || '').trim().slice(0, 30) || nameFromEmail(email), userId: null, upi: '', left: false, updatedAt: now(), ...extra, email };
  state.members[m.id] = m;
  touch('member', m.id);
  return m;
}

export function createGroup({ name, emoji = '', currency = 'INR', kind = 'group', people = [] }) {
  const g = { id: uid(), kind, name: String(name).trim().slice(0, 40) || 'Group', emoji, currency, simplify: true, createdAt: now(), updatedAt: now(), deleted: false };
  state.groups[g.id] = g;
  touch('group', g.id);
  const me = newMember(g.id, myName(), { upi: state.profile.upi || '', userId: state.cloud?.userId || null });
  state.me[g.id] = me.id;
  for (const p of people) {
    const { name, email } = typeof p === 'string' ? { name: p } : p;
    if (!String(name || '').trim() && !email) continue;
    const taken = groupMembers(g.id).some(m => (email && m.email === cleanEmail(email)) || (!email && norm(m.name) === norm(name)));
    if (!taken) newMember(g.id, name, { email });  // typed twice → once
  }
  save();
  return g;
}

export function updateGroup(gid, patch) {
  Object.assign(state.groups[gid], patch, { updatedAt: now() });
  touch('group', gid);
  save();
}

export function addMember(gid, name, email = '') { const m = newMember(gid, name, { email }); save(); return m; }

/* People typed as "Rahul, avesh@gmail.com, Neha Gupta <neha@x.in>" → [{ name, email }] */
const EMAIL = /[^\s<>(),;:]+@[^\s<>(),;:]+\.[a-z]{2,}/i;
export const cleanEmail = e => (EMAIL.test(String(e || '')) ? String(e).match(EMAIL)[0].toLowerCase() : '');
export function nameFromEmail(email) {
  const local = String(email || '').split('@')[0].split('+')[0].replace(/\d+/g, ' ');
  const n = local.split(/[._\-\s]+/).filter(Boolean).map(w => w[0].toUpperCase() + w.slice(1).toLowerCase()).join(' ');
  return n.slice(0, 30) || 'Friend';
}
export function parsePeople(text) {
  const out = [];
  for (const raw of String(text || '').split(/[,;\n]+/)) {
    const email = cleanEmail(raw);
    const name = (email ? raw.replace(EMAIL, '') : raw).replace(/[<>()"]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!name && !email) continue;
    const p = { name: name || nameFromEmail(email), email };
    if (!out.some(o => (email && o.email === email) || norm(o.name) === norm(p.name))) out.push(p);
  }
  return out;
}
/** Two people in the same group with the same name (usually someone added twice). [[a, b], …] */
export function duplicatePeople(gid) {
  const seen = new Map(), out = [];
  for (const m of groupMembers(gid)) {
    const k = norm(m.name);
    if (seen.has(k)) out.push([seen.get(k), m]); else seen.set(k, m);
  }
  return out;
}

/** "Same person": move everything of `fromId` onto `intoId` (same group) and drop `fromId`. */
export function mergeMember(fromId, intoId) {
  const a = state.members[fromId], b = state.members[intoId];
  if (!a || !b || a.groupId !== b.groupId || fromId === intoId) return { error: 'Pick someone else in this group' };
  if (state.me[a.groupId] === fromId) return { error: 'You can\'t merge yourself into someone else' };
  const add = o => { if (!o || !(fromId in o)) return o; const r = { ...o }; r[intoId] = (r[intoId] || 0) + r[fromId]; delete r[fromId]; return r; };
  for (const e of Object.values(state.entries)) {
    if (e.groupId !== a.groupId) continue;
    const before = JSON.stringify(e);
    const both = !!(e.owed?.[fromId] && e.owed?.[intoId]);
    e.paidBy = add(e.paidBy); e.owed = add(e.owed);
    if (e.split) {
      const sp = { ...e.split, parts: add(e.split.parts) };
      if (sp.items) sp.items = sp.items.map(it => ({ ...it, members: [...new Set((it.members || []).map(x => (x === fromId ? intoId : x)))] }));
      // Split equally / by items between "both" copies: it was meant as one person, so share it again without the copy
      if (both && (sp.mode === 'equal' || sp.mode === 'items')) {
        if (sp.mode === 'equal') sp.parts[intoId] = 1;
        const r = computeOwed(e.amount, sp);
        if (!r.error) e.owed = convert(r.owed, e.rate || 1);
      }
      e.split = sp;
    }
    for (const k of ['createdBy', 'updatedBy']) if (e[k] === fromId) e[k] = intoId;
    if (e.log) e.log = e.log.map(l => (l.by === fromId ? { ...l, by: intoId } : l));
    const ids = [...Object.keys(e.paidBy || {}), ...Object.keys(e.owed || {})];
    if (e.type === 'payment' && ids.every(id => id === intoId)) e.deleted = true;  // a payment between the two copies
    if (JSON.stringify(e) !== before) { e.updatedAt = now(); touch('entry', e.id); }
  }
  if (!b.upi && a.upi) b.upi = a.upi;
  if (!b.email && !b.userId && a.email && !a.userId) b.email = a.email;
  b.updatedAt = now(); touch('member', b.id);
  Object.assign(a, { deleted: true, updatedAt: now() });
  touch('member', a.id);
  save();
  return { ok: true };
}

export function updateMember(id, patch) {
  Object.assign(state.members[id], patch, { updatedAt: now() });
  touch('member', id);
  save();
}

/** Remove someone: only if they have no expenses, otherwise they're marked as left (history stays right). */
export function removeMember(id) {
  const m = state.members[id];
  const used = Object.values(state.entries).some(e => !e.deleted && e.groupId === m.groupId && ((e.paidBy || {})[id] || (e.owed || {})[id]));
  if (used) {
    const bal = groupBalances(m.groupId)[id] || 0;
    if (bal !== 0) return { error: `${m.name} still has a balance. Settle up first.`, balance: bal };
    Object.assign(m, { left: true, updatedAt: now() });
  } else Object.assign(m, { deleted: true, updatedAt: now() });
  touch('member', id);
  save();
  return { ok: true };
}

/** Undo a removal. */
export function restoreMember(id) {
  Object.assign(state.members[id], { left: false, deleted: false, updatedAt: now() });
  touch('member', id);
  save();
}

/** Leave a group yourself (only when you're settled up). */
export function leaveGroup(gid) {
  const me = myMemberId(gid);
  if (!me) return { error: 'You are not in this group' };
  const bal = groupBalances(gid)[me] || 0;
  if (bal !== 0) return { error: bal > 0 ? 'People still owe you money here. Settle up first.' : 'You still owe money here. Settle up first.' };
  Object.assign(state.members[me], { left: true, updatedAt: now() });
  touch('member', me);
  if (state.settings.lastGroup === gid) delete state.settings.lastGroup;
  save();
  return { ok: true };
}

/** Your private group for personal spending (created on first use). */
export function personalGroup() {
  let g = liveGroups('personal')[0];
  if (!g) g = createGroup({ name: 'Personal', kind: 'personal' });
  return g;
}

/** The hidden 1:1 group with a friend, found by name (or user id), created if needed. */
export function findDirect(name, userId = null) {
  const key = norm(name);
  for (const g of liveGroups('direct')) {
    const other = groupMembers(g.id).find(m => m.id !== state.me[g.id]);
    if (other && ((userId && other.userId === userId) || norm(other.name) === key)) return g;
  }
  return null;
}
export function directGroupWith(name, userId = null) {
  const found = findDirect(name, userId);
  if (found) return found;
  const g = createGroup({ name: String(name).trim(), kind: 'direct', people: [name] });
  if (userId) { const o = groupMembers(g.id).find(m => m.id !== state.me[g.id]); if (o) o.userId = userId; }
  return g;
}
const norm = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

/* ------------------------------ Expenses ------------------------------ */

/**
 * Create or update an expense / payment. `draft` holds the user's inputs:
 *   { id?, groupId, type, desc, category, date, amount (paise, in `currency`), currency, rate, payers: {memberId: paise} | payerId, split: {mode, parts, items}, note, source }
 * Works out `paidBy` and `owed` in the group's currency.
 */
export const LOG_MAX = 30;
const sameMap = (a, b) => JSON.stringify(Object.entries(a || {}).sort()) === JSON.stringify(Object.entries(b || {}).sort());
/** Before → after for one edit. Shares and payers are kept by member id (names are looked up when shown). */
export function entryChanges(p, e) {
  const c = [];
  if (p.amount !== e.amount || (p.currency || '') !== (e.currency || '')) c.push({ k: 'amount', a: p.amount, b: e.amount, ca: p.currency, cb: e.currency });
  for (const k of ['desc', 'category', 'date', 'note']) if ((p[k] || '') !== (e[k] || '')) c.push({ k, a: String(p[k] || '').slice(0, 80), b: String(e[k] || '').slice(0, 80) });
  if ((p.split?.mode || '') !== (e.split?.mode || '')) c.push({ k: 'mode', a: p.split?.mode || '', b: e.split?.mode || '' });
  // who paid: a different person, or (with several payers) different amounts; one payer's amount just follows the total
  const pa = Object.keys(p.paidBy || {}), pb = Object.keys(e.paidBy || {});
  const payersChanged = pa.length > 1 || pb.length > 1 ? !sameMap(p.paidBy, e.paidBy) : pa[0] !== pb[0];
  if (payersChanged) c.push({ k: 'paidBy', a: p.paidBy || {}, b: e.paidBy || {} });
  if (!sameMap(p.owed, e.owed)) c.push({ k: 'owed', a: p.owed || {}, b: e.owed || {} });
  return c;
}

/** A friend's edit from an app version that didn't record details: work them out from the copy we had. */
export function fillChanges(old, e) {
  const last = e.log?.at(-1);
  if (!old || old.deleted || e.deleted || last?.what !== 'edited' || last.changes) return e;
  if (!old.log?.length || e.log.at(-2)?.at !== old.log.at(-1).at) return e;   // we missed an edit in between: can't tell them apart
  return { ...e, log: [...e.log.slice(0, -1), { ...last, changes: entryChanges(old, e) }] };
}

export function saveEntry(draft) {
  const g = state.groups[draft.groupId];
  if (!g) return { error: 'Pick a group' };
  const amount = Math.round(draft.amount || 0);
  if (amount <= 0) return { error: 'Enter an amount' };
  const currency = draft.currency || g.currency;
  const rate = currency === g.currency ? 1 : Number(draft.rate) || 0;
  if (rate <= 0) return { error: `Enter the ${currency} → ${g.currency} rate` };

  let paidOrig;
  if (draft.payers && Object.keys(draft.payers).length > 1) {
    paidOrig = Object.fromEntries(Object.entries(draft.payers).filter(([, v]) => v > 0));
    const sum = Object.values(paidOrig).reduce((s, v) => s + v, 0);
    if (sum !== amount) return { error: 'What each person paid must add up to the total' };
  } else {
    const payer = draft.payerId || (draft.payers && Object.keys(draft.payers)[0]) || state.me[g.id];
    paidOrig = { [payer]: amount };
  }
  let owedOrig;
  if (draft.type === 'payment') owedOrig = draft.owed;
  else {
    const r = computeOwed(amount, draft.split);
    if (r.error) return r;
    owedOrig = r.owed;
  }
  const paidBy = convert(paidOrig, rate);
  const owed = convert(owedOrig, rate);

  const prev = draft.id && state.entries[draft.id];
  const me = state.me[g.id];
  const e = {
    ...(prev || {}),
    id: prev ? prev.id : uid(),
    groupId: g.id, type: draft.type || 'expense',
    desc: String(draft.desc || '').trim().slice(0, 80) || (draft.type === 'payment' ? 'Payment' : 'Expense'),
    category: draft.category || 'other', date: draft.date, amount, currency, rate,
    paidBy, owed, split: draft.type === 'payment' ? null : draft.split, note: String(draft.note || '').slice(0, 500),
    source: prev ? prev.source : draft.source || 'manual',
    createdBy: prev ? prev.createdBy : me, createdAt: prev ? prev.createdAt : now(),
    updatedAt: now(), updatedBy: me, deleted: false,
  };
  // History: what changed in each edit (amount, title, who paid, shares…), shown on the entry
  const changes = prev && !prev.deleted ? entryChanges(prev, e) : [];
  e.log = prev && !prev.deleted && !changes.length ? (prev.log || [])   // saved without changing anything
    : [...(prev?.log || []), { at: now(), by: me, what: prev ? (prev.deleted ? 'restored' : 'edited') : 'added', ...(changes.length ? { changes } : {}) }].slice(-LOG_MAX);
  // A previous group (moved to another group): the old row must disappear there too.
  if (prev && prev.groupId !== g.id) { /* group can't change after creation; UI prevents it */ }
  state.entries[e.id] = e;
  touch('entry', e.id);
  save();
  return { entry: e };
}

export function deleteEntry(id) {
  const e = state.entries[id];
  if (!e) return;
  e.deleted = true;
  e.updatedAt = now();
  e.updatedBy = state.me[e.groupId];
  e.log = [...(e.log || []), { at: now(), by: e.updatedBy, what: 'deleted' }].slice(-LOG_MAX);
  touch('entry', id);
  save();
}
export function restoreEntry(id) {
  const e = state.entries[id];
  if (!e) return;
  e.deleted = false;
  e.updatedAt = now();
  e.updatedBy = state.me[e.groupId];
  e.log = [...(e.log || []), { at: now(), by: e.updatedBy, what: 'restored' }].slice(-LOG_MAX);
  touch('entry', id);
  save();
}

/** Record that `from` paid `to` (settling up). */
export function recordPayment(gid, from, to, amount, method = 'cash') {
  return saveEntry({
    groupId: gid, type: 'payment', desc: method === 'upi' ? 'Paid via UPI' : 'Payment', category: 'payment',
    date: today(), amount, payerId: from, owed: { [to]: amount }, source: method,
  });
}

export const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/* ------------------------------ Numbers ------------------------------ */

export const groupEntries = (gid, { withDeleted = false } = {}) =>
  Object.values(state.entries).filter(e => e.groupId === gid && (withDeleted || !e.deleted))
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.createdAt - a.createdAt);

export function groupBalances(gid) {
  return balances(groupEntries(gid), groupMembers(gid, { includeLeft: true }).map(m => m.id));
}

/** Suggested payments for a group (simplified or direct, per the group's setting). */
export function groupPlan(gid) {
  const g = state.groups[gid];
  return g && g.simplify === false ? pairwise(groupEntries(gid)) : simplify(groupBalances(gid));
}

export function groupTotal(gid) {
  return groupEntries(gid).filter(e => e.type === 'expense').reduce((s, e) => s + Object.values(e.owed).reduce((a, b) => a + b, 0), 0);
}

/** Expenses that make up one person's balance in a group ("show the working"). */
export function balanceBreakdown(gid, memberId) {
  return groupEntries(gid).map(e => ({ e, net: ((e.paidBy || {})[memberId] || 0) - ((e.owed || {})[memberId] || 0) })).filter(x => x.net);
}

/** Everyone you share money with, across all groups and 1:1s, with the net per group.
 *  [{ key, name, total, groups: [{ gid, memberId, amount }] }]  amount > 0 = they owe you. */
export function friends() {
  const out = new Map();
  for (const g of liveGroups()) {
    if (g.kind === 'personal') continue;
    const me = state.me[g.id];
    if (!me) continue;
    const mems = groupMembers(g.id, { includeLeft: true });
    for (const m of mems) if (m.id !== me) bucket(out, m).seen = true;
    for (const p of groupPlan(g.id)) {
      if (p.from !== me && p.to !== me) continue;
      const other = state.members[p.from === me ? p.to : p.from];
      if (!other) continue;
      const amt = p.to === me ? p.amount : -p.amount;
      const b = bucket(out, other);
      if (g.currency === 'INR') b.total += amt;
      else b.other[g.currency] = (b.other[g.currency] || 0) + amt;
      b.groups.push({ gid: g.id, memberId: other.id, amount: amt, currency: g.currency });
    }
  }
  return [...out.values()].sort((a, b) => Math.abs(b.total) - Math.abs(a.total) || a.name.localeCompare(b.name));
}
function bucket(map, m) {
  const key = m.userId || norm(m.name);
  if (!map.has(key)) map.set(key, { key, name: m.name, userId: m.userId, upi: m.upi, total: 0, other: {}, groups: [] });
  const b = map.get(key);
  if (!b.upi && m.upi) b.upi = m.upi;
  return b;
}

/** Your spending between two dates (inclusive, 'YYYY-MM-DD'): personal spends + your share of group bills. In INR only. */
export function mySpending(from, to) {
  const rows = [];
  for (const e of Object.values(state.entries)) {
    if (e.deleted || e.type !== 'expense' || e.date < from || e.date > to) continue;
    const g = state.groups[e.groupId];
    if (!g || g.deleted || g.currency !== 'INR') continue;
    const share = shareOf(e, state.me[g.id]);
    if (share) rows.push({ e, g, share });
  }
  rows.sort((a, b) => b.e.date.localeCompare(a.e.date) || b.e.createdAt - a.e.createdAt);
  const byCat = {}, byGroup = {};
  let total = 0;
  for (const r of rows) {
    total += r.share;
    byCat[r.e.category] = (byCat[r.e.category] || 0) + r.share;
    const gk = r.g.kind === 'personal' ? 'personal' : r.g.id;
    byGroup[gk] = (byGroup[gk] || 0) + r.share;
  }
  return { total, rows, byCat, byGroup };
}

/** Recent changes across all your groups, newest first. */
export function activity(limit = 50) {
  const items = [];
  for (const e of Object.values(state.entries)) {
    const g = state.groups[e.groupId];
    if (!g || g.deleted || iLeft(g.id)) continue;
    const last = (e.log || [])[e.log.length - 1] || { at: e.updatedAt, by: e.updatedBy, what: 'added' };
    items.push({ e, g, ...last });
  }
  return items.sort((a, b) => b.at - a.at).slice(0, limit);
}

/* ------------------------------ Capture inbox ------------------------------ */

/** Add captured text (bank SMS, UPI share…). Returns the item, or null if it isn't a payment / is a duplicate. */
export function addToInbox(text, source = 'paste', at = now()) {
  const parsed = parseBankText(text);
  if (!parsed || parsed.direction !== 'debit') return null;
  const dup = Object.values(state.inbox).find(i =>
    (parsed.ref && i.parsed?.ref === parsed.ref) || (i.text === text && Math.abs(i.at - at) < 86400000));
  if (dup) return null;
  // The same payment already came in from a screenshot of the UPI app (each one explains only one SMS)
  const shot = Object.values(state.inbox).find(i => i.source === 'screenshot' && !i.sms && at <= i.at && i.parsed.amount === parsed.amount && i.parsed.date === parsed.date &&
    (!parsed.payee || payeeKey(prettyPayee(parsed.payee)) === payeeKey(i.parsed.payee)));
  if (shot) { shot.sms = parsed.ref || true; save(); return null; }
  const rule = parsed.payee && state.payees[payeeKey(parsed.payee)];
  const item = { id: uid(), text: String(text).slice(0, 1000), source, at, status: 'new', parsed, entryId: null };
  if (rule && rule.action === 'ignore') item.status = 'ignored';
  state.inbox[item.id] = item;
  if (rule && rule.action === 'mine') fileAsMine(item.id, rule.category, { auto: true });
  save();
  return item;
}
export const payeeKey = p => norm(String(p).replace(/@.*/, ''));
export const inboxItems = (status = 'new') => Object.values(state.inbox).filter(i => i.status === status).sort((a, b) => b.at - a.at);

/** "Mine": a personal expense, optionally remembered for this payee. */
export function fileAsMine(id, category, { remember = false, auto = false } = {}) {
  const item = state.inbox[id];
  const g = personalGroup();
  const p = item.parsed;
  const r = saveEntry({
    groupId: g.id, type: 'expense', desc: prettyPayee(p.payee) || 'Payment', category: category || p.category,
    date: p.date, amount: p.amount, split: { mode: 'equal', parts: { [state.me[g.id]]: 1 } }, source: auto ? 'auto' : 'sms',
  });
  if (r.entry) Object.assign(item, { status: 'done', entryId: r.entry.id, auto });
  if (remember && p.payee) state.payees[payeeKey(p.payee)] = { action: 'mine', category: category || p.category };
  save();
  return r;
}
export function ignoreInbox(id, { remember = false } = {}) {
  const item = state.inbox[id];
  item.status = 'ignored';
  if (remember && item.parsed.payee) state.payees[payeeKey(item.parsed.payee)] = { action: 'ignore' };
  save();
}
/** Every payment of mine the app knows about, to spot duplicates in a screenshot: [{ amount, date, label }] */
export function knownPayments() {
  const out = [], linked = new Set();
  for (const i of Object.values(state.inbox)) {
    if (!i.parsed?.amount) continue;
    if (i.entryId) {
      linked.add(i.entryId);
      if (state.entries[i.entryId]?.deleted) continue;   // you deleted it: can be added again
    }
    out.push({ amount: i.parsed.amount, date: i.parsed.date, label: prettyPayee(i.parsed.payee) || 'Payment' });
  }
  for (const e of Object.values(state.entries)) {
    const g = state.groups[e.groupId];
    if (e.deleted || !g || g.deleted || g.currency !== 'INR' || linked.has(e.id)) continue;
    const paid = e.paidBy[state.me[g.id]];
    if (paid) out.push({ amount: paid, date: e.date, label: e.type === 'payment' ? memberName(Object.keys(e.owed)[0]) : e.desc });
  }
  return out;
}
/** Checked rows from a screenshot: "mine" is saved as an expense, "ignore" is remembered as sorted, the rest wait in the inbox. */
export function importPayments(list) {
  const n = { items: [], mine: 0, waiting: 0, ignored: 0 };
  const t = now();
  list.forEach((r, k) => {
    const payee = String(r.payee || '').trim();
    const item = { id: uid(), text: '', source: 'screenshot', at: t - k, status: r.choice === 'ignore' ? 'ignored' : 'new', entryId: null,
      parsed: { amount: r.amount, direction: 'debit', payee, date: r.date, ref: null, account: null, category: r.category || guessCategory(payee), person: !!payee && isPersonLike(payee) } };
    state.inbox[item.id] = item;
    n.items.push(item.id);
    if (r.choice === 'mine' && !fileAsMine(item.id).error) n.mine++;
    else if (r.choice === 'ignore') n.ignored++;
    else n.waiting++;
  });
  save();
  return n;
}
export function undoImport(ids) {
  for (const id of ids) {
    const i = state.inbox[id];
    if (i?.entryId) deleteEntry(i.entryId);
    delete state.inbox[id];
  }
  save();
}
export function markInboxDone(id, entryId) { Object.assign(state.inbox[id], { status: 'done', entryId }); save(); }

/** "SWIGGY LIMITED" → "Swiggy", "rahul.sharma@okaxis" → "Rahul Sharma" */
export function prettyPayee(p) {
  if (!p) return '';
  let s = String(p).replace(/@.*/, '').replace(/[._-]+/g, ' ').replace(/\b(ltd|limited|pvt|private|india|llp)\b/gi, '').replace(/\d{6,}/g, '').trim();
  if (!s) return String(p);
  return s.toLowerCase().replace(/\b\p{L}/gu, c => c.toUpperCase()).slice(0, 40);
}
