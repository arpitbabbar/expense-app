// Edge Functions, run in Node with fake Supabase/AI (no network, no keys).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as P from '../supabase/functions/parse/index.ts';
import * as C from '../supabase/functions/capture/index.ts';

const post = (url, body, headers = {}) => new Request(url, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } });

test('parse: needs a signed-in user, validates, caps, cleans the answer', async () => {
  const base = { currentUser: async () => ({ id: 'u1' }), bumpUsage: async () => 1 };
  const ok = {
    amount: 3800, currency: 'INR', description: 'Hotel + cab', category: 'stay', date: '2026-12-11', group: 'Goa',
    paid_by: [{ name: 'me', amount: 3000 }, { name: 'Amit', amount: 800 }], split: { type: 'equal', people: [{ name: 'me', amount: 0 }] }, items: [], confidence: 0.9,
  };
  let seen;
  const ask = async input => { seen = input; return ok; };

  let r = await P.handle(post('http://x/parse', { text: 'hi' }), { ...base, currentUser: async () => null, ask });
  assert.equal(r.status, 401);

  r = await P.handle(post('http://x/parse', { text: '' }), { ...base, ask });
  assert.equal(r.status, 400);

  r = await P.handle(post('http://x/parse', { text: 'i paid 3000 hotel and amit 800 cab', today: '2026-12-12', me: 'Arpit', groups: [{ name: 'Goa', currency: 'INR', members: ['me', 'Amit'] }] }), { ...base, ask });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), ok);
  assert.match(P.userPrompt(seen.text, seen.context), /Goa/);

  r = await P.handle(post('http://x/parse', { text: 'x 100' }), { ...base, bumpUsage: async () => 51, ask });
  assert.equal(r.status, 429);

  r = await P.handle(post('http://x/parse', { text: 'x 100' }), { ...base, ask: async () => { throw new Error('boom'); } });
  assert.equal(r.status, 502);

  r = await P.handle(post('http://x/parse', { image: 'data:text/html;base64,AAAA' }), { ...base, ask });
  assert.equal(r.status, 400);
});

test('parse: junk from the model is made safe', () => {
  const c = P.clean({ amount: -5, currency: 'rupees', category: 'weapons', date: 'tomorrow', split: { type: 'nonsense', people: 'x' }, paid_by: [{ name: '' }] });
  assert.equal(c.amount, 0);
  assert.equal(c.currency, 'INR');
  assert.equal(c.category, 'other');
  assert.equal(c.date, '');
  assert.equal(c.split.type, 'personal');
  assert.deepEqual(c.paid_by, []);
});

test('parse: bill PDFs are accepted and sent to each AI the way it wants them', () => {
  const v = P.validate({ image: 'data:application/pdf;base64,JVBERi0xLjQK' });
  assert.deepEqual(v.image, { mediaType: 'application/pdf', data: 'JVBERi0xLjQK' });
  assert.equal(P.validate({ image: 'data:image/png;base64,AAAA' }).image.mediaType, 'image/png');
  assert.match(P.validate({ image: 'data:application/zip;base64,AAAA' }).error, /JPEG, PNG, WebP or PDF/);
  assert.match(P.validate({ image: 'data:application/pdf;base64,' + 'A'.repeat(4_300_000) }).error, /PDF too large/);
  assert.equal(P.validate({ image: 'data:application/pdf;base64,' + 'A'.repeat(3_000_000) }).error, undefined);   // a 2 MB PDF is fine
  assert.match(P.validate({ image: 'data:image/jpeg;base64,' + 'A'.repeat(2_100_000) }).error, /Image too large/);
  assert.deepEqual(P.claudeMedia(v.image), { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'JVBERi0xLjQK' } });
  assert.equal(P.claudeMedia({ mediaType: 'image/jpeg', data: 'x' }).type, 'image');
  assert.deepEqual(P.geminiMedia(v.image), { inline_data: { mime_type: 'application/pdf', data: 'JVBERi0xLjQK' } });
});

test('parse: bill line items are kept, junk lines dropped', () => {
  const c = P.clean({ amount: 840, items: [{ name: 'Paneer tikka', amount: 320 }, { name: 'Pizza x2', amount: '380' }, { name: '', amount: 50 }, { name: 'Free water', amount: 0 }, { name: 'Bad', amount: -9 }, 'junk'] });
  assert.deepEqual(c.items, [{ name: 'Paneer tikka', amount: 320 }, { name: 'Pizza x2', amount: 380 }]);
  assert.deepEqual(P.clean({ amount: 100 }).items, []);
  assert.equal(P.geminiSchema(P.SCHEMA).properties.items.items.properties.amount.type, 'NUMBER');
  assert.match(P.SYSTEM, /items: for a bill or receipt/);
});

test('parse: schema follows the structured-output rules (every object closed and fully required)', () => {
  const walk = s => {
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort());
      Object.values(s.properties).forEach(walk);
    }
    if (s.type === 'array') walk(s.items);
  };
  walk(P.SCHEMA);
  walk(P.PAYMENTS_SCHEMA);
});

