import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExpense, parseBankText, guessCategory, matchMember } from '../js/parser.js';

const today = new Date(2026, 11, 12); // Sat 12 Dec 2026
const goa = {
  id: 'g1', name: 'Goa Trip', kind: 'group', currency: 'INR',
  members: [
    { id: 'm1', name: 'Arpit', isMe: true }, { id: 'm2', name: 'Rahul Sharma' },
    { id: 'm3', name: 'Amit' }, { id: 'm4', name: 'Neha' },
  ],
};
const flat = {
  id: 'g2', name: 'Flat 302', kind: 'group', currency: 'INR',
  members: [{ id: 'f1', name: 'Arpit', isMe: true }, { id: 'f2', name: 'Karan' }, { id: 'f3', name: 'Rahul Sharma' }],
};
const ctx = { groups: [goa, flat], today };

test('amount formats', () => {
  const amt = t => parseExpense(t, ctx).amount;
  assert.equal(amt('chai 40'), 4000);
  assert.equal(amt('₹1,200 dinner'), 120000);
  assert.equal(amt('rs. 450 auto'), 45000);
  assert.equal(amt('2.5k hotel'), 250000);
  assert.equal(amt('dinner for 4 people 2400'), 240000);
  assert.equal(amt('1,23,456 laptop'), 12345600);
  assert.equal(amt('500 rupees petrol on 5th'), 50000);
  assert.equal(amt('no amount here'), null);
});

test('personal when nobody is mentioned', () => {
  const d = parseExpense('chai 40', ctx);
  assert.equal(d.split, 'personal');
  assert.equal(d.groupId, null);
  assert.equal(d.category, 'food');
  assert.equal(d.desc, 'Chai');
  assert.equal(d.date, '2026-12-12');
});

test('with people → equal split including me, group inferred', () => {
  const d = parseExpense('1200 dinner with amit and neha', ctx);
  assert.equal(d.groupId, 'g1');
  assert.deepEqual(d.memberIds, ['m1', 'm3', 'm4']);
  assert.equal(d.payerId, 'm1');
  assert.equal(d.split, 'equal');
  assert.equal(d.desc, 'Dinner');
  assert.equal(d.complex, false);
});

test('someone else paid, whole group, yesterday', () => {
  const d = parseExpense('amit paid 3k cab goa yesterday', ctx);
  assert.equal(d.groupId, 'g1');
  assert.equal(d.payerId, 'm3');
  assert.deepEqual(d.memberIds.sort(), ['m1', 'm2', 'm3', 'm4']);
  assert.equal(d.date, '2026-12-11');
  assert.equal(d.category, 'travel');
  assert.equal(d.desc, 'Cab');
});

test('"for neha" = I paid for her, she owes it all', () => {
  const d = parseExpense('500 movie ticket for neha', ctx);
  assert.equal(d.split, 'for');
  assert.deepEqual(d.memberIds, ['m4']);
  assert.equal(d.payerId, 'm1');
});

test('Hinglish', () => {
  const d = parseExpense('kal rahul ne 600 diye pizza sab ke liye', { ...ctx, defaultGroupId: 'g2' });
  assert.equal(d.amount, 60000);
  assert.equal(d.date, '2026-12-11');
  assert.equal(d.groupId, 'g2');
  assert.equal(d.payerId, 'f3');
  assert.equal(d.memberIds.length, 3);
  assert.equal(d.desc, 'Pizza');
});

test('named group + everyone', () => {
  const d = parseExpense('flat 302 wifi 999 split with everyone', ctx);
  assert.equal(d.groupId, 'g2');
  assert.equal(d.category, 'home');
  assert.deepEqual(d.memberIds.sort(), ['f1', 'f2', 'f3']);
  assert.equal(d.desc, 'Wifi');
});

test('dates', () => {
  assert.equal(parseExpense('300 lunch on monday', ctx).date, '2026-12-07');
  assert.equal(parseExpense('300 lunch 5 dec', ctx).date, '2026-12-05');
  assert.equal(parseExpense('300 lunch on 3/12', ctx).date, '2026-12-03');
  assert.equal(parseExpense('300 lunch on 20th', ctx).date, '2026-11-20');
  assert.equal(parseExpense('300 lunch parso', ctx).date, '2026-12-10');
});

