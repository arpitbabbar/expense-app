# Research: what to build and why (12 Dec 2026)

Sources: app store listings and reviews (Splitwise US/India, Tricount, Settle Up, Splid, Splittr, Kittysplit, Splitkaro),
Splitwise's feedback board, Hacker News, Trustpilot, Jupiter Money community, open-source code (Spliit, SplitPro, IHateMoney, Cospend).
Reddit itself couldn't be fetched by the research tools, so there are no Reddit quotes; other forums cover the same ground.

## What people hate today
1. **Splitwise paywalls** (by far #1): about 4 new expenses a day on free, 10-second countdowns, video ads; Pro locks currency conversion,
   search, receipt scanning and charts. Indian reviewers: "Adding expenses shouldn't be a Pro feature". At least 12 "Show HN: Splitwise alternative" posts since 2022.
2. **Settling up doesn't move money.** Splitwise's request for UPI support has about 458 votes and only got "looking into it". Tricount says "No in-app UPI transfers".
3. **Everyone has to sign up.** "I wish Splitwise allowed group splitting w/o requiring everyone to signup."
4. **Unequal consumption** (drinks vs no drinks): people want itemised bills and weighted splits.
5. **Trust and disputes:** anyone can delete an expense and it disappears for everyone. People can't see *which* expenses make up a balance.
   Simplify debts confuses friends ("why do I owe someone I never paid?").
6. **Personal and group spending live in separate apps.** Splitwise's top feature request (835 votes) is personal tracking.
   Your personal spend should count **only your share** of a group bill.
7. **Forgetting to log** is the norm. People want auto-capture from bank SMS/UPI, receipt scanning, chat ("chai 20" on WhatsApp) and voice.
   Walnut (India) once did SMS + splitting and nothing has replaced it.
8. Reminding friends to pay is awkward (87% of Brits say so). Automated nudges are praised.
9. Recurring bills (rent, wifi) need end dates and easy edits.

## Table stakes (every serious app has these)
Groups + 1:1 balances across groups · equal / exact / percent / shares, excluding people, multiple payers · balances, suggested
settlements, record a payment · invite link with guests who don't need an account · categories · receipt photo · multi-currency ·
offline entry · CSV export · activity feed and edit history · recurring expenses · simple stats.

## Worth copying / our edge
- **UPI pay links** on every "settle up" row, with the amount filled in (`upi://pay?pa=…&am=…`). Nobody big does this well in India.
- **Capture inbox:** bank SMS / UPI notifications / shared screenshots land in an inbox. One tap: *Mine*, *Split with…*, *Ignore*.
  Remembers payees ("Swiggy → mine, Food").
- **Type it like a text:** "1200 dinner with rahul amit". An instant offline parser handles most of it; an AI helper takes the tangled ones.
- **Adjustment split** ("equal, but Amit pays ₹100 more") and **itemised** bills for the drinks problem.
- **"My spending" counts only my share** of group bills plus personal spends: one place for both.
- **Show the working:** tap a balance to see the expenses behind it. Simplify on/off per group.
- **No caps, no ads.** Free core; if ever paid, per trip (Kittysplit-style ₹299 one-off per group), not a subscription.
- Deleted expenses go to an activity log and can be restored; nothing vanishes silently.
- Import from Splitwise CSV.

## Debt simplification
Minimum transfers is NP-hard; everyone uses heuristics. SplitPro and IHateMoney settle the largest creditor against the largest debtor (at most n−1 payments).
We do the same, per group, with integer paise. Possible later improvement: match exact equal-and-opposite pairs first.

## AI and capture options (prices Dec 2026)
| Option | Cost for ~10 friends × 10 messages/day | Notes |
|---|---|---|
| On-phone parser (ours) | ₹0 | Instant, offline. Handles amounts, people, "X paid", dates, Hinglish basics, categories. |
| Gemini Flash-Lite **free tier** | ₹0 | ~500 requests/day. **Google may use free-tier data for training.** Text, images and audio in one API. |
| Gemini 2.5 Flash-Lite paid | ~$0.25/month | No training on data. |
| Claude Haiku 5.5 | ~$0.30/month | $0.10/$0.50 per 1M tokens; images too. |
| Groq gpt-oss free | ₹0 | 1,000 requests/day, text only; Whisper for voice. |

Capture paths:
- **Android:** Web Share Target (share a GPay/PhonePe screenshot or text straight into the app). An SMS forwarder app
  (e.g. "SMS to URL Forwarder" / Message487 on F-Droid, or MacroDroid) posts bank SMS to our capture link.
- **iPhone:** no Web Share Target. Use a Shortcut: share-sheet shortcut and/or "When I get a message containing *debited*" automation → POST to the capture link.
- **Voice:** the keyboard's mic button (Gboard / iOS) works everywhere for free, Hindi included. A dedicated mic button is extra.
- **Telegram bot:** free, works in the friends' group chat. WhatsApp's Cloud API is possible but needs a Meta business setup.
- **Heads-up:** reports say HDFC stops SMS for UPI payments ≤ ₹500 from 1 Jan 2027 (email alerts continue), so email forwarding may matter later.
