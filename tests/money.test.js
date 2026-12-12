import test from 'node:test';
import assert from 'node:assert/strict';
import { allocate, computeOwed, balances, simplify, pairwise, convert, formatMoney, toPaise } from '../js/money.js';

const sum = o => Object.values(o).reduce((s, v) => s + v, 0);

test('allocate always adds up exactly', () => {
  assert.deepEqual(allocate(100, { a: 1, b: 1, c: 1 }), { a: 34, b: 33, c: 33 });
  for (const total of [1, 7, 999, 100000, 123457]) {
    const r = allocate(total, { a: 3, b: 7, c: 11, d: 0.5 });
    assert.equal(sum(r), total);
  }
  assert.deepEqual(allocate(500, { a: 0, b: 0 }), {});
});

test('equal split of ₹1000 among 3', () => {
  const { owed } = computeOwed(100000, { mode: 'equal', parts: { a: 1, b: 1, c: 1, d: 0 } });
  assert.deepEqual(owed, { a: 33334, b: 33333, c: 33333 });
});

test('exact split must add up', () => {
  assert.ok(computeOwed(1000, { mode: 'exact', parts: { a: 400, b: 500 } }).error);
  assert.deepEqual(computeOwed(1000, { mode: 'exact', parts: { a: 400, b: 600 } }).owed, { a: 400, b: 600 });
});

test('percent and shares', () => {
  assert.deepEqual(computeOwed(1000, { mode: 'percent', parts: { a: 50, b: 25, c: 25 } }).owed, { a: 500, b: 250, c: 250 });
  assert.ok(computeOwed(1000, { mode: 'percent', parts: { a: 50, b: 20 } }).error);
  // couple counts as 2
  assert.deepEqual(computeOwed(900, { mode: 'shares', parts: { couple: 2, solo: 1 } }).owed, { couple: 600, solo: 300 });
});

test('adjust: equal split plus extras', () => {
  // ₹1000, Amit had a ₹100 extra drink → (1000-100)/3 each + 100 for Amit
  const { owed } = computeOwed(100000, { mode: 'adjust', parts: { me: 0, amit: 10000, neha: 0 } });
  assert.deepEqual(owed, { me: 30000, amit: 40000, neha: 30000 });
});

test('items: drinks only for drinkers, tax shared by consumption', () => {
  // food 600 for all three, beer 300 for a & b; bill 990 (incl. 10% tax/service)
  const { owed } = computeOwed(99000, {
    mode: 'items',
    items: [
      { name: 'Food', amount: 60000, members: ['a', 'b', 'c'] },
      { name: 'Beer', amount: 30000, members: ['a', 'b'] },
    ],
  });
  assert.equal(sum(owed), 99000);
  assert.deepEqual(owed, { a: 38500, b: 38500, c: 22000 });
  // discount (bill lower than items)
  const d = computeOwed(80000, { mode: 'items', items: [{ name: 'x', amount: 50000, members: ['a'] }, { name: 'y', amount: 50000, members: ['b'] }] });
  assert.deepEqual(d.owed, { a: 40000, b: 40000 });
});

test('balances, simplify and pairwise', () => {
  const entries = [
    { type: 'expense', paidBy: { a: 3000 }, owed: { a: 1000, b: 1000, c: 1000 } },
    { type: 'expense', paidBy: { b: 600 }, owed: { b: 300, c: 300 } },
    { type: 'expense', paidBy: { c: 999 }, owed: { a: 999 }, deleted: true },
  ];
  const bal = balances(entries, ['a', 'b', 'c', 'd']);
  assert.deepEqual(bal, { a: 2000, b: -700, c: -1300, d: 0 });
  const plan = simplify(bal);
  assert.deepEqual(plan, [{ from: 'c', to: 'a', amount: 1300 }, { from: 'b', to: 'a', amount: 700 }]);
  // settling via payments brings everyone to zero
  const pays = plan.map(p => ({ type: 'payment', paidBy: { [p.from]: p.amount }, owed: { [p.to]: p.amount } }));
  assert.ok(Object.values(balances([...entries, ...pays])).every(v => v === 0));
  // pairwise: b owes a 1000, c owes a 1000, c owes b 300 (b→a netted against nothing)
  assert.deepEqual(pairwise(entries), [
    { from: 'b', to: 'a', amount: 1000 },
    { from: 'c', to: 'a', amount: 1000 },
    { from: 'c', to: 'b', amount: 300 },
  ]);
});

test('simplify uses at most n-1 payments on a random group', () => {
  let seed = 7;
  const rnd = n => { seed = (seed * 16807) % 2147483647; return seed % n; };
  const people = ['a', 'b', 'c', 'd', 'e', 'f'];
  const entries = [];
  for (let i = 0; i < 200; i++) {
    const payer = people[rnd(6)];
    const amt = 100 + rnd(500000);
    const who = Object.fromEntries(people.filter(() => rnd(2)).map(p => [p, 1]));
    if (!Object.keys(who).length) continue;
    entries.push({ type: 'expense', paidBy: { [payer]: amt }, owed: computeOwed(amt, { mode: 'equal', parts: who }).owed });
  }
  const bal = balances(entries, people);
  assert.equal(sum(bal), 0);
  const plan = simplify(bal);
  assert.ok(plan.length <= people.length - 1);
  const after = balances([...entries, ...plan.map(p => ({ paidBy: { [p.from]: p.amount }, owed: { [p.to]: p.amount } }))]);
  assert.ok(Object.values(after).every(v => v === 0));
  // pairwise nets to the same balances
  const pw = pairwise(entries);
  const after2 = balances([...entries, ...pw.map(p => ({ paidBy: { [p.from]: p.amount }, owed: { [p.to]: p.amount } }))]);
  assert.ok(Object.values(after2).every(v => v === 0));
});

test('convert keeps totals exact', () => {
  const r = convert({ a: 3333, b: 3333, c: 3334 }, 83.27);
  assert.equal(sum(r), Math.round(10000 * 83.27));
});

test('formatMoney', () => {
  assert.equal(formatMoney(12345650), '₹1,23,456.50');
  assert.equal(formatMoney(-50000), '−₹500');
  assert.equal(formatMoney(2500, 'USD', { sign: true }), '+$25');
  assert.equal(toPaise('10.5'), 1050);
});
