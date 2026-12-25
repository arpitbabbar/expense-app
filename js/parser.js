// Turns a lazy one-liner into an expense draft, instantly and offline, for free.
//   "1200 dinner with rahul and amit"      → ₹1,200 · Food · me + Rahul + Amit, equal
//   "amit paid 3k cab goa yesterday"       → ₹3,000 · Travel · paid by Amit · whole Goa group
//   "500 for neha movie"                   → ₹500 · I paid for Neha (she owes all of it)
//   "chai 40"                              → ₹40 · personal
// Hinglish works too: "kal rahul ne 600 diye pizza sab ke liye".
// When a sentence is too tangled (two amounts, two payers…) it says so (`complex`)
// and the app can ask the AI helper instead. Tests: tests/parser.test.js

const NUM = String.raw`\d{1,3}(?:,\d{2,3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?`;
const CUR_BEFORE = String.raw`₹|rs\.?|inr|rupees?|\$|usd|€|eur|£|gbp|aed|thb|฿|sgd|s\$`;
const CUR_AFTER = String.raw`₹|rs\.?|inr|rupees?|bucks|usd|dollars?|eur|euros?|gbp|pounds?|aed|dirhams?|thb|baht|sgd`;
const CUR_CODE = {
  '₹': 'INR', rs: 'INR', 'rs.': 'INR', inr: 'INR', rupee: 'INR', rupees: 'INR', bucks: 'INR',
  $: 'USD', usd: 'USD', dollar: 'USD', dollars: 'USD', '€': 'EUR', eur: 'EUR', euro: 'EUR', euros: 'EUR',
  '£': 'GBP', gbp: 'GBP', pound: 'GBP', pounds: 'GBP', aed: 'AED', dirham: 'AED', dirhams: 'AED',
  thb: 'THB', baht: 'THB', '฿': 'THB', sgd: 'SGD', 's$': 'SGD',
};

export const CATEGORIES = {
  food: { label: 'Food & drinks', icon: 'utensils', words: 'food dinner lunch breakfast brunch snacks snack chai tea coffee cafe starbucks restaurant pizza burger biryani swiggy zomato dominos kfc mcd mcdonalds beer drinks drink alcohol booze daaru daru bar pub party cake icecream dessert juice khana nashta dhaba thali momos maggi eatsure' },
  groceries: { label: 'Groceries', icon: 'shopping-basket', words: 'grocery groceries blinkit zepto instamart bigbasket dmart vegetables veggies sabzi fruits milk doodh ration kirana eggs bread' },
  travel: { label: 'Travel & transport', icon: 'car', words: 'cab uber ola rapido auto taxi metro bus train irctc flight flights indigo airline airport petrol diesel fuel toll parking bike rental scooty ferry trip travel tickets fastag' },
  stay: { label: 'Stay', icon: 'bed', words: 'hotel hostel airbnb stay room booking resort homestay villa oyo' },
  home: { label: 'Rent & bills', icon: 'house', words: 'rent electricity bijli wifi internet broadband water gas cylinder maid cook bai society maintenance dth recharge bill bills' },
  fun: { label: 'Entertainment', icon: 'ticket', words: 'movie movies pvr inox cinema netflix spotify prime hotstar concert show tickets game games bowling club entry gaming' },
  shopping: { label: 'Shopping', icon: 'shopping-bag', words: 'amazon flipkart myntra ajio shopping clothes shoes shirt gift gifts nykaa meesho decathlon' },
  health: { label: 'Health', icon: 'heart-pulse', words: 'medicine medicines pharmacy doctor hospital gym protein apollo 1mg pharmeasy clinic' },
  other: { label: 'Other', icon: 'tag', words: '' },
};
const CAT_WORD = {};
for (const [k, c] of Object.entries(CATEGORIES)) c.words.split(' ').filter(Boolean).forEach(w => { CAT_WORD[w] = k; });

