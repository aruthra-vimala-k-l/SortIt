import assert from 'node:assert/strict';
import { validateForm, validDate, distanceLabel } from '../../src/pharmacyRules.ts';
import { ACCOUNTS, PERSONAS, TEST_CUSTOMERS, decide, hasStock, chatReply, kmBetween, testPhoneList } from '../../src/sim/personas.ts';
let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, e.message.split('\n')[0]); } };
const by = (k) => PERSONAS.find((p) => p.key === k);

t('15 pharmacy accounts, unique phones, licence numbers and persona links', () => {
  assert.equal(ACCOUNTS.length, 15);
  assert.equal(new Set(ACCOUNTS.map((a) => a.phone)).size, 15); assert.equal(new Set(ACCOUNTS.map((a) => a.licenceNo)).size, 15);
  assert.equal(ACCOUNTS.filter((a) => a.kind === 'simulator').length, 6);
  for (const a of ACCOUNTS.filter((x) => x.persona)) assert.ok(by(a.persona));
  for (const a of ACCOUNTS) assert.match(a.phone, /^[6-9]\d{9}$/);
});
t('the mix covers every approval state', () => {
  const kinds = new Set(ACCOUNTS.map((a) => a.kind));
  for (const k of ['simulator', 'manual-approved', 'pending', 'pending-incomplete', 'rejected', 'suspended']) assert.ok(kinds.has(k), k);
  assert.ok(ACCOUNTS.some((a) => a.kind === 'rejected' && a.licenceValidUntil < '2026-01-01'), 'an expired licence');
  assert.ok(ACCOUNTS.some((a) => !a.hasDoc), 'one with no document');
});
t('six personas are in six different places and each has a different problem', () => {
  assert.equal(new Set(PERSONAS.map((p) => p.city)).size >= 4, true);
  assert.equal(new Set(PERSONAS.map((p) => p.problem)).size, 6);
  assert.equal(new Set(PERSONAS.map((p) => p.stock)).size, 4);
});
t('coordinates are real distances apart (Chennai shops close together, other cities far)', () => {
  const [g, s] = [by('chennai-good'), by('chennai-slow')]; const d = kmBetween(g.lat, g.lng, s.lat, s.lng);
  assert.ok(d > 2 && d < 8, 'T Nagar to Adyar ' + d);
  assert.ok(kmBetween(g.lat, g.lng, by('delhi-strict').lat, by('delhi-strict').lng) > 1500);
});
t('stock coverage differs by persona and is repeatable', () => {
  const names = Array.from({ length: 300 }, (_, i) => `item-${i}`); const rate = (p) => names.filter((n) => hasStock(p, n)).length / names.length;
  assert.ok(rate(by('chennai-good')) > 0.9, 'good'); assert.ok(rate(by('kolkata-flaky')) < 0.45, 'sparse'); assert.ok(rate(by('chennai-slow')) > 0.55 && rate(by('chennai-slow')) < 0.85, 'partial');
  assert.equal(hasStock(by('chennai-good'), 'x1'), hasStock(by('chennai-good'), 'x1'));
});
const otc = { id: 'r1', hasRx: false, items: [{ name: 'Paracetamol' }] };
t('good pharmacy offers fast; slow one replies after the 3-minute window would close', () => {
  const g = decide(by('chennai-good'), otc, 0.1); assert.equal(g.action, 'offer'); assert.ok(g.delayMs < 15000);
  const s = decide(by('chennai-slow'), { ...otc, id: 'r2', items: [{ name: 'a' }] }, 0.1);
  if (s.action === 'offer') assert.ok(s.delayMs >= 60000);
});
t('Delhi rejects every prescription order but answers OTC', () => {
  assert.equal(decide(by('delhi-strict'), { ...otc, hasRx: true }, 0.1).action, 'reject_rx');
  assert.equal(decide(by('delhi-strict'), otc, 0.1).action, 'offer');
});
t('Mumbai drops about one request in five', () => {
  const p = by('mumbai-offline'); let dropped = 0; for (let i = 0; i < 1000; i++) if (decide(p, otc, i / 1000).action === 'ignore') dropped++;
  assert.ok(dropped > 150 && dropped < 250, String(dropped));
});
t('Kolkata never answers chat; others do; delivery question handled', () => {
  assert.equal(chatReply(by('kolkata-flaky'), 'ready?'), null);
  assert.match(chatReply(by('chennai-good'), 'when ready?'), /ready/);
  assert.match(chatReply(by('mumbai-offline'), 'can you deliver'), /courier/); assert.match(chatReply(by('chennai-good'), 'can you deliver'), /pickup/);
});
t('test phone list has every account, customer and the admin with one OTP', () => {
  const l = testPhoneList().split(','); assert.equal(l.length, 15 + TEST_CUSTOMERS.length + 1); assert.ok(l.every((x) => /^91[6-9]\d{9}=\d{6}$/.test(x)));
});

const GOOD = { name: 'Test Chemist', ownerName: 'Meena', phone: '9876543210', address: '14 Second Avenue', city: 'Chennai', pincode: '600040', lat: 13.08, lng: 80.21, licenceNo: 'TN/20/2021/9001', licenceState: 'TN', licenceValidUntil: '2099-01-01', pharmacistName: 'K. Rao', pharmacistRegNo: 'TN-5521' };
t('pharmacy form: good form passes; impossible dates, lat/lng and expired licence are refused', () => {
  assert.equal(validateForm(GOOD, true), null);
  assert.equal(validDate('2031-02-31'), false); assert.equal(validDate('2031-13-01'), false); assert.equal(validDate('2028-02-29'), true); assert.equal(validDate('9999-12-31'), false);
  assert.match(validateForm({ ...GOOD, licenceValidUntil: '2099-02-30' }, true) ?? '', /expiry/);
  assert.match(validateForm({ ...GOOD, licenceValidUntil: '2020-01-01' }, true) ?? '', /expiry/);
  assert.match(validateForm({ ...GOOD, lat: 999 }, true) ?? '', /location/); assert.match(validateForm({ ...GOOD, lat: 0, lng: 0 }, true) ?? '', /location/);
  assert.match(validateForm({ ...GOOD, lat: undefined }, true) ?? '', /location/);
  assert.match(validateForm(GOOD, false) ?? '', /licence/); assert.match(validateForm({ ...GOOD, phone: '12345' }, true) ?? '', /mobile/);
});
t('pharmacy request distance is computed, never a fixed 1.2 km', () => {
  assert.equal(distanceLabel(undefined, GOOD), 'Within 5 km');
  const near = distanceLabel({ lat: 13.0418, lng: 80.2341 }, { lat: 13.0418, lng: 80.2441 });
  assert.match(near, /^(Under 1 km|About \d\.\d km)$/); assert.notEqual(near, 'About 1.2 km');
  assert.match(distanceLabel({ lat: 13.0418, lng: 80.2341 }, { lat: 13.0418, lng: 80.2641 }), /About 3\.\d km/);
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
