// UPI links: each app gets a link that opens exactly that app (a plain upi:// link often opens WhatsApp).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { upiLink, UPI_APPS, platform } from '../js/settle.js';

const p = { vpa: 'rahul@okhdfcbank', name: 'Rahul Sharma', amount: 55050, note: 'Hisaab Goa Trip' };
const phonepe = UPI_APPS.find(a => a.id === 'phonepe');

test('plain link has everything filled in', () => {
  const l = upiLink(p);
  assert.ok(l.startsWith('upi://pay?'));
  const q = new URLSearchParams(l.split('?')[1]);
  assert.equal(q.get('pa'), 'rahul@okhdfcbank');
  assert.equal(q.get('am'), '550.50');
  assert.equal(q.get('pn'), 'Rahul Sharma');
  assert.equal(q.get('cu'), 'INR');
  assert.ok(!l.includes('+'), 'spaces as %20, not +');
});

test('Android: intent pinned to the app package', () => {
  const l = upiLink(p, phonepe, 'android');
  assert.match(l, /^intent:\/\/pay\?pa=rahul%40okhdfcbank.*#Intent;scheme=upi;package=com\.phonepe\.app;end$/);
});

test('iPhone: the app\'s own scheme', () => {
  assert.match(upiLink(p, phonepe, 'ios'), /^phonepe:\/\/pay\?pa=/);
  assert.match(upiLink(p, UPI_APPS.find(a => a.id === 'gpay'), 'ios'), /^tez:\/\/upi\/pay\?pa=/);
  assert.ok(upiLink(p, phonepe, 'other').startsWith('upi://pay?'), 'laptop: plain link');
});

test('platform detection', () => {
  assert.equal(platform('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5), 'ios');
  assert.equal(platform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 5), 'ios');   // iPad
  assert.equal(platform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0), 'other');
  assert.equal(platform('Mozilla/5.0 (Linux; Android 14; Pixel 8)', 5), 'android');
});
