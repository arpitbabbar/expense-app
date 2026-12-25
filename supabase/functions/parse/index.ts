// Supabase Edge Function "parse": the AI helper.
// Turns a tricky expense message (or a receipt / UPI screenshot) into structured JSON.
// The app only calls it when its own on-phone reader isn't sure.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   AI_PROVIDER        "gemini" (default) or "claude"
//   GEMINI_API_KEY     when AI_PROVIDER=gemini   (model: AI_MODEL, default gemini-3.1-flash-lite)
//   ANTHROPIC_API_KEY  when AI_PROVIDER=claude   (model: AI_MODEL, default claude-haiku-5-5)
//   AI_DAILY_CAP       calls per person per day (default 50)
// Deploy with "Verify JWT" OFF: this function checks the signed-in user itself (works with the new API keys).
// Self-contained on purpose: it can be pasted into the Supabase dashboard editor as one file.

export const CATEGORIES = ['food', 'groceries', 'travel', 'stay', 'home', 'fun', 'shopping', 'health', 'other'];

/** What the model must return (also used as the JSON schema for structured output). */
export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['amount', 'currency', 'description', 'category', 'date', 'group', 'paid_by', 'split', 'items', 'confidence'],
  properties: {
    amount: { type: 'number', description: 'Total in major units (rupees), 0 if no amount' },
    currency: { type: 'string', description: 'ISO code, e.g. INR' },
    description: { type: 'string', description: 'Short title, 1-4 words, e.g. "Dinner at Toit"' },
    category: { type: 'string', enum: CATEGORIES },
    date: { type: 'string', description: 'YYYY-MM-DD' },
    group: { type: 'string', description: 'Exact group name from the list, or "" if none fits / personal' },
    paid_by: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['name', 'amount'],
        properties: { name: { type: 'string' }, amount: { type: 'number', description: '0 if only one payer' } },
      },
    },
    split: {
      type: 'object', additionalProperties: false, required: ['type', 'people'],
      properties: {
        type: { type: 'string', enum: ['personal', 'equal', 'all', 'exact', 'for'] },
        people: {
          type: 'array',
          items: {
            type: 'object', additionalProperties: false, required: ['name', 'amount'],
            properties: { name: { type: 'string' }, amount: { type: 'number', description: 'Only for exact splits, else 0' } },
          },
        },
      },
    },
    items: {
      type: 'array',
      description: 'Bills/receipts only: each line item with its line total. [] for messages and payment screenshots.',
      items: {
        type: 'object', additionalProperties: false, required: ['name', 'amount'],
        properties: {
          name: { type: 'string', description: 'Short, as printed; add the quantity like "Paneer tikka x2"' },
          amount: { type: 'number', description: 'Line total (quantity x price) in major units' },
        },
      },
    },
    confidence: { type: 'number', description: '0 to 1' },
  },
};

export const SYSTEM = `You read short messages (English, Hindi or Hinglish), receipt/payment screenshots or bill PDFs from an Indian friend group's expense app and return one expense as JSON.
Rules:
- "me", "I", "maine", "mera" = the user; write the user as "me".
- Use only people and group names from the context, spelled as given. A person who isn't listed: keep their name as written.
- split.type: "personal" = only the user's own spend, nobody else involved; "equal" = split equally among split.people (include "me" if the user shared it); "all" = everyone in the group; "exact" = each person's amount given in split.people; "for" = the payer paid on behalf of split.people, who owe all of it.
- "everyone except X" = list every group member except X with type "equal".
- paid_by: who paid. Default [{"name":"me","amount":0}]. With several payers give each amount.
- amount: the total in rupees (or the message's currency). "2.5k" = 2500. For receipts use the grand total.
- date: resolve "kal" / "yesterday" / weekday names relative to today, never in the future.
- group: the group the expense belongs to, chosen from the context, or "".
- description: short and human, no amounts or names.
- items: for a bill or receipt, list every food/product line with its line total (quantity x unit price), in the order printed. Leave out tax, GST, CGST/SGST, service charge, tip, discount, round-off, subtotal and total lines. For a UPI/payment screenshot or a text message, items = [].
- If it isn't an expense at all, return amount 0.`;

