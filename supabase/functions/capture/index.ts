// Supabase Edge Function "capture": your personal capture link.
// An iPhone Shortcut / Android SMS forwarder POSTs a bank SMS or UPI message here; it waits in your
// Inbox until the app picks it up (then it's deleted from the server). Only payment-looking messages
// are kept: OTPs and everything else are refused.
//
//   POST https://<project>.supabase.co/functions/v1/capture?t=<your secret>
//   body: {"text": "..."}  or  form field text=...  or  plain text
//
// Deploy with "Verify JWT" OFF (the secret in the link is the key). Self-contained: paste as one file.

const MAX_PER_DAY = 300;

/** Is this worth keeping? (A payment alert, not an OTP / promo / chat.) */
export function looksLikePayment(text) {
  const t = String(text || '');
  if (t.length < 15 || t.length > 2000) return false;
  if (/\b(otp|one[ -]time password|verification code|is your code)\b/i.test(t)) return false;
  if (!/(rs\.?|inr|₹)\s*[\d,]+(\.\d{1,2})?|[\d,]+(\.\d{1,2})?\s*(rs\.?|inr|₹)|debited by\s*[\d,]+/i.test(t)) return false;
  return /\b(debited|spent|sent|paid|withdrawn|purchase|transferred|deducted|txn)\b/i.test(t);
}

export async function sha256hex(s) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function readText(req) {
  const type = req.headers.get('content-type') || '';
  if (type.includes('application/json')) {
    const j = await req.json().catch(() => ({}));
    return String(j.text ?? j.message ?? j.body ?? j.sms ?? j.content ?? '');
  }
  if (type.includes('form')) {
    const f = await req.formData().catch(() => null);
    return String(f?.get('text') ?? f?.get('message') ?? f?.get('body') ?? '');
  }
  return await req.text();
}

const env = k => (globalThis.Deno ? Deno.env.get(k) : process.env[k]) || '';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function db(path, init = {}) {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  return fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    ...init,
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'content-type': 'application/json', ...(init.headers || {}) },
  });
}

const store = {
  async userFor(hash) {
    const r = await db(`capture_tokens?token_hash=eq.${hash}&select=user_id`);
    const rows = r.ok ? await r.json() : [];
    return rows[0]?.user_id || null;
  },
  async countToday(uid) {
    const since = new Date(Date.now() - 86400000).toISOString();
    const r = await db(`inbox?user_id=eq.${uid}&created_at=gte.${since}&select=id`, { headers: { Prefer: 'count=exact', Range: '0-0' } });
    return +(r.headers.get('content-range') || '/0').split('/')[1] || 0;
  },
  async isDuplicate(uid, text) {
    const r = await db(`inbox?user_id=eq.${uid}&text=eq.${encodeURIComponent(text)}&select=id&limit=1`);
    return r.ok && (await r.json()).length > 0;
  },
  async insert(uid, text, source) {
    const r = await db('inbox', { method: 'POST', body: JSON.stringify({ user_id: uid, text, source }), headers: { Prefer: 'return=minimal' } });
    if (!r.ok) throw new Error('insert failed ' + r.status);
  },
};

export async function handle(req, s = store) {
  if (req.method !== 'POST' && req.method !== 'GET') return json(405, { error: 'POST only' });
  const url = new URL(req.url);
  const token = url.searchParams.get('t') || (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!/^[a-f0-9]{64}$/.test(token)) return json(401, { error: 'Missing or bad capture link' });
  const uid = await s.userFor(await sha256hex(token));
  if (!uid) return json(401, { error: 'This capture link was turned off. Make a new one in the app.' });
  if (req.method === 'GET') return json(200, { ok: true, message: 'Capture link works. Send payment messages with POST.' });

  const text = (await readText(req)).replace(/\s+/g, ' ').trim();
  if (!looksLikePayment(text)) return json(200, { ok: true, kept: false, reason: 'Not a payment message' });
  if (await s.countToday(uid) >= MAX_PER_DAY) return json(429, { error: 'Too many messages today' });
  if (await s.isDuplicate(uid, text)) return json(200, { ok: true, kept: false, reason: 'Already received' });
  const source = /^[a-z]{2,12}$/.test(url.searchParams.get('src') || '') ? url.searchParams.get('src') : 'sms';
  await s.insert(uid, text, source);
  return json(200, { ok: true, kept: true });
}

if (globalThis.Deno?.serve) Deno.serve(req => handle(req).catch(e => { console.error(e); return json(500, { error: 'Something went wrong' }); }));