/** Best category for a description / payee. */
export function guessCategory(text) {
  const words = String(text).toLowerCase().split(/[^a-z0-9]+/);
  for (const w of words) if (CAT_WORD[w]) return CAT_WORD[w];
  // payee names like "SWIGGY LIMITED", "Zomato Ltd", "UBER INDIA"
  for (const w of words) for (const k of Object.keys(CAT_WORD)) if (k.length >= 5 && w.startsWith(k)) return CAT_WORD[k];
  return 'other';
}

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export const isoDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

// Words that are never names or descriptions
const FILLER = new Set(('i me my mine myself we us our you to the a an of on in at for and & with by from paid pay pays spent spend spent bought ' +
  'split equally equal each per between among amongst among total cost costs was were is it its for got gave give just only ' +
  'ne ka ki ke ko liye saath sath mein me diya diye de dia kiya kar aur bhi hai tha thi the wala wali maine humne yaar ' +
  'today aaj yesterday kal parso last this ' +
  // Hinglish verbs and little words: "neha ne petrol bharwaya", "hum log", "le liya", "mangwaya"
  'bhara bhare bhari bharwaya bharwaye bharvaya bharaya karwaya karaya kara kiye kari liya lia li le lena lo ' +
  'khareeda kharida kharide kharidi mangaya mangwaya manga mangwaye uthaya chukaya chukaye hua hue hui gaya gaye gayi ' +
  'hum humne hamne humlog log the tha thi sabne wale').split(' '));
const ALL_WORDS = new Set(['all', 'everyone', 'everybody', 'sab', 'sabke', 'sabka', 'sabhi', 'group', 'whole', 'team', 'gang']);
const ME_WORDS = new Set(['i', 'me', 'maine', 'mene', 'myself', 'mai', 'main']);
const PERSONAL_WORDS = new Set(['personal', 'myself', 'self', 'solo', 'alone', 'akela']);

/**
 * @param {string} text
 * @param {object} ctx { groups: [{ id, name, kind, members: [{ id, name, isMe }] }], today: Date, defaultGroupId }
 * @returns draft { amount, currency, desc, category, date, groupId, payerId, memberIds, split: 'equal'|'for'|'personal', complex, unknown, confidence }
 */