/** Check and trim what the app sent. Returns { error } or { text, image, context }. */
export function validate(body) {
  if (!body || typeof body !== 'object') return { error: 'Bad request' };
  const text = String(body.text || '').slice(0, 1000);
  let image = null;
  if (body.image) {
    const m = /^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image));
    if (!m) return { error: 'File must be a JPEG, PNG, WebP or PDF' };
    const pdf = m[1] === 'application/pdf';
    if (m[2].length > (pdf ? 4_200_000 : 2_000_000)) return { error: pdf ? 'PDF too large (max 3 MB)' : 'Image too large (max ~1.5 MB)' };
    image = { mediaType: m[1], data: m[2] };
  }
  if (!text.trim() && !image) return { error: 'Nothing to read' };
  const groups = (Array.isArray(body.groups) ? body.groups : []).slice(0, 40).map(g => ({
    name: String(g?.name || '').slice(0, 40),
    currency: /^[A-Z]{3}$/.test(g?.currency) ? g.currency : 'INR',
    members: (Array.isArray(g?.members) ? g.members : []).slice(0, 50).map(n => String(n).slice(0, 30)),
  }));
  const today = /^\d{4}-\d{2}-\d{2}$/.test(body.today) ? body.today : new Date().toISOString().slice(0, 10);
  return { text, image, context: { today, me: String(body.me || 'me').slice(0, 30), groups } };
}

export function userPrompt(text, context) {
  return `Today: ${context.today}\nThe user: ${context.me}\nGroups and their members (JSON): ${JSON.stringify(context.groups)}\n\nMessage: ${text || '(see the image)'}`;
}

/** Make sure whatever came back is safe to hand to the app. */
export function clean(r) {
  if (!r || typeof r !== 'object') return null;
  const num = v => (Number.isFinite(+v) && +v >= 0 ? Math.round(+v * 100) / 100 : 0);
  const str = (v, n) => String(v ?? '').slice(0, n);
  const people = a => (Array.isArray(a) ? a : []).slice(0, 50).map(p => ({ name: str(p?.name, 30), amount: num(p?.amount) })).filter(p => p.name);
  return {
    amount: num(r.amount), currency: /^[A-Z]{3}$/.test(r.currency) ? r.currency : 'INR',
    description: str(r.description, 60), category: CATEGORIES.includes(r.category) ? r.category : 'other',
    date: /^\d{4}-\d{2}-\d{2}$/.test(r.date) ? r.date : '', group: str(r.group, 60),
    paid_by: people(r.paid_by),
    split: { type: ['personal', 'equal', 'all', 'exact', 'for'].includes(r.split?.type) ? r.split.type : 'personal', people: people(r.split?.people) },
    items: (Array.isArray(r.items) ? r.items : []).slice(0, 80).map(i => ({ name: str(i?.name, 40).trim(), amount: num(i?.amount) })).filter(i => i.name && i.amount > 0),
    confidence: Math.min(1, num(r.confidence)),
  };
}

/* ------------------------------ Providers ------------------------------ */

const env = k => (globalThis.Deno ? Deno.env.get(k) : process.env[k]) || '';

/** The picture / PDF as each provider wants it. */
export const claudeMedia = f => (f.mediaType === 'application/pdf'
  ? { type: 'document', source: { type: 'base64', media_type: f.mediaType, data: f.data } }
  : { type: 'image', source: { type: 'base64', media_type: f.mediaType, data: f.data } });
export const geminiMedia = f => ({ inline_data: { mime_type: f.mediaType, data: f.data } });

