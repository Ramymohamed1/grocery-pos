// Drives the real UI in Chrome, rings up real sales, and captures screenshots.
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

const click = async (sel) => { await page.waitForSelector(sel, { visible: true }); await page.click(sel); await sleep(180); };
const typeIn = async (sel, text) => {
  await page.click(sel);
  await page.evaluate((s) => { const el = document.querySelector(s); if (el) el.value = ''; }, sel);
  await page.type(sel, String(text), { delay: 8 });
};
const shot = async (name, opts = {}) => {
  await page.screenshot({ path: `${OUT}/${name}.png`, ...opts });
  log.push(name);
};
const closeModal = async () => {
  const has = await page.$('.modal-backdrop');
  if (!has) return;
  await page.evaluate(() => {
    const btn = document.querySelector('.modal-backdrop [data-close]');
    if (btn) btn.click();
    else document.querySelector('#modalRoot').innerHTML = '';
  });
  await sleep(250);
};

const catalogue = await (await fetch(BASE + '/api/products?limit=2000')).json();
const P = (frag) => catalogue.products.find((p) => p.name_ar.includes(frag));
const rice = P('أرز مصري'), milk = P('لبن جهينة'), romi = P('جبنة رومي');
const cumin = P('كمون'), pepper = P('فلفل أسود'), chili = P('شطة');
const fan = P('مروحة توشيبا'), tomato = P('طماطم'), sugar = P('سكر ناعم');

await page.goto(BASE, { waitUntil: 'networkidle2' });
await sleep(900);

await shot('01-pos-empty');

await click('.tab[data-view="shift"]');
await page.waitForSelector('#openingCash');
await typeIn('#openingCash', '500');
await click('#openShiftBtn');
await sleep(900);
await shot('02-shift-open');

await click('.tab[data-view="sale"]');
await sleep(300);
const scan = async (text) => {
  await page.click('#barcodeInput');
  await page.type('#barcodeInput', String(text), { delay: 6 });
  await page.keyboard.press('Enter');
  await sleep(240);
};

await scan(rice.barcode);
await scan(`2*${milk.barcode}`);
await scan(`0.75*${romi.barcode}`);
await scan(tomato.barcode);
await scan(`1.25*${tomato.barcode}`);
await scan(sugar.barcode);

await page.evaluate(() => {
  const row = [...document.querySelectorAll('.cart-row')].find((r) => r.textContent.includes('أرز'));
  const input = row?.querySelector('.disc-input');
  if (input) { input.value = '3'; input.dispatchEvent(new Event('change', { bubbles: true })); }
});
await sleep(350);
await shot('03-pos-cart');

await click('[data-pay="cash"]');
await page.waitForSelector('#tendered');
await sleep(300);
await shot('04-payment-cash');
await typeIn('#tendered', '500');
await sleep(300);
await shot('05-payment-change');
await page.keyboard.press('Enter');
await sleep(900);
await shot('06-receipt');
await closeModal();

await click('#mixBtn');
await page.waitForSelector('#mixSearch');
await typeIn('#mixName', 'خلطة شوربة عدس');
const addComp = async (product, grams) => {
  await typeIn('#mixSearch', product.name_ar.slice(0, 6));
  await sleep(400);
  await page.evaluate((id) => {
    const row = document.querySelector(`#mixResults [data-mid="${id}"]`);
    if (row) row.click();
  }, product.id);
  await sleep(300);
  await typeIn('#mixQty', grams);
  await click('#mixAdd');
  await sleep(250);
};
await addComp(pepper, 50);
await addComp(cumin, 100);
await addComp(chili, 50);
await sleep(350);
await typeIn('#mixPrice', '75');
await sleep(300);
await shot('07-mix-builder');
await click('#mixConfirm');
await sleep(500);
await shot('08-cart-with-mix');
await click('[data-pay="cash"]');
await page.waitForSelector('#tendered');
await page.keyboard.press('Enter');
await sleep(900);
await closeModal();

await scan(fan.barcode);
await sleep(400);
await page.evaluate(() => {
  const input = document.querySelector('.serial-input');
  if (input) { input.value = 'TOSH-16-884213'; input.dispatchEvent(new Event('input', { bubbles: true })); }
});
await sleep(350);
await shot('09-cart-serial');
await click('[data-pay="cash"]');
await page.waitForSelector('#tendered');
await page.keyboard.press('Enter');
await sleep(900);
await shot('10-receipt-serial');
await closeModal();

await scan(`3*${milk.barcode}`);
await scan(sugar.barcode);
await click('[data-pay="credit"]');
await page.waitForSelector('#pickSearch');
await sleep(350);
await shot('11-credit-picker');
await page.evaluate(() => {
  const btn = document.querySelector('#pickList [data-cid]');
  if (btn) btn.click();
});
await sleep(900);
await closeModal();

const priceRes = await fetch(`${BASE}/api/products/${rice.id}`, {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    name_ar: rice.name_ar, barcode: rice.barcode, unit: rice.unit,
    purchase_price_piasters: rice.purchase_price_piasters + 400,
    sale_price_piasters: rice.sale_price_piasters + 600,
    min_stock_milli: rice.min_stock_milli, actor: 'محمد الكاشير',
    note: 'زيادة من المورد',
  }),
});
const priceOk = (await priceRes.json()).price_changed;

console.log('SHOTS:', log.join(', '));
console.log('PRICE_CHANGED:', priceOk);
console.log('ERRORS:', errors.length ? errors.join(' | ') : 'none');
await browser.close();
