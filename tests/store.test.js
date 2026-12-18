import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/store.js';

S.replaceState({ profile: { name: 'Arpit', upi: 'arpit@okicici' } });
const sum = o => Object.values(o).reduce((a, b) => a + b, 0);

test('group trip: expenses, balances, settle up, friends, spending', () => {
  const g = S.createGroup({ name: 'Goa', people: ['Rahul', 'Amit'] });
  const [me, rahul, amit] = S.groupMembers(g.id).map(m => m.id);
  assert.equal(S.myMemberId(g.id), me);
  assert.equal(S.memberName(me), 'You');

  // I paid ₹3000 hotel for all three → me +2000, Rahul −1000, Amit −1000
  S.saveEntry({ groupId: g.id, desc: 'Hotel', category: 'stay', date: '2026-12-10', amount: 300000, split: { mode: 'equal', parts: { [me]: 1, [rahul]: 1, [amit]: 1 } } });
  // Rahul paid ₹900 cab for Rahul + me → Rahul +450, me −450
  const cab = S.saveEntry({ groupId: g.id, desc: 'Cab', category: 'travel', date: '2026-12-11', amount: 90000, payerId: rahul, split: { mode: 'equal', parts: { [me]: 1, [rahul]: 1 } } }).entry;
  assert.deepEqual(S.groupBalances(g.id), { [me]: 155000, [rahul]: -55000, [amit]: -100000 });
  assert.equal(sum(S.groupBalances(g.id)), 0);
  assert.deepEqual(S.groupPlan(g.id), [{ from: amit, to: me, amount: 100000 }, { from: rahul, to: me, amount: 55000 }]);

  // show the working for Rahul
  assert.deepEqual(S.balanceBreakdown(g.id, rahul).map(x => x.net).sort(), [-100000, 45000]);

  // my spending = my shares only (1000 hotel + 450 cab), not the 3000 I paid
  assert.equal(S.mySpending('2026-12-01', '2026-12-31').total, 145000);

  // friends view
  const f = S.friends();
  assert.deepEqual(f.map(x => [x.name, x.total]), [['Amit', 100000], ['Rahul', 55000]]);

  // delete + restore
  S.deleteEntry(cab.id);
  assert.deepEqual(S.groupBalances(g.id), { [me]: 200000, [rahul]: -100000, [amit]: -100000 });
  S.restoreEntry(cab.id);
  assert.equal(S.groupBalances(g.id)[me], 155000);
  assert.deepEqual(S.state.entries[cab.id].log.map(l => l.what), ['added', 'deleted', 'restored']);

  // Amit pays me back
  S.recordPayment(g.id, amit, me, 100000, 'upi');
  assert.equal(S.groupBalances(g.id)[amit], 0);
  assert.equal(S.mySpending('2026-12-01', '2026-12-31').total, 145000); // payments aren't spending

  // can't remove someone who still owes
  assert.ok(S.removeMember(rahul).error);
  // dirty rows queued for sync
  assert.ok(Object.keys(S.state.dirty).some(k => k.startsWith('entry|')));
});

test('simplify off shows direct debts', () => {
  const g = S.createGroup({ name: 'Flat', people: ['Karan', 'Neha'] });
  const [me, karan, neha] = S.groupMembers(g.id).map(m => m.id);
  S.saveEntry({ groupId: g.id, date: '2026-12-01', amount: 30000, payerId: karan, split: { mode: 'equal', parts: { [me]: 1, [karan]: 1 } } });
  S.saveEntry({ groupId: g.id, date: '2026-12-01', amount: 30000, payerId: me, split: { mode: 'equal', parts: { [me]: 1, [neha]: 1 } } });
  // Simplified: Neha pays Karan directly (me is netted out)
  assert.deepEqual(S.groupPlan(g.id), [{ from: neha, to: karan, amount: 15000 }]);
  S.updateGroup(g.id, { simplify: false });
  assert.deepEqual(S.groupPlan(g.id).map(p => [p.from, p.to, p.amount]).sort(), [[me, karan, 15000], [neha, me, 15000]].sort());
});