test('tangled sentences are flagged for the AI helper', () => {
  assert.equal(parseExpense('i paid 3000 hotel and amit paid 800 cab', ctx).complex, true);
  assert.equal(parseExpense('2000 dinner everyone except neha', ctx).complex, true);
  assert.equal(parseExpense('1200 dinner with amit', ctx).complex, false);
});

test('unknown names are reported', () => {
  const d = parseExpense('900 dinner with amit and priya', ctx);
  assert.deepEqual(d.unknown, ['priya']);
});

test('member matching', () => {
  const ms = goa.members;
  assert.equal(matchMember('rahul', ms).id, 'm2');
  assert.equal(matchMember('sharma', ms).id, 'm2');
  assert.equal(matchMember('rah', ms).id, 'm2');
  assert.equal(matchMember('xyz', ms), null);
});

test('categories', () => {
  assert.equal(guessCategory('SWIGGY LIMITED'), 'food');
  assert.equal(guessCategory('uber india'), 'travel');
  assert.equal(guessCategory('blinkit order'), 'groceries');
  assert.equal(guessCategory('random thing'), 'other');
});

/* ---------- bank SMS / UPI ---------- */
const sms = (t) => parseBankText(t, today);

test('HDFC new style', () => {
  const r = sms('Sent Rs.500.00 From HDFC Bank A/C *1234 To SWIGGY On 12/12/26 Ref 434512345678 Not You? Call 18002586161/SMS BLOCK UPI to 7308080808');
  assert.equal(r.amount, 50000);
  assert.equal(r.direction, 'debit');
  assert.equal(r.payee, 'SWIGGY');
  assert.equal(r.ref, '434512345678');
  assert.equal(r.account, '1234');
  assert.equal(r.date, '2026-12-12');
  assert.equal(r.category, 'food');
});

test('HDFC VPA style', () => {
  const r = sms('Rs.250.00 debited from a/c **1234 on 10-12-26 to VPA rahul.sharma@okaxis(UPI Ref No 434512345679).');
  assert.equal(r.amount, 25000);
  assert.equal(r.payee, 'rahul.sharma@okaxis');
  assert.equal(r.person, true);
  assert.equal(r.date, '2026-12-10');
});

test('ICICI', () => {
  const r = sms('ICICI Bank Acct XX280 debited for Rs 598.10 on 02-Dec-26; Dominos Pizza credited. UPI:207554339160. Call 18002662 for dispute.');
  assert.equal(r.amount, 59810);
  assert.equal(r.direction, 'debit');
  assert.equal(r.payee, 'Dominos Pizza');
  assert.equal(r.ref, '207554339160');
  assert.equal(r.date, '2026-12-02');
  assert.equal(r.category, 'food');
});

test('SBI', () => {
  const r = sms('Dear UPI user A/C X1234 debited by 250.0 on date 12Dec26 trf to ZOMATO Refno 501234567890. If not u? call 1800111109. -SBI');
  assert.equal(r.amount, 25000);
  assert.equal(r.payee, 'ZOMATO');
  assert.equal(r.ref, '501234567890');
  assert.equal(r.date, '2026-12-12');
});

test('Axis + PNB + Kotak + card', () => {
  const a = sms('INR 120 spent on UPI to OLA-CABS ref 339400123 on 15-Nov');
  assert.equal(a.amount, 12000);
  assert.equal(a.payee, 'OLA-CABS');
  const p = sms('A/c X0298 debited INR 141.50 Dt 28-11-26 00:51:33 to ABHISHEK PANWA thru UPI:002507445616.Bal INR 263.50');
  assert.equal(p.amount, 14150);
  assert.equal(p.payee, 'ABHISHEK PANWA');
  assert.equal(p.person, true);
  const k = sms('Sent Rs.250.00 from Kotak Bank AC X1234 to swiggy@icici on 12-12-26.UPI Ref 501234567890');
  assert.equal(k.payee, 'swiggy@icici');
  assert.equal(k.person, false);
  const c = sms('Rs.1,250.00 spent on HDFC Bank Card x1234 at AMAZON on 2026-12-11:10:15:32. Not you? Call 18002586161');
  assert.equal(c.amount, 125000);
  assert.equal(c.payee, 'AMAZON');
  assert.equal(c.category, 'shopping');
  assert.equal(c.date, '2026-12-11');
});

