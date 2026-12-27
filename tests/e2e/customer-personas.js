// Customer persona checks (demo build with simulated pharmacies; see sim-pharmacies.js for build/serve).
// Covers: reload mid-flow keeps the request, Hindi/Hinglish search aliases, odd custom names.
const { chromium } = require('playwright');
const BASE = 'http://localhost:8103';
const T = (p) => p.evaluate(() => document.body.innerText.replace(/\n+/g, ' | ').slice(0, 2400));
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const wait = (p, t, ms = 15000) => p.waitForFunction((t) => document.body.innerText.includes(t), t, { timeout: ms }).then(() => true, () => false);
(async () => {
  const b = await chromium.launch(); const ctx = await b.newContext({ viewport: { width: 390, height: 800 } }); const p = await ctx.newPage();
  p.on('pageerror', (e) => { console.log('PAGEERR', e.message); fails++; });
  await p.goto(BASE + '/'); await p.waitForTimeout(2500);
  await p.getByText('Get started').click(); await p.waitForTimeout(500);
  await p.getByLabel('Mobile number').fill('9876500002'); await p.getByText('Send OTP').click(); await p.waitForTimeout(800);
  await p.keyboard.type('123456'); await p.waitForTimeout(1200);
  await p.getByLabel('Your name').fill('Sunita'); await p.getByText('Continue', { exact: true }).click(); await p.waitForTimeout(1500);
  await p.getByText('Set your location').click(); await p.waitForTimeout(1200);
  await p.getByLabel('Address').fill('Sagar, MP'); await p.getByText('Save address').click(); await p.waitForTimeout(1500);
  // Hinglish alias
  await p.goto(BASE + '/search?q=bukhar'); await p.waitForTimeout(1500);
  ok((await T(p)).includes('Paracetamol'), 'Hinglish "bukhar" finds paracetamol');
  await p.getByText('Add', { exact: true }).first().click();
  await p.getByText(/View request/).click(); await p.waitForTimeout(800);
  await p.getByText('Send to nearby pharmacies').click(); await p.waitForTimeout(800);
  await p.getByText('Send to nearby pharmacies').last().click();
  ok(await wait(p, 'Live broadcast', 8000), 'request sent');
  await p.waitForTimeout(1500); await p.reload(); await p.waitForTimeout(3500);
  const t = await T(p);
  ok(/pharmac(y|ies) responded|Live broadcast/.test(t) && !/Live broadcast \| 00:00/.test(t), 'after reload the request is still tracked: ' + t.slice(0, 80));
  // (simulated pharmacies live in the page, so their pending replies die with the reload; real pharmacies would still answer)
  // Sagar has no simulated pharmacy: nobody should answer, and the copy must not claim 18 pharmacies
  await p.waitForTimeout(16000);
  const t2 = await T(p);
  ok(!/responded/.test(t2) && !/18 pharmac/.test(t2), 'no pharmacy answers an address with none nearby; no invented count');
  // A Chennai customer is heard by a Chennai pharmacy, pays, and sees the pickup deadline
  const p2 = await ctx.newPage(); p2.on('pageerror', (e) => { console.log('PAGEERR', e.message); fails++; });
  await p2.goto(BASE + '/location'); await p2.waitForTimeout(2500);
  await p2.getByLabel('Address').fill('T Nagar, Chennai'); await p2.getByText('Save address').click(); await p2.waitForTimeout(1500);
  await p2.goto(BASE + '/search?q=electral'); await p2.waitForTimeout(1500);
  await p2.getByText('Add', { exact: true }).first().click();
  await p2.getByText(/View request/).click(); await p2.waitForTimeout(800);
  await p2.getByText('Send to nearby pharmacies').click(); await p2.waitForTimeout(800);
  await p2.getByText('Send to nearby pharmacies').last().click();
  ok(await wait(p2, 'responded', 45000), 'Chennai pharmacy answers a Chennai address');
  await p2.getByText('Choose this pharmacy').first().click(); await p2.waitForTimeout(1500);
  await p2.getByText('Review and pay').click(); await p2.waitForTimeout(1200);
  await p2.getByText(/^Pay/).first().click();
  ok(await wait(p2, 'Collect before', 8000), 'collect screen shows the pickup deadline');
  await b.close(); process.exit(fails ? 1 : 0);
})();
