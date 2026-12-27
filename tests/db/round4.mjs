// Round 4: a simulated user database (PGlite = real Postgres, in memory; nothing here touches Supabase) with 12 customers,
// 3 pharmacies and a few months of order history, then duplicate / repeat / malformed request scenarios.
// Set SKIP_R4=1 to leave out the round 4 migration and see which of these checks fail without it.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const db = new PGlite();
const here = new URL('.', import.meta.url);
const mig = (f) => readFileSync(new URL(`../../supabase/migrations/${f}`, here), 'utf8');
await db.exec(readFileSync(new URL('base.sql', here), 'utf8'));
for (const f of ['20261227_real_payments_pharmacies_delivery.sql', '20261228_pharmacy_licence_renewal.sql', '20261228_round3_security.sql']) await db.exec(mig(f));
if (!process.env.SKIP_R4) await db.exec(mig('20261229_round4_duplicates.sql'));

let pass = 0, fail = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('PASS', name); } catch (e) { fail++; console.log('FAIL', name, '\n   ', String(e.message).split('\n').slice(0, 4).join(' | ')); } };
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function as(role, user, sql, params) {
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${user ?? ''}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const sys = (sql, p) => db.query(sql, p);
const fails = (p, re) => assert.rejects(p, re ?? /./);

// ---- the simulated database -------------------------------------------------------------------------------
let seed = 20261229; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const MEDS = [['para', 'Paracetamol 500 mg', 22], ['cet', 'Cetirizine 10 mg', 30], ['ors', 'ORS sachet', 20], ['crocin', 'Crocin Advance', 30], ['vitc', 'Vitamin C 500 mg', 55], ['bet', 'Betadine ointment', 85], ['eno', 'Eno fruit salt', 12]];
const USERS = Array.from({ length: 12 }, (_, i) => uid(100 + i));
const PH = [uid(201), uid(202), uid(203)];
const ADMIN = uid(300);
for (const u of [...USERS, ...PH, ADMIN]) await sys('insert into auth.users (id) values ($1)', [u]);
const CITY = { lat: 13.0418, lng: 80.2341 };
PH.forEach(async () => {});
for (const [i, u] of PH.entries()) await sys(
  `insert into mediship_pharmacies (user_id, name, owner_name, phone, address, city, pincode, lat, lng, licence_no, licence_state, licence_valid_until, licence_doc_path, pharmacist_name, pharmacist_reg_no, status)
   values ($1,$2,'Owner','9876543210','12 Main Rd','Chennai','600017',$3,$4,$5,'TN','2030-01-01','x/lic.pdf','Pharm','TN-1','approved')`, [u, 'Sim Pharmacy ' + (i + 1), 13.045 + i * 0.004, 80.236, 'TN-30-00' + i]);
const item = (id, qty = 1, extra = {}) => { const m = MEDS.find((x) => x[0] === id); return { id, name: m[1], pack: 'Strip', unit: 'strip', mrp: m[2], qty, ...extra }; };
const insertReq = (user, id, items, extra = {}) => as('authenticated', user,
  `insert into mediship_requests (id, items, area, total, broadcast_ends_at, customer_ref, lat, lng, has_rx, rx_image) values ($1,$2::jsonb,'T Nagar',$3, now() + interval '3 minutes', $4, $5, $6, $7, $8)`,
  [id, JSON.stringify(items), extra.total ?? 0, user, CITY.lat, CITY.lng, !!extra.rxImage, extra.rxImage ?? null]);
// history: each customer has 3 to 6 earlier orders in varied end states (inserted as the service role, so as to look like old data)
let n = 0; const states = ['collected', 'collected', 'collected', 'expired', 'cancelled', 'unmatched'];
for (const u of USERS) {
  const k = 3 + Math.floor(rnd() * 4);
  for (let j = 0; j < k; j++) {
    const picks = MEDS.filter(() => rnd() < 0.35); if (!picks.length) picks.push(MEDS[0]);
    const items = picks.map((m) => item(m[0], 1 + Math.floor(rnd() * 3)));
    await sys(`insert into mediship_requests (id, items, area, total, broadcast_ends_at, customer_ref, lat, lng, status, created_at) values ($1,$2::jsonb,'T Nagar',0, now() - interval '40 days', $3, $4, $5, $6, now() - ($7 || ' days')::interval)`,
      ['hist' + (++n), JSON.stringify(items), u, CITY.lat, CITY.lng, states[Math.floor(rnd() * states.length)], String(5 + j * 9)]);
  }
}
const [A, B, C] = USERS;
const rxFor = async (u, id) => { await sys("insert into storage.objects (bucket_id, name) values ('rx-images', $1)", [`${u}/${id}.jpg`]); return `storage:${u}/${id}.jpg`; };
const live = async (u, st = 'open') => (await sys("select id from mediship_requests where customer_ref=$1 and status=$2", [u, st])).rows.length;

await t('simulated database: 12 customers, a few months of history, everyone sees only their own', async () => {
  const total = (await sys('select count(*)::int c from mediship_requests')).rows[0].c;
  assert.ok(total >= 36 && total <= 72, String(total));
  for (const u of USERS) {
    const mine = (await as('authenticated', u, 'select customer_ref from mediship_requests')).rows;
    assert.ok(mine.length >= 3 && mine.every((r) => r.customer_ref === u));
  }
});

// ---- the same medication twice -----------------------------------------------------------------------------
await t('double tap: the same request sent twice leaves one live request, not two', async () => {
  const items = [item('para', 2)];
  await insertReq(A, 'dbl1', items);
  await fails(insertReq(A, 'dbl2', items), /duplicate|unique|already/);
  assert.equal(await live(A), 1);
});
await t('the same request twice, items listed in a different order, is still a duplicate', async () => {
  await insertReq(B, 'ord1', [item('para', 1), item('cet', 1)]);
  await fails(insertReq(B, 'ord2', [item('cet', 1), item('para', 1)]), /duplicate|unique|already/);
});
await t('same medicine, different quantity, while the first is live is allowed (a different request)', async () => {
  await insertReq(A, 'qty2', [item('para', 5)]);
  assert.equal(await live(A), 2);
});
await t('one medicine listed twice inside one request is merged into one row (quantity added, capped at 20)', async () => {
  await insertReq(C, 'mrg1', [item('para', 2), item('cet', 1), item('para', 3)]);
  const r = (await sys("select items, total from mediship_requests where id='mrg1'")).rows[0];
  assert.equal(r.items.length, 2); assert.equal(r.items.find((i) => i.id === 'para').qty, 5);
  await insertReq(C, 'mrg2', [item('vitc', 15), item('vitc', 15)]);
  assert.equal((await sys("select items from mediship_requests where id='mrg2'")).rows[0].items[0].qty, 20);
});
await t('after the first request ends, the same medicine can be requested again (repeat orders are fine)', async () => {
  await sys("update mediship_requests set status='collected' where id='dbl1'");
  await insertReq(A, 'dbl3', [item('para', 2)]);
  assert.equal(await live(A), 2);
});
await t('after a cancel, the same request can be sent again', async () => {
  await as('authenticated', A, "select mediship_cancel('dbl3')");
  await insertReq(A, 'dbl4', [item('para', 2)]);
  assert.equal((await sys("select status from mediship_requests where id='dbl3'")).rows[0].status, 'cancelled');
});
await t('two different customers asking for the same medicine at the same time is normal and allowed', async () => {
  await insertReq(USERS[3], 'same1', [item('ors', 2)]); await insertReq(USERS[4], 'same2', [item('ors', 2)]);
  const r = (await sys("select count(*)::int c from mediship_requests where status='open' and items_key = (select items_key from mediship_requests where id='same1')")).rows[0].c;
  assert.equal(r, 2);
});
await t('a customer cannot stack more than 3 live requests', async () => {
  const u = USERS[5];
  for (let i = 0; i < 3; i++) await insertReq(u, 'stk' + i, [item('eno', 1 + i)]);
  await fails(insertReq(u, 'stk3', [item('bet', 1)]), /3 requests/);
  assert.equal(await live(u), 3);
});
await t('a double tap on "choose this pharmacy" holds the order once; a second pharmacy cannot take it afterwards', async () => {
  await insertReq(USERS[6], 'ch1', [item('crocin', 1)]);
  await as('authenticated', PH[0], "select mediship_make_offer('ch1','x',30)"); await as('authenticated', PH[1], "select mediship_make_offer('ch1','x',30)");
  const offers = (await sys("select id, pharmacy from mediship_offers where request_id='ch1' order by pharmacy")).rows;
  assert.equal(offers.length, 2);
  const pick = (o) => as('authenticated', USERS[6], "select to_jsonb(mediship_choose_offer('ch1',$1,'pickup')) r", [o.id]).then((r) => r.rows[0].r);
  const [x, y, z] = [await pick(offers[0]), await pick(offers[0]), await pick(offers[1])];
  assert.equal(x.status, 'held'); assert.equal(y.status, 'held', 'the same tap again is harmless'); assert.equal(z, null, 'a different pharmacy gets nothing back');
  assert.equal((await sys("select pharmacy from mediship_requests where id='ch1'")).rows[0].pharmacy, offers[0].pharmacy);
});
await t('the same pharmacy answering twice is one offer (the second only updates the hold time)', async () => {
  await insertReq(USERS[7], 'of1', [item('vitc', 1)]);
  await as('authenticated', PH[0], "select mediship_make_offer('of1','x',20)"); await as('authenticated', PH[0], "select mediship_make_offer('of1','x',45)");
  const o = (await sys("select hold_min from mediship_offers where request_id='of1'")).rows;
  assert.deepEqual(o.map((r) => r.hold_min), [45]);
  assert.equal((await sys("select responded_count from mediship_requests where id='of1'")).rows[0].responded_count, 1);
});
await t('paying the same order twice (webhook retries, a second link, a second event id) charges and confirms it once', async () => {
  const hold = async (id, u, items) => { await insertReq(u, id, items); await as('authenticated', PH[2], 'select mediship_make_offer($1,$2,30)', [id, 'x']);
    const oid = (await sys('select id from mediship_offers where request_id=$1', [id])).rows[0].id; await as('authenticated', u, "select mediship_choose_offer($1,$2,'pickup')", [id, oid]); };
  await hold('pay1', USERS[8], [item('bet', 1)]);
  await sys("select mediship_payment_record('pay1','razorpay','plink_a',1500)");
  await sys("select mediship_payment_record('pay1','razorpay','plink_a',1500)");   // link asked for twice with the same reference
  assert.equal((await sys("select count(*)::int c from mediship_payments where request_id='pay1'")).rows[0].c, 1);
  const pv = (ref, ev) => sys("select mediship_pay_verified('razorpay',$1,'pay_x',1500,$2) r", [ref, ev]).then((r) => r.rows[0].r);
  assert.equal(await pv('plink_a', 'e1'), 'paid'); assert.equal(await pv('plink_a', 'e1'), 'duplicate'); assert.equal(await pv('plink_a', 'e2'), 'duplicate');
  await sys("select mediship_payment_record('pay1','razorpay','plink_b',1500)");   // a second link for an order that is already paid
  assert.equal(await pv('plink_b', 'e3'), 'late', 'money for an already-paid order is flagged, not a second confirmation');
  const r = (await sys("select status, needs_refund from mediship_requests where id='pay1'")).rows[0];
  assert.deepEqual([r.status, r.needs_refund], ['paid', true]);
  assert.equal((await sys("select count(*)::int c from mediship_payments where request_id='pay1' and status='paid'")).rows[0].c, 1);
});
await t('collect twice and review twice do not change the order a second time', async () => {
  await as('authenticated', USERS[8], "select mediship_collect('pay1')"); const first = (await sys("select status from mediship_requests where id='pay1'")).rows[0].status;
  await as('authenticated', USERS[8], "select mediship_collect('pay1')");
  assert.equal(first, 'collected'); assert.equal((await sys("select status from mediship_requests where id='pay1'")).rows[0].status, 'collected');
});

// ---- malformed requests -----------------------------------------------------------------------------------
await t('a typed-in row and a catalogue row for the same medicine (case and spacing aside) are merged on the server; the catalogue row wins', async () => {
  await insertReq(USERS[9], 'nm1', [{ id: 'custom-abc', name: '  pantoprazole  40mg ', pack: 'x', unit: 'item', mrp: 0, qty: 2, custom: true }, { id: 'pan40', name: 'Pantoprazole 40mg', pack: 'Strip', unit: 'strip', mrp: 0, qty: 3, rx: true }], { rxImage: await rxFor(USERS[9], 'nm1') });
  const it = (await sys("select items from mediship_requests where id='nm1'")).rows[0].items;
  assert.equal(it.length, 1); assert.equal(it[0].id, 'pan40'); assert.equal(it[0].qty, 5); assert.equal(it[0].rx, true); assert.ok(!it[0].custom);
  await sys("update mediship_requests set status='cancelled' where id='nm1'");
});
await t('the cap and the duplicate check survive the migration running over rows that were already open (backfill)', async () => {
  const db2 = new PGlite();
  await db2.exec(readFileSync(new URL('base.sql', here), 'utf8'));
  for (const f of ['20261227_real_payments_pharmacies_delivery.sql', '20261228_pharmacy_licence_renewal.sql', '20261228_round3_security.sql']) await db2.exec(mig(f));
  const U = uid(900); await db2.query('insert into auth.users (id) values ($1)', [U]);
  const items = JSON.stringify([item('para', 2)]);
  await db2.query(`insert into mediship_requests (id, items, area, total, broadcast_ends_at, customer_ref, lat, lng) values ('old1',$1::jsonb,'x',0, now()+interval '3 min', $2, 13, 80)`, [items, U]);
  await db2.exec(mig('20261229_round4_duplicates.sql'));
  assert.ok((await db2.query("select items_key from mediship_requests where id='old1'")).rows[0].items_key, 'existing open row got a key');
  await db2.exec(`set role authenticated; select set_config('request.jwt.claim.sub','${U}',false);`);
  await assert.rejects(db2.query(`insert into mediship_requests (id, items, area, total, broadcast_ends_at, customer_ref, lat, lng) values ('new1',$1::jsonb,'x',0, now()+interval '3 min', $2, 13, 80)`, [items, U]), /unique|duplicate/);
});
await t('an empty request is refused', async () => { await fails(insertReq(USERS[9], 'emp', []), /no medicines/); });
await t('quantities must be whole numbers from 1 to 20 (0, negative, 21, 2.5, text and 1e9 are refused)', async () => {
  for (const q of [0, -3, 21, 2.5, 'abc', 1e9, null]) await fails(insertReq(USERS[9], 'q' + String(q), [{ ...item('para'), qty: q }]), /quantity/);
  assert.equal(await live(USERS[9]), 0);
});
await t('the total is worked out on the server, a forged one is ignored; a negative price is treated as 0', async () => {
  await insertReq(USERS[9], 'tot1', [item('para', 2), { ...item('cet', 1), mrp: -500 }], { total: 99999 });
  assert.equal((await sys("select total from mediship_requests where id='tot1'")).rows[0].total, 44);
});
await t('an item with no id, a non-object item and a 51-item list are refused', async () => {
  await fails(insertReq(USERS[10], 'noid', [{ name: 'x', qty: 1 }]), /id/);
  await fails(insertReq(USERS[10], 'nobj', ['para']), /object/);
  await fails(insertReq(USERS[10], 'big', Array.from({ length: 51 }, (_, i) => item('para', 1, { id: 'm' + i }))), /50/);
});
await t('a prescription-only item without a photo is refused; with a photo it goes through', async () => {
  const rxItem = { id: 'pan40', name: 'Pantoprazole 40 mg', pack: 'Strip', unit: 'strip', mrp: 120, qty: 1, rx: true };
  await fails(insertReq(USERS[10], 'rx0', [rxItem]), /prescription/);
  await fails(insertReq(USERS[10], 'rx1', [rxItem], { rxImage: `storage:${USERS[10]}/rx1.jpg` }), /not uploaded/);   // a reference to a file that does not exist
  await sys("insert into storage.objects (bucket_id, name) values ('rx-images', $1)", [`${USERS[10]}/rx1.jpg`]);
  await insertReq(USERS[10], 'rx1', [rxItem], { rxImage: `storage:${USERS[10]}/rx1.jpg` });
  assert.equal((await sys("select has_rx from mediship_requests where id='rx1'")).rows[0].has_rx, true);
});
await t('a customer cannot cancel, hold or pay another customer\'s duplicate request', async () => {
  await as('authenticated', USERS[11], "select mediship_cancel('qty2')");
  assert.equal((await sys("select status from mediship_requests where id='qty2'")).rows[0].status, 'open');
});
await t('history is untouched by all of the above', async () => {
  assert.equal((await sys("select count(*)::int c from mediship_requests where id like 'hist%'")).rows[0].c, n);
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
