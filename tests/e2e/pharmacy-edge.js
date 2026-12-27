// Pharmacy edge cases: impossible dates/coordinates, fake dashboard numbers, lapsed-licence renewal, double submit.
// Same build and server as pharmacy-onboarding.js (port 8102).   Run: node tests/e2e/pharmacy-edge.js
const { chromium } = require('playwright');
const BASE = 'http://localhost:8102';
const T = (p) => p.evaluate(() => document.body.innerText.replace(/\n+/g, ' | ').slice(0, 3000));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const wait = (p, t, ms = 12000) => p.waitForFunction((t) => document.body.innerText.includes(t), t, { timeout: ms }).then(() => true, () => false);
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 900 } }); const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('PAGEERR', e.message); fails++; });
  await p.goto(BASE + '/pharmacy'); await p.waitForTimeout(2500);
  await p.getByLabel('Mobile number').fill('9000000108'); await p.getByText('Send OTP').click(); await p.waitForTimeout(800);
  await p.keyboard.type('123456'); await p.waitForTimeout(2500);
  ok(await wait(p, 'Register your pharmacy'), 'new pharmacy account reaches registration');
  const fill = async (o) => { for (const [id, v] of Object.entries(o)) await p.locator(`[id="${id}"]`).first().fill(v); };
  const send = async () => { await p.getByText('Send for review').click(); await p.waitForTimeout(500); };
  await fill({ 'ph-name': 'Sagar Rural Chemist', 'ph-owner': 'Ramesh', 'ph-phone': '9000000108', 'ph-address': 'Main Road, Sagar', 'ph-city': 'Sagar', 'ph-pin': '470001', 'ph-lat': '999', 'ph-lng': '78.7', 'ph-licno': 'MP/20/2022/1234', 'ph-licstate': 'MP', 'ph-licvalid': '2031-02-31', 'ph-rph': 'S. Jain', 'ph-rphreg': 'MP-77' });
  const [fc] = await Promise.all([p.waitForEvent('filechooser'), p.getByText('Choose licence photo').click()]);
  await fc.setFiles({ name: 'l.png', mimeType: 'image/png', buffer: PNG }); await p.waitForTimeout(500);
  await send(); ok((await T(p)).includes('not a real place'), 'latitude 999 is refused');
  await fill({ 'ph-lat': '23.83' }); await send(); ok((await T(p)).includes('expiry date in the future'), 'Feb 31 is refused as a date');
  await fill({ 'ph-licvalid': '2031-01-01' });
  await p.getByText('Send for review').dblclick(); await p.waitForTimeout(1500);
  ok(await wait(p, 'Under review'), 'double tap on submit still ends in one application');
  const n = await p.evaluate(() => JSON.parse(localStorage.getItem('sortit.pharmacies.v1') || '[]').filter((r) => r.licenceNo === 'MP/20/2022/1234').length);
  ok(n === 1, 'exactly one record after double submit (got ' + n + ')');
  // approve in the admin screen
  await p.goto(BASE + '/admin'); await p.waitForTimeout(2000);
  await p.getByLabel('Approve Sagar Rural Chemist').click(); await p.waitForTimeout(800);
  await p.goto(BASE + '/pharmacy'); await p.waitForTimeout(2500);
  const home = await T(p);
  ok(home.includes('Sagar Rural Chemist'), 'approved: home opens');
  ok(!home.includes('1 Jan 2027') && !home.includes('86%') && !home.includes('41 s'), 'home shows no invented subscription date or statistics');
  // licence lapses
  await p.evaluate(() => { const l = JSON.parse(localStorage.getItem('sortit.pharmacies.v1')); l.forEach((r) => { if (r.licenceNo === 'MP/20/2022/1234') r.licenceValidUntil = '2020-01-01'; }); localStorage.setItem('sortit.pharmacies.v1', JSON.stringify(l)); });
  await p.reload(); await p.waitForTimeout(2500);
  ok(await wait(p, 'licence has expired'), 'lapsed licence: requests paused with a clear message');
  await p.getByText('Update and resubmit').click(); await p.waitForTimeout(800);
  await fill({ 'ph-licvalid': '2032-01-01' }); await send(); await p.waitForTimeout(800);
  const t = await T(p);
  ok(!t.includes('cannot be changed'), 'lapsed pharmacy can send a renewal');
  ok(await wait(p, 'Under review'), 'renewal goes back to review');
  await b.close(); console.log(fails ? `${fails} FAILED` : 'ALL PASS'); process.exit(fails ? 1 : 0);
})();