test('foreign currency entries convert to the group currency', () => {
  const g = S.createGroup({ name: 'Bangkok', people: ['Rahul'] });
  const [me, rahul] = S.groupMembers(g.id).map(m => m.id);
  const r = S.saveEntry({ groupId: g.id, date: '2026-12-01', amount: 100000, currency: 'THB', rate: 2.5, split: { mode: 'equal', parts: { [me]: 1, [rahul]: 1 } } });
  assert.equal(sum(r.entry.paidBy), 250000);
  assert.deepEqual(r.entry.owed, { [me]: 125000, [rahul]: 125000 });
  assert.ok(S.saveEntry({ groupId: g.id, date: '2026-12-01', amount: 100, currency: 'USD', split: { mode: 'equal', parts: { [me]: 1 } } }).error);
});

test('1:1 friends and personal group', () => {
  const d1 = S.directGroupWith('Neha');
  const d2 = S.directGroupWith('neha');
  assert.equal(d1.id, d2.id);
  assert.equal(S.groupMembers(d1.id).length, 2);
  const p1 = S.personalGroup(), p2 = S.personalGroup();
  assert.equal(p1.id, p2.id);
  assert.equal(S.groupMembers(p1.id).length, 1);
});

test('capture inbox: dedupe, mine, remember payee, ignore', () => {
  const t1 = 'Sent Rs.250.00 From HDFC Bank A/C *1234 To SWIGGY On 12/12/26 Ref 434512345678 Not You?';
  const item = S.addToInbox(t1, 'sms');
  assert.ok(item);
  assert.equal(S.addToInbox(t1, 'sms'), null);                     // same text again
  assert.equal(S.addToInbox('Rs 500 credited to your a/c XX1 by VPA a@ybl', 'sms'), null); // money in: skipped
  assert.equal(S.inboxItems().length, 1);
  const before = S.mySpending('2026-12-12', '2026-12-12').total;
  S.fileAsMine(item.id, 'food', { remember: true });
  assert.equal(S.mySpending('2026-12-12', '2026-12-12').total - before, 25000);
  assert.equal(S.inboxItems().length, 0);
  // next Swiggy payment files itself
  const next = S.addToInbox('Sent Rs.180.00 From HDFC Bank A/C *1234 To SWIGGY On 12/12/26 Ref 434512345999', 'sms');
  assert.equal(next.status, 'done');
  assert.equal(next.auto, true);
  assert.equal(S.prettyPayee('rahul.sharma@okaxis'), 'Rahul Sharma');
  assert.equal(S.prettyPayee('SWIGGY LIMITED'), 'Swiggy');
});

test('people: add, remove (blocked while owing), undo, leave', () => {
  const g = S.createGroup({ name: 'Flat', people: ['Karan', 'Dev'] });
  const [me, karan, dev] = S.groupMembers(g.id).map(m => m.id);
  const neha = S.addMember(g.id, 'Neha').id;
  assert.equal(S.groupMembers(g.id).length, 4);

  // Neha has no expenses: removed outright; undo brings her back
  assert.equal(S.removeMember(neha).ok, true);
  assert.equal(S.groupMembers(g.id).length, 3);
  S.restoreMember(neha);
  assert.equal(S.groupMembers(g.id).length, 4);
  S.removeMember(neha);

  // Karan owes me: can't remove until settled; afterwards he's kept as "left" (past expenses still show him)
  S.saveEntry({ groupId: g.id, desc: 'Wifi', date: '2026-12-10', amount: 100000, split: { mode: 'equal', parts: { [me]: 1, [karan]: 1 } } });
  const r = S.removeMember(karan);
  assert.match(r.error, /Settle up first/);
  assert.equal(r.balance, -50000);
  S.recordPayment(g.id, karan, me, 50000);
  assert.equal(S.removeMember(karan).ok, true);
  assert.equal(S.state.members[karan].left, true);
  assert.equal(S.groupMembers(g.id).length, 2);
  assert.equal(S.groupMembers(g.id, { includeLeft: true }).length, 3);
  assert.ok(dev);

  // I leave: the group disappears from my lists
  assert.ok(S.liveGroups('group').some(x => x.id === g.id));
  assert.equal(S.leaveGroup(g.id).ok, true);
  assert.ok(!S.liveGroups('group').some(x => x.id === g.id));
  S.restoreMember(me);
  assert.ok(S.liveGroups('group').some(x => x.id === g.id));
});
