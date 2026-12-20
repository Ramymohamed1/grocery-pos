// Part 2: returns, credit, report, products, serials, shift close, mobile, offline.
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';

const BASE = 'http://localhost:3000';
const OUT = '/home/sandbox/pos/screenshots';
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = [];

const browser = await puppeteer.launch({
  executablePath: '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--font-render-hinting=none', '--lang=ar'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 900, deviceScaleFactor: 1.4 });

const errors = [];
page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

const click = async (sel) => { await page.waitForSelector(sel, { visible: true }); await page.click(sel); await sleep(200); };
const typeIn = async (sel, text) => {
  await page.click(sel);
  await page.evaluate((s) => { const el = document.querySelector(s); if (el) el.value = ''; }, sel);
  await page.type(sel, String(text), { delay: 8 });
};
const shot = async (name, opts = {}) => { await page.screenshot({ path: `${OUT}/${name}.png`, ...opts }); log.push(name); };

await page.goto(BASE, { waitUntil: 'networkidle2' });
await sleep(900);

// ------------------------------------------------------------- returns -----
await click('.tab[data-view="returns"]');
await sleep(400);
await typeIn('#returnSearch', 'لبن');
await sleep(500);
await shot('12-returns-search');
await page.evaluate(() => { document.querySelector('#returnResults .result')?.click(); });
await sleep(700);
await typeIn('#rpQty', '1');
await page.select('#rpReason', 'تاريخ الانتهاء');
await sleep(300);
await shot('13-returns-form');
await click('#rpAdd');
await sleep(500);
await shot('14-returns-ready');
await click('#submitReturn');
await sleep(1200);
await shot('15-returns-done');

// -------------------------------------------------------------- credit -----
await click('.tab[data-view="credit"]');
await sleep(700);
await page.evaluate(() => { document.querySelector('#customerList .customer-item')?.click(); });
await sleep(800);
await shot('16-credit-statement');

// ------------------------------------------------------ report (mid-day) ---
await click('.tab[data-view="report"]');
await sleep(1200);
await shot('17-report', { fullPage: true });

// ------------------------------------------------------------ products -----
await click('.tab[data-view="products"]');
await sleep(900);
await shot('18-products');
await page.evaluate(() => {
  const row = [...document.querySelectorAll('#productsBody tr')].find((r) => r.textContent.includes('أرز'));
  row?.querySelector('[data-hist]')?.click();
});
await sleep(900);
await shot('19-price-log');
await page.evaluate(() => document.querySelector('.modal-backdrop [data-close]')?.click());
await sleep(300);
await typeIn('#serialSearch', 'TOSH-16-884213');
await sleep(900);
await shot('20-serial-search');

// ---------------------------------------------------------- offline sale ---
await click('.tab[data-view="sale"]');
await sleep(400);
await page.setOfflineMode(true);
await sleep(600);
const catalogue = await (await fetch(BASE + '/api/products?limit=2000')).json();
const sugar = catalogue.products.find((p) => p.name_ar.includes('سكر ناعم'));
const tea = catalogue.products.find((p) => p.name_ar.includes('شاي العروسة'));
await page.click('#barcodeInput');
await page.type('#barcodeInput', String(sugar.barcode));
await page.keyboard.press('Enter');
await sleep(300);
await page.click('#barcodeInput');
await page.type('#barcodeInput', String(tea.barcode));
await page.keyboard.press('Enter');
await sleep(300);
await page.click('[data-pay="cash"]');
await page.waitForSelector('#tendered');
await sleep(300);
await shot('21-offline-cart');
await page.keyboard.press('Enter');
await sleep(1200);
await shot('22-offline-pending');
await page.evaluate(() => document.querySelector('.modal-backdrop [data-close]')?.click());
await sleep(400);

// النت رجع
await page.setOfflineMode(false);
await page.evaluate(() => window.dispatchEvent(new Event('online')));
await sleep(3000);
await shot('23-offline-synced');

// ------------------------------------------------------- shift close -------
await click('.tab[data-view="shift"]');
await sleep(800);
await page.evaluate(() => {
  const expected = document.querySelector('#countedInput')?.dataset.expected;
  const el = document.querySelector('#countedInput');
  if (el && expected) {
    const counted = (Number(expected) + 250) / 100;
    el.value = counted.toFixed(2);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
});
await sleep(400);
await shot('24-shift-close');
await click('#closeShiftBtn');
await sleep(1200);
await shot('25-shift-summary');
await page.evaluate(() => document.querySelector('.modal-backdrop [data-close]')?.click());
await sleep(400);

// ------------------------------------------------------ report (final) ----
await click('.tab[data-view="report"]');
await sleep(1400);
await shot('26-report-final', { fullPage: true });

// --------------------------------------------------------- print layout ---
await click('.tab[data-view="credit"]');
await sleep(700);
await page.evaluate(() => { document.querySelector('#customerList .customer-item')?.click(); });
await sleep(900);
await page.evaluate(() => document.querySelector('#printStatement')?.click());
await sleep(600);
await page.emulateMediaType('print');
await sleep(400);
await shot('27-statement-print');
await page.emulateMediaType('screen');
await sleep(200);

// ------------------------------------------------------------- mobile -----
const mobile = await browser.newPage();
await mobile.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await mobile.goto(BASE, { waitUntil: 'networkidle2' });
await sleep(1200);
await mobile.evaluate(() => { document.querySelector('#openingCash') && null; });
// فتح وردية جديدة من الموبايل
await mobile.evaluate(() => document.querySelector('.tab[data-view="sale"]')?.click());
await sleep(500);
await mobile.screenshot({ path: `${OUT}/28-mobile-pos.png` });
log.push('28-mobile-pos');

// نضيف أصناف من الموبايل
for (const p of [catalogue.products.find((x) => x.name_ar.includes('مياه نستله')),
                 catalogue.products.find((x) => x.name_ar.includes('شيبسي'))]) {
  await mobile.click('#barcodeInput');
  await mobile.type('#barcodeInput', String(p.barcode));
  await mobile.keyboard.press('Enter');
  await sleep(350);
}
await mobile.screenshot({ path: `${OUT}/29-mobile-cart.png` });
log.push('29-mobile-cart');

await mobile.evaluate(() => document.querySelector('.tab[data-view="report"]')?.click());
await sleep(1500);
await mobile.screenshot({ path: `${OUT}/30-mobile-report.png` });
log.push('30-mobile-report');

console.log('SHOTS2:', log.join(', '));
console.log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
await browser.close();