test('capture: payment messages only', () => {
  assert.equal(C.looksLikePayment('Sent Rs.500.00 From HDFC Bank A/C *1234 To SWIGGY On 12/12/26 Ref 434512345678'), true);
  assert.equal(C.looksLikePayment('Dear UPI user A/C X1234 debited by 250.0 on date 12Dec26 trf to ZOMATO Refno 5012'), true);
  assert.equal(C.looksLikePayment('123456 is your OTP for txn of Rs 500 at Amazon'), false);
  assert.equal(C.looksLikePayment('Get 50% off on Rs 999 plans! Recharge now'), false);
  assert.equal(C.looksLikePayment('hello'), false);
});

test('capture: link, de-dupe, daily cap', async () => {
  const token = 'a'.repeat(64);
  const hash = await C.sha256hex(token);
  const rows = [];
  const fake = {
    userFor: async h => (h === hash ? 'u1' : null),
    countToday: async () => rows.length,
    isDuplicate: async (u, t) => rows.some(r => r.text === t),
    insert: async (u, text, source) => rows.push({ u, text, source }),
  };
  const sms = 'Sent Rs.500.00 From HDFC Bank A/C *1234 To SWIGGY On 12/12/26 Ref 434512345678';

  assert.equal((await C.handle(post('http://x/capture?t=bad', { text: sms }), fake)).status, 401);
  assert.equal((await C.handle(post(`http://x/capture?t=${'b'.repeat(64)}`, { text: sms }), fake)).status, 401);
  assert.equal((await C.handle(new Request(`http://x/capture?t=${token}`), fake)).status, 200);

  let r = await (await C.handle(post(`http://x/capture?t=${token}`, { text: sms }), fake)).json();
  assert.equal(r.kept, true);
  r = await (await C.handle(post(`http://x/capture?t=${token}`, { text: sms }), fake)).json();
  assert.equal(r.kept, false);                          // duplicate
  r = await (await C.handle(post(`http://x/capture?t=${token}&src=shortcut`, 'Rs 120 spent on UPI to OLA ref 1', { 'content-type': 'text/plain' }), fake)).json();
  assert.equal(r.kept, true);                           // plain-text body
  assert.equal(rows[1].source, 'shortcut');
  r = await (await C.handle(post(`http://x/capture?t=${token}`, { text: '998877 is your OTP. Rs 1 debited' }), fake)).json();
  assert.equal(r.kept, false);                          // OTP refused
  assert.equal(rows.length, 2);

  const full = { ...fake, countToday: async () => 300 };
  assert.equal((await C.handle(post(`http://x/capture?t=${token}`, { text: sms + ' x' }), full)).status, 429);
});

test('parse: Gemini schema keeps our own "type" field intact', () => {
  const g = P.geminiSchema(P.SCHEMA);
  assert.equal(g.type, 'OBJECT');
  assert.equal(g.properties.split.properties.type.type, 'STRING');
  assert.deepEqual(g.properties.split.properties.type.enum, ['personal', 'equal', 'all', 'exact', 'for']);
  assert.equal(g.properties.paid_by.items.properties.amount.type, 'NUMBER');
  assert.ok(!JSON.stringify(g).includes('additionalProperties'));
  assert.ok(!JSON.stringify(g).includes('[OBJECT'));
});

test('parse: payment-history screenshots return a clean list', async () => {
  const deps = { currentUser: async () => ({ id: 'u1' }), bumpUsage: async () => 1 };
  let seen;
  const ask = async i => { seen = i; return { payments: [{ payee: ' Swiggy ', amount: '450', date: '2026-12-24', time: '21:05', direction: 'out', status: 'ok' },
    { payee: 'Neha', amount: 300, date: '2027-01-02', time: '9pm', direction: 'in', status: 'weird' }, { payee: 'Cut', amount: -4, date: 'x' }, {}, null] }; };
  const r = await P.handle(post('http://x/parse', { mode: 'payments', image: 'data:image/jpeg;base64,AAAA', today: '2026-12-26' }), { ...deps, ask });
  assert.deepEqual((await r.json()).payments, [
    { payee: 'Swiggy', amount: 450, date: '2026-12-24', time: '21:05', direction: 'out', status: 'ok' },
    { payee: 'Neha', amount: 300, date: '', time: '', direction: 'in', status: 'ok' },
    { payee: 'Cut', amount: 0, date: '', time: '', direction: 'out', status: 'ok' }]);
  assert.equal(P.job(seen).schema, P.PAYMENTS_SCHEMA);
  assert.equal(P.job({ ...seen, mode: 'expense' }).schema, P.SCHEMA);
  assert.equal((await P.handle(post('http://x/parse', { mode: 'payments', text: 'hi' }), { ...deps, ask })).status, 400);
});
