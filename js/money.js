// Money maths. Pure functions, no UI, no storage, so they're easy to test (tests/money.test.js).
//
// All amounts are whole paise (integers) so totals never drift: ₹10.50 → 1050.
// An entry stores who paid (`paidBy`) and who it was for (`owed`), both in the
// GROUP's currency. A person's balance in a group = what they paid − what they owe.
// Positive = others owe them. Negative = they owe others.

export const toPaise = rupees => Math.round(Number(rupees) * 100);
export const fromPaise = paise => paise / 100;

/** Split `total` paise by weights so the parts always add up to exactly `total`
 *  (largest-remainder method; ties go to the earlier key, so it's stable). */
export function allocate(total, weights) {
  const keys = Object.keys(weights).filter(k => weights[k] > 0);
  const sum = keys.reduce((s, k) => s + weights[k], 0);
  const out = {};
  if (!keys.length || sum <= 0) return out;
  let given = 0;
  const rem = keys.map((k, i) => {
    const exact = (total * weights[k]) / sum;
    const floor = Math.floor(exact);
    out[k] = floor;
    given += floor;
    return { k, frac: exact - floor, i };
  });
  rem.sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let j = 0; j < total - given; j++) out[rem[j % rem.length].k] += 1;
  return out;
}

/**
 * Who owes what for one expense, in paise of the entry's own currency.
 * split = { mode, parts, items? }
 *   equal:   parts = { memberId: 1 } for everyone included
 *   exact:   parts = { memberId: paise }            (must add up to the total)
 *   percent: parts = { memberId: percent }          (must add up to 100)
 *   shares:  parts = { memberId: shares }           (e.g. a couple = 2)
 *   adjust:  parts = { memberId: extra paise }      (everyone included gets an equal split + their extra; can be 0)
 *   items:   items = [{ name, amount (paise), members: [ids] }]; whatever is left over
 *            (tax, tip, service charge, or a discount if negative) is shared in proportion to each person's items
 * Returns { owed: {memberId: paise} } or { error: 'message' }.
 */
export function computeOwed(total, split) {
  const parts = split.parts || {};
  const ids = Object.keys(parts);
  switch (split.mode) {
    case 'equal': {
      const w = {};
      ids.forEach(id => { if (parts[id]) w[id] = 1; });
      if (!Object.keys(w).length) return { error: 'Pick at least one person' };
      return { owed: allocate(total, w) };
    }
    case 'exact': {
      const owed = {};
      let sum = 0;
      ids.forEach(id => { const v = Math.round(parts[id] || 0); if (v) { owed[id] = v; sum += v; } });
      if (sum !== total) return { error: `Amounts add up to ${formatMoney(sum)}, not ${formatMoney(total)}` };
      return { owed };
    }
    case 'percent': {
      const sum = ids.reduce((s, id) => s + (Number(parts[id]) || 0), 0);
      if (Math.abs(sum - 100) > 0.001) return { error: `Percentages add up to ${round2(sum)}%, not 100%` };
      return { owed: allocate(total, Object.fromEntries(ids.map(id => [id, Number(parts[id]) || 0]))) };
    }
    case 'shares': {
      const w = Object.fromEntries(ids.map(id => [id, Number(parts[id]) || 0]));
      if (!Object.values(w).some(v => v > 0)) return { error: 'Give someone at least one share' };
      return { owed: allocate(total, w) };
    }
    case 'adjust': {
      const extra = ids.reduce((s, id) => s + Math.round(parts[id] || 0), 0);
      const rest = total - extra;
      if (!ids.length) return { error: 'Pick at least one person' };
      if (rest < 0) return { error: 'Adjustments are more than the total' };
      const base = allocate(rest, Object.fromEntries(ids.map(id => [id, 1])));
      const owed = {};
      ids.forEach(id => { const v = (base[id] || 0) + Math.round(parts[id] || 0); if (v) owed[id] = v; });
      return { owed };
    }
    case 'items': {
      const items = (split.items || []).filter(it => it.amount > 0 && it.members && it.members.length);
      if (!items.length) return { error: 'Add at least one item with people' };
      const sub = {};
      let itemsTotal = 0;
      for (const it of items) {
        itemsTotal += it.amount;
        const each = allocate(it.amount, Object.fromEntries(it.members.map(m => [m, 1])));
        for (const [m, v] of Object.entries(each)) sub[m] = (sub[m] || 0) + v;
      }
      const leftover = total - itemsTotal;
      if (leftover < 0 && -leftover > itemsTotal) return { error: 'Discount is bigger than the items' };
      const owed = { ...sub };
      if (leftover !== 0) {
        const extra = allocate(Math.abs(leftover), sub);
        for (const [m, v] of Object.entries(extra)) owed[m] += leftover > 0 ? v : -v;
      }
      return { owed };
    }
    default:
      return { error: 'Unknown split' };
  }
}

