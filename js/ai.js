// The AI helper: used only when the on-phone parser isn't sure (two amounts, "everyone except…",
// unknown names) or for screenshots/receipts. Runs through the Supabase Edge Function `parse`,
// so the AI key never touches the phone. Sends names only (no emails, ids or amounts owed).
import { matchMember, isoDate } from './parser.js';
import * as S from './store.js';
import { cloud } from './cloud.js';

export const aiAvailable = () => S.state.settings.ai !== false && cloud.configured() && !!cloud.user() && navigator.onLine;

/** Ask the AI helper. `image` is an optional data: URL (receipt, UPI screenshot). Returns a parser-shaped draft. */
export async function aiParse(text, ctx, image = null) {
  const body = {
    text: String(text || '').slice(0, 1000), image,
    today: isoDate(ctx.today || new Date()), me: S.myName(),
    groups: ctx.groups.map(g => ({
      name: g.kind === 'direct' ? `1:1 with ${g.members.find(m => !m.isMe)?.name || ''}` : g.name,
      currency: g.currency, members: g.members.map(m => (m.isMe ? 'me' : m.name)),
    })),
  };
  const res = await cloud.invoke('parse', body);
  return mapAiResult(res, ctx);
}

/**
 * AI answer → the same shape parseExpense() returns. Exported for tests.
 * res = { amount, currency, description, category, date, group, paid_by: [{name, amount}], split: { type, people: [{name, amount}] }, items: [{name, amount}] }
 */
export function mapAiResult(res, ctx) {
  if (!res || !(res.amount > 0)) return null;
  const amount = Math.round(res.amount * 100);
  const gname = String(res.group || '').toLowerCase().trim();
  let group = null;
  if (gname) {
    group = ctx.groups.find(g => g.kind !== 'direct' && g.name.toLowerCase() === gname) ||
      ctx.groups.find(g => g.kind === 'direct' && gname.includes(String(g.members.find(m => !m.isMe)?.name || '#').toLowerCase())) ||
      ctx.groups.find(g => g.kind !== 'direct' && g.name && (gname.includes(g.name.toLowerCase()) || g.name.toLowerCase().includes(gname)));
  }
  const people = (res.split?.people || []).map(p => p.name);
  const payers = res.paid_by || [];
  if (!group && (people.length || payers.length)) {
    // pick the group that has everyone mentioned
    const names = [...people, ...payers.map(p => p.name)].filter(n => !isMe(n));
    group = ctx.groups.find(g => g.id === ctx.defaultGroupId && names.every(n => matchMember(n, g.members))) ||
      ctx.groups.find(g => names.length && names.every(n => matchMember(n, g.members)));
  }
  const out = {
    amount, currency: res.currency || null, desc: String(res.description || '').trim().slice(0, 60).replace(/^./, c => c.toUpperCase()), category: res.category || 'other',
    date: /^\d{4}-\d{2}-\d{2}$/.test(res.date || '') ? res.date : isoDate(ctx.today || new Date()),
    groupId: null, payerId: null, memberIds: [], split: 'personal', complex: false, unknown: [], confidence: res.confidence ?? 0.8,
    // line items read from a bill, in paise: they fill the "Items" split
    items: (Array.isArray(res.items) ? res.items : []).filter(i => i && String(i.name || '').trim() && i.amount > 0).slice(0, 80)
      .map(i => ({ name: String(i.name).trim().slice(0, 40), amount: Math.round(i.amount * 100) })),
  };
  const type = res.split?.type || 'personal';
  if (!group || type === 'personal') {
    const strangers = [...people, ...payers.map(p => p.name)].filter(n => !isMe(n));
    if (!group && strangers.length === 1 && type !== 'personal') { out.unknown = strangers; out.split = type === 'for' ? 'for' : 'equal'; }
    return out;
  }
  const find = n => (isMe(n) ? group.members.find(m => m.isMe) : matchMember(n, group.members));
  out.groupId = group.id;
  out.split = type === 'for' ? 'for' : 'equal';
  const resolved = people.map(n => ({ n, m: find(n) }));
  out.unknown = resolved.filter(x => !x.m).map(x => x.n.toLowerCase());
  out.memberIds = [...new Set(resolved.filter(x => x.m).map(x => x.m.id))];
  if (type === 'all' || !out.memberIds.length) out.memberIds = group.members.map(m => m.id);
  const pays = payers.map(p => ({ m: find(p.name), amt: Math.round((p.amount || 0) * 100) })).filter(p => p.m);
  if (pays.length > 1 && pays.every(p => p.amt > 0) && pays.reduce((s, p) => s + p.amt, 0) === amount) {
    out.payers = Object.fromEntries(pays.map(p => [p.m.id, p.amt]));
    out.payerId = pays[0].m.id;
  } else out.payerId = (pays[0] && pays[0].m.id) || group.members.find(m => m.isMe)?.id;
  if (type === 'exact') {
    const ex = {};
    for (const p of res.split.people || []) { const m = find(p.name); if (m && p.amount > 0) ex[m.id] = Math.round(p.amount * 100); }
    if (Object.values(ex).reduce((s, v) => s + v, 0) === amount) out.exact = ex;
  }
  return out;
}
const isMe = n => /^(me|i|myself|you)$/i.test(String(n).trim());
