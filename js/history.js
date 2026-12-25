// An entry's history: who added it, every edit with what changed, deletes and restores.
import * as S from './store.js';
import { CATEGORIES } from './parser.js';
import { esc, icon, money, niceDate, isoOf } from './ui.js';

const MODE = { equal: 'equally', exact: '₹ each', percent: '%', shares: 'shares', adjust: 'adjust', items: 'by item' };
const VERB = { added: 'added it', edited: 'edited', deleted: 'deleted it', restored: 'restored it' };

export function when(ms) {
  const d = new Date(ms);
  return `${niceDate(isoOf(d))}, ${d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`;
}

function changeLines(c, e) {
  const g = S.state.groups[e.groupId];
  const cur = g?.currency || e.currency;
  const name = id => S.memberName(id);
  const people = m => Object.entries(m).filter(([, v]) => v).map(([id, v]) => (Object.keys(m).length > 1 ? `${name(id)} ${money(v, cur)}` : name(id))).join(', ') || 'nobody';
  switch (c.k) {
    case 'amount': return [`Amount ${money(c.a, c.ca || e.currency)} → <b>${money(c.b, c.cb || e.currency)}</b>`];
    case 'desc': return [`Title “${esc(c.a)}” → <b>“${esc(c.b)}”</b>`];
    case 'category': return [`Category ${esc(CATEGORIES[c.a]?.label || c.a)} → <b>${esc(CATEGORIES[c.b]?.label || c.b)}</b>`];
    case 'date': return [`Date ${niceDate(c.a, { year: true })} → <b>${niceDate(c.b, { year: true })}</b>`];
    case 'note': return [c.b ? `Note → <b>“${esc(c.b)}”</b>` : 'Note removed'];
    case 'mode': return [`Split ${MODE[c.a] || c.a || '—'} → <b>${MODE[c.b] || c.b}</b>`];
    case 'paidBy': return [`Paid by ${esc(people(c.a))} → <b>${esc(people(c.b))}</b>`];
    case 'owed': {
      const ids = [...new Set([...Object.keys(c.a), ...Object.keys(c.b)])];
      // same people, everyone's share moved the same way (e.g. the amount changed on an equal split): one line
      const vals = ids.map(id => [c.a[id] || 0, c.b[id] || 0]);
      if (ids.length > 1 && vals.every(([a, b]) => a && b) && new Set(vals.map(([a, b]) => a + '>' + b)).size === 1 && vals[0][0] !== vals[0][1])
        return [`Each share ${money(vals[0][0], cur)} → <b>${money(vals[0][1], cur)}</b> (${ids.length} people)`];
      const out = [];
      for (const id of ids) {
        const a = c.a[id] || 0, b = c.b[id] || 0, n = esc(name(id));
        if (a === b) continue;
        if (!a) out.push(`<b>${n} added</b> to the split (${money(b, cur)})`);
        else if (!b) out.push(`<b>${n} removed</b> from the split`);
        else out.push(`${n === 'You' ? 'Your' : n + '\'s'} share ${money(a, cur)} → <b>${money(b, cur)}</b>`);
      }
      return out.length > 6 ? [...out.slice(0, 5), `…and ${out.length - 5} more share changes`] : out;
    }
  }
  return [];
}

/** "History" section for the expense / payment sheet, newest first. */
export function historyHtml(e) {
  const log = (e?.log || []).slice().reverse();
  if (!log.length) return '';
  return `<h3>History</h3><div class="history">${log.map(l => {
    const lines = (l.changes || []).flatMap(c => changeLines(c, e));
    return `<div class="hist-row"><span class="hist-ic">${icon(l.what === 'added' ? 'circle-plus' : l.what === 'deleted' ? 'trash-2' : l.what === 'restored' ? 'undo-2' : 'pencil')}</span>
      <div class="grow"><p><b>${esc(l.by ? S.memberName(l.by) : 'Someone')}</b> ${VERB[l.what] || esc(l.what)} <span class="muted small">· ${when(l.at)}</span></p>
      ${lines.length ? `<ul>${lines.map(x => `<li>${x}</li>`).join('')}</ul>`
    : l.what === 'edited' ? `<p class="muted small">${l.changes ? 'Saved without changing anything' : 'Details not available: this edit was made before the app started recording them'}</p>` : ''}</div></div>`;
  }).join('')}</div>`;
}
