// The capture inbox: payments that arrived by themselves (bank SMS forwarded to your capture link,
// shared from a UPI app, or pasted) wait here. One tap each: Mine · Split · Ignore.
import * as S from './store.js';
import { CATEGORIES } from './parser.js';
import { esc, icon, money, niceDate, openSheet, updateSheet, closeSheet, toast, ago } from './ui.js';
import { openExpense } from './expense.js';
import { openSettle } from './settle.js';
import { cloud } from './cloud.js';
import { SUPABASE_URL, APP_NAME } from './config.js';

export function inboxCard() {
  const items = S.inboxItems();
  if (!items.length) return '';
  const total = items.reduce((s, i) => s + i.parsed.amount, 0);
  return `<button class="card inbox-card" data-action="nav" data-to="#/inbox">
    <span class="big-ic">${icon('inbox')}</span>
    <span class="grow"><strong>${items.length} payment${items.length > 1 ? 's' : ''} to sort</strong>
      <span class="muted small">${money(total)} · tap to file them in seconds</span></span>${icon('chevron-right')}</button>`;
}

const shotsButton = () => `<button class="set-row card" data-action="shots">${icon('image')}<span class="grow">Add from payment screenshots<small class="muted">GPay, PhonePe or Paytm history: reads every payment in it</small></span>${icon('chevron-right')}</button>`;

export function renderInbox() {
  const items = S.inboxItems();
  const done = Object.values(S.state.inbox).filter(i => i.status !== 'new').sort((a, b) => b.at - a.at).slice(0, 8);
  return `
  <div class="top-bar"><button class="icon-btn" data-action="back" aria-label="Back">${icon('arrow-left')}</button><h1>Inbox</h1>
    <button class="icon-btn small" data-action="capture-setup" aria-label="Set up auto-capture">${icon('settings')}</button></div>
  ${shotsButton()}
  ${items.length ? items.map(itemCard).join('') : `<div class="card empty">${icon('circle-check', 'xl ink')}<h2>All sorted</h2>
    <p class="muted">Payments from your bank SMS or UPI apps land here, so you never have to remember them.</p>
    <button class="btn" data-action="capture-setup">${icon('zap')} Set up auto-capture</button></div>`}
  ${done.length ? `<h3>Recently sorted</h3><div class="list">${done.map(i => `
    <div class="row-line"><span class="grow">${esc(S.prettyPayee(i.parsed.payee) || 'Payment')} · ${money(i.parsed.amount)}</span>
    <span class="muted small">${i.status === 'ignored' ? 'Ignored' : i.auto ? 'Auto: mine' : 'Filed'}</span>
    ${i.status === 'ignored' ? `<button class="btn ghost small" data-action="inbox-unignore" data-id="${i.id}">Undo</button>` : ''}</div>`).join('')}</div>` : ''}`;
}

function itemCard(i) {
  const p = i.parsed;
  const payee = S.prettyPayee(p.payee) || 'Unknown payee';
  const owe = p.person ? matchFriend(payee) : null;
  return `<div class="card inbox-item">
    <div class="ii-top"><span class="cat-ic">${icon(CATEGORIES[p.category]?.icon || 'tag')}</span>
      <span class="grow"><strong>${esc(payee)}</strong><span class="muted small">${niceDate(p.date)}${p.account ? ` · a/c ${esc(p.account)}` : ''} · ${esc(srcName(i.source))}</span></span>
      <strong class="amt">${money(p.amount)}</strong></div>
    ${owe ? `<button class="btn small block soft" data-action="inbox-settle" data-id="${i.id}" data-gid="${owe.gid}" data-mid="${owe.memberId}">${icon('handshake')} This was me paying ${esc(owe.name)} back</button>` : ''}
    <div class="btn-row three">
      <button class="btn small" data-action="inbox-mine" data-id="${i.id}">${icon('user')} Mine</button>
      <button class="btn small primary" data-action="inbox-split" data-id="${i.id}">${icon('split')} Split</button>
      <button class="btn small ghost" data-action="inbox-ignore" data-id="${i.id}">Ignore</button>
    </div>
    ${p.payee ? `<label class="remember"><input type="checkbox" data-remember="${i.id}"> Always do this for ${esc(payee)}</label>` : ''}
  </div>`;
}
const srcName = s => ({ sms: 'bank SMS', share: 'shared', paste: 'pasted', link: 'auto', shortcut: 'iPhone shortcut', screenshot: 'screenshot', telegram: 'Telegram' })[s] || s;

/** A payment to a person you owe money to is probably you settling up. */
function matchFriend(payee) {
  const first = payee.toLowerCase().split(' ')[0];
  if (first.length < 3) return null;
  for (const f of S.friends()) {
    if (f.total >= 0) continue;
    if (f.name.toLowerCase().split(' ')[0] !== first) continue;
    const g = f.groups.find(x => x.amount < 0);
    if (g) return { name: f.name, gid: g.gid, memberId: g.memberId };
  }
  return null;
}
const remembered = id => !!document.querySelector(`[data-remember="${id}"]`)?.checked;

