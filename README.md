# Hisaab

Split expenses with friends **and** track your own spending, in one app, with as little typing as possible.

- **Type it like a text:** `1200 dinner with rahul and neha`, `amit paid 3k cab goa`, `chai 40`, `kal 600 pizza sab ke liye`.
  An on-phone reader fills in the form instantly (free, offline); an optional AI helper takes the tricky ones and reads receipts (photos or PDFs).
- **Payments file themselves:** forward your bank SMS (iPhone Shortcut / Android forwarder) or paste/share a UPI message.
  It lands in your Inbox: tap **Mine**, **Split** or **Ignore**. It remembers payees ("Swiggy is always mine").
- **Or screenshot your UPI history:** pick GPay / PhonePe / Paytm history screenshots; every payment is read, duplicates are left out, and you check the list before it's saved.
- **Groups, 1:1 friends and personal spending:** equal / exact / % / shares / adjust / itemised (the drinks problem) splits, multiple payers, other currencies.
- **Settle up with UPI:** "Pay ₹550 with UPI" opens GPay/PhonePe/Paytm with the amount filled in. "Remind on WhatsApp" writes the awkward message for you.
- **My spending = only my share:** paying ₹4,000 for a dinner of four counts ₹1,000.
- **Trust:** tap any balance to see the expenses behind it; simplify debts on/off per group; deletes can be undone and restored.
- **No limits, no ads.** Add friends by name or email; they join from a link with a 6-digit email code (no password, no app store). Import from Splitwise; export CSV.

Plain HTML/CSS/JS (ES modules), no build step. Supabase for accounts and sharing. Works offline.

## Run it on this laptop
```sh
npm start            # = python3 -m http.server 8765 --bind 127.0.0.1
```
Open http://127.0.0.1:8765. Without the cloud set up it runs on the device only (everything works except sharing, invites, auto-capture and the AI helper).

## Set up the cloud (once, ~15 minutes)
1. **Supabase:** create a new project (free tier). SQL Editor → paste `supabase/schema.sql` → Run.
2. **Auth → Sign In / Providers:** Email on; **Allow anonymous sign-ins** off (everyone joins with an email code, so nobody ends up in a group twice).
   Email templates "Confirm signup", "Magic Link" and "Change Email Address": paste `supabase/email-code.html` (shows the code with `{{ .Token }}`).
   Email → **Email OTP Length: 6** (Supabase's shortest; must match `OTP_LENGTH` in `js/config.js`).
   SMTP: same Gmail app-password setup as the workout app (Supabase's built-in email is limited to 2/hour).
3. **Settings → API:** copy the Project URL and the publishable key into `js/config.js`.
4. **Edge Functions** (dashboard → Edge Functions → Deploy a new function → via editor), each with **Verify JWT off**:
   - `parse` ← paste `supabase/functions/parse/index.ts`
   - `capture` ← paste `supabase/functions/capture/index.ts`
5. **Edge Functions → Secrets:** `GEMINI_API_KEY` (from aistudio.google.com) — or `AI_PROVIDER=claude` + `ANTHROPIC_API_KEY`.
   Optional: `AI_MODEL`, `AI_DAILY_CAP` (default 50 calls/person/day).
6. Push to GitHub and turn on **Pages** (Settings → Pages → main / root).

## Tests
```sh
npm test             # money maths, parser, store, importer, AI mapping, Edge Functions (66 tests)
npm run test:db      # schema.sql on a local Postgres as three users (69 checks) (needs a Postgres on 127.0.0.1:54329)
npm start & npm run test:ui   # clicks through the whole app in headless Chrome, screenshots in tests/ui/shots
```

## Files
| | |
|---|---|
| `js/money.js` | paise-exact splits, balances, simplify debts |
| `js/parser.js` | the type-it reader + bank SMS / UPI reader |
| `js/store.js` | data on the phone and everything you can do to it |
| `js/app.js` | screens and navigation · `js/expense.js` add/edit sheet · `js/settle.js` UPI + reminders · `js/capture.js` inbox |
| `js/payments.js` | payment-history screenshots: reading, duplicates, check screen · `js/history.js` edit history · `js/whatsnew.js` What's new |
| `js/cloud.js` | sign-in and sync · `js/ai.js` AI helper client · `js/importer.js` Splitwise import / CSV export |
| `supabase/schema.sql` | tables, sharing rules, invites, capture inbox |
| `supabase/functions/` | `parse` (AI helper), `capture` (personal capture link) |

See `RESEARCH.md` for what other apps do and what people complain about.