test('UPI app share text', () => {
  const g = sms('₹450 paid to Rahul Sharma using Google Pay. UPI transaction ID: 434512345670');
  assert.equal(g.amount, 45000);
  assert.equal(g.direction, 'debit');
  assert.equal(g.payee, 'Rahul Sharma');
  assert.equal(g.person, true);
});

test('not transactions', () => {
  assert.equal(sms('123456 is your OTP for txn of Rs 500 at Amazon. Do not share.'), null);
  assert.equal(sms('Your credit card bill of Rs 5000 is due on 15-12-26'), null);
  assert.equal(sms('Rahul has requested money of Rs 200 via UPI'), null);
  assert.equal(sms('Hey are we meeting today?'), null);
  const cr = sms('Rs 500.00 credited to your A/c XX1234 by VPA amit@ybl on 12-12-26 UPI Ref 1234567890123');
  assert.equal(cr.direction, 'credit');
});

test('Hinglish: "X ne …" anywhere means X paid', () => {
  const goaCtx = { ...ctx, defaultGroupId: 'g1' };
  let d = parseExpense('neha ne 1500 ka petrol bharwaya, rahul aur main the saath', goaCtx);
  assert.equal(d.amount, 150000);
  assert.equal(d.payerId, 'm4');
  assert.deepEqual([...d.memberIds].sort(), ['m1', 'm2', 'm4']);
  assert.equal(d.split, 'equal');
  assert.equal(d.desc, 'Petrol');

  d = parseExpense('amit ne kal dinner ke 2400 diye', goaCtx);
  assert.equal(d.payerId, 'm3');
  assert.equal(d.date, '2026-12-11');
  assert.equal(d.memberIds.length, 4);               // only the payer named = whole group
  assert.equal(d.desc, 'Dinner');

  d = parseExpense('maine 800 ka cab kiya amit ke saath', goaCtx);
  assert.equal(d.payerId, 'm1');
  assert.deepEqual([...d.memberIds].sort(), ['m1', 'm3']);
  assert.equal(d.desc, 'Cab');

  d = parseExpense('humne 3000 ka khana mangwaya sab ke liye', goaCtx);
  assert.equal(d.payerId, 'm1');
  assert.equal(d.memberIds.length, 4);
  assert.equal(d.desc, 'Khana');

  d = parseExpense('kabir ne 500 diye', goaCtx);    // nobody called Kabir: flag it, don't guess
  assert.deepEqual(d.unknown, ['kabir']);
  assert.ok(d.confidence < 1);
});

test('"main aur amit" = just the two of us; "I paid … and amit paid …" keeps me as payer', () => {
  const goaCtx = { ...ctx, defaultGroupId: 'g1' };
  let d = parseExpense('main aur amit ne 900 ka lunch kiya', goaCtx);
  assert.deepEqual([...d.memberIds].sort(), ['m1', 'm3']);
  assert.equal(d.desc, 'Lunch');
  d = parseExpense('i paid 3000 hotel and amit paid 800 for cab', goaCtx);
  assert.equal(d.payerId, 'm1');
  assert.equal(d.complex, true);                      // two amounts: the AI helper takes it
});

test('"lunch with kabir" (nobody called Kabir yet) is a new friend, "for home" is not', () => {
  const ctx = { groups: [{ id: 'g', name: 'Goa', kind: 'group', currency: 'INR', members: [{ id: 'm', name: 'Arpit', isMe: true }, { id: 'a', name: 'Amit' }] }], today: new Date(2026, 11, 18) };
  const k = parseExpense('450 lunch with kabir', ctx);
  assert.equal(k.split, 'equal'); assert.deepEqual(k.unknown, ['kabir']); assert.equal(k.desc, 'Lunch');
  const h = parseExpense('groceries 500 for home', ctx);
  assert.equal(h.split, 'personal');
  assert.equal(parseExpense('900 dinner with amit and priya', ctx).desc, 'Dinner');
});
