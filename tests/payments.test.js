// Payments read from UPI-history screenshots: overlaps, duplicates, filing.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../js/store.js';
import { similarName, markRepeats, matchKnown, problem, toRows } from '../js/payments.js';

const row = (payee, amount, date = '2026-12-24', more = {}) => ({ payee, amount, date, time: '', direction: 'out', status: 'ok', ...more });

test('names: same shop written differently', () => {
  assert.ok(similarName('SWIGGY LIMITED', 'Swiggy'));
  assert.ok(similarName('Rahul Sha', 'Rahul Sharma'));
  assert.ok(!similarName('Swiggy', 'Zomato'));
  assert.ok(!similarName('', 'Zomato'));
});

test('overlapping screenshots: repeats marked, two real chais in one picture kept', () => {
  const a = [row('Chai Point', 2000), row('Chai Point', 2000), row('Swiggy', 45000)];
  const b = [row('Chai Point', 2000), row('Swiggy', 45000), row('Uber', 22000)];
  assert.deepEqual(markRepeats([a, b]).map(r => r.repeat), [false, false, false, true, true, false]);
  const t = markRepeats([[row('Chai', 2000, '2026-12-24', { time: '09:10' })], [row('Chai', 2000, '2026-12-24', { time: '17:30' })]]);
  assert.deepEqual(t.map(r => r.repeat), [false, false], 'different times: two payments');
});

test('a row cut off in one picture is completed from the other', () => {
  const out = markRepeats([[row('Blinkit', 0)], [row('Blinkit', 31000)]]);
  assert.deepEqual([out[0].amount, out[0].repeat, out[1].repeat], [31000, false, true]);
});

test('already added: sure, maybe, and one known payment explains only one row', () => {
  const rows = [row('Swiggy', 45000), row('Swiggy', 45000), row('Toit Brewpub', 84000), row('Amit', 5000, '2026-12-23'), row('Uber', 22000)];
  matchKnown(rows, [{ amount: 45000, date: '2026-12-24', label: 'Swiggy' }, { amount: 84000, date: '2026-12-24', label: 'Dinner' }, { amount: 5000, date: '2026-12-24', label: 'Amit' }]);
  assert.deepEqual(rows.map(problem), ['have', '', 'maybe', 'maybe', '']);
  assert.equal(problem(row('X', 100, '2026-12-24', { direction: 'in' })), 'in');
  assert.equal(problem(row('X', 100, '2026-12-24', { status: 'failed' })), 'failed');
  assert.equal(problem(row('X', 0)), 'incomplete');
  assert.equal(problem(row('X', 100, '')), 'incomplete');
});

test('import: files, then the same screenshot again finds nothing new; SMS of the same payment is not added twice; undo', () => {
  S.replaceState({ profile: { name: 'Arpit' } });
  S.state.payees[S.payeeKey('Swiggy')] = { action: 'mine', category: 'food' };
  const shot = () => toRows([{ payee: 'Swiggy', amount: 450, date: '2026-12-24' }, { payee: 'Rahul Sharma', amount: 1200.5, date: '2026-12-24' }, { payee: 'Self', amount: 900, date: '2026-12-24' }]);
  const rows = shot();
  assert.deepEqual([rows[0].choice, rows[1].choice, rows[1].amount], ['mine', '', 120050]);
  rows[2].choice = 'ignore';
  const n = S.importPayments(rows);
  assert.deepEqual([n.mine, n.waiting, n.ignored], [1, 1, 1]);
  assert.equal(S.inboxItems()[0].parsed.person, true);
  assert.equal(S.mySpending('2026-12-01', '2026-12-31').total, 45000);
  assert.deepEqual(matchKnown(shot(), S.knownPayments()).map(problem), ['have', 'have', 'have']);
  const sms = 'Sent Rs.450.00 From HDFC Bank A/C *1234 To SWIGGY On 24/12/26 Ref 434512345678';
  assert.equal(S.addToInbox(sms, 'sms', Date.now() - 60000), null, 'SMS from before the screenshot: same payment');
  assert.ok(S.addToInbox(sms.replace('434512345678', '434512345999'), 'sms', Date.now() - 60000), 'a second SMS is a second payment');
  S.undoImport(n.items);
  assert.equal(S.inboxItems().length, 0);
  assert.equal(S.mySpending('2026-12-01', '2026-12-31').total, 45000, 'only the second SMS is left');
});