export function parseExpense(text, ctx = {}) {
  const today = ctx.today || new Date();
  const groups = ctx.groups || [];
  const raw = String(text || '').trim();
  let s = ' ' + raw.toLowerCase().replace(/[“”]/g, '"').replace(/\s+/g, ' ') + ' ';
  const used = []; // spans of text we've understood, removed before building the description
  const tidy = () => { s = s.replace(/\s+/g, ' '); };
  const take = re => { const m = s.match(re); if (m) { used.push(m[0]); s = s.replace(m[0], ' '); tidy(); } return m; };

  /* ---- amount(s) ---- */
  const amounts = [];
  const amountRe = new RegExp(String.raw`(?:(${CUR_BEFORE})\s?(${NUM})(\s?k)?|(${NUM})(\s?k\b|\s?(?:${CUR_AFTER})(?![a-z]))?)`, 'gi');
  let m;
  const probe = s;
  while ((m = amountRe.exec(probe))) {
    const numStr = m[2] || m[4];
    const before = probe.slice(Math.max(0, m.index - 1), m.index);
    const after = probe.slice(m.index + m[0].length, m.index + m[0].length + 8);
    if (/[a-z0-9@\/]/.test(before) && !m[1]) continue;                       // part of a word / upi id
    if (!m[1] && !m[5] && /^(st|nd|rd|th|\s?(?:am|pm|people|pax|log|persons?|ppl|days?|nights?|hrs?|hours?|mins?|km|kg|pcs|plates?|bottles?|beers?|kids?|adults?|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b|[\/:-]\d)/.test(after)) continue;
    if (!m[1] && /[\/:-]$/.test(before)) continue;                            // 12/5, 10:30
    let val = parseFloat(numStr.replace(/,/g, ''));
    const unit = (m[3] || m[5] || '').trim();
    if (unit === 'k') val *= 1000;
    const curWord = (m[1] || (unit !== 'k' ? unit : '') || '').toLowerCase();
    amounts.push({ text: m[0], val, currency: CUR_CODE[curWord] || CUR_CODE[curWord.replace(/s$/, '')] || null, marked: !!(m[1] || unit) });
  }
  let amount = null, currency = null;
  if (amounts.length) {
    const marked = amounts.filter(a => a.marked);
    const pick = (marked.length ? marked : amounts).reduce((a, b) => (b.val > a.val ? b : a));
    amount = Math.round(pick.val * 100);
    currency = pick.currency;
    used.push(pick.text);
    s = s.replace(pick.text, ' ');
    tidy();
  }
  const moneyCount = amounts.filter(a => a.marked || a.val >= 10).length;

  /* ---- date ---- */
  let date = isoDate(today);
  if (take(/\b(day before yesterday|parso|parson)\b/)) date = isoDate(addDays(today, -2));
  else if (take(/\b(yesterday|yday|kal|last night)\b/)) date = isoDate(addDays(today, -1));
  else if (take(/\b(today|aaj|tonight)\b/)) date = isoDate(today);
  else {
    const wd = s.match(/\b(?:last |on |this )?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|sday|urday|rsday)?\b/);
    if (wd) {
      const idx = WEEKDAYS.findIndex(w => w.startsWith(wd[1].slice(0, 3)));
      let back = (today.getDay() - idx + 7) % 7 || 7;
      if (/^this /.test(wd[0]) || (!/^last /.test(wd[0]) && back === 7 && false)) back = back % 7;
      date = isoDate(addDays(today, -back));
      used.push(wd[0]); s = s.replace(wd[0], ' '); tidy();
    } else {
      const dm = s.match(new RegExp(String.raw`\b(?:on )?(\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTHS.join('|')})[a-z]*\b`)) ||
        s.match(new RegExp(String.raw`\b(?:on )?(${MONTHS.join('|')})[a-z]* (\d{1,2})(?:st|nd|rd|th)?\b`));
      const ds = !dm && s.match(/\b(?:on )?(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?\b/);
      const ord = !dm && !ds && s.match(/\bon (?:the )?(\d{1,2})(?:st|nd|rd|th)\b/);
      let d = null;
      if (dm) {
        const [day, mon] = /^\D*\d/.test(dm[0].replace(/^on /, '')) ? [+dm[1], dm[2]] : [+dm[2], dm[1]];
        d = new Date(today.getFullYear(), MONTHS.indexOf(mon.slice(0, 3)), day);
      } else if (ds) {
        const y = ds[3] ? (+ds[3] < 100 ? 2000 + +ds[3] : +ds[3]) : today.getFullYear();
        d = new Date(y, +ds[2] - 1, +ds[1]);  // India: day/month
      } else if (ord) {
        d = new Date(today.getFullYear(), today.getMonth(), +ord[1]);
        if (d > today) d.setMonth(d.getMonth() - 1);
      }
      if (d && !isNaN(d)) {
        if (d > today && !(ds && ds[3])) d.setFullYear(d.getFullYear() - 1);
        date = isoDate(d);
        const hit = (dm || ds || ord)[0];
        used.push(hit); s = s.replace(hit, ' '); tidy();
      }
    }
  }

  /* ---- group ---- */
  let group = null;
  const named = groups.filter(g => g.kind === 'group' && g.name);
  let best = 0;
  for (const g of named) {
    const gname = g.name.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').trim();
    const gwords = gname.split(' ').filter(w => w.length > 2 && !['trip', 'the', 'and', 'flat', 'group', 'gang'].includes(w));
    let score = 0;
    if (gname && s.includes(' ' + gname + ' ')) score = 100 + gname.length;
    else for (const w of gwords) if (new RegExp(String.raw`\b${esc(w)}\b`).test(s)) score = Math.max(score, w.length);
    if (score > best) { best = score; group = g; }
  }
  if (group) {
    const gname = group.name.toLowerCase();
    const full = new RegExp(String.raw`\b(?:in |for |on |at )?${esc(gname)}(?: trip| group)?\b`);
    if (!take(full)) {
      for (const w of gname.split(/\s+/)) if (w.length > 2) { const r = new RegExp(String.raw`\b(?:in |for )?${esc(w)}\b`); take(r); }
    }
  }

  /* ---- people ---- */
  // Everyone we know of: members of the chosen group, or of all groups
  const pool = [];
  for (const g of group ? [group] : groups) for (const mem of g.members || []) pool.push({ ...mem, groupId: g.id });
  const words = s.split(/[^\p{L}\p{N}@.']+/u).filter(Boolean);
  const found = []; // { word, member }
  for (const w of words) {
    if (w.length < 2 || FILLER.has(w) || ME_WORDS.has(w)) continue;
    const hit = matchMember(w, pool);
    if (hit && !found.some(f => f.member.name === hit.name && f.member.groupId === hit.groupId)) found.push({ word: w, member: hit });
  }

  // payer: "paid by amit", "amit paid", "amit ne diya", "amit's treat"
  let payerWord = null;
  // Hinglish: "X ne …" anywhere marks who did it ("neha ne 1500 ka petrol bharwaya")
  const okPayer = w => !ME_WORDS.has(w) && !FILLER.has(w) && !ALL_WORDS.has(w);
  let pb = null;
  for (const re of [/\bpaid by (\p{L}+)/gu, /\b(\p{L}+) (?:paid|pays|payed|ne (?:diya|diye|di|pay kiya|kiya|bhara|bhare)|diya|diye|covered|treated|'s treat)\b/gu,
    /\b(\p{L}+)'s treat\b/gu, /\b(\p{L}+) ne\b/gu]) {
    const all = [...s.matchAll(re)];
    const hit = all.find(x => okPayer(x[1]) || ME_WORDS.has(x[1]));   // first real name or "I", in reading order
    if (hit) { pb = hit; break; }
  }
  if (pb && okPayer(pb[1])) payerWord = pb[1];
  if (pb) used.push(pb[0]);

  const allFlag = words.some(w => ALL_WORDS.has(w));
  // "main aur amit" / "amit and me": I'm named alongside someone, so it's just us, not the whole group
  const meAnd = /\b(?:i|me|main|mai) (?:aur|and|&) \p{L}/u.test(s) || /\p{L} (?:aur|and|&) (?:i|me|main|mai)\b/u.test(s);
  const personalFlag = words.some(w => PERSONAL_WORDS.has(w));
  // "for neha" / "neha ke liye" / "on behalf of neha" = I paid for them; they owe it all
  const forMatch = s.match(/\b(?:for|on behalf of) (\p{L}+)(?: and (\p{L}+))?\b/u) || s.match(/\b(\p{L}+) (?:ke|ka|ki) liye\b/u);
  const forWords = forMatch ? [forMatch[1], forMatch[2]].filter(Boolean).filter(w => !ALL_WORDS.has(w)) : [];

  // narrow to one group if a name only exists in one
  if (!group && found.length) {
    const ids = new Set(found.map(f => f.member.groupId));
    const candidates = groups.filter(g => [...found].every(f => (g.members || []).some(mm => sameName(mm.name, f.member.name))));
    const pref = candidates.find(g => g.id === ctx.defaultGroupId) || candidates.find(g => g.kind === 'direct' && found.length === 1) ||
      candidates.sort((a, b) => (a.members || []).length - (b.members || []).length).find(g => g.kind === 'group') || candidates[0];
    if (pref) group = pref;
    else if (ids.size === 1) group = groups.find(g => g.id === [...ids][0]);
  }
  if (!group && allFlag && ctx.defaultGroupId) group = groups.find(g => g.id === ctx.defaultGroupId) || null;

  const gm = group ? group.members || [] : [];
  const me = gm.find(mm => mm.isMe);
  const resolve = w => w && (matchMember(w, gm) || null);

  const payer = payerWord ? resolve(payerWord) : me;
  let members = [];
  let split = 'equal';
  const unknown = [];
  const forPeople = forWords.map(resolve).filter(Boolean);
  if (!group || (personalFlag && !found.length)) {
    split = 'personal';
  } else if (forPeople.length && !allFlag && !/\bwith\b|\bsaath\b|\bsath\b/.test(s)) {
    split = 'for';
    members = forPeople;
  } else if (allFlag || (!found.some(f => f.word !== payerWord) && !meAnd)) {
    members = gm.filter(mm => !mm.left);
  } else {
    members = found.map(f => resolve(f.word)).filter(Boolean);
    if (me && !members.includes(me)) members.unshift(me);
    if (payer && !members.includes(payer)) members.push(payer);
  }
  if (group && payer && split === 'for') members = members.filter(mm => mm !== payer);
  if (payerWord && !payer) unknown.push(payerWord);   // "kabir ne 500 diye" but there's no Kabir: don't guess
  for (const w of words) {
    // capitalised-looking names we don't know (only flag likely names after with/for/by)
    if (new RegExp(String.raw`\b(?:with|for|by|and) ${esc(w)}\b`).test(s) && !FILLER.has(w) && !ALL_WORDS.has(w) && !CAT_WORD[w] && !matchMember(w, gm) && !/\d/.test(w) && w.length > 2 && !looksLikeThing(w)) unknown.push(w);
  }

  // "450 lunch with kabir" and no Kabir anywhere yet: a new friend, not a personal spend
  // ("for X" is often a thing: "for home", "for the party", so only "with X" / "and X" count)
  const withNames = unknown.filter(w => new RegExp(String.raw`\b(?:with|and) ${esc(w)}\b`).test(s));
  if (!group && withNames.length && !personalFlag) split = 'equal';

  /* ---- description ---- */
  let rest = s;
  for (const w of withNames) rest = rest.replace(new RegExp(String.raw`\b(?:with |and )?${esc(w)}\b`, 'g'), ' ');
  for (const f of found) rest = rest.replace(new RegExp(String.raw`\b${esc(f.word)}\b`, 'g'), ' ');
  if (payerWord) rest = rest.replace(new RegExp(String.raw`\b${esc(payerWord)}\b`, 'g'), ' ');
  for (const w of forWords) rest = rest.replace(new RegExp(String.raw`\b${esc(w)}\b`, 'g'), ' ');
  const descWords = rest.split(/[^\p{L}\p{N}&'+-]+/u).filter(w => w && !FILLER.has(w) && !ALL_WORDS.has(w) && !PERSONAL_WORDS.has(w) && !ME_WORDS.has(w) && !['diya', 'diye', 'ne', 'treat', 'behalf', 'paid'].includes(w) && !/^\d+$/.test(w));
  let desc = descWords.join(' ').trim();
  const category = guessCategory(desc || raw);
  if (!desc) desc = CATEGORIES[category].label.split(' ')[0];
  desc = desc.charAt(0).toUpperCase() + desc.slice(1);

  const complex = moneyCount > 1 || /\b(?:except|but not|minus|excluding|without)\b/.test(s) || /\band (?:i|me|\p{L}+) paid\b/u.test(s) && moneyCount > 1;
  let confidence = 0;
  if (amount) confidence += 0.5;
  if (group || split === 'personal') confidence += 0.2;
  if (!unknown.length) confidence += 0.2;
  if (!complex) confidence += 0.1;

  return {
    amount, currency: currency || (group && group.currency) || null, desc: desc.slice(0, 60), category, date,
    groupId: group ? group.id : null, payerId: payer ? payer.id : null,
    memberIds: [...new Set(members.map(mm => mm.id))], split,
    complex, unknown: [...new Set(unknown)], confidence: Math.round(confidence * 100) / 100,
  };
}

const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = s => String(s).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
const sameName = (a, b) => norm(a) === norm(b);
const THINGS = new Set(['dinner', 'lunch', 'breakfast', 'party', 'trip', 'movie', 'food', 'drinks', 'cab', 'rent', 'hotel', 'tickets', 'gift', 'everything', 'something', 'stuff']);
const looksLikeThing = w => THINGS.has(w) || !!CAT_WORD[w];

/** "rahul" ↔ "Rahul Sharma", "amu" ↔ "Amit"? no; prefix of 3+ letters of first name is fine ("rah"). */
export function matchMember(word, members) {
  const w = norm(word);
  if (w.length < 2) return null;
  let best = null, bestScore = 0;
  for (const mem of members) {
    const full = norm(mem.name);
    const parts = String(mem.name).toLowerCase().split(/\s+/).map(norm).filter(Boolean);
    let score = 0;
    if (full === w) score = 100;
    else if (parts[0] === w) score = 90;
    else if (parts.includes(w)) score = 80;
    else if ((mem.aliases || []).map(norm).includes(w)) score = 85;
    else if (w.length >= 3 && parts[0] && parts[0].startsWith(w)) score = 50 + w.length;
    else if (w.length >= 4 && parts[0] && w.startsWith(parts[0]) && w.length - parts[0].length <= 2) score = 40; // "rahuls"
    if (score > bestScore) { bestScore = score; best = mem; }
  }
  return best;
}

/* =====================================================================
   Bank SMS / UPI / card alerts → { amount, direction, payee, ref, account, date }
   Works for the common Indian formats (HDFC, ICICI, SBI, Axis, Kotak, card
   spends, GPay/PhonePe/Paytm share text). Returns null if it isn't a transaction.
   ===================================================================== */
export function parseBankText(text, today = new Date()) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  const lo = t.toLowerCase();
  if (!t) return null;
  if (/\b(otp|one time password|is your .{0,20}code)\b/.test(lo)) return null;
  if (/\b(will be debited|due on|is due|minimum amount due|mandate|autopay (?:set|registered)|request(?:ed)? (?:money|rs|inr|₹)|has requested|collect request|e-?mandate)\b/.test(lo) && !/\b(debited from|was debited|has been debited)\b/.test(lo)) return null;

  const amtM = t.match(/(?:rs\.?|inr|₹)\s*([\d,]+(?:\.\d{1,2})?)/i) || t.match(/([\d,]+(?:\.\d{1,2})?)\s*(?:rs\.?|inr|₹)/i);
  const sbiM = !amtM && t.match(/debited by\s*([\d,]+(?:\.\d{1,2})?)/i);
  const am = amtM || sbiM;
  if (!am) return null;
  const amount = Math.round(parseFloat(am[1].replace(/,/g, '')) * 100);
  if (!amount) return null;

  let direction = null;
  const debitWords = /\b(debited|spent|sent|paid|withdrawn|purchase|txn of|transferred|deducted|payment of .* (?:made|successful)|you paid|dr\b)/;
  const creditWords = /\b(credited|received|deposited|refund(?:ed)?|cashback|reversed|cr\b)/;
  const di = lo.search(debitWords), ci = lo.search(creditWords);
  if (di >= 0 && (ci < 0 || di < ci)) direction = 'debit';
  else if (ci >= 0) direction = 'credit';
  // ICICI: "Acct XX123 debited for Rs 500 ...; SWIGGY credited" → still a debit
  if (/\bacc?t?\.? ?(?:no\.? ?)?[x*]+\d+ debited\b/i.test(t) || /debited (?:for|with|by)/i.test(t)) direction = 'debit';
  if (!direction) return null;

  let payee = null;
  const pats = [
    /;\s*([A-Za-z0-9 .&'@_-]{2,40}?) credited\b/i,                             // ICICI
    /\b(?:to|trf to|transfer to)\s+VPA\s+([\w.\-]+@[\w.]+)/i,                    // HDFC VPA
    /\btrf to\s+([A-Za-z0-9 .&'_-]{2,40}?)\s+(?:Ref|Refno|UPI)/i,              // SBI
    /\bUPI\/(?:P2[AM]|DR|CR)\/\d+\/([^\/\s][^\/]{1,38}?)(?:\/|\s+Not|\s*$)/i,  // Axis / statement style
    /\bInfo:?\s*UPI[\/-][^\/]*[\/-]\d*[\/-]?([A-Za-z][^\/]{1,38}?)\//i,
    /\bspent (?:on|using) .*? (?:at|on)\s+([A-Za-z][A-Za-z0-9 .&'*_-]{1,39}?)(?:\s+on\s+\d|\.|\s+Avl|\s+Ref|$)/i,
    /\bat\s+([A-Za-z0-9 .&'*_-]{2,40}?)(?:\s+on\s+\d|\.\s|\s+Avl|\s+Ref|\s+txn|\s*$)/i,
    /\bpaid to\s+([A-Za-z0-9 .&'@_-]{2,40}?)(?:\s+(?:on|via|using|from|ref|upi)\b|[.!]|$)/i,
    /\b(?:sent|transferred|paid|spent)\b.*?\bto\s+([A-Za-z0-9 .&'@_-]{2,40}?)(?:\s+on\b|\s*\(|\s+UPI|\.\s*UPI|\s+Ref|\.\s|\s*$)/i,
    /\bto\s+([A-Za-z][A-Za-z0-9 .&'@_-]{1,39}?)\s+(?:thru|through|via)\b/i,   // PNB
    /\bto\s+([A-Za-z0-9 .&'@_-]{2,40}?)\s+on\s+\d/i,
    /\bfrom\s+([A-Za-z0-9 .&'@_-]{2,40}?)(?:\s+on\b|\.|\s+UPI|\s+Ref|\s*$)/i,
  ];
  for (const p of pats) {
    const pm = t.match(p);
    if (pm && !/^(?:a\/?c|acct|account|your|hdfc bank|bank|card|x+\d+)/i.test(pm[1].trim())) { payee = pm[1].trim(); break; }
  }
  if (payee) payee = payee.replace(/\s+(?:on|via|ref.*)$/i, '').replace(/[.\s]+$/, '');

  const refM = t.match(/(?:UPI Ref(?:erence)?(?: No\.?)?|Ref(?:no| No\.?)?|UPI:|RRN|txn id|transaction id)[:\s]*([A-Z0-9]{8,22})/i) || t.match(/UPI\/(?:P2[AM]|DR|CR)\/(\d{9,14})/i);
  const accM = t.match(/(?:a\/c|ac|acct|account|card)(?: no\.?)?\s*(?:ending(?: with)?\s*)?[x*.]*\s?(\d{3,6})\b/i);

  let date = isoDate(today);
  const d1 = t.match(/\b(\d{1,2})[-\/ ]?([A-Za-z]{3})[-\/ ]?(\d{2,4})\b/);
  const d2 = t.match(/\b(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{2,4})\b/);
  const d3 = t.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  let d = null;
  if (d3) d = new Date(+d3[1], +d3[2] - 1, +d3[3]);
  else if (d1 && MONTHS.includes(d1[2].toLowerCase())) d = new Date(yr(d1[3]), MONTHS.indexOf(d1[2].toLowerCase()), +d1[1]);
  else if (d2) d = new Date(yr(d2[3]), +d2[2] - 1, +d2[1]);
  if (d && !isNaN(d) && d <= addDays(today, 1) && d > addDays(today, -400)) date = isoDate(d);

  const isPerson = payee ? isPersonLike(payee) : false;
  return {
    amount, direction, payee, date,
    ref: refM ? refM[1] : null, account: accM ? accM[1] : null,
    category: payee ? guessCategory(payee) : 'other', person: isPerson,
  };
}
const yr = s => (+s < 100 ? 2000 + +s : +s);

/** A VPA like 9876543210@ybl or "RAHUL SHARMA" is probably a person; SWIGGY / zomato@... is a business. */
export function isPersonLike(p) {
  const lo = p.toLowerCase();
  if (guessCategory(lo) !== 'other') return false;
  if (/\b(ltd|limited|pvt|private|llp|inc|store|stores|mart|services|enterprises|traders|restaurant|cafe|hotel|merchant|payments|technologies|india|retail|foods)\b/.test(lo)) return false;
  if (/^\d{10}@/.test(lo)) return true;
  if (/@/.test(lo)) return !/(razorpay|paytm-|bharatpe|pay\.|merchant|mswipe|yespay|ezetap|cf\.|cashfree|payu)/.test(lo) && /^[a-z]+[.\d_-]*[a-z]*@/.test(lo);
  return /^[a-z]+(?: [a-z]+){0,3}$/i.test(p) && p.split(' ').length <= 4;
}
