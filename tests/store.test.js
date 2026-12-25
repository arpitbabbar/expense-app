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

test('people by email: "Rahul, avesh@gmail.com, Neha <neha@x.in>"', () => {
  assert.deepEqual(S.parsePeople('Rahul, avesh@gmail.com,\nNeha Gupta <Neha.G@x.in>; rahul, avesh.babbar+trip@gmail.com'), [
    { name: 'Rahul', email: '' }, { name: 'Avesh', email: 'avesh@gmail.com' },
    { name: 'Neha Gupta', email: 'neha.g@x.in' }, { name: 'Avesh Babbar', email: 'avesh.babbar+trip@gmail.com' }]);
  const g = S.createGroup({ name: 'Flat', people: S.parsePeople('Karan, avesh@gmail.com') });
  const avesh = S.groupMembers(g.id).find(m => m.name === 'Avesh');
  assert.equal(avesh.email, 'avesh@gmail.com');
  assert.equal(S.addMember(g.id, '', 'Dev.Shah@Mail.com').name, 'Dev Shah');
});

test('a group made while signed in is linked to your account', () => {
  const before = S.state.cloud;
  S.state.cloud = { userId: 'u-me', cursor: null };
  const g = S.createGroup({ name: 'Office' });
  assert.equal(S.state.members[S.myMemberId(g.id)].userId, 'u-me');
  S.state.cloud = before;
});

test('same person added twice: merge moves everything and re-splits "equally" without the copy', () => {
  const g = S.createGroup({ name: 'Manali', people: ['Avesh', 'Avesh', 'Neha'] });
  assert.equal(S.groupMembers(g.id).length, 3, 'typed twice → added once');
  const [me, avesh, neha] = S.groupMembers(g.id).map(m => m.id);
  const avesh2 = S.addMember(g.id, 'avesh').id;   // e.g. joined as new from the link
  assert.deepEqual(S.duplicatePeople(g.id).map(([a, b]) => [a.id, b.id]), [[avesh, avesh2]]);
  // ₹1200 dinner "everyone" (4 names → 300 each), Avesh's copy paid ₹400 cab for him + me, then paid me back ₹100
  const dinner = S.saveEntry({ groupId: g.id, desc: 'Dinner', date: '2026-12-10', amount: 120000, split: { mode: 'equal', parts: { [me]: 1, [avesh]: 1, [neha]: 1, [avesh2]: 1 } } }).entry;
  const cab = S.saveEntry({ groupId: g.id, desc: 'Cab', date: '2026-12-11', amount: 40000, payerId: avesh2, split: { mode: 'exact', parts: { [me]: 20000, [avesh2]: 20000 } } }).entry;
  const pay = S.recordPayment(g.id, avesh, avesh2, 5000).entry;
  assert.equal(S.mergeMember(me, avesh).error, 'You can\'t merge yourself into someone else');
  assert.equal(S.mergeMember(avesh2, avesh).ok, true);
  assert.equal(S.state.members[avesh2].deleted, true);
  assert.deepEqual(S.groupMembers(g.id).map(m => m.id), [me, avesh, neha]);
  assert.deepEqual(S.state.entries[dinner.id].owed, { [me]: 40000, [avesh]: 40000, [neha]: 40000 }, 'dinner shared by 3 real people');
  assert.deepEqual(S.state.entries[cab.id].paidBy, { [avesh]: 40000 });
  assert.deepEqual(S.state.entries[cab.id].owed, { [me]: 20000, [avesh]: 20000 });
  assert.equal(S.state.entries[pay.id].deleted, true, 'payment between the two copies is dropped');
  assert.ok(S.state.dirty[`entry|${dinner.id}`] && S.state.dirty[`member|${avesh2}`]);
  const bal = S.groupBalances(g.id);
  assert.deepEqual(bal, { [me]: 60000, [avesh]: -20000, [neha]: -40000 });  // me +1200 −400 −200 · Avesh −400 +400 −200 · Neha −400
  assert.equal(sum(bal), 0);
});

test('edit history: each edit records what changed; saving without changes adds nothing', () => {
  const g = S.createGroup({ name: 'Flat', people: ['Rahul', 'Neha'] });
  const [me, rahul, neha] = S.groupMembers(g.id).map(m => m.id);
  const base = { groupId: g.id, desc: 'Dinner', category: 'food', date: '2026-12-20', amount: 60000, split: { mode: 'equal', parts: { [me]: 1, [rahul]: 1, [neha]: 1 } } };
  const e = S.saveEntry(base).entry;
  assert.deepEqual(e.log.map(l => l.what), ['added']);
  S.saveEntry({ ...base, id: e.id });   // opened and saved, nothing changed
  assert.equal(S.state.entries[e.id].log.length, 1);
  S.saveEntry({ ...base, id: e.id, desc: 'Dinner at Toit', amount: 40000, payerId: rahul, split: { mode: 'equal', parts: { [me]: 1, [rahul]: 1 } } });
  const last = S.state.entries[e.id].log.at(-1);
  assert.equal(last.what, 'edited');
  const by = Object.fromEntries(last.changes.map(c => [c.k, c]));
  assert.deepEqual([by.amount.a, by.amount.b], [60000, 40000]);
  assert.deepEqual([by.desc.a, by.desc.b], ['Dinner', 'Dinner at Toit']);
  assert.deepEqual(by.paidBy.b, { [rahul]: 40000 });
  assert.deepEqual(by.owed.a, { [me]: 20000, [rahul]: 20000, [neha]: 20000 });
  assert.deepEqual(by.owed.b, { [me]: 20000, [rahul]: 20000 });
  assert.equal(by.category, undefined, 'unchanged fields are not listed');
  S.saveEntry({ ...base, id: e.id, desc: 'Dinner at Toit', amount: 50000, payerId: rahul, split: { mode: 'equal', parts: { [me]: 1, [rahul]: 1 } } });
  assert.deepEqual(S.state.entries[e.id].log.at(-1).changes.map(c => c.k), ['amount', 'owed'], 'same payer, new total: no "paid by" change');
  S.deleteEntry(e.id); S.restoreEntry(e.id);
  assert.deepEqual(S.state.entries[e.id].log.map(l => l.what), ['added', 'edited', 'edited', 'deleted', 'restored']);
});

test('edit history: a friend on an older version sends no details, so they are worked out from our copy', () => {
  const g = S.createGroup({ name: 'Flat 2', people: ['Rahul'] });
  const [me, rahul] = S.groupMembers(g.id).map(m => m.id);
  const old = S.saveEntry({ groupId: g.id, desc: 'Milk', date: '2026-12-20', amount: 6000, split: { mode: 'equal', parts: { [me]: 1, [rahul]: 1 } } }).entry;
  const edit = { at: old.log[0].at + 5, by: rahul, what: 'edited' };
  const got = S.fillChanges(old, { ...old, desc: 'Milk and eggs', log: [...old.log, edit] });
  assert.deepEqual(got.log.at(-1).changes, [{ k: 'desc', a: 'Milk', b: 'Milk and eggs' }]);
  const gap = S.fillChanges(old, { ...old, desc: 'X', log: [...old.log, { ...edit, at: edit.at - 1 }, edit] });
  assert.equal(gap.log.at(-1).changes, undefined, 'two edits at once: not guessed');
});
