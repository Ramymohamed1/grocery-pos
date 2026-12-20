import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
const OUT = process.argv[2] || '/home/sandbox/shots';
const W = Number(process.argv[3] || 1440), H = Number(process.argv[4] || 900);
const TAG = process.argv[5] || 'base';
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none', '--lang=ar'] });
const page = await browser.newPage();
await page.setViewport({ width: W, height: H, deviceScaleFactor: 1.5 });
const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });
await page.goto('http://localhost:3000', { waitUntil: 'networkidle2' });
await sleep(1200);
// open shift if needed
const shiftOpen = await page.evaluate(() => !document.querySelector('#openingCash'));
if (!shiftOpen) {
  await page.click('.tab[data-view="shift"]'); await sleep(400);
  await page.evaluate(() => { const el=document.querySelector('#openingCash'); if(el){el.value='500';} });
  await page.click('#openShiftBtn'); await sleep(900);
  await page.click('.tab[data-view="sale"]'); await sleep(500);
}
const add = async (q) => {
  await page.click('#searchInput');
  await page.evaluate(() => { document.querySelector('#searchInput').value=''; });
  await page.type('#searchInput', q, { delay: 10 });
  await sleep(500);
  const ok = await page.evaluate(() => { const r=document.querySelector('#searchResults .result'); if(r){r.click(); return true;} return false; });
  await sleep(350);
  return ok;
};
for (const q of ['أرز','لبن','جبنة رومي']) await add(q);
await sleep(400);
await page.screenshot({ path: `${OUT}/${TAG}-sale.png` });
for (const v of ['products','report','returns','credit','shift']) {
  await page.click(`.tab[data-view="${v}"]`); await sleep(700);
  await page.screenshot({ path: `${OUT}/${TAG}-${v}.png` });
}
console.log(JSON.stringify({ errors: errors.slice(0,10) }));
await browser.close();
