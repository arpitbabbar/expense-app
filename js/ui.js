// Small UI helpers shared by every screen: escaping, the bottom sheet, toast, Undo bar.
import { icon } from './icons.js';
import { formatMoney } from './money.js';
export { icon };

/** Escape text for HTML. */
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const money = (p, cur = 'INR', o) => formatMoney(p, cur, o);
export const $ = sel => document.querySelector(sel);

/* ---------- bottom sheet ---------- */
let onClose = null;
export function openSheet(html, { onClose: cb = null, wide = false, locked = false } = {}) {
  const m = $('#modal');
  $('#modal-body').innerHTML = html;
  m.classList.remove('hidden');
  m.classList.toggle('locked', locked);   // locked: only the sheet's own button closes it (welcome)
  m.querySelector('.modal-sheet').classList.toggle('wide', wide);
  document.body.classList.add('no-scroll');
  onClose = cb;
}
export function updateSheet(html) { $('#modal-body').innerHTML = html; }
export function closeSheet() {
  $('#modal').classList.add('hidden');
  $('#modal-body').innerHTML = '';
  document.body.classList.remove('no-scroll');
  const cb = onClose; onClose = null;
  if (cb) cb();
}
export const sheetOpen = () => !$('#modal').classList.contains('hidden');
export const sheetLocked = () => sheetOpen() && $('#modal').classList.contains('locked');

/* ---------- toast + undo ---------- */
let toastTimer, toastId = 0;
/** Short message at the top. `{ loading: true }` keeps it up with a spinner until the returned function is called. */
export function toast(msg, { loading = false, ms = 2400 } = {}) {
  const t = $('#toast');
  const id = ++toastId;
  t.innerHTML = (loading ? '<span class="spinner"></span>' : '') + esc(msg);
  t.classList.add('show');
  clearTimeout(toastTimer);
  const hide = () => { if (id === toastId) t.classList.remove('show'); };
  if (!loading) toastTimer = setTimeout(hide, ms);
  return hide;
}

/** While `promise` runs: the button shows a spinner (and `data-busy` text if it has one), and can't be tapped again. */
export function busy(el, promise) {
  if (!el || !promise?.then) return promise;
  const html = el.innerHTML;
  el.classList.add('is-busy'); el.disabled = true; el.setAttribute('aria-busy', 'true');
  el.innerHTML = '<span class="spinner"></span>' + (el.dataset.busy ? esc(el.dataset.busy) : html);
  const done = () => { if (!el.isConnected) return; el.classList.remove('is-busy'); el.disabled = false; el.removeAttribute('aria-busy'); el.innerHTML = html; };
  promise.then(done, done);
  return promise;
}
let undoTimer, undoFn;
export function undoBar(msg, fn) {
  const s = $('#snackbar');
  s.innerHTML = `<span>${esc(msg)}</span><button data-action="undo">${icon('undo-2')} Undo</button>`;
  s.classList.remove('hidden');
  undoFn = fn;
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndo, 6000);
}
export function hideUndo() { $('#snackbar').classList.add('hidden'); undoFn = null; }
export function runUndo() { const f = undoFn; hideUndo(); if (f) f(); }

/* ---------- bits ---------- */
const PALETTE = ['#f97316', '#3b82f6', '#ec4899', '#a855f7', '#14b8a6', '#eab308', '#ef4444', '#22c55e', '#06b6d4', '#8b5cf6'];
export function avatar(name, { you = false, size = '' } = {}) {
  const n = String(name || '?').trim();
  const initials = n.split(/\s+/).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
  let h = 0; for (const c of n.toLowerCase()) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return `<span class="avatar ${size} ${you ? 'you' : ''}" style="--av:${PALETTE[h % PALETTE.length]}">${esc(initials)}</span>`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function niceDate(iso, { year = false } = {}) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(); const today = isoOf(t);
  const yest = isoOf(new Date(t.getFullYear(), t.getMonth(), t.getDate() - 1));
  if (iso === today) return 'Today';
  if (iso === yest) return 'Yesterday';
  return `${d} ${MONTHS[m - 1]}${year || y !== t.getFullYear() ? ' ' + y : ''}`;
}
export const isoOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const monthName = (y, m) => `${['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m]} ${y}`;
export function ago(ms) {
  const s = (Date.now() - ms) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return niceDate(isoOf(new Date(ms)));
}

/** "4,250.5" / "4250" → paise (null if not a number) */
export function parseAmountInput(v) {
  const s = String(v ?? '').replace(/[,\s₹]/g, '');
  if (!s) return null;
  // allow simple sums like 120+80
  if (/^[\d.+\-*/()]+$/.test(s) && /[+\-*/]/.test(s.slice(1))) {
    try { const n = Function(`"use strict";return (${s})`)(); return Number.isFinite(n) ? Math.round(n * 100) : null; } catch (e) { return null; }
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? Math.round(n * 100) : null;
}
export const rupees = p => (p == null ? '' : String(Math.round(p) / 100));