async function askClaude({ text, image, context }) {
  const { default: Anthropic } = await import('npm:@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });
  const content = [];
  if (image) content.push(claudeMedia(image));
  content.push({ type: 'text', text: userPrompt(text, context) });
  const response = await client.messages.create({
    model: env('AI_MODEL') || 'claude-haiku-5-5',
    max_tokens: 4000,
    system: SYSTEM,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{ role: 'user', content }],
  });
  if (response.stop_reason === 'refusal') throw new Error('The AI helper declined this message');
  const block = response.content.find(b => b.type === 'text');
  return JSON.parse(block ? block.text : '{}');
}

// Gemini's schema dialect: upper-case types, no additionalProperties.
// Careful: "type" is also the name of one of our fields (split.type), so only upper-case string values.
export function geminiSchema(s) {
  if (Array.isArray(s)) return s.map(geminiSchema);
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'additionalProperties') continue;
    out[k] = k === 'type' && typeof v === 'string' ? v.toUpperCase() : typeof v === 'object' ? geminiSchema(v) : v;
  }
  return out;
}

async function askGemini({ text, image, context }) {
  const key = env('GEMINI_API_KEY');
  if (!key) throw new Error('GEMINI_API_KEY is not set (Edge Functions → Secrets)');
  const model = env('AI_MODEL') || 'gemini-3.1-flash-lite';
  const parts = [{ text: userPrompt(text, context) }];
  if (image) parts.push(geminiMedia(image));
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: SYSTEM }] },
      contents: [{ role: 'user', parts }],
      // Gemini 3 wants the default temperature (lower can make it loop)
      generationConfig: { responseMimeType: 'application/json', responseSchema: geminiSchema(SCHEMA) },
    }),
  });
  if (!res.ok) {
    const why = await res.json().then(b => b?.error?.message, () => '').catch(() => '');
    throw new Error(`Gemini ${res.status} (${model}) - ${String(why || '').slice(0, 200)}`);
  }
  const j = await res.json();
  const out = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('');
  return JSON.parse(out || '{}');
}

/* ------------------------------ Supabase plumbing ------------------------------ */

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'content-type': 'application/json' } });
const serviceKey = () => env('SUPABASE_SERVICE_ROLE_KEY');

async function currentUser(req) {
  const auth = req.headers.get('Authorization') || '';
  if (!/^Bearer .+/.test(auth)) return null;
  const res = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, { headers: { Authorization: auth, apikey: env('SUPABASE_ANON_KEY') || serviceKey() } });
  return res.ok ? res.json() : null;
}

async function bumpUsage(uid) {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/rpc/ai_bump`, {
    method: 'POST',
    headers: { apikey: serviceKey(), Authorization: `Bearer ${serviceKey()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ uid }),
  });
  if (!res.ok) throw new Error('usage check failed');
  return res.json();
}

export async function handle(req, deps = {}) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  const user = await (deps.currentUser || currentUser)(req);
  if (!user?.id) return reply(401, { error: 'Sign in to use the AI helper' });
  let body;
  try { body = await req.json(); } catch (e) { return reply(400, { error: 'Bad request' }); }
  const input = validate(body);
  if (input.error) return reply(400, input);
  const used = await (deps.bumpUsage || bumpUsage)(user.id);
  if (used > (+env('AI_DAILY_CAP') || 50)) return reply(429, { error: 'Daily AI limit reached. Fill it in by hand, or try tomorrow.' });
  const ask = deps.ask || ((env('AI_PROVIDER') || 'gemini').toLowerCase() === 'claude' ? askClaude : askGemini);
  try {
    const out = clean(await ask(input));
    return out ? reply(200, out) : reply(502, { error: 'Couldn\'t understand that' });
  } catch (e) {
    console.error('parse failed', e?.message);
    return reply(502, { error: 'The AI helper is unavailable right now', detail: String(e?.message || '').slice(0, 240) });
  }
}

if (globalThis.Deno?.serve) Deno.serve(req => handle(req));
