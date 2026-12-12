// Bring a group over from Splitwise, and export a group as CSV (same layout as Splitwise's,
// so it opens in Excel / Google Sheets and can be imported back).
//
// Splitwise's group export: Date,Description,Category,Cost,Currency,<one column per person>
// Each person's column is their NET for that row (paid − share). Payments have Category "Payment".
// The last line ("Total balance") is skipped; balances come out the same because every row is rebuilt exactly.
import * as S from './store.js';
import { guessCategory } from './parser.js';

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}

const SW_CATS = { 'dining out': 'food', 'food and drink': 'food', liquor: 'food', groceries: 'groceries', 'taxi': 'travel', 'bus/train': 'travel', plane: 'travel', car: 'travel', gas: 'travel', parking: 'travel', hotel: 'stay', rent: 'home', electricity: 'home', 'tv/phone/internet': 'home', utilities: 'home', water: 'home', 'household supplies': 'home', movies: 'fun', entertainment: 'fun', games: 'fun', music: 'fun', sports: 'fun', clothing: 'shopping', gifts: 'shopping', electronics: 'shopping', medical: 'health', insurance: 'health' };

/**
 * Rebuild who paid and who owed from the nets of one row (in paise), keeping every balance exact.
 * One person up: they paid the whole cost and owed (cost − their net). Otherwise: the ups paid their nets, the downs owed theirs.
 */
export function rebuild(cost, nets) {
  const ups = Object.entries(nets).filter(([, v]) => v > 0);
  const downs = Object.entries(nets).filter(([, v]) => v < 0);
  if (ups.length === 1 && cost >= ups[0][1]) {
    const [p, n] = ups[0];
    const owed = Object.fromEntries(downs.map(([k, v]) => [k, -v]));
    if (cost - n > 0) owed[p] = cost - n;
    return { paidBy: { [p]: cost }, owed, amount: cost };
  }
  return { paidBy: Object.fromEntries(ups), owed: Object.fromEntries(downs.map(([k, v]) => [k, -v])), amount: ups.reduce((s, [, v]) => s + v, 0) };
}

export function importSplitwiseCsv(text, groupName = 'Imported group', pickMe = names => {
  const mine = S.myName().toLowerCase().split(' ')[0];
  const guess = names.findIndex(n => n.toLowerCase().split(' ')[0] === mine);
  if (guess >= 0) return guess;
  const ans = prompt(`Which one is you?\n${names.map((n, i) => `${i + 1}. ${n}`).join('\n')}`, '1');
  return Math.max(0, Math.min(names.length - 1, (parseInt(ans, 10) || 1) - 1));
}) {
  const rows = parseCsv(text.replace(/^﻿/, ''));
  const head = rows[0] || [];
  if (!/^date$/i.test(head[0]?.trim()) || !/cost/i.test(head[3] || '')) return { error: 'This doesn\'t look like a Splitwise export (first row should start with Date,Description,Category,Cost)' };
  const names = head.slice(5).map(s => s.trim()).filter(Boolean);
  if (!names.length) return { error: 'No people found in the file' };
  const meIdx = pickMe(names);
  const currency = (rows[1] && /^[A-Z]{3}$/.test(rows[1][4]) ? rows[1][4] : 'INR');
  const others = names.filter((_, i) => i !== meIdx);
  const g = S.createGroup({ name: groupName.slice(0, 40) || 'Imported group', currency, people: others });
  const ids = names.map((n, i) => (i === meIdx ? S.myMemberId(g.id) : S.groupMembers(g.id).find(m => m.name === n.slice(0, 30) && m.id !== S.myMemberId(g.id))?.id));
  let count = 0;
  for (const r of rows.slice(1)) {
    if (/total balance/i.test(r[1] || '') || !/^\d{4}-\d{2}-\d{2}/.test(r[0] || '')) continue;
    const cost = Math.round(parseFloat(r[3]) * 100);
    const nets = {};
    names.forEach((_, i) => { const v = Math.round(parseFloat(r[5 + i] || '0') * 100); if (v) nets[ids[i]] = v; });
    if (!Object.keys(nets).length) continue;
    const sum = Object.values(nets).reduce((a, b) => a + b, 0);
    if (Math.abs(sum) > 0) { const k = Object.keys(nets)[0]; nets[k] -= sum; } // fix rounding in the file
    const { paidBy, owed, amount } = rebuild(cost || 0, nets);
    const isPay = /^payment$/i.test((r[2] || '').trim());
    const e = {
      id: S.uid(), groupId: g.id, type: isPay ? 'payment' : 'expense', desc: (r[1] || '').trim().slice(0, 80) || 'Expense',
      category: isPay ? 'payment' : SW_CATS[(r[2] || '').trim().toLowerCase()] || guessCategory(r[1] || ''),
      date: r[0].slice(0, 10), amount, currency: g.currency, rate: 1, paidBy, owed,
      split: isPay ? null : { mode: 'exact', parts: { ...owed } }, note: '', source: 'splitwise',
      createdBy: S.myMemberId(g.id), createdAt: Date.now(), updatedAt: Date.now(), updatedBy: S.myMemberId(g.id), deleted: false,
      log: [{ at: Date.now(), by: S.myMemberId(g.id), what: 'imported' }],
    };
    S.state.entries[e.id] = e;
    S.state.dirty[`entry|${e.id}`] = Date.now();
    count++;
  }
  S.save();
  return { groupId: g.id, count };
}

const csvCell = v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const r2 = p => (p / 100).toFixed(2);

export function exportGroupCsv(gid) {
  const g = S.state.groups[gid];
  const ms = S.groupMembers(gid, { includeLeft: true });
  const lines = [['Date', 'Description', 'Category', 'Cost', 'Currency', ...ms.map(m => m.name)].map(csvCell).join(',')];
  const entries = S.groupEntries(gid).slice().reverse();
  for (const e of entries) {
    const cost = e.type === 'payment' ? Object.values(e.paidBy)[0] : Object.values(e.owed).reduce((a, b) => a + b, 0);
    lines.push([e.date, e.desc, e.type === 'payment' ? 'Payment' : e.category, r2(cost), g.currency,
      ...ms.map(m => r2((e.paidBy[m.id] || 0) - (e.owed[m.id] || 0)))].map(csvCell).join(','));
  }
  const bal = S.groupBalances(gid);
  lines.push('');
  lines.push([S.today(), 'Total balance', '', '', g.currency, ...ms.map(m => r2(bal[m.id] || 0))].map(csvCell).join(','));
  return lines.join('\n') + '\n';
}
