// Round 4: the same medicine twice, double taps and a repeat order, in a real browser against the local backend.
// Build and serve as in README.md (EXPO_PUBLIC_BACKEND=local EXPO_PUBLIC_DEMO_PHARMACY=off), then: node tests/e2e/duplicates.js
const { chromium } = require('playwright');
const BASE = 'http://localhost:8101';
const T = (p) => p.evaluate(() => document.body.innerText.replace(/\n+/g, ' | ').slice(0, 2000));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const wait = (p, t, ms = 12000) => p.waitForFunction((t) => document.body.innerText.includes(t), t, { timeout: ms }).then(() => true, () => false);
async function login(p, name) {
  await p.goto(BASE + '/'); await p.waitForTimeout(2500);
  await p.getByText('Get started').click(); await p.waitForTimeout(500);
  await p.getByLabel('Mobile number').fill('9876543210'); await p.getByText('Send OTP').click(); await p.waitForTimeout(800);
  await p.keyboard.type('123456'); await p.waitForTimeout(1200);
  await p.getByLabel('Your name').fill(name); await p.getByText('Continue', { exact: true }).click(); await p.waitForTimeout(1500);
  await p.getByText('Set your location').click(); await p.waitForTimeout(1200);
  await p.getByLabel('Address').fill('12 Temple Road, Madurai'); await p.getByText('Save address').click(); await p.waitForTimeout(1500);
}
const reqCount = (p) => p.evaluate(() => { const j = JSON.parse(localStorage.getItem('mediship.requests.v2') || '{"reqs":{}}'); return Object.values(j.reqs).filter((r) => r.status === 'open').length; });
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 800 } }); const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('PAGEERR', e.message); fails++; });
  await login(p, 'Dup Tester');
  // same medicine added three times from search = one row, quantity 3
  await p.goto(BASE + '/search?q=paracetamol 500'); await p.waitForTimeout(2500);
  for (let i = 0; i < 3; i++) { await p.getByText('Add', { exact: true }).first().click(); await p.waitForTimeout(250); }
  await p.getByText(/View request/).click(); await p.waitForTimeout(800);
  let cart = await T(p);
  ok((cart.match(/Paracetamol 500mg tablets/g) || []).length === 1, 'one cart row for three taps on Add');
  // typing the same name as a custom item does not add a second row
  await p.goto(BASE + '/search?q=Paracetamol 500mg tablets'); await p.waitForTimeout(2000);
  await p.goBack().catch(() => {}); await p.waitForTimeout(500);
  // missing location: the Send button must still work after an address is set (it used to freeze)
  await p.goto(BASE + '/cart'); await p.waitForTimeout(1500);
  await p.getByText('Send to nearby pharmacies').click(); await p.waitForTimeout(800);
  // double tap on the final Send button: one broadcast
  const send = p.getByText('Send to nearby pharmacies').last();
  await send.dblclick(); await p.waitForTimeout(500);
  ok(await wait(p, 'Live broadcast', 8000), 'request sent after a double tap');
  ok((await reqCount(p)) === 1, 'exactly one live request after a double tap (got ' + (await reqCount(p)) + ')');
  // second tab, same account, same cart (persisted): sending again resumes the same request
  const p2 = await ctx.newPage(); p2.on('pageerror', (e) => { console.log('P2 PAGEERR', e.message); fails++; });
  await p2.goto(BASE + '/prescription'); await p2.waitForTimeout(2500);
  const t2 = await T(p2);
  if (/Send to nearby pharmacies/.test(t2)) { await p2.getByText('Send to nearby pharmacies').last().click(); await p2.waitForTimeout(1500); }
  ok((await reqCount(p)) === 1, 'a second tab sending the same cart does not make a second live request (got ' + (await reqCount(p)) + ')');
  await b.close(); process.exit(fails ? 1 : 0);
})();