export const actions = {
  'inbox-mine': el => {
    const id = el.dataset.id;
    const r = S.fileAsMine(id, null, { remember: remembered(id) });
    if (r.error) return toast(r.error);
    toast('Filed as yours');
  },
  'inbox-ignore': el => { S.ignoreInbox(el.dataset.id, { remember: remembered(el.dataset.id) }); toast('Ignored'); },
  'inbox-unignore': el => { S.state.inbox[el.dataset.id].status = 'new'; S.save(); },
  'inbox-split': el => {
    const i = S.state.inbox[el.dataset.id];
    const p = i.parsed;
    const lastGroup = S.state.settings.lastGroup && S.state.groups[S.state.settings.lastGroup];
    openExpense({
      amount: p.amount, desc: S.prettyPayee(p.payee), category: p.category === 'other' ? 'other' : p.category, date: p.date, source: 'sms',
      groupId: lastGroup && !lastGroup.deleted ? lastGroup.id : undefined,
      heard: `${money(p.amount)} to ${S.prettyPayee(p.payee) || 'someone'} · pick who it was for`,
    }, { saved: e => S.markInboxDone(i.id, e.id) });
  },
  'inbox-settle': el => {
    const i = S.state.inbox[el.dataset.id];
    const me = S.myMemberId(el.dataset.gid);
    openSettle({ gid: el.dataset.gid, from: me, to: el.dataset.mid, amount: i.parsed.amount, paid: e => S.markInboxDone(i.id, e.id) });
  },
  'capture-setup': () => openSheet(setupHtml()),
  'capture-make-link': async () => {
    try {
      const t = await cloud.newCaptureToken();
      S.state.settings.captureLink = `${SUPABASE_URL}/functions/v1/capture?t=${t}`;
      S.save();
      updateSheet(setupHtml());
    } catch (e) { toast(e.message); }
  },
  'capture-copy': () => {
    navigator.clipboard?.writeText(S.state.settings.captureLink).then(() => toast('Link copied'), () => toast('Copy failed: select and copy it'));
  },
  'capture-stop': async () => {
    try { await cloud.stopCapture(); delete S.state.settings.captureLink; S.save(); updateSheet(setupHtml()); toast('Capture link turned off'); }
    catch (e) { toast(e.message); }
  },
};

function setupHtml() {
  const link = S.state.settings.captureLink;
  const signedIn = cloud.configured() && cloud.user();
  return `
  <div class="sheet-head"><h2>Auto-capture payments</h2></div>
  <p class="muted">Never type an expense again: your bank's payment SMS goes straight into your Inbox. You just tap <b>Mine</b> or <b>Split</b>.</p>

  <h3>Works everywhere, no setup</h3>
  ${shotsButton()}
  <p>Copy a bank SMS or a GPay/PhonePe "paid" message and paste it into the box on Home. On Android you can also <b>Share</b> it straight to ${esc(APP_NAME)}.</p>

  <h3>Fully automatic</h3>
  ${!signedIn ? `<p class="muted">Sign in first (Settings → Account) to get your personal capture link.</p>` : link ? `
    <label class="field">Your personal capture link (keep it secret, like a password)
      <input readonly value="${esc(link)}" onclick="this.select()"></label>
    <div class="btn-row"><button class="btn small" data-action="capture-copy">${icon('copy')} Copy link</button>
      <button class="btn small ghost" data-action="capture-make-link" data-busy="Making your link…">${icon('refresh-cw')} New link</button>
      <button class="btn small danger-ghost" data-action="capture-stop" data-busy="Turning off…">Turn off</button></div>

    <details class="howto"><summary>${icon('smartphone')} iPhone (Shortcuts app, 2 minutes)</summary><ol>
      <li>Open <b>Shortcuts</b> → <b>Automation</b> → <b>+</b> → <b>Message</b>.</li>
      <li><b>Message Contains</b>: <code>debited</code>. Choose <b>Run Immediately</b> and turn off <b>Notify When Run</b>.</li>
      <li><b>New Blank Automation</b> → add the action <b>Get Contents of URL</b>. URL: paste your link. Tap <b>›</b>: Method <b>POST</b>, Request Body <b>JSON</b>, add a <b>Text</b> field with key <code>text</code> and value <b>Shortcut Input</b> (tap it → <b>Content</b>).</li>
      <li>Tap <b>▶</b> once and choose <b>Always Allow</b> (otherwise it can fail silently later).</li>
      <li>Make two more the same way for <code>Sent Rs</code> (UPI) and <code>spent</code> (cards). Done: your next bank SMS shows up in the Inbox.</li></ol>
      <p class="muted small">Tip: also make a Share-Sheet shortcut with the same action to send screenshots' text or UPI messages by hand.</p></details>

    <details class="howto"><summary>${icon('smartphone')} Android (SMS forwarder app, 3 minutes)</summary><ol>
      <li>Install an "SMS to URL / webhook forwarder" app (e.g. <b>SMS Forwarder</b> or <b>MacroDroid</b>).</li>
      <li>Rule: when an SMS arrives whose text contains <code>debited</code> or <code>Sent Rs</code> (or from your bank's sender, e.g. <code>HDFCBK</code>).</li>
      <li>Action: HTTP <b>POST</b> to your link with JSON body <code>{"text": "%message%"}</code> (the app shows the right placeholder for the SMS text).</li>
      <li>Done. Only payment messages are kept; OTPs and everything else are thrown away.</li></ol></details>
    <p class="muted small">${icon('shield-check')} Messages are kept on the server only until your phone picks them up, then deleted. OTP messages are refused.</p>`
    : `<button class="btn primary" data-action="capture-make-link" data-busy="Making your link…">${icon('link')} Make my capture link</button>`}`;
}

/** Shared text from another app (Android share sheet → ?share=1&text=…). */
export function sharedText() {
  const q = new URLSearchParams(location.search);
  if (!q.has('share')) return null;
  const text = [q.get('title'), q.get('text'), q.get('url')].filter(Boolean).join(' ').trim();
  history.replaceState(null, '', location.pathname + location.hash);
  return text || null;
}

export { ago };
