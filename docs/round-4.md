# Round 4: duplicate and repeat requests, tested on a simulated user database (Dec 27 2026)

Builds on round 3 (docs/round-3.md). Everything below ran on a computer in a sandbox. Nothing touched a real Supabase project, a real phone, Razorpay, Borzo or SMS.

## What was simulated, and what was not
- **Simulated database (real Postgres engine, in memory).** `tests/db/round4.mjs` loads every migration into PGlite, then creates 12 customers, 3 approved pharmacies and 36 to 72 past orders (3 to 6 per customer, spread over 40 days, mixed collected / expired / cancelled / unmatched, made with a fixed random seed). The same account rules (row-level security, the insert guard, offers, payments) run as in production, because they are the same SQL. The people are made up.
- **Simulated customers in code.** `tests/sim/round4.mjs` runs the cart and duplicate rules for 200 made-up customers tapping Send 1 to 4 times.
- **Real browser, local backend.** `tests/e2e/duplicates.js` (Playwright + Chromium) uses the actual screens with the on-device backend: three taps on Add, a double tap on Send, a second tab sending the same cart.
- **Not tested:** a real Supabase project (migration 20261229 has not been applied anywhere), real concurrency on a live database (PGlite runs one statement at a time, so two truly simultaneous inserts were not raced; the unique index is what protects that case), real phones, the map, Razorpay and Borzo live calls, push or SMS.
- Round 3 migrations were also not applied anywhere. Apply 20261227, 20261228 and 20261229 together on a test project first.

## Bugs found and fixed
1. **Same request sent twice made two live broadcasts** (double tap, two tabs, retry after a slow network). Pharmacies were asked twice and two could hold the same medicines. Fixed in the database (unique index on customer + exact item list while the request is waiting) and in the app (the second send resumes the first request). Same medicine with a different quantity is deliberately still allowed.
2. **No cap on live requests.** One account could stack unlimited broadcasts. Now at most 3 at once.
3. **Same medicine twice in one request** (forged or from an old cart) stayed as two rows. The server now merges them (quantities added, capped at 20).
4. **Bad quantities and prices accepted.** Quantity 0, -3, 2.5, 1e9, text and null were all stored; the "total" was whatever the browser sent. The server now requires whole numbers from 1 to 20, works the total out itself, treats a negative price as 0, and refuses an empty request, an item without an id and non-object items.
5. **Prescription-only item with no photo** got through if the browser skipped the app's own check. Refused by the server now.
6. **Typed name and catalogue item made two rows.** Typing "Pantoprazole 40mg tablets" and then picking it from the list gave two rows, and the typed one lost the prescription flag. Rows are now merged by id or by name, the catalogue row wins and the flag is kept. Also cleans reorders and a restored cart.
7. **Send button froze after adding an address.** If the delivery area was empty the app sent you to Location but left the "already sending" lock on, so Send then did nothing until a reload. (Fixed from reading the code; not reproduced in the browser run.)
8. **Choosing a pharmacy twice.** Tapping a second, different pharmacy after one was already chosen looked like success but the order stayed with the first. It now returns nothing for the different pharmacy, and a double tap on the same pharmacy is harmless.
9. **"Repeat every month" twice** (double tap) made two reminder plans for the same medicines. Now one.

## Added after the Codex review of PR 5
- The server now also merges a typed-in row and a catalogue row for the same medicine (by name, ignoring case and spacing), not just by id.
- Requests already open when the migration runs get their key first (backfill), so the duplicate rule covers them too. Tested by running the migration over an existing open row.
- The 3-request cap takes a per-customer lock, so two simultaneous sends are checked one after the other. The lock is in the SQL but a true race was not run (PGlite runs one statement at a time).
- A prescription photo reference must point to a file that is really in the rx-images bucket.

## Checked and already fine
Same pharmacy answering twice is one offer (the later hold time wins); a payment link asked for twice is one payment; a second link or event for an already-paid order is flagged for refund and does not confirm twice; collecting twice does nothing the second time; two different customers asking for the same medicine at once both work; customers cannot see or cancel each other's requests; history is untouched.

## Still open (ranked)
1. A monthly refill plan moves to next month when the request is *sent*, not when it is collected. If nobody answers, the customer has lost that month's reminder.
2. Same medicine with a different quantity, or overlapping medicines, in two live requests is allowed. Fine for now; revisit if pharmacies complain about double asks.
3. A failed duplicate send in real (Supabase) mode may leave an orphan prescription photo in storage; the nightly sweep should catch it but this was not tested.
4. The 3-request cap and the duplicate rule exist only after migration 20261229 is applied.
5. All round 3 open items still stand (pharmacy address on Collect, partial stock, ordering for someone else, refunds are flags only, OTP abuse limits).

## How to run
`npm test` (typecheck, database, functions and simulation tests, about 1 minute). Browser check: see tests/e2e/README.md. `SKIP_R4=1 node tests/db/round4.mjs` skips the new migration and shows 13 of 20 checks fail without it.
