import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/store.js';
import { importSplitwiseCsv, exportGroupCsv, parseCsv, rebuild } from '../js/importer.js';
import { mapAiResult } from '../js/ai.js';

S.replaceState({ profile: { name: 'Arpit Babbar' } });
const byName = gid => Object.fromEntries(Object.entries(S.groupBalances(gid)).map(([id, v]) => [S.state.members[id].name, v]));

const SPLITWISE = `Date,Description,Category,Cost,Currency,Arpit Babbar,Rahul Sharma,"Amit, Jr."

2026-11-01,Dinner at Toit,Dining out,1500.00,INR,1000.00,-500.00,-500.00
2026-11-02,Cab,Taxi,600.00,INR,-200.00,400.00,-200.00
2026-11-03,Rahul S. paid Arpit B.,Payment,300.00,INR,-300.00,300.00,0.00
2026-11-04,"Beer, chips",Liquor,900.00,INR,-450.00,-450.00,900.00

2026-11-30,Total balance, , ,INR,50.00,-250.00,200.00
`;

test('csv parser handles quotes and commas', () => {
  const rows = parseCsv(SPLITWISE);
  assert.equal(rows[0][7], 'Amit, Jr.');
  assert.equal(rows[4][1], 'Beer, chips');
});

test('rebuild keeps nets exact', () => {
  assert.deepEqual(rebuild(1500, { a: 1000, b: -500, c: -500 }), { paidBy: { a: 1500 }, owed: { b: 500, c: 500, a: 500 }, amount: 1500 });
  const r = rebuild(1000, { a: 300, b: 200, c: -500 });
  assert.deepEqual(r, { paidBy: { a: 300, b: 200 }, owed: { c: 500 }, amount: 500 });
});

test('Splitwise import gives the same balances as Splitwise', () => {
  const r = importSplitwiseCsv(SPLITWISE, 'Bangalore');
  assert.equal(r.count, 4);
  assert.deepEqual(byName(r.groupId), { 'Arpit Babbar': 5000, 'Rahul Sharma': -25000, 'Amit, Jr.': 20000 });
  const g = S.state.groups[r.groupId];
  assert.equal(g.name, 'Bangalore');
  // my share of dinner is 500 → spending counts 500 + 200 (cab) + 450 (beer)
  assert.equal(S.mySpending('2026-11-01', '2026-11-30').total, 115000);
  // payments come in as payments
  assert.equal(S.groupEntries(r.groupId).filter(e => e.type === 'payment').length, 1);
  assert.equal(S.groupEntries(r.groupId).find(e => e.desc === 'Beer, chips').category, 'food');

  // export → import round trip
  const csv = exportGroupCsv(r.groupId);
  assert.match(csv, /Total balance/);
  const r2 = importSplitwiseCsv(csv, 'Copy');
  assert.deepEqual(byName(r2.groupId), byName(r.groupId));
});

test('rejects other files', () => {
  assert.ok(importSplitwiseCsv('name,amount\nx,1', 'x').error);
});

test('AI answers are mapped onto real people', () => {
  const ctx = {
    today: new Date(2026, 11, 12),
    groups: [{ id: 'g1', name: 'Goa', kind: 'group', currency: 'INR', members: [
      { id: 'm1', name: 'Arpit', isMe: true }, { id: 'm2', name: 'Rahul Sharma' }, { id: 'm3', name: 'Amit' }, { id: 'm4', name: 'Neha' }] }],
  };
  // "I paid 3000 hotel and amit paid 800 cab, split between everyone except neha"
  const a = mapAiResult({
    amount: 3800, description: 'Hotel + cab', category: 'stay', date: '2026-12-11', group: 'Goa',
    paid_by: [{ name: 'me', amount: 3000 }, { name: 'Amit', amount: 800 }],
    split: { type: 'equal', people: [{ name: 'me' }, { name: 'Rahul' }, { name: 'Amit' }] },
  }, ctx);
  assert.equal(a.amount, 380000);
  assert.equal(a.groupId, 'g1');
  assert.deepEqual(a.memberIds, ['m1', 'm2', 'm3']);
  assert.deepEqual(a.payers, { m1: 300000, m3: 80000 });
  // no group named → found from the people
  const b = mapAiResult({ amount: 500, description: 'Movie', split: { type: 'for', people: [{ name: 'neha' }] } }, ctx);
  assert.equal(b.groupId, 'g1');
  assert.equal(b.split, 'for');
  assert.deepEqual(b.memberIds, ['m4']);
  // someone we don't know → a new 1:1
  const c = mapAiResult({ amount: 900, description: 'Dinner', split: { type: 'equal', people: [{ name: 'me' }, { name: 'Priya' }] } }, ctx);
  assert.equal(c.groupId, null);
  assert.deepEqual(c.unknown, ['Priya']);
  const bill = mapAiResult({ amount: 840, description: 'Dinner', split: { type: 'personal', people: [] }, items: [{ name: 'Paneer tikka', amount: 320 }, { name: 'Pizza', amount: 380.5 }, { name: '', amount: 10 }] }, ctx);
  assert.deepEqual(bill.items, [{ name: 'Paneer tikka', amount: 32000 }, { name: 'Pizza', amount: 38050 }]);
  assert.deepEqual(mapAiResult({ amount: 100, description: 'x' }, ctx).items, []);
  assert.equal(mapAiResult({ amount: 0 }, ctx), null);
});
