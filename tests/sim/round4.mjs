// Round 4, client side: cart rules and duplicate-request rules, on a simulated population of customers (no browser, no network).
import assert from 'node:assert/strict';
import { addCatalogItem, addCustomItem, clampQty, findLiveDuplicate, friendlyCreateError, itemsKey, liveCount, mergeItems, sameMedicines, setItemQty, withRefill } from '../../src/cart.ts';
let pass = 0, fail = 0;
const t = (n, f) => { try { f(); pass++; console.log('PASS', n); } catch (e) { fail++; console.log('FAIL', n, e.message.split('\n')[0]); } };
const med = (id, name, extra = {}) => ({ id, name, pack: 'Strip', unit: 'strip', mrp: 0, qty: 1, ...extra });
const PARA = med('paracetamol-500mg-tablets', 'Paracetamol 500mg tablets'), PAN = med('pantoprazole-40mg-tablets', 'Pantoprazole 40mg tablets', { rx: true });

t('tapping Add on the same medicine five times gives one row with quantity 5', () => {
  let c = []; for (let i = 0; i < 5; i++) c = addCatalogItem(c, PARA);
  assert.equal(c.length, 1); assert.equal(c[0].qty, 5);
});
t('quantity stops at 20 however often Add is tapped, and the stepper never goes below 1', () => {
  let c = []; for (let i = 0; i < 40; i++) c = addCatalogItem(c, PARA);
  assert.equal(c[0].qty, 20); assert.equal(setItemQty(c, PARA.id, 0)[0].qty, 1); assert.equal(setItemQty(c, PARA.id, -7)[0].qty, 1); assert.equal(setItemQty(c, PARA.id, 99)[0].qty, 20);
  assert.equal(clampQty(NaN), 1); assert.equal(clampQty(2.7), 2);
});
t('asking by name for something already in the cart (any case or spacing) adds no second row', () => {
  let c = addCatalogItem([], PARA);
  c = addCustomItem(c, '  paracetamol   500MG tablets '); assert.equal(c.length, 1);
  c = addCustomItem(c, 'Dolo 650'); c = addCustomItem(c, 'dolo  650'); assert.equal(c.length, 2);
});
t('typed first, then picked from the catalogue: one row, the catalogue one, quantities added, Rx flag kept', () => {
  let c = addCustomItem([], 'Pantoprazole 40mg tablets'); c = setItemQty(c, c[0].id, 2); c = addCatalogItem(c, PAN);
  assert.equal(c.length, 1); assert.equal(c[0].id, PAN.id); assert.equal(c[0].qty, 3); assert.equal(c[0].rx, true); assert.ok(!c[0].custom);
});
t('a reorder or restored cart with repeated rows, bad quantities or junk is cleaned', () => {
  const c = mergeItems([{ ...PARA, qty: 3 }, { ...PARA, qty: 4 }, { ...PAN, qty: 0 }, { ...PAN, qty: 'x' }, null, { id: 5 }, { ...med('o', 'ORS'), qty: 500 }]);
  assert.deepEqual(c.map((i) => [i.id, i.qty]), [[PARA.id, 7], [PAN.id, 2], ['o', 20]]);
});
t('merging never loses the prescription flag, whichever row has it', () => {
  assert.equal(mergeItems([PAN, { ...PAN, rx: undefined }])[0].rx, true); assert.equal(mergeItems([{ ...PAN, rx: undefined }, PAN])[0].rx, true);
});
t('custom ids do not collide for different names', () => {
  let c = []; for (const n of ['Dolo 650x', 'dolo-650x', '???', '!!!']) c = addCustomItem(c, n);
  assert.equal(c.length, 4); assert.equal(new Set(c.map((i) => i.id)).size, 4);
});
t('empty and whitespace names are ignored; long names are cut to 60', () => {
  assert.equal(addCustomItem([], '   ').length, 0); assert.equal(addCustomItem([], 'x'.repeat(200))[0].name.length, 60);
});
t('"Repeat every month" twice for the same medicines keeps one plan; a different set is a second plan', () => {
  const plan = (items, id) => ({ id, items });
  let p = withRefill([], plan([PARA, PAN], 'a')); p = withRefill(p, plan([PAN, { ...PARA, qty: 3 }], 'b')); assert.equal(p.length, 1);
  p = withRefill(p, plan([PARA], 'c')); assert.equal(p.length, 2); assert.ok(sameMedicines([PARA], [PARA]));
});

// ---- a simulated population making requests ----
let seed = 7; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
const req = (id, ref, items, status = 'open') => ({ id, customerRef: ref, items, status });
const input = (ref, items) => ({ customerRef: ref, items });
t('same customer, same items, still waiting: found as a duplicate (order of rows does not matter)', () => {
  const a = [{ ...PARA, qty: 2 }, med('o', 'ORS')];
  assert.equal(findLiveDuplicate([req('r1', 'u1', a)], input('u1', [a[1], a[0]])).id, 'r1');
});
t('not a duplicate: other quantity, other customer, a finished request, or a guest with no account', () => {
  const a = [{ ...PARA, qty: 2 }];
  assert.equal(findLiveDuplicate([req('r1', 'u1', a)], input('u1', [{ ...PARA, qty: 3 }])), undefined);
  assert.equal(findLiveDuplicate([req('r1', 'u1', a)], input('u2', a)), undefined);
  for (const s of ['held', 'paid', 'collected', 'expired', 'cancelled', 'unmatched', 'rx_rejected']) assert.equal(findLiveDuplicate([req('r1', 'u1', a, s)], input('u1', a)), undefined, s);
  assert.equal(findLiveDuplicate([req('r1', undefined, a)], input(undefined, a)), undefined);
});
t('the same items typed as two rows count as the merged request', () => {
  assert.equal(findLiveDuplicate([req('r1', 'u1', [{ ...PARA, qty: 5 }])], input('u1', [{ ...PARA, qty: 2 }, { ...PARA, qty: 3 }])).id, 'r1');
});
t('200 simulated customers double-tapping at random never end up with two live copies of one request', () => {
  const all = [];
  for (let u = 0; u < 200; u++) {
    const ref = 'u' + u, items = [{ ...PARA, qty: 1 + Math.floor(rnd() * 3) }];
    for (let tap = 0; tap < 1 + Math.floor(rnd() * 4); tap++) {
      const dup = findLiveDuplicate(all, input(ref, items));
      if (!dup) all.push(req('r' + all.length, ref, items));
    }
  }
  const keys = all.map((r) => r.customerRef + '|' + itemsKey(r.items)); assert.equal(new Set(keys).size, keys.length); assert.equal(all.length, 200);
});
t('live count counts only open requests of that customer', () => {
  assert.equal(liveCount([req('a', 'u1', [PARA]), req('b', 'u1', [PAN], 'held'), req('c', 'u2', [PARA])], 'u1'), 1);
});
t('database error text is turned into plain words', () => {
  assert.match(friendlyCreateError('you already have 3 requests waiting for pharmacies; cancel one'), /Cancel one/);
  assert.match(friendlyCreateError('quantity of x must be a whole number from 1 to 20'), /1 and 20/);
  assert.match(friendlyCreateError('a prescription photo is needed for the prescription-only'), /prescription photo/);
  assert.equal(friendlyCreateError('network down'), 'network down');
});
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
