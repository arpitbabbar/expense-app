// Many payments from screenshots of a UPI app's history (GPay, PhonePe, Paytm…):
// pictures → AI helper reads every row → rows seen twice or already in the app are unticked → you check → saved.
import * as S from './store.js';
import { guessCategory } from './parser.js';
import { esc, icon, openSheet, closeSheet, toast, undoBar, parseAmountInput, rupees } from './ui.js';
import { aiAvailable } from './ai.js';
import { cloud } from './cloud.js';

const MAX_FILES = 10, MAX_PARTS = 15;

/* ------------------------------ Matching (pure, tested) ------------------------------ */

const words = s => S.prettyPayee(s).toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** "SWIGGY LIMITED" ~ "Swiggy", "Rahul Sha…" ~ "Rahul Sharma" */
export function similarName(a, b) {
  const x = words(a), y = words(b);
  if (!x.length || !y.length) return false;
  const p = x.join(''), q = y.join('');
  if (p === q || (Math.min(p.length, q.length) >= 4 && (p.startsWith(q) || q.startsWith(p)))) return true;
  return x.some(w => w.length >= 4 && y.includes(w));
}
const dayGap = (a, b) => (a && b ? Math.abs(Date.parse(a) - Date.parse(b)) / 86400000 : 99);

/** Pictures often overlap. A row already seen in an earlier picture is a repeat; twice in the SAME picture is two payments. */
export function markRepeats(pictures) {
  const kept = [];
  const all = [];
  for (const rows of pictures) {
    const used = new Set(), fresh = [];
    for (const r of rows) {
      const twin = kept.find(k => !used.has(k) && k.direction === r.direction && k.status === r.status && similarName(k.payee, r.payee) &&
        (!k.time || !r.time || k.time === r.time) && (!r.date || !k.date || k.date === r.date) &&
        (k.amount === r.amount || !r.amount || !k.amount));
      if (twin) {
        used.add(twin);
        // cut off in one picture, whole in the other: take what's missing
        for (const f of ['amount', 'date', 'time']) if (!twin[f]) twin[f] = r[f];
      } else fresh.push(r);
      all.push({ r, repeat: !!twin });
    }
    kept.push(...fresh);
  }
  return all.map(({ r, repeat }) => { r.repeat = repeat; return r; });
}

/** Sets row.match: { sure, label } when a payment is already in the app. Each known payment can explain only one row. */
export function matchKnown(rows, known) {
  const used = new Set();
  const live = rows.filter(r => !r.repeat && r.direction !== 'in' && r.status !== 'failed' && r.amount && r.date);
  for (const r of rows) r.match = null;
  const pass = (test, sure) => {
    for (const r of live) {
      if (r.match) continue;
      const i = known.findIndex((k, n) => !used.has(n) && k.amount === r.amount && test(k, r));
      if (i >= 0) { used.add(i); r.match = { sure, label: known[i].label }; }
    }
  };
  pass((k, r) => k.date === r.date && similarName(k.label, r.payee), true);
  pass((k, r) => k.date === r.date, false);
  pass((k, r) => dayGap(k.date, r.date) <= 1 && similarName(k.label, r.payee), false);   // typed in a day late
  return rows;
}

/** Why a row starts unticked ('' = nothing wrong with it). */
export function problem(r) {
  if (r.repeat) return 'repeat';
  if (r.direction === 'in') return 'in';
  if (r.status === 'failed') return 'failed';
  if (!r.amount || !r.date) return 'incomplete';
  if (r.match) return r.match.sure ? 'have' : 'maybe';
  if (r.status === 'pending') return 'pending';
  return '';
}
const SKIPPED = ['repeat', 'in', 'failed', 'have'];   // shown under "Skipped"; the rest need your eyes

/** AI rows → our rows (paise, remembered choice). */
export function toRows(list) {
  return (Array.isArray(list) ? list : []).map(p => {
    const rule = p.payee && S.state.payees[S.payeeKey(p.payee)];
    return {
      payee: S.prettyPayee(p.payee), amount: Math.round((p.amount || 0) * 100), date: p.date || '', time: p.time || '',
      direction: p.direction === 'in' ? 'in' : 'out', status: p.status || 'ok', choice: rule ? rule.action : '', remembered: !!rule,
      category: (rule && rule.category) || guessCategory(p.payee || ''),
    };
  });
}

/* ------------------------------ Reading the pictures ------------------------------ */

