# Round 3: simulated users, pharmacy onboarding, security review (Dec 27 2026)

Four parallel reviewers: customers from 10 cities, pharmacies and onboarding questions, backend/security, and a business plan (kept outside the repo in the project files: sortit/business-plan/sortit-business-plan.md). All persona runs are simulated, in headless Chromium against the local backend and the simulated pharmacies. Real map, Supabase, Razorpay, Borzo and SMS were not tested.

## Fixed
Customer side: request and cart survive a reload (they used to strand the customer on a dead radar); "Use my location" works when map tiles fail; Hinglish symptom aliases (bukhar, sardard, khansi...); simulated pharmacies only answer addresses that name their area; invented "18 pharmacies / 3 km" claims removed; "Collect before HH:MM" shown.
Pharmacy side: fake subscription card and fake stats removed (pharmacy fee is none, customer pays Sortit Rs 15); real distance on requests; lapsed-licence pharmacies can resubmit (migration 20261228_pharmacy_licence_renewal.sql); impossible dates and lat/lng rejected; duplicate licence variants and double registration blocked.
Backend (migration 20261228_round3_security.sql, not applied anywhere): customers could forge pharmacy_id, created_at, fees and hold windows on insert; paying a pickup fee then switching to delivery underpaid; wrong-amount payments were untracked; Rx and ask-by-name items could be sent to delivery (server now decides); double courier booking race; courier booked but save failed reported as success; unbounded hold_min; pharmacy kept Rx photo after the order ended; webhook accepted non-captured or non-INR; delivery provider defaulted to mock; sweep-rx was not constant-time, ignored errors and only saw the first 1000 files; stale poll results could overwrite a newer paid status.

## Still open, ranked
1. Pharmacy address, phone and directions are not shown on Collect.
2. Partial stock, substitutes, per-item answer (database change).
3. Ordering for someone else (recipient fields, delivery OTP).
4. One pharmacy's Rx rejection ends the request for all; no reject reason or "please resend".
5. Schedule H / Rx register export and retention; pharmacy handover confirmation.
6. Refunds are flags only; paid delivery order with no courier has no cancel/refund path; pharmacy-typed COD bill is unverifiable.
7. OTP/SMS abuse limits (Supabase Auth rate limits, captcha, SMS spend cap) are configuration to set.
8. Pharmacy location is self-reported; admin must check against licence address.
9. Local-language UI; no chronic-medicine catalogue; no urgent flag; typed-address geocoding when map and GPS both fail.
10. Phone-clock vs server-time expiry; sendMessage/collect/review ignore RPC errors; chat truncates at 500 chars and can double-send.
11. Borzo callback signature scheme unverified; GST on the Rs 15 fee unresolved.
12. Web build lazy-loads routes, so going offline before a first visit fails navigation.
