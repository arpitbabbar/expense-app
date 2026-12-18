// Settling up: pay with any UPI app (amount filled in), mark as paid, or send a friendly reminder.
import * as S from './store.js';
import { esc, icon, money, openSheet, updateSheet, closeSheet, toast, avatar, parseAmountInput, rupees, $ } from './ui.js';
import { APP_NAME } from './config.js';

let s = null; // { gid, from, to, amount }

export const validUpi = v => /^[\w.\-]{2,256}@[a-zA-Z][a-zA-Z0-9]{1,64}$/.test(String(v || '').trim());

/** upi://pay link that opens GPay / PhonePe / Paytm / BHIM with everything filled in. */
export function upiLink({ vpa, name, amount, note }) {
  const q = new URLSearchParams({ pa: vpa.trim(), pn: name || 'Friend', am: (amount / 100).toFixed(2), cu: 'INR', tn: (note || APP_NAME).slice(0, 50) });
  return 'upi://pay?' + q.toString().replace(/\+/g, '%20');
}

export function reminderText({ name, amount, currency, groupName, myUpi }) {
  const first = String(name).split(' ')[0];
  return `Hey ${first}! Settling up ${groupName ? `for ${groupName} ` : ''}🙂 You owe me ${money(amount, currency)}.` +
    (myUpi && currency === 'INR' ? ` My UPI: ${myUpi}` : '') + ` (sent from ${APP_NAME})`;
}
export const whatsappLink = text => 'https://wa.me/?text=' + encodeURIComponent(text);

export function openSettle({ gid, from, to, amount, paid = null }) {
  const me = S.myMemberId(gid);
  if (!from && !to) return;
  s = { gid, from: from || me, to: to || me, amount, paid };
  openSheet(render(), { onClose: () => { s = null; } });
}

function render() {
  const g = S.state.groups[s.gid];
  const me = S.myMemberId(s.gid);
  const from = S.state.members[s.from], to = S.state.members[s.to];
  const iPay = s.from === me, theyPay = s.to === me;
  const inr = g.currency === 'INR';
  const upi = to?.upi || (s.to === me ? S.state.profile.upi : '');
  return `
  <div class="sheet-head"><h2>Settle up</h2></div>
  <p class="muted small">${esc(g.kind === 'direct' ? 'Between you two' : g.name)}</p>
  <div class="settle-pair">
    <div>${avatar(from?.name, { you: iPay, size: 'lg' })}<span>${esc(S.memberName(s.from))}</span></div>
    <div class="arrow">${icon('arrow-right')}<small>pays</small></div>
    <div>${avatar(to?.name, { you: theyPay, size: 'lg' })}<span>${esc(S.memberName(s.to))}</span></div>
  </div>
  <div class="amount-row center"><span class="cur-btn static">${inr ? '₹' : esc(g.currency)}</span>
    <input class="amount-input" inputmode="decimal" id="st-amount" value="${esc(rupees(s.amount))}"></div>

  ${iPay && inr ? (upi && validUpi(upi)
    ? `<a class="btn primary block" id="st-upi" href="${esc(upiLink({ vpa: upi, name: to.name, amount: s.amount, note: `${APP_NAME} ${g.kind === 'direct' ? '' : g.name}`.trim() }))}" data-action="st-upi-tap">${icon('smartphone')} Pay ${money(s.amount)} with UPI</a>
       <p class="muted small center">Opens GPay / PhonePe / Paytm with the amount filled in. Come back and tap <b>Mark as paid</b>.</p>`
    : `<label class="field">${esc(to.name)}'s UPI ID (ask once, saved for next time)
         <input id="st-upi-id" placeholder="name@okhdfcbank" autocapitalize="off" autocomplete="off" spellcheck="false"></label>
       <button class="btn small" data-action="st-save-upi">${icon('check')} Save UPI ID</button>`) : ''}

  <div class="btn-row stack">
    <button class="btn ${iPay && upi ? '' : 'primary'} block" data-action="st-paid">${icon('circle-check')} ${theyPay ? 'Mark as received' : 'Mark as paid'}</button>
    ${theyPay ? `<a class="btn block" target="_blank" rel="noopener" href="${esc(whatsappLink(reminderText({ name: from.name, amount: s.amount, currency: g.currency, groupName: g.kind === 'group' ? g.name : '', myUpi: S.state.profile.upi })))}">${icon('message-circle')} Remind on WhatsApp</a>` : ''}
  </div>
  ${theyPay && !S.state.profile.upi && inr ? `<p class="muted small">Tip: add your UPI ID in Settings so reminders include it and friends can pay you in one tap.</p>` : ''}`;
}

export function onInput(el) {
  if (!s || el.id !== 'st-amount') return false;
  const v = parseAmountInput(el.value);
  if (v) {
    s.amount = v;
    const a = $('#st-upi');
    const g = S.state.groups[s.gid], to = S.state.members[s.to];
    if (a) {
      a.href = upiLink({ vpa: to.upi, name: to.name, amount: v, note: `${APP_NAME} ${g.name}` });
      a.innerHTML = `${icon('smartphone')} Pay ${money(v)} with UPI`;
    }
  }
  return true;
}

export const actions = {
  'st-paid': () => {
    if (!s.amount || s.amount <= 0) return toast('Enter an amount');
    const r = S.recordPayment(s.gid, s.from, s.to, s.amount, s.usedUpi ? 'upi' : 'cash');
    if (r.error) return toast(r.error);
    const cb = s.paid;
    closeSheet();
    if (cb) cb(r.entry);
    toast('Settled ✓');
  },
  'st-upi-tap': () => { if (s) s.usedUpi = true; },
  'st-save-upi': () => {
    const v = $('#st-upi-id').value.trim();
    if (!validUpi(v)) return toast('That doesn\'t look like a UPI ID (name@bank)');
    // save it on this person everywhere they appear
    const name = S.state.members[s.to].name.toLowerCase();
    const uid = S.state.members[s.to].userId;
    for (const m of Object.values(S.state.members)) {
      if ((uid && m.userId === uid) || m.id === s.to || (!m.userId && m.name.toLowerCase() === name && !m.upi)) S.updateMember(m.id, { upi: v });
    }
    updateSheet(render());
  },
};
