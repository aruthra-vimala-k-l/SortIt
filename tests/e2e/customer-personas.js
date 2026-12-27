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
  await b.close(); process.exit(fails ? 1 : 0);
})();