/** One screenshot → JPEGs wide enough to read. Long "scrolling" screenshots are cut into overlapping parts. */
function parts(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const k = Math.min(1, 1000 / img.width), W = Math.round(img.width * k), H = Math.round(img.height * k);
      const PART = 2200, OVERLAP = 260, out = [];
      for (let y = 0; ; y += PART - OVERLAP) {
        const h = H <= PART + OVERLAP ? H : Math.min(PART, H - y);
        const c = document.createElement('canvas');
        c.width = W; c.height = h;
        c.getContext('2d').drawImage(img, 0, y / k, img.width, h / k, 0, 0, W, h);
        out.push(c.toDataURL('image/jpeg', 0.82));
        if (y + h >= H) break;
      }
      URL.revokeObjectURL(url);
      resolve(out);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('That file isn\'t a picture')); };
    img.src = url;
  });
}

let run = 0, rows = [], known = [], notes = [];

export async function readShots(fileList) {
  const files = [...fileList];
  if (!files.length) return;
  const mine = ++run;
  const live = () => mine === run && document.querySelector('.shots-wait');
  openSheet(`<div class="shots-wait"><div class="sheet-head"><h2>Reading your payments</h2></div>
    <div class="loading-block"><span class="spinner"></span><span class="scan-msg">Opening ${files.length === 1 ? 'the screenshot' : `${files.length} screenshots`}…</span></div>
    <p class="muted small" style="text-align:center">Nothing is saved until you've checked the list.</p></div>`);
  notes = files.length > MAX_FILES ? [`Only the first ${MAX_FILES} screenshots were read. Add the rest in a second go.`] : [];
  const jobs = [];
  let failed = 0, why = '';
  for (const f of files.slice(0, MAX_FILES)) {
    try { jobs.push(...await parts(f)); } catch (e) { failed++; why = e.message; }
  }
  if (jobs.length > MAX_PARTS) { jobs.length = MAX_PARTS; notes.push('These screenshots are very long, so the last part wasn\'t read. Add it in a second go.'); }
  const got = [];
  let done = 0, next = 0;
  const say = () => { const m = live() && document.querySelector('.shots-wait .scan-msg'); if (m) m.textContent = jobs.length > 1 ? `Reading… ${done} of ${jobs.length} done` : 'Reading every payment…'; };
  say();
  const worker = async () => {
    while (next < jobs.length && live()) {
      const i = next++;
      try {
        const res = await cloud.invoke('parse', { mode: 'payments', image: jobs[i], today: S.today() });
        if (!Array.isArray(res?.payments)) throw new Error('The AI helper on the server needs its update before it can read payment lists.');
        got[i] = toRows(res.payments);
      } catch (e) { failed++; why = e.message; }
      done++; say();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  if (!live()) return;   // closed while reading
  const read = got.filter(Boolean);
  if (!read.some(r => r.length)) return failMsg(failed ? why : 'No payments found. Use a screenshot of the payment history list, with names and amounts showing.');
  if (failed) notes.push(`${failed} part${failed > 1 ? 's' : ''} couldn't be read (${why}). Payments there are not in this list.`);
  known = S.knownPayments();
  rows = matchKnown(markRepeats(read), known);
  rows.forEach(r => { r.skipped = SKIPPED.includes(problem(r)); r.on = !problem(r); });
  review();
}

function failMsg(msg) {
  openSheet(`<div class="sheet-head"><h2>Couldn't read it</h2></div><p class="err">${esc(msg)}</p>
    <button class="btn primary block" data-action="shots">${icon('image')} Try other screenshots</button>`);
}

/* ------------------------------ The check screen ------------------------------ */

function why(r) {
  switch (problem(r)) {
    case 'repeat': return 'Also in another screenshot';
    case 'in': return 'Money you received. Tick only if you actually paid it';
    case 'failed': return 'Failed payment';
    case 'have': return `Already added: ${esc(r.match.label)}`;
    case 'maybe': return `<b>Maybe already added</b> as “${esc(r.match.label)}”. Tick if it's a different payment`;
    case 'incomplete': return `<b>${!r.amount ? 'Amount' : 'Date'} not readable.</b> Fill it in, then tick`;
    case 'pending': return '<b>Still pending.</b> Tick if it went through';
  }
  return r.remembered && r.choice ? `You always choose ${r.choice === 'mine' ? 'Mine' : 'Ignore'} for this` : '';
}

const CHOICES = [['mine', 'Mine'], ['split', 'Split'], ['ignore', 'Ignore']];
const rowHtml = (r, i) => `<div class="pay-row ${r.on ? '' : 'off'}" data-pay-row="${i}">
  <div class="pay-top"><input type="checkbox" class="pay-tick" data-pay="${i}" data-f="on" ${r.on ? 'checked' : ''} aria-label="Add this payment">
    <input class="pay-name" data-pay="${i}" data-f="payee" value="${esc(r.payee)}" placeholder="Who" maxlength="40" aria-label="Paid to">
    <span class="unit">₹</span><input class="num" inputmode="decimal" data-pay="${i}" data-f="amount" value="${esc(rupees(r.amount || null))}" placeholder="?" aria-label="Amount"></div>
  <div class="pay-sub"><input type="date" data-pay="${i}" data-f="date" value="${esc(r.date)}" max="${S.today()}" aria-label="Date">
    <span class="chips mini">${CHOICES.map(([k, l]) => `<button class="chip ${r.choice === k ? 'active' : ''}" data-action="pay-choice" data-i="${i}" data-v="${k}">${l}</button>`).join('')}</span></div>
  <p class="pay-why muted small">${why(r)}</p></div>`;

function review() {
  const main = rows.map((r, i) => [r, i]).filter(([r]) => !r.skipped), skip = rows.map((r, i) => [r, i]).filter(([r]) => r.skipped);
  openSheet(`<div class="sheet-head"><h2>Found ${rows.length} payment${rows.length === 1 ? '' : 's'}</h2></div>
    ${notes.map(n => `<div class="card note-warn">${icon('circle-alert')}<span class="grow">${esc(n)}</span></div>`).join('')}
    <p class="muted small">Check the amounts against your screenshot. <b>Mine</b> is saved now. <b>Split</b> and unmarked ones wait in your Inbox.</p>
    ${main.length ? `<div class="btn-row"><button class="btn small" data-action="pay-all-mine">${icon('user')} Mark the rest as mine</button></div>
      <div class="pay-list">${main.map(([r, i]) => rowHtml(r, i)).join('')}</div>` : `<p>${icon('circle-check', 'ink')} Nothing new here.</p>`}
    ${skip.length ? `<details class="pay-skipped" ${main.length ? '' : 'open'}><summary>Skipped (${skip.length}): tap to check</summary><div class="pay-list">${skip.map(([r, i]) => rowHtml(r, i)).join('')}</div></details>` : ''}
    <div class="btn-row sticky-save"><button class="btn ghost" data-action="pay-cancel">Cancel</button><button class="btn primary grow" data-action="pay-save"></button></div>`, { locked: true });
  footer();
}
function footer() {
  const b = document.querySelector('[data-action=pay-save]');
  if (!b) return;
  const n = rows.filter(r => r.on).length;
  b.disabled = !n;
  b.innerHTML = n ? `${icon('check')} Add ${n} payment${n > 1 ? 's' : ''}` : 'Nothing ticked';
}
/** Refresh one row in place (redrawing the list would lose the keyboard and taps). */
function patch(i) {
  const el = document.querySelector(`[data-pay-row="${i}"]`), r = rows[i];
  if (!el) return;
  el.classList.toggle('off', !r.on);
  el.querySelector('.pay-tick').checked = r.on;
  el.querySelector('.pay-why').innerHTML = why(r);
  el.querySelectorAll('.chip').forEach(c => c.classList.toggle('active', c.dataset.v === r.choice));
}

export function onInput(el) {
  if (el.dataset.pay === undefined) return false;
  const r = rows[+el.dataset.pay], f = el.dataset.f;
  if (!r) return true;
  if (f === 'on') { r.on = el.checked; r.touched = true; }
  else {
    if (f === 'amount') r.amount = parseAmountInput(el.value) || 0;
    else r[f] = el.value;
    matchKnown(rows, known);
    if (f !== 'payee' && !r.touched) r.on = !problem(r);   // filled in what was missing → ticked
  }
  rows.forEach((x, i) => patch(i));
  footer();
  return true;
}

export const actions = {
  shots: () => {
    if (!aiAvailable()) return toast(cloud.user() ? 'Reading screenshots needs the internet and the AI helper (Settings)' : 'Sign in first (Settings) to read screenshots');
    const inp = document.getElementById('shots-file');
    inp.value = '';
    inp.click();
  },
  'pay-choice': el => {
    const r = rows[+el.dataset.i];
    r.choice = r.choice === el.dataset.v ? '' : el.dataset.v;
    r.remembered = false;
    patch(+el.dataset.i);
  },
  'pay-all-mine': () => { rows.forEach((r, i) => { if (r.on && !r.choice) { r.choice = 'mine'; patch(i); } }); },
  'pay-cancel': () => { if (confirm('Close without adding these payments?')) { rows = []; closeSheet(); } },
  'pay-save': () => {
    const pick = rows.filter(r => r.on);
    const bad = pick.find(r => !r.amount || !r.date || r.date > S.today());
    if (bad) {
      document.querySelector(`[data-pay-row="${rows.indexOf(bad)}"]`)?.scrollIntoView({ block: 'center' });
      return toast(`${bad.payee || 'One payment'} needs ${bad.amount ? 'a valid date' : 'an amount'}`);
    }
    const { items, mine, waiting, ignored } = S.importPayments(pick);
    rows = [];
    closeSheet();
    if (waiting) location.hash = '#/inbox';
    undoBar([mine && `${mine} saved as yours`, waiting && `${waiting} in your Inbox`, ignored && `${ignored} ignored`].filter(Boolean).join(' · '), () => S.undoImport(items));
  },
};