/** Convert a {member: paise} map to another currency, keeping the total exact. */
export function convert(map, rate) {
  if (rate === 1) return { ...map };
  const total = Object.values(map).reduce((s, v) => s + v, 0);
  return allocate(Math.round(total * rate), map);
}

/** Net balance per member from a list of entries (deleted ones skipped). */
export function balances(entries, memberIds = []) {
  const bal = Object.fromEntries(memberIds.map(id => [id, 0]));
  for (const e of entries) {
    if (e.deleted) continue;
    for (const [m, v] of Object.entries(e.paidBy || {})) bal[m] = (bal[m] || 0) + v;
    for (const [m, v] of Object.entries(e.owed || {})) bal[m] = (bal[m] || 0) - v;
  }
  return bal;
}

/** Fewest payments that settle everyone: biggest debtor pays biggest creditor, repeat.
 *  Returns [{ from, to, amount }]. At most (people − 1) payments. */
export function simplify(bal) {
  const debtors = [], creditors = [];
  for (const [id, v] of Object.entries(bal)) {
    if (v < 0) debtors.push({ id, v: -v });
    else if (v > 0) creditors.push({ id, v });
  }
  const byBig = (a, b) => b.v - a.v || (a.id < b.id ? -1 : 1);
  const out = [];
  while (debtors.length && creditors.length) {
    debtors.sort(byBig);
    creditors.sort(byBig);
    const d = debtors[0], c = creditors[0];
    const amt = Math.min(d.v, c.v);
    out.push({ from: d.id, to: c.id, amount: amt });
    d.v -= amt; c.v -= amt;
    if (!d.v) debtors.shift();
    if (!c.v) creditors.shift();
  }
  return out;
}

/** Who owes whom WITHOUT simplifying: each expense's debtors owe its payers directly,
 *  then each pair is netted (A owes B ₹100, B owes A ₹30 → A owes B ₹70). */
export function pairwise(entries) {
  const pair = {}; // "a|b" with a<b → amount a owes b (negative = b owes a)
  const add = (from, to, amt) => {
    if (from === to || !amt) return;
    const [a, b, s] = from < to ? [from, to, 1] : [to, from, -1];
    pair[`${a}|${b}`] = (pair[`${a}|${b}`] || 0) + s * amt;
  };
  for (const e of entries) {
    if (e.deleted) continue;
    const net = balances([e]);
    const owers = Object.entries(net).filter(([, v]) => v < 0);
    const payers = Object.fromEntries(Object.entries(net).filter(([, v]) => v > 0));
    if (!owers.length || !Object.keys(payers).length) continue;
    for (const [m, v] of owers) {
      for (const [p, amt] of Object.entries(allocate(-v, payers))) add(m, p, amt);
    }
  }
  const out = [];
  for (const [k, v] of Object.entries(pair)) {
    if (!v) continue;
    const [a, b] = k.split('|');
    out.push(v > 0 ? { from: a, to: b, amount: v } : { from: b, to: a, amount: -v });
  }
  return out.sort((x, y) => y.amount - x.amount);
}

/** What `memberId` personally consumed in an entry (their share), in group currency. */
export const shareOf = (entry, memberId) =>
  entry.deleted || entry.type !== 'expense' ? 0 : (entry.owed || {})[memberId] || 0;

const round2 = n => Math.round(n * 100) / 100;

export const CURRENCIES = {
  INR: '₹', USD: '$', EUR: '€', GBP: '£', AED: 'AED ', THB: '฿', SGD: 'S$', JPY: '¥',
  AUD: 'A$', CAD: 'C$', IDR: 'Rp ', LKR: 'Rs ', NPR: 'Rs ', VND: '₫', MYR: 'RM ', CHF: 'CHF ',
};

/** ₹1,23,456.50 (Indian grouping for INR), hides .00 */
export function formatMoney(paise, currency = 'INR', { sign = false } = {}) {
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const locale = currency === 'INR' ? 'en-IN' : 'en-US';
  let s = whole.toLocaleString(locale);
  if (frac) s += '.' + String(frac).padStart(2, '0');
  const sym = CURRENCIES[currency] ?? currency + ' ';
  return (neg ? '−' : sign && paise > 0 ? '+' : '') + sym + s;
}
