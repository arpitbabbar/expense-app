// End-to-end click-through in headless Chrome. Serve the app first:
//   python3 -m http.server 8765 --bind 127.0.0.1
// then: node tests/ui/smoke.mjs [screenshot-dir]
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { launch, sleep } from './browser.mjs';

const URL = process.env.APP_URL || 'http://127.0.0.1:8765/';
const OUT = process.argv[2] || 'tests/ui/shots';
mkdirSync(OUT, { recursive: true });
const b = await launch();
const shot = name => b.shot(`${OUT}/${name}.png`);
const step = async (name, fn) => { try { await fn(); console.log('✔', name); } catch (e) { console.log('✖', name, '\n ', e.message); await shot('FAIL-' + name.replace(/\W+/g, '-')); failed = true; } };
let failed = false;

try {
  await b.scheme(true);
  await b.goto(URL);
  await b.eval('localStorage.clear()');
  await b.goto(URL);

  await step('welcome sheet on first run', async () => {
    assert.match(await b.text('#modal-body'), /Welcome to Hisaab/);
    await shot('01-welcome');
    await b.type('[name=name]', 'Arpit');
    await b.type('[name=upi]', 'arpit@okicici');
    await b.submit('[data-form=welcome]');
    assert.equal(await b.eval(`document.querySelector('#modal').classList.contains('hidden')`), true);
    await shot('02-home-empty');
  });

  await step('create a group with friends', async () => {
    await b.click('[data-action=new-group]');
    await b.type('[name=emoji]', '🏖️');
    await b.type('[data-form=new-group] [name=name]', 'Goa Trip');
    await b.type('[name=people]', 'Rahul Sharma, Amit, Neha');
    await shot('03-new-group');
    await b.submit('[data-form=new-group]');
    assert.match(await b.eval('location.hash'), /#\/group\//);
    assert.match(await b.text('#app'), /Goa Trip/);
    await shot('04-group-empty');
  });


  await step('type "amit paid 3k cab" in the group', async () => {
    await b.type('#q-group', 'amit paid 3k cab');
    await b.eval(`document.querySelector('#q-group').form.requestSubmit()`);
    await sleep(500);
    const t = await b.text('#modal-body');
    assert.match(t, /3,000/);
    assert.match(t, /Amit paid/);
    await shot('05-sheet-from-text');
    await b.click('[data-action=x-save]');
  });

  await step('type on Home: dinner with rahul and neha', async () => {
    await b.goto(URL + '#/home');
    await b.type('#q-home', '1200 dinner with rahul and neha');
    await b.eval(`document.querySelector('#q-home').form.requestSubmit()`);
    await sleep(500);
    const t = await b.text('#modal-body');
    assert.match(t, /Goa Trip/);
    assert.match(t, /split 3 ways/);
    await shot('06-sheet-dinner');
    await b.click('[data-action=x-save]');
  });

  await step('personal spend and "for neha"', async () => {
    for (const t of ['chai 40', '500 movie for neha']) {
      await b.type('#q-home', t);
      await b.eval(`document.querySelector('#q-home').form.requestSubmit()`);
      await sleep(500);
      await b.click('[data-action=x-save]');
    }
    await shot('07-home-balances');
    const home = await b.text('#app');
    assert.match(home, /₹40/.test(home) ? /₹/ : /Spent/);
  });

  await step('balances are right and add up', async () => {
    const r = await b.eval(`(async () => {
      const S = await import('./js/store.js');
      const g = S.liveGroups('group')[0];
      const bal = S.groupBalances(g.id);
      return Object.fromEntries(Object.entries(bal).map(([id, v]) => [S.state.members[id].name, v]));
    })()`);
    assert.deepEqual(r, { Arpit: 55000, 'Rahul Sharma': -115000, Amit: 225000, Neha: -165000 });
  });

  await step('group balances tab + show the working', async () => {
    await b.click('[data-action=nav][data-to="#/groups"]');
    await b.click('[data-action=open-group]');
    await b.click('[data-action=group-tab][data-v=balances]');
    await b.eval(`document.querySelectorAll('details.bal-row')[1].open = true`);
    await shot('08-balances');
    assert.match(await b.text('#app'), /Suggested payments/i);
  });

  await step('settle up sheet with UPI', async () => {
    // Make me owe someone: Amit is owed the most; record Rahul paying me instead and open a Pay row if any
    await b.click('.plan-row [data-action=settle]');
    await shot('09-settle');
    assert.match(await b.text('#modal-body'), /Settle up/);
    await b.click('[data-action=modal-close]');
  });

  await step('pay with UPI: one button per app (not whatever the phone picks, e.g. WhatsApp)', async () => {
    // A group where I owe Akshat; open the sheet from the real buttons: "Pay" on the balances row, and "Settle up" at the top
    const back = await b.eval('location.hash');
    const gid = await b.eval(`(async () => {
      const S = await import('./js/store.js');
      const g = S.createGroup({ name: '411', people: ['Akshat Singla', 'Ayush'] });
      const ak = S.groupMembers(g.id).find(m => m.name === 'Akshat Singla');
      S.updateMember(ak.id, { upi: 'akshat@okaxis' });
      S.recordPayment(g.id, ak.id, S.myMemberId(g.id), 55000, 'cash');
      return g.id;
    })()`);
    const links = () => b.eval(`[...document.querySelectorAll('#st-upi-box a')].map(a => a.textContent.trim() + ' ' + a.getAttribute('href').split('?')[0] + (a.getAttribute('href').match(/package=[\\w.]+/) || [''])[0])`);
    const open = async (ua, via = 'pay') => {
      await b.send('Emulation.setUserAgentOverride', { userAgent: ua });
      await b.goto(URL + '?ua=' + Math.random() + '#/group/' + gid);
      await b.eval(`[...document.querySelectorAll('button')].find(x => x.textContent.trim() === 'Balances').click()`);
      await sleep(250);
      if (via === 'pay') {
        assert.match(await b.text('.plan-row.mine'), /You pay Akshat Singla/);
        await b.click('.plan-row.mine [data-action=settle]');
      } else await b.click('[data-action=settle-pick]');
      await sleep(250);
      return links();
    };
    const android = await open('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36');
    assert.match(await b.text('#st-upi-box'), /Pay ₹550 to Akshat Singla with/);
    assert.deepEqual(android.slice(0, 3), ['GPay intent://paypackage=com.google.android.apps.nbu.paisa.user', 'PhonePe intent://paypackage=com.phonepe.app', 'Paytm intent://paypackage=net.one97.paytm']);
    assert.match(android[3], /Other UPI app upi:\/\/pay/);
    await shot('09b-pay-upi-apps');
    // picking PhonePe once puts it first next time; the amount box updates every link
    await b.eval(`(() => { const a = [...document.querySelectorAll('#st-upi-box a')].find(x => x.dataset.app === 'phonepe'); a.addEventListener('click', e => e.preventDefault()); a.click(); })()`);
    await b.click('[data-action=modal-close]');
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
    const viaSettle = await open(IPHONE, 'settle');
    await b.click('[data-action=modal-close]');
    const iphone = await open(IPHONE, 'pay');
    assert.deepEqual(iphone.slice(0, 3), ['PhonePe phonepe://pay', 'GPay tez://upi/pay', 'Paytm paytmmp://pay']);
    assert.deepEqual(iphone, viaSettle, 'Pay and Settle up show the same apps');
    await b.type('#st-amount', '120');
    assert.match(await b.eval(`document.querySelector('#st-upi-box a').href`), /am=120\.00/);
    assert.match(await b.text('#st-upi-box'), /Copy akshat@okaxis/);
    await b.click('[data-action=modal-close]');
    await b.send('Emulation.setUserAgentOverride', { userAgent: '' });
    await b.eval(`(async () => { const S = await import('./js/store.js'); S.updateGroup('${gid}', { deleted: true }); })()`);
    await b.goto(URL + '?back#' + back.slice(1));
  });

  await step('items split (drinks problem)', async () => {
    await b.click('[data-action=add][data-gid]');
    await b.type('#x-amount', '2000');
    await b.click('[data-action=x-mode][data-v=items]');
    await b.eval(`(() => { const i = document.querySelectorAll('[data-xitem="0"]'); i[0].value = 'Food'; i[0].dispatchEvent(new Event('input', {bubbles:true})); i[1].value = '1400'; i[1].dispatchEvent(new Event('input', {bubbles:true})); })()`);
    await b.click('[data-action=x-item-add]');
    await b.eval(`(() => { const i = document.querySelectorAll('[data-xitem="1"]'); i[0].value = 'Beer'; i[0].dispatchEvent(new Event('input', {bubbles:true})); i[1].value = '400'; i[1].dispatchEvent(new Event('input', {bubbles:true})); })()`);
    // Neha doesn't drink
    await b.eval(`[...document.querySelectorAll('[data-action=x-item-who][data-v="1"]')].find(x => x.textContent === 'Neha').click()`);
    await sleep(200);
    await shot('10-items-split');
    const t = await b.text('#modal-body');
    assert.match(t, /tax\/tip\/service ₹200/);
    await b.click('[data-action=modal-close]');
  });

  await step('paste a bank SMS → inbox → Mine', async () => {
    await b.goto(URL + '#/home');
    await b.type('#q-home', 'Sent Rs.349.00 From HDFC Bank A/C *1234 To SWIGGY On 12/12/26 Ref 434512345678 Not You? Call 18002586161');
    await b.eval(`document.querySelector('#q-home').form.requestSubmit()`);
    await sleep(500);
    assert.match(await b.eval('location.hash'), /inbox/);
    await shot('11-inbox');
    await b.click('[data-action=inbox-mine]');
    assert.match(await b.text('#app'), /All sorted/);
  });

  await step('spending screen counts only my share', async () => {
    await b.goto(URL + '#/spending');
    await shot('12-spending');
    // my shares: cab 750 + dinner 400 + chai 40 + swiggy 349 (movie for Neha isn't mine)
    assert.match(await b.text('.spend-total'), /₹1,539/);
  });

  await step('settings + capture setup', async () => {
    await b.goto(URL + '#/settings');
    await shot('13-settings');
    await b.click('[data-action=capture-setup]');
    await shot('14-capture-setup');
    await b.click('[data-action=modal-close]');
  });

  await step('people: add, remove, blocked while owing', async () => {
    await b.goto(URL + '#/groups');
    await b.click('[data-action=open-group]');
    await b.click('.g-summary [data-action=people]');
    await b.type('[data-form=add-member] [name=name]', 'Kabir');
    await b.submit('[data-form=add-member]');
    assert.match(await b.text('#sheet, .sheet, body'), /Kabir/);
    await shot('17-people');
    await b.eval('window.confirm = () => true');
    await b.eval(`[...document.querySelectorAll('[data-action=member-remove]')].find(x => /Kabir/.test(x.getAttribute('aria-label'))).click()`);
    await sleep(300);
    assert.match(await b.text('#snackbar'), /Kabir removed/);
    await b.eval(`[...document.querySelectorAll('[data-action=member-remove]')].find(x => /Neha/.test(x.getAttribute('aria-label'))).click()`);
    await sleep(300);
    assert.match(await b.text('body'), /Settle up first/);
    await shot('18-people-owes');
    // add by email only → name from the email
    await b.type('[data-form=add-member] [name=email]', 'avesh.k@gmail.com');
    await b.submit('[data-form=add-member]');
    assert.match(await b.text('body'), /Avesh K[\s\S]*Invited · avesh\.k@gmail\.com/);
    // added twice → warning → "Make one"
    await b.type('[data-form=add-member] [name=name]', 'Avesh K');
    await b.submit('[data-form=add-member]');
    assert.match(await b.text('#toast, body'), /already in the group/);
    await shot('19-people-email');
    await b.click('[data-action=modal-close]');
  });

  await step('same person twice: warning on the group, one tap to merge', async () => {
    await b.goto(URL + '#/groups');
    await b.click('[data-action=open-group]');
    const gid = (await b.eval('location.hash')).split('/')[2];
    await b.eval(`import('./js/store.js').then(S => S.addMember('${gid}', 'rahul sharma'))`);
    await sleep(300);
    assert.match(await b.text('#app'), /Rahul Sharma is in this group twice/);
    await shot('20-dup-warning');
    await b.click('.g-summary .note-warn [data-action=people]');
    await b.eval('window.confirm = () => true');
    await b.click('#modal-body .note-warn [data-action=member-merge]');
    await sleep(300);
    assert.doesNotMatch(await b.text('#modal-body'), /twice/);
    assert.equal((await b.text('#modal-body')).match(/Rahul Sharma/gi).join(), 'Rahul Sharma', 'the original name stays');
    // edit sheet: rename + email, "Same person" form present
    await b.eval(`[...document.querySelectorAll('[data-action=member-edit]')][0].click()`);
    await sleep(200);
    assert.match(await b.text('#modal-body'), /Added twice\?/i);
    await shot('21-member-sheet');
    await b.click('[data-action=modal-close]');
  });

  await step('fixes from the button audit', async () => {
    // "1200 dinner everyone" on Home goes to the most recent group, not "just you"
    await b.goto(URL + '#/home');
    await b.type('#q-home', '1200 dinner everyone');
    await b.eval(`document.querySelector('#q-home').form.requestSubmit()`);
    await sleep(500);
    assert.match(await b.text('#modal-body'), /Goa Trip/);
    assert.match(await b.text('#x-preview, #modal-body'), /split \d ways/, 'preview filled in when the sheet opens');
    // Adjust → Equally keeps everyone
    await b.click('[data-action=x-mode][data-v=adjust]');
    await b.click('[data-action=x-mode][data-v=equal]');
    const ticked = await b.eval(`document.querySelectorAll('#x-split input[type=checkbox]:checked, #x-split .on, #x-split [aria-pressed=true]').length`);
    assert.match(await b.text('#modal-body'), /split [4-9] ways/, 'everyone still in after Adjust → Equally (' + ticked + ')');
    // Back closes the sheet
    await b.eval('history.back()');
    await sleep(400);
    assert.equal(await b.eval(`document.querySelector('#modal').classList.contains('hidden')`), true, 'sheet closed by Back');
    // currency can't change once there are expenses
    await b.goto(URL + '#/groups');
    await b.click('[data-action=open-group]');
    await b.click('[data-action=group-settings]');
    assert.equal(await b.eval(`!!document.querySelector('[data-gset=currency]')`), false);
    assert.match(await b.text('#modal-body'), /Fixed once there are expenses/);
    await b.click('[data-action=modal-close]');
  });

  await step('edit history: tap an expense to see who changed what', async () => {
    await b.goto(URL + '#/activity');
    const openCab = () => b.eval(`[...document.querySelectorAll('[data-action=edit-entry]')].find(x => /cab/i.test(x.textContent)).click()`);
    await openCab(); await sleep(300);
    assert.match(await b.text('#modal-body'), /History[\s\S]*You added it/i);
    await b.type('#x-amount', '3500');
    await b.type('[data-x=desc]', 'Cab to Baga');
    await b.click('[data-action=x-save]');
    await openCab(); await sleep(300);
    const h = await b.text('.history');
    assert.match(h, /You edited/);
    assert.match(h, /Amount ₹3,000 → ₹3,500/);
    assert.match(h, /Title “Cab” → “Cab to Baga”/);
    assert.match(h, /Each share ₹750 → ₹875 \(4 people\)/);
    assert.doesNotMatch(h, /Paid by/, 'same payer: no "Amit → Amit" line');
    assert.ok(h.indexOf('You edited') < h.indexOf('You added it'), 'newest first');
    await b.eval(`document.querySelector('.history').scrollIntoView()`);
    await shot('24-edit-history');
    const [dt, nt] = await b.eval(`['date', 'note'].map(k => { const r = document.querySelector('[data-x=' + k + ']').getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, h: r.height }; })`);
    assert.ok(dt.t === nt.t && dt.h === nt.h && dt.r < nt.l, 'Date and Note boxes line up and do not overlap');
    await b.click('[data-action=modal-close]');
  });

  await step("what's new: dot on Settings until you open the list", async () => {
    await b.eval(`(async () => { const S = await import('./js/store.js'); S.state.settings.seenVersion = '17'; S.save(); })()`);
    await b.goto(URL + '#/settings');
    assert.equal(await b.eval(`document.querySelector('.tabbar [data-to="#/settings"]').classList.contains('dot')`), true);
    assert.match(await b.text('.whats-new'), /What's new[\s\S]*New/);
    await b.click('.whats-new');
    assert.match(await b.text('#modal-body'), /Version 20[\s\S]*Version 18[\s\S]*History[\s\S]*Version 17/);
    await shot('25-whats-new');
    await b.click('[data-action=modal-close]');
    assert.equal(await b.eval(`document.querySelector('.tabbar [data-to="#/settings"]').classList.contains('dot')`), false);
    assert.doesNotMatch(await b.text('.whats-new'), /New$/);
  });

  await step('delete with undo', async () => {
    await b.goto(URL + '#/activity');
    await b.click('[data-action=edit-entry]');
    await b.click('[data-action=x-delete]');
    assert.match(await b.text('#snackbar'), /deleted/i);
    await b.click('[data-action=undo]');
    assert.doesNotMatch(await b.text('#app'), /Restore/);
  });

  await step('loaders: sending a code, the code screen, a wrong code', async () => {
    // Fake a slow Supabase: "send code" succeeds after 1.2 s, "verify" says the code is wrong
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { window.__fakeAuth = true; const real = window.fetch; window.fetch = async (u, o) => {
      const s = String(u && u.url || u);
      if (!/\\/auth\\/v1\\/(otp|verify)/.test(s)) return real(u, o);
      await new Promise(r => setTimeout(r, 1200));
      const ok = /otp/.test(s), body = ok ? {} : { code: 403, error_code: 'otp_expired', msg: 'Token has expired or is invalid' };
      return new Response(JSON.stringify(body), { status: ok ? 200 : 403, headers: { 'content-type': 'application/json' } });
    }; })()` });
    await b.goto(URL + '?fake-auth#/settings');   // a new page load, so the fake is in place
    assert.equal(await b.eval('window.__fakeAuth === true'), true, 'fake auth not installed: stop before touching the real server');
    await b.click('[data-action=login]');
    await b.type('[data-form=login-email] [name=email]', 'Test@Example.com');
    await b.eval(`document.querySelector('[data-form=login-email]').requestSubmit()`);
    await sleep(250);
    assert.match(await b.text('[data-form=login-email] button'), /Sending code/);
    assert.equal(await b.eval(`document.querySelector('[data-form=login-email] button').disabled`), true);
    await shot('17-sending-code');
    const until = async (re, ms = 8000) => { for (let t = 0; t < ms && !re.test(await b.text('#modal-body')); t += 200) await sleep(200); };
    await until(/Enter the code/);
    assert.match(await b.text('#modal-body'), /Enter the code[\s\S]*test@example\.com/);
    assert.match(await b.text('[data-action=resend-code]'), /Resend code in \d+s/);
    assert.equal(await b.eval(`document.querySelector('[data-action=resend-code]').disabled`), true);
    await shot('18-code-screen');
    await b.type('.code-input', '12a3456');   // non-digits dropped, sends itself at OTP_LENGTH (6) digits
    await sleep(250);
    assert.equal(await b.eval(`document.querySelector('.code-input').value`), '123456');
    assert.match(await b.text('[data-form=login-code] button'), /Checking/);
    await until(/wrong or has expired/);
    assert.match(await b.text('#modal-body'), /wrong or has expired/);
    assert.equal(await b.eval(`document.querySelector('.code-input').value`), '');
    await b.click('[data-action=code-other-email]');
    assert.match(await b.text('#modal-body'), /We'll email you a 6-digit code/);
    await b.click('[data-action=modal-close]');
  });

  await step('scan bill: the photo is never lost, even if the screen redraws while the camera is open', async () => {
    // Signed in (fake session) + a slow fake AI, so this never touches the real server
    await b.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
      window.__fakeScan = true;
      const b64 = o => btoa(JSON.stringify(o)).replace(/=+$/, '').replace(/\\+/g, '-').replace(/\\//g, '_');
      const uid = '11111111-1111-1111-1111-111111111111', exp = Math.floor(Date.now() / 1000) + 86400 * 30;
      const user = { id: uid, aud: 'authenticated', role: 'authenticated', email: 'me@example.com', email_confirmed_at: new Date().toISOString(), is_anonymous: false, app_metadata: {}, user_metadata: {} };
      const jwt = b64({ alg: 'HS256', typ: 'JWT' }) + '.' + b64({ sub: uid, exp, role: 'authenticated' }) + '.x';
      if (!localStorage.getItem('hisaab-auth')) localStorage.setItem('hisaab-auth', JSON.stringify({ access_token: jwt, refresh_token: 'r', token_type: 'bearer', expires_in: 86400 * 30, expires_at: exp, user }));
      const real = window.fetch;
      window.fetch = async (u, o) => {
        const s = String(u && u.url || u);
        if (!s.includes('supabase.co')) return real(u, o);
        const j = body => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
        if (s.includes('/functions/v1/parse') && JSON.parse(o.body).mode === 'payments') {
          const n = window.__shot = (window.__shot || 0) + 1, d = JSON.parse(o.body).today;
          await new Promise(r => setTimeout(r, 900));
          const p = (payee, amount, more) => ({ payee, amount, date: d, time: '', direction: 'out', status: 'ok', ...more });
          return j({ payments: n % 2 ? [p('Swiggy', 450), p('Chai Point', 20), p('Chai Point', 20), p('Zubin Mehta', 1275), p('Neha', 300, { direction: 'in' }), p('Toit Brewpub', 1200)]
            : [p('Zubin Mehta', 1275), p('Uber', 220, { status: 'failed' }), p('Blinkit', 0)] });
        }
        if (s.includes('/functions/v1/parse')) { try { window.__lastScan = JSON.parse(o.body).image.slice(0, 40); } catch (e) { /* */ } await new Promise(r => setTimeout(r, 1500)); return j({ amount: 840, currency: 'INR', description: 'Dinner at Toit', category: 'food', paid_by: [], split: { type: 'personal', people: [] }, items: [{ name: 'Paneer tikka', amount: 320 }, { name: 'Pizza', amount: 380 }, { name: 'Lime soda x2', amount: 100 }] }); }
        return j(s.includes('/rpc/') ? 0 : []);
      };
    })()` });
    await b.goto(URL + '?fake-scan#/home');
    assert.equal(await b.eval('window.__fakeScan === true'), true, 'fake not installed: stop before touching the real server');
    await b.eval(`window.__oldBtn = document.querySelector('[data-action=scan]')`);
    await b.click('[data-action=scan]');   // opens the camera / photo picker
    // coming back from the camera: the app syncs and redraws the screen before the photo arrives
    await b.eval(`document.dispatchEvent(new Event('visibilitychange'))`);
    await sleep(400);
    assert.equal(await b.eval('window.__oldBtn.isConnected'), false, 'screen was redrawn');
    await b.eval(`(async () => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 600; const x = c.getContext('2d');
      x.fillStyle = '#fff'; x.fillRect(0, 0, 400, 600); x.fillStyle = '#000'; x.font = '28px monospace'; x.fillText('TOTAL 840', 60, 300);
      const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
      const dt = new DataTransfer(); dt.items.add(new File([blob], 'bill.jpg', { type: 'image/jpeg' }));
      const inp = document.querySelector('#scan-file'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    assert.match(await b.text('#modal-body'), /Reading your bill/);
    for (let t = 0; t < 6000 && !/Add expense/.test(await b.text('#modal-body')); t += 200) await sleep(200);
    assert.match(await b.text('#modal-body'), /₹840 · Dinner at Toit/);
    // the bill's items come along: move it to the group, then "Split by item" has them filled in
    await b.eval(`[...document.querySelectorAll('[data-action=x-group]')].find(x => x.textContent.includes('Goa')).click()`);
    await sleep(250);
    assert.match(await b.text('.hint-btn'), /3 items read from the bill/);
    await b.click('.hint-btn');
    assert.deepEqual(await b.eval(`[...document.querySelectorAll('[data-xitem][data-f=name]')].map(i => i.value)`), ['Paneer tikka', 'Pizza', 'Lime soda x2']);
    assert.deepEqual(await b.eval(`[...document.querySelectorAll('[data-xitem][data-f=amount]')].map(i => i.value)`), ['320', '380', '100']);
    assert.match(await b.text('#x-split'), /tax\/tip\/service ₹40/);
    await shot('22-bill-items');
    await b.click('[data-action=modal-close]');
    // a bill PDF (e.g. a Swiggy / Amazon invoice) goes to the AI as it is, with its name shown while it reads
    await b.click('[data-action=scan]');
    await b.eval(`(() => {
      const pdf = '%PDF-1.4\\n1 0 obj<</Type/Catalog>>endobj\\ntrailer<</Root 1 0 R>>\\n%%EOF';
      const dt = new DataTransfer(); dt.items.add(new File([pdf], 'Swiggy-invoice.pdf', { type: 'application/pdf' }));
      const inp = document.querySelector('#scan-file'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await sleep(300);
    assert.match(await b.text('#modal-body'), /Reading your bill[\s\S]*Swiggy-invoice\.pdf/);
    await shot('23-scan-pdf');
    for (let t = 0; t < 6000 && !/Add expense/.test(await b.text('#modal-body')); t += 200) await sleep(200);
    assert.match(await b.eval('window.__lastScan'), /^data:application\/pdf;base64,JVBER/);
    assert.match(await b.text('#modal-body'), /₹840/);
    await b.click('[data-action=modal-close]');
    // the phone closed the app while the camera was open: say so instead of nothing
    await b.click('[data-action=scan]');
    await b.goto(URL + '?fake-scan-2#/home');
    await sleep(900);
    assert.match(await b.text('#toast'), /didn't come through/);
  });

  await step('payment screenshots: read many, check, save, and nothing twice', async () => {
    await b.goto(URL + '?fake-shots#/home');
    assert.equal(await b.eval('window.__fakeScan === true'), true, 'fake not installed: stop before touching the real server');
    const pick = () => b.eval(`(async () => {
      const dt = new DataTransfer();
      for (const n of ['a', 'b']) { const c = document.createElement('canvas'); c.width = 500; c.height = 1000; c.getContext('2d').fillRect(0, 0, 9, 9);
        dt.items.add(new File([await new Promise(r => c.toBlob(r))], n + '.png', { type: 'image/png' })); }
      const inp = document.querySelector('#shots-file'); inp.files = dt.files; inp.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    const found = async () => { for (let t = 0; t < 8000 && !/Found \d/.test(await b.text('#modal-body')); t += 200) await sleep(200); };
    const ticks = () => b.eval(`[...document.querySelectorAll('.pay-row')].map(r => r.querySelector('.pay-name').value + (r.querySelector('.pay-tick').checked ? ' ✓' : '') )`);
    await b.click('[data-action=shots]');
    await pick(); await sleep(250);
    assert.match(await b.text('#modal-body'), /Reading your payments/);
    await found();
    assert.match(await b.text('#modal-body'), /Found 9 payments/);
    assert.deepEqual(await ticks(), ['Swiggy ✓', 'Chai Point ✓', 'Chai Point ✓', 'Zubin Mehta ✓', 'Toit Brewpub', 'Blinkit', 'Neha', 'Zubin Mehta', 'Uber']);
    assert.match(await b.text('[data-action=pay-save]'), /Add 4 payments/);
    assert.match(await b.text('.pay-list'), /Maybe already added as “.*Dinner/i, 'same amount and day under another name: you decide');
    const boxes = await b.eval(`(() => { const r = document.querySelector('.pay-row'), w = r.getBoundingClientRect(); return [...r.querySelectorAll('input, button')].every(x => { const c = x.getBoundingClientRect(); return c.left >= w.left && c.right <= w.right; }) && document.documentElement.scrollWidth <= innerWidth; })()`);
    assert.equal(boxes, true, 'everything fits inside the row');
    await shot('26-payments-check');
    // fill in the amount that was cut off → it ticks itself
    await b.eval(`(() => { const i = [...document.querySelectorAll('.pay-row')][5].querySelector('.num'); i.value = '310'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    assert.match(await b.text('[data-action=pay-save]'), /Add 5 payments/);
    // Zubin's goes to Split, the rest are mine
    await b.eval(`[...document.querySelectorAll('.pay-row')][3].querySelector('[data-v=split]').click()`);
    await b.click('[data-action=pay-all-mine]');
    await b.click('[data-action=pay-save]');
    assert.match(await b.text('#snackbar'), /4 saved as yours · 1 in your Inbox/);
    assert.match(await b.eval('location.hash'), /inbox/);
    assert.match(await b.text('#app'), /Zubin Mehta/);
    await shot('27-payments-inbox');
    // the same screenshots again: all known (Blinkit's amount can't be read, so it can't be matched)
    await b.click('[data-action=shots]');
    await pick(); await found();
    assert.deepEqual((await ticks()).filter(x => x.includes('✓')), []);
    assert.equal(await b.eval(`document.querySelector('[data-action=pay-save]').disabled`), true);
    assert.match(await b.eval(`document.querySelector('.pay-skipped').textContent`), /Already added: Swiggy/);
    await b.click('[data-action=pay-cancel]');
    assert.equal(await b.eval(`document.querySelector('#modal').classList.contains('hidden')`), true);
    await b.goto(URL + '?fake-shots2#/home');
    await shot('28-home-shots');
  });

  await step('light theme', async () => {
    await b.scheme(false);
    await b.goto(URL + '#/home');
    await shot('15-home-light');
    await b.goto(URL + '#/groups');
    await shot('16-groups-light');
  });

  assert.deepEqual(b.errors, [], 'no JavaScript errors');
  console.log(failed ? '\nSOME STEPS FAILED' : '\nAll UI steps passed, no JS errors');
} catch (e) {
  console.log('✖', e.message, b.errors);
  failed = true;
} finally {
  await b.close();
  process.exit(failed ? 1 : 0);
}
