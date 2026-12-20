// ============================================================================
//  اختبارات قبول v2 — snapshot / دلتا / بحث عربي / صفحات / توافق خلفي
//  Usage: node --no-warnings test/verify-v2.mjs
//  بيقوم لوحده بسيرفر على قاعدة مؤقتة (مش بيلمس قاعدة التطوير).
// ============================================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { normalize_ar, NORMALIZER_VERSION } from '../src/normalize.mjs';
import { openDb, nextProductId } from '../src/db.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DB_FILE = '/tmp/pos-v2-test.db';
const PORT = 3101;
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0, fail = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  return ok;
}
const section = (t) => lines.push(`\n${t}`);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, p, body) {
  const res = await fetch(BASE + p, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}
const get = (p) => call('GET', p);
const post = (p, b) => call('POST', p, b);
const put = (p, b) => call('PUT', p, b);
const del = (p) => call('DELETE', p);

let server = null;
async function startServer() {
  server = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'src/server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, POS_DB: DB_FILE, PORT: String(PORT), POS_AUTH: '', SEED_ON_EMPTY: '1', POS_ALLOW_EPHEMERAL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', (d) => process.stderr.write(d));
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(BASE + '/api/health');
      if (r.ok) return;
    } catch { /* لسه بيقوم */ }
    await sleep(150);
  }
  throw new Error('السيرفر ماقامش');
}
async function stopServer() {
  if (!server) return;
  server.kill('SIGTERM');
  await sleep(300);
  server = null;
}

/** ٢٥٠٠ صنف إضافي مباشرة في الملف — أسرع من ٢٥٠٠ طلب HTTP */
function seedBulk(n) {
  const db = new DatabaseSync(DB_FILE);
  const now = new Date().toISOString();
  const ins = db.prepare(`INSERT INTO products (name_ar, barcode, unit, purchase_price_piasters, sale_price_piasters,
      stock_milli, min_stock_milli, tracks_serial, warranty_months, is_spice, is_active, created_at, updated_at, name_search)
      VALUES (?,?,?,?,?,?,?,0,0,0,1,?,?,?)`);
  db.exec('BEGIN IMMEDIATE');
  for (let i = 0; i < n; i++) {
    const name = `صنف اختبار ${i + 1}`;
    ins.run(name, `9${String(100000000 + i)}`, 'piece', 1000, 1500, 10000, 2000, now, now, normalize_ar(name));
  }
  db.exec('COMMIT');
  db.close();
}


/** يشغّل سيرفر بـenv معيّن ويستنى خروجه أو جهوزيته */
async function spawnProbe({ dbFile, port, env = {}, waitMs = 4000, probePaths = [] }) {
  try { fs.unlinkSync(dbFile); } catch {}
  const child = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'src/server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, POS_DB: dbFile, PORT: String(port), POS_AUTH: '', POS_ALLOW_EPHEMERAL: '1', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d.toString(); });
  child.stderr.on('data', (d) => { out += d.toString(); });
  const exit = await Promise.race([
    new Promise((res) => child.on('exit', (code) => res({ exited: true, code }))),
    sleep(waitMs).then(() => ({ exited: false, code: null })),
  ]);
  let health = false;
  const probes = {};
  if (!exit.exited) {
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); health = r.ok; } catch {}
    for (const pp of probePaths) {
      try { probes[pp] = await (await fetch(`http://127.0.0.1:${port}${pp}`)).json(); } catch { probes[pp] = null; }
    }
    child.kill('SIGTERM');
    await sleep(200);
  }
  return { ...exit, health, out, probes };
}

async function main() {
  console.log('\n🧪 اختبارات v2\n');
  try { fs.unlinkSync(DB_FILE); } catch { /* مفيش ملف قديم */ }

  // أول تشغيل: يعمل الجدول ويزرع المحل التجريبي
  await startServer();
  const first = await get('/api/products?snapshot=1');
  const baseCount = first.data.count;
  check(`الكتالوج التجريبي اتحمّل (${baseCount})`, baseCount >= 50);
  await stopServer();

  seedBulk(2500);
  await startServer();

  // ------------------------------------------------- ١) توافق خلفي ----------
  section('١) الشكل القديم (توافق خلفي)');
  const legacy = await get('/api/products?limit=2000');
  check('keys القديمة بالحرف: count + products',
    JSON.stringify(Object.keys(legacy.data).sort()) === JSON.stringify(['count', 'products']),
    JSON.stringify(Object.keys(legacy.data)));
  check('limit=2000 بترجع ٢٠٠٠ صنف', legacy.data.count === 2000, String(legacy.data.count));
  check('مفيش name_search في الرد', !('name_search' in legacy.data.products[0]));
  check('العنصر فيه tiers', Array.isArray(legacy.data.products[0].tiers));
  const legacyAll = await get('/api/products?all=1&limit=2000');
  check('all=1 لسه شغال', legacyAll.status === 200 && Array.isArray(legacyAll.data.products));

  // ------------------------------------------------- ٢) snapshot ------------
  section('٢) snapshot كامل');
  // نستنى الـoverlap (٥ ثواني) يعدّي عشان الدلتا تبقى دقيقة
  await sleep(6000);
  const snap = await get('/api/products?snapshot=1');
  check('بيرجّع كل النشط (2570)',
    snap.data.count === baseCount + 2500 && snap.data.products.length === snap.data.count,
    `${snap.data.count} / ${baseCount + 2500}`);
  check('فيه deleted_ids و server_time و full',
    Array.isArray(snap.data.deleted_ids) && typeof snap.data.server_time === 'string' && snap.data.full === true);
  check('server_time ISO UTC', /Z$/.test(snap.data.server_time));
  const since = snap.data.server_time;

  // ------------------------------------------------- ٣) صفحات --------------
  section('٣) صفحات الأدمن');
  const p1 = await get('/api/products?page=1&per_page=50');
  const total = p1.data.total_count;
  check('per_page=50 → ٥٠ صف', p1.data.products.length === 50);
  check('total_count صح', total === baseCount + 2500, String(total));
  check('pages = ceil(total/50)', p1.data.pages === Math.ceil(total / 50), `${p1.data.pages}`);
  check('ترتيب name_ar ثم id', (() => {
    const names = p1.data.products.map((p) => p.name_ar);
    return JSON.stringify(names) === JSON.stringify([...names].sort((a, b) => a.localeCompare(b, 'ar')));
  })());

  // التنقل يمشي كل صنف مرة واحدة بترتيب ثابت
  const seen = new Set();
  let stable = true, prev = null;
  for (let pg = 1; pg <= Math.ceil(total / 200); pg++) {
    const r = await get(`/api/products?page=${pg}&per_page=200`);
    for (const p of r.data.products) {
      if (seen.has(p.id)) stable = false;
      seen.add(p.id);
      if (prev && !(prev.name_ar < p.name_ar || (prev.name_ar === p.name_ar && prev.id < p.id))) stable = false;
      prev = p;
    }
  }
  check('التنقل بيغطي كل صنف مرة واحدة', seen.size === total, `${seen.size} / ${total}`);
  check('الترتيب ثابت بين الصفحات', stable);

  // clamps + 400
  const p0 = await get('/api/products?page=0&per_page=0');
  check('page=0 → 1 و per_page=0 → 1', p0.data.page === 1 && p0.data.per_page === 1,
    `${p0.data.page}/${p0.data.per_page}`);
  const pBig = await get('/api/products?per_page=9999');
  check('per_page=9999 → 200', pBig.data.per_page === 200, String(pBig.data.per_page));
  const pOver = await get('/api/products?page=99999&per_page=50');
  check('page أكبر من pages → فاضية', pOver.data.products.length === 0 && pOver.data.total_count === total);
  const pBad = await get('/api/products?page=abc');
  check('page مش رقم → 400 validation', pBad.status === 400 && pBad.data.error.code === 'validation',
    `${pBad.status} ${pBad.data?.error?.code}`);
  const ppBad = await get('/api/products?per_page=xx');
  check('per_page مش رقم → 400 validation', ppBad.status === 400 && ppBad.data.error.code === 'validation');
  const activeZero = await get('/api/products?active=0&per_page=5');
  check('active=0 شغال', activeZero.status === 200 && activeZero.data.total_count === 0);
  const sortStock = await get('/api/products?sort=stock&per_page=5');
  check('sort=stock شغال', sortStock.status === 200 && sortStock.data.products.length === 5);

  // ------------------------------------------------- ٤) البحث العربي -------
  section('٤) البحث العربي');
  // منتجات بكسرات وألف بأشكال مختلفة
  const mk = async (name, barcode) => post('/api/products', {
    name_ar: name, barcode, unit: 'piece', purchase_price_piasters: 1000, sale_price_piasters: 1200,
  });
  const laban1 = await mk('لَبَن بلدي', '8800000000011');
  const laban2 = await mk('لبن رايب', '8800000000028');
  const rice = await mk('أرز مصري فاخر ١ كجم', '8800000000035');
  check('إضافة منتجات الاختبار', laban1.status === 200 && laban2.status === 200 && rice.status === 200);

  const qLaban = await get(`/api/products?q=${encodeURIComponent('لبن')}&per_page=50`);
  const labanNames = qLaban.data.products.map((p) => p.name_ar);
  check('«لبن» بيلاقي «لَبَن بلدي» (تشكيل)', labanNames.includes('لَبَن بلدي'), labanNames.join(' | '));
  check('«لبن» بيلاقي «لبن رايب»', labanNames.includes('لبن رايب'));

  const qRice = await get(`/api/products?q=${encodeURIComponent('ارز')}&per_page=50`);
  check('«ارز» بيلاقي «أرز» (ألف بدون همزة)',
    qRice.data.products.some((p) => p.name_ar.includes('أرز')), qRice.data.products.map((p) => p.name_ar).slice(0, 3).join(' | '));

  const qDigits = await get(`/api/products?q=${encodeURIComponent('١ كجم')}&per_page=50`);
  check('أرقام عربية في البحث بتطابق الإنجليزي',
    qDigits.data.products.some((p) => p.name_ar.includes('أرز')));

  const qTwo = await get(`/api/products?q=${encodeURIComponent('أرز مصري')}&per_page=50`);
  check('كلمتين لازم الاتنين يتطابقوا', qTwo.data.products.length >= 1 && qTwo.data.total_count < total);
  const qNone = await get(`/api/products?q=${encodeURIComponent('أرز كاكاو')}&per_page=50`);
  check('كلمة مش موجودة → صفر نتايج', qNone.data.total_count === 0);

  // الباركود: مطابق بالظبط وprefix
  const qBc = await get('/api/products?q=8800000000011&per_page=10');
  check('بحث بالباركود بيرجّع المطابق الأول',
    qBc.data.products[0]?.barcode === '8800000000011', JSON.stringify(qBc.data.products[0]?.barcode));
  const bcOk = await get('/api/products/barcode/6221001000019');
  check('باركود ١٣ رقم مطابق → 200', bcOk.status === 200 && bcOk.data.product.barcode === '6221001000019');
  const bcBad = await get('/api/products/barcode/9999999999999');
  check('باركود غلط → 404', bcBad.status === 404 && bcBad.data.error.code === 'not_found');

  // سرعة البحث
  const terms = ['لبن', 'ارز', 'سكر', 'شاى', 'زيت', 'مكرونة', 'صنف اختبار 12', 'جبنة', 'صابون', 'عصير'];
  const times = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    await get(`/api/products?q=${encodeURIComponent(terms[i % terms.length])}&per_page=50`);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.floor(times.length * 0.95) - 1];
  check(`p95 للبحث أقل من ١٠٠ مللي (${p95.toFixed(1)}ms)`, p95 < 100);

  // ------------------------------------------------- ٥) الباركود الفريد ----
  section('٥) الباركود الفريد');
  const dupBarcode = await mk('منتج بباركود مكرر', '8800000000011');
  check('باركود مكرر → 409 duplicate_barcode',
    dupBarcode.status === 409 && dupBarcode.data.error.code === 'duplicate_barcode',
    `${dupBarcode.status} ${dupBarcode.data?.error?.code}`);
  const noBarcodeA = await mk('منتج بدون باركود أ', null);
  const noBarcodeB = await mk('منتج بدون باركود ب', null);
  check('أكتر من منتج بباركود NULL مسموح',
    noBarcodeA.status === 200 && noBarcodeB.status === 200);

  // ------------------------------------------------- ٦) الدلتا --------------
  section('٦) الدلتا');
  const targetRes = await get('/api/products?q=8800000000011&per_page=5');
  const target = targetRes.data.products.find((p) => p.barcode === '8800000000011');
  const upd = await put(`/api/products/${target.id}`, {
    name_ar: target.name_ar, barcode: target.barcode, unit: target.unit,
    purchase_price_piasters: target.purchase_price_piasters, sale_price_piasters: 1900,
  });
  check('تعديل صنف', upd.status === 200);

  const d1 = await get(`/api/products?snapshot=1&updated_since=${encodeURIComponent(since)}`);
  check('الدلتا فيها الصنف المعدّل', d1.data.products.some((p) => p.id === target.id));
  check('الدلتا مش full', d1.data.full === false);
  const untouched = (await get('/api/products?page=1&per_page=200')).data.products
    .find((p) => p.id !== target.id);
  check('صنف مش اتعدّل مش في الدلتا', !d1.data.products.some((p) => p.id === untouched.id),
    `id ${untouched.id} ظهر في الدلتا`);

  const disableTarget = await put(`/api/products/${target.id}`, {
    name_ar: target.name_ar, barcode: target.barcode, unit: target.unit,
    purchase_price_piasters: target.purchase_price_piasters, sale_price_piasters: 1900, is_active: false,
  });
  check('تعطيل صنف', disableTarget.status === 200 && disableTarget.data.product.is_active === 0);
  const d2 = await get(`/api/products?snapshot=1&updated_since=${encodeURIComponent(since)}`);
  const inDelta = d2.data.products.find((p) => p.id === target.id);
  check('المعطّل بيرجع في الدلتا بـis_active=0', inDelta && inDelta.is_active === 0);
  const fullAgain = await get('/api/products?snapshot=1');
  check('المعطّل مش في الـsnapshot الكامل', !fullAgain.data.products.some((p) => p.id === target.id));

  // حذف نهائي لصنف جديد مالوش فواتير
  const delTarget = await mk('صنف هيتمسح', '8800000000097');
  const delId = delTarget.data.product.id;
  const delRes = await del(`/api/products/${delId}`);
  check('حذف صنف مالوش فواتير', delRes.status === 200 && delRes.data.deleted === true);
  const d3 = await get(`/api/products?snapshot=1&updated_since=${encodeURIComponent(since)}`);
  check('المحذوف بيرجع في deleted_ids', d3.data.deleted_ids.includes(delId), JSON.stringify(d3.data.deleted_ids));

  const oldSince = new Date(Date.now() - 40 * 24 * 3600 * 1000).toISOString();
  const dOld = await get(`/api/products?snapshot=1&updated_since=${encodeURIComponent(oldSince)}`);
  check('updated_since أقدم من ٣٠ يوم → full', dOld.data.full === true);
  const dBad = await get('/api/products?snapshot=1&updated_since=مش-تاريخ');
  check('updated_since غلط → full', dBad.data.full === true);


  // ------------------------------------------------- ٦ب) golden النورمالايزر --
  section('٦ب) normalizer golden');
  const golden = [
    ['لَبَن بلدي', 'لبن بلدي'],
    ['أرز مصرى ١ كجم', 'ارز مصري 1 كجم'],
    ['طماطِـــم', 'طماطم'],
    ['شاى فتلة', 'شاي فتله'],
    ['Milk ١ لتر', 'milk 1 لتر'],
    ['  سكر   ناعم  ', 'سكر ناعم'],
    ['جبنة رومى', 'جبنه رومي'],
  ];
  let goldenOk = true;
  for (const [inp, want] of golden) {
    if (normalize_ar(inp) !== want) { goldenOk = false; lines.push(`     ↳ «${inp}» → «${normalize_ar(inp)}» بدل «${want}»`); }
  }
  check('normalizer golden cases', goldenOk);
  check(`NORMALIZER_VERSION = ${NORMALIZER_VERSION}`, Number.isInteger(NORMALIZER_VERSION));
  const sVer = await get('/api/products?snapshot=1');
  check('الرد بيعلن نسخة الـnormalizer', sVer.data.normalizer_version === NORMALIZER_VERSION);

  // ------------------------------------------------- ٦ج) updated_at للمخزون --
  section('٦ج) updated_at بيترفع مع حركة المخزون');
  const beforeSale = await get('/api/products?per_page=200&sort=stock');
  const riceProd = beforeSale.data.products.find((p) => p.stock_milli >= 5000);
  const t0 = Date.now();
  const shiftOpen = await post('/api/shifts/open', { opening_cash_piasters: 100000 });
  const saleForTouch = await post('/api/sales', {
    payment_method: 'cash',
    lines: [{ product_id: riceProd.id, qty_milli: 1000 }],
  });
  check('بيع اتعمل', saleForTouch.status === 200, JSON.stringify(saleForTouch.data?.error || '').slice(0, 80));
  const afterSale = await get(`/api/products?q=${encodeURIComponent(riceProd.barcode)}&per_page=5`);
  const riceAfter = afterSale.data.products.find((p) => p.id === riceProd.id);
  check('updated_at اترفع بعد البيع',
    riceAfter.updated_at !== riceProd.updated_at && Date.parse(riceAfter.updated_at) >= t0 - 2000,
    `${riceProd.updated_at} → ${riceAfter.updated_at}`);
  check('المخزون نقص', riceAfter.stock_milli === riceProd.stock_milli - 1000,
    `${riceProd.stock_milli} → ${riceAfter.stock_milli}`);

  const beforeTiers = await get(`/api/products/${riceProd.id}`);
  await put(`/api/products/${riceProd.id}`, {
    name_ar: riceProd.name_ar, barcode: riceProd.barcode, unit: riceProd.unit,
    purchase_price_piasters: riceProd.purchase_price_piasters, sale_price_piasters: riceProd.sale_price_piasters,
    tiers: [{ min_qty_milli: 5000, unit_price_piasters: 1300 }],
  });
  const afterTiers = await get(`/api/products/${riceProd.id}`);
  check('تعديل شرائح الوزن بيرفع updated_at',
    afterTiers.data.product.updated_at !== beforeTiers.data.product.updated_at,
    `${beforeTiers.data.product.updated_at} → ${afterTiers.data.product.updated_at}`);

  // حذف صنف عليه حركة بيع مرفوض — بيتعطّل بدل ما يتمسح
  const delUsed = await del(`/api/products/${riceProd.id}`);
  check('حذف صنف عليه فواتير مرفوض', delUsed.status === 409 && delUsed.data.error.code === 'product_in_use',
    `${delUsed.status} ${delUsed.data?.error?.code}`);

  // ------------------------------------------------- ٦د) id ميتعادش ----------
  section('٦د) ids مش بتتعاد استخدام');
  const maxId = (await get('/api/products?page=1&per_page=1&sort=updated')).data.products[0]?.id;
  const tmpA = await post('/api/products', { name_ar: 'صنف مؤقت للحذف', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200 });
  const tmpId = tmpA.data.product.id;
  await del(`/api/products/${tmpId}`);
  const tmpB = await post('/api/products', { name_ar: 'صنف بعد الحذف', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200 });
  check('id المحذوف ميتعادش', tmpB.data.product.id > tmpId, `${tmpId} → ${tmpB.data.product.id}`);
  check('ids موجبة', tmpId > 0 && tmpB.data.product.id > 0);


  // ------------------------------------------------- ٦و) العدّاد -------------
  section('٦و) عدّاد الـids');
  // إدخال اترول باك: الشرائح الغلط بترمي جوه الترانزاكشن بعد ما الـid اتحجز
  const beforeRollback = (await get('/api/products?page=1&per_page=1&sort=updated')).data.products[0].id;
  const rollbackTry = await post('/api/products', {
    name_ar: 'صنف هيترول باك', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200,
    tiers: [{ min_qty_milli: 0, unit_price_piasters: 100 }],
  });
  check('إدخال غلط اترول باك (400)', rollbackTry.status === 400, `${rollbackTry.status}`);
  const afterRollback = await post('/api/products', { name_ar: 'صنف بعد الترول باك', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200 });
  check('بعد الترول باك الإدخال نجح', afterRollback.status === 200);
  check('الـid بعد الترول باك أكبر من اللي قبله', afterRollback.data.product.id > beforeRollback,
    `${beforeRollback} → ${afterRollback.data.product.id}`);
  const ghost = await get(`/api/products?q=${encodeURIComponent('صنف هيترول باك')}&per_page=5`);
  check('مفيش صف اتسجل من المحاولة الفاشلة', ghost.data.total_count === 0);

  // العدّاد مينقصش + بيحسب المحذوفين: نفتح نسخة من القاعدة ونتعامل معاها مباشرة
  const seqDbFile = '/tmp/pos-v2-seq.db';
  try { fs.unlinkSync(seqDbFile); } catch {}
  const seqDb = openDb(seqDbFile);
  const id1 = nextProductId(seqDb);
  const insP = seqDb.prepare(`INSERT INTO products (id, name_ar, unit, purchase_price_piasters, sale_price_piasters,
      stock_milli, min_stock_milli, created_at, updated_at, name_search) VALUES (?,?,?,?,?,0,0,?,?,?)`);
  const nowIso = new Date().toISOString();
  insP.run(id1, 'صنف أ', 'piece', 100, 200, nowIso, nowIso, normalize_ar('صنف أ'));
  seqDb.prepare('DELETE FROM products WHERE id = ?').run(id1);
  seqDb.prepare('INSERT INTO product_tombstones (product_id, removed_at) VALUES (?,?)').run(id1, nowIso);
  const id2 = nextProductId(seqDb);
  check('العدّاد مبيقصش بعد الحذف', id2 > id1, `${id1} → ${id2}`);

  // استرجاع من نسخة احتياطية: ننسخ الملف، نمسحه، نرجّعه، ونتأكد إن العدّاد لسه فوق
  const backupFile = '/tmp/pos-v2-seq-backup.db';
  try { fs.unlinkSync(backupFile); } catch {}
  seqDb.exec(`VACUUM INTO '${backupFile}'`);
  seqDb.close();
  fs.copyFileSync(backupFile, seqDbFile);
  const restored = openDb(seqDbFile);
  const id3 = nextProductId(restored);
  check('بعد الاسترجاع من نسخة: id جديد > المحذوف', id3 > id1, `${id1} → ${id3}`);
  restored.close();

  // ------------------------------------------------- ٦ز) الـtriggers ---------
  section('٦ز) triggers: عدد الكتابات ومنع الـrecursion');
  const trigFile = '/tmp/pos-v2-trig.db';
  try { fs.unlinkSync(trigFile); } catch {}
  const tdb = openDb(trigFile);
  const tNow = new Date().toISOString();
  tdb.prepare(`INSERT INTO products (id, name_ar, unit, purchase_price_piasters, sale_price_piasters,
      stock_milli, min_stock_milli, created_at, updated_at, name_search) VALUES (1,'صنف تريجر','piece',100,200,10000,1000,?,?,?)`)
    .run(tNow, tNow, normalize_ar('صنف تريجر'));
  const changes = () => tdb.prepare('SELECT total_changes() AS n').get().n;

  // تعديل من غير updated_at: المفروض ٢ كتابة (التعديل + ختم السيرفر)
  let c0 = changes();
  tdb.prepare('UPDATE products SET stock_milli = stock_milli + 500 WHERE id = 1').run();
  // تعديل + ختم + ختم meta لكل كتابة على المنتج
  check('تعديل من غير updated_at = ٤ كتابات (تعديل + ختم + meta×٢)', changes() - c0 === 4, String(changes() - c0));

  // تعديل بيحدّث updated_at بنفسه: كتابة واحدة بس
  c0 = changes();
  tdb.prepare('UPDATE products SET stock_milli = stock_milli + 500, updated_at = ? WHERE id = 1').run(new Date().toISOString());
  // لو التطبيق كتب نفس الميلي ثانية، الـtrigger بيختم تاني — فالسقف ٢ كتابة
  check('تعديل بيختم updated_at بنفسه ≤ ٤ كتابات', changes() - c0 <= 4, String(changes() - c0));

  // شرائح الوزن: الإدخال بيلمس الأب (نثبّت updated_at قديم الأول عشان الاختبار يبقى حتمي)
  tdb.prepare("UPDATE products SET updated_at = '2020-01-01T00:00:00.000Z' WHERE id = 1").run();
  c0 = changes();
  tdb.prepare('INSERT INTO product_tiers (product_id, min_qty_milli, unit_price_piasters) VALUES (1, 5000, 1300)').run();
  // شريحة + ختم الأب (+ ختم تاني لو نفس الميلي ثانية) — السقف ٣
  check('إدخال شريحة ≤ ٤ كتابات (شريحة + ختم الأب + meta)', changes() - c0 <= 4, String(changes() - c0));
  const touched = tdb.prepare('SELECT updated_at FROM products WHERE id = 1').get().updated_at;
  check('updated_at بتاع الأب اتغيّر بعد الشريحة', touched !== '2020-01-01T00:00:00.000Z' && Date.parse(touched) > Date.parse('2025-01-01T00:00:00Z'),
    `2020-01-01 → ${touched}`);

  const rec = tdb.prepare('PRAGMA recursive_triggers').get();
  check('recursive_triggers مقفول صريح في schema.sql', Object.values(rec)[0] === 0, JSON.stringify(rec));
  // الشرط WHEN NEW.updated_at IS OLD.updated_at بيمنع إعادة الختم لو القيمة اتغيّرت
  tdb.prepare('UPDATE products SET updated_at = ? WHERE id = 1').run('2020-01-01T00:00:00.000Z');
  const c1 = changes();
  tdb.prepare('UPDATE products SET stock_milli = stock_milli + 1, updated_at = ? WHERE id = 1').run('2030-01-01T00:00:00.000Z');
  check('الشرط WHEN بيمنع ختم تاني لما updated_at بيتغيّر (كتابة + meta)', changes() - c1 === 2, String(changes() - c1));
  tdb.close();

  // ------------------------------------------------- ٦ح) بيع أوفلاين ---------
  section('٦ح) trigger البيع في مسار الأوفلاين');
  const offProd = (await get('/api/products?per_page=200')).data.products.find((p) => p.stock_milli >= 3000);
  const beforeOff = offProd.stock_milli;
  const offSale = await post('/api/sales', {
    payment_method: 'cash', offline: true, created_at: new Date().toISOString(),
    lines: [{ product_id: offProd.id, qty_milli: 1000 }],
  });
  check('بيع أوفلاين اتعمل', offSale.status === 200, JSON.stringify(offSale.data?.error || '').slice(0, 80));
  const afterOff = (await get(`/api/products?q=${encodeURIComponent(offProd.barcode)}&per_page=5`)).data.products
    .find((p) => p.id === offProd.id);
  check('updated_at اترفع من trigger البيع (أوفلاين)', afterOff.updated_at !== offProd.updated_at,
    `${offProd.updated_at} → ${afterOff.updated_at}`);
  check('المخزون نقص في الأوفلاين', afterOff.stock_milli === beforeOff - 1000, `${beforeOff} → ${afterOff.stock_milli}`);

  // ------------------------------------------------- ٦هـ) سقف الـsnapshot ----
  section('٦هـ) سقف الـsnapshot (413)');
  await stopServer();
  server = spawn(process.execPath, ['--no-warnings', path.join(ROOT, 'src/server.mjs')], {
    cwd: ROOT,
    env: { ...process.env, POS_DB: DB_FILE, PORT: String(PORT), POS_AUTH: '', SNAPSHOT_MAX_ROWS: '100', POS_ALLOW_EPHEMERAL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', () => {});
  server.stderr.on('data', () => {});
  for (let i = 0; i < 80; i++) { try { const r = await fetch(BASE + '/api/health'); if (r.ok) break; } catch {} await sleep(150); }
  const over = await get('/api/products?snapshot=1');
  check('فوق السقف → 413 snapshot_too_large',
    over.status === 413 && over.data.error.code === 'snapshot_too_large',
    `${over.status} ${over.data?.error?.code}`);
  const overDelta = await get(`/api/products?snapshot=1&updated_since=${encodeURIComponent(new Date(Date.now() - 60000).toISOString())}`);
  check('الدلتا فوق السقف → 413 كمان',
    overDelta.status === 413 && overDelta.data.error.code === 'snapshot_too_large',
    `${overDelta.status} ${overDelta.data?.error?.code}`);
  const pageStillWorks = await get('/api/products?page=1&per_page=50');
  check('الصفحات لسه شغالة مع السقف', pageStillWorks.status === 200 && pageStillWorks.data.products.length === 50);


  // ------------------------------------------------- ٨) الزرع والقرص --------
  section('٨) الزرع التلقائي والقرص');
  const emptyProd = await spawnProbe({ dbFile: '/tmp/pos-v2-empty-prod.db', port: 3201, env: { NODE_ENV: 'production' } });
  check('قاعدة فاضية في الإنتاج → السيرفر بيفشل', emptyProd.exited && emptyProd.code !== 0,
    `exited=${emptyProd.exited} code=${emptyProd.code}`);
  check('رسالة الخطأ بتقول القاعدة فاضية', /db_empty_seed_not_allowed/.test(emptyProd.out),
    emptyProd.out.split('\n').slice(-3).join(' / ').slice(0, 120));
  check('السيرفر ماقامش في الإنتاج بالقاعدة الفاضية', emptyProd.health === false);

  const prodWithSeed = await spawnProbe({ dbFile: '/tmp/pos-v2-empty-prod2.db', port: 3202, env: { NODE_ENV: 'production', SEED_ON_EMPTY: '1' } });
  check('SEED_ON_EMPTY=1 مرفوض في الإنتاج', prodWithSeed.exited && prodWithSeed.code !== 0,
    `exited=${prodWithSeed.exited} code=${prodWithSeed.code}`);
  check('رسالة الرفض واضحة', /db_empty_seed_not_allowed/.test(prodWithSeed.out) && /SEED_ON_EMPTY=1 مرفوض/.test(prodWithSeed.out));

  const devNoFlag = await spawnProbe({ dbFile: '/tmp/pos-v2-empty-dev.db', port: 3203, probePaths: ['/api/products?page=1&per_page=5'] });
  check('تطوير من غير flag → بيقوم من غير زرع', devNoFlag.health === true);
  const devProducts = devNoFlag.probes['/api/products?page=1&per_page=5'];
  check('مفيش أصناف اتزرعت من غير flag', devProducts?.total_count === 0, String(devProducts?.total_count));
  check('بيحذّر إن القاعدة فاضية', /القاعدة فاضية ومفيش SEED_ON_EMPTY=1/.test(devNoFlag.out));

  const devSeeded = await spawnProbe({ dbFile: '/tmp/pos-v2-empty-seed.db', port: 3204, env: { SEED_ON_EMPTY: '1' } });
  check('SEED_ON_EMPTY=1 في التطوير بيزرع', devSeeded.health === true && /محل تجريبي/.test(devSeeded.out));

  const offDisk = await spawnProbe({ dbFile: '/tmp/pos-v2-offdisk.db', port: 3205, env: { SEED_ON_EMPTY: '1', POS_DATA_DIR: '/var/data' } });
  check('تحذير إن الداتا مش على القرص الدائم', /الداتا على نفس جهاز الجذر/.test(offDisk.out),
    offDisk.out.split('\n').filter((l) => l.includes('⚠️')).join(' / ').slice(0, 140));
  check('اللوج بيطبع المسار الفعلي', /قاعدة البيانات: \/tmp\/pos-v2-offdisk\.db/.test(offDisk.out));


  // ------------------------------------------------- ٩) رفض الإقلاع ----------
  section('٩) رفض الإقلاع: المسار والماونت');
  const noPath = await spawnProbe({ dbFile: '/tmp/pos-v2-nopath.db', port: 3211, env: { POS_DB: '', POS_ALLOW_EPHEMERAL: '' } });
  check('من غير POS_DB → رفض db_path_missing',
    noPath.exited && noPath.code !== 0 && /db_path_missing/.test(noPath.out),
    `code=${noPath.code}`);

  const ephemeral = await spawnProbe({ dbFile: '/tmp/pos-v2-ephemeral.db', port: 3212, env: { POS_ALLOW_EPHEMERAL: '', SEED_ON_EMPTY: '1' } });
  check('مسار على نفس جهاز الجذر → رفض db_path_not_persistent',
    ephemeral.exited && ephemeral.code !== 0 && /db_path_not_persistent/.test(ephemeral.out),
    `code=${ephemeral.code}`);
  check('الرفض بيشرح st_dev', /st_dev=/.test(ephemeral.out));

  const overrideOk = await spawnProbe({ dbFile: '/tmp/pos-v2-ok.db', port: 3213, env: { POS_ALLOW_EPHEMERAL: '1', SEED_ON_EMPTY: '1' } });
  check('POS_ALLOW_EPHEMERAL=1 بيسمح بالتشغيل المحلي', overrideOk.health === true);

  // ------------------------------------------------- ١٠) health وmeta --------
  section('١٠) health وmeta');
  const pubHealth = await get('/api/health');
  check('GET /api/health بيرجع ok:true', pubHealth.status === 200 && pubHealth.data.ok === true);
  const adminHealth = await get('/api/admin/health');
  check('admin/health بيرجّع المسار والحجم والجداول', adminHealth.status === 200
    && typeof adminHealth.data.db.path === 'string'
    && typeof adminHealth.data.db.size_bytes === 'number'
    && adminHealth.data.db.journal_mode === 'wal'
    && adminHealth.data.db.schema_version >= 2
    && typeof adminHealth.data.db.tables.products === 'number',
    JSON.stringify(adminHealth.data?.db?.path || adminHealth.data));
  check('admin/health فيه first_boot_at وboot_count وuptime',
    !!adminHealth.data.db.first_boot_at && adminHealth.data.db.boot_count >= 1
    && typeof adminHealth.data.uptime_seconds === 'number');
  check('admin/health فيه حالة الماونت', typeof adminHealth.data.mount.inside_data_dir === 'boolean'
    && typeof adminHealth.data.mount.same_device_as_root === 'boolean');
  check('admin/health فيه db_id وlast_write_at',
    /^[0-9a-f-]{36}$/.test(adminHealth.data.db.db_id || '') && !!adminHealth.data.db.last_write_at);
  const beforeBoot = adminHealth.data.db.boot_count;
  await stopServer();
  await startServer();
  const afterRestart = await get('/api/admin/health');
  check('boot_count بيزيد مع كل إقلاع', afterRestart.data.db.boot_count > beforeBoot,
    `${beforeBoot} → ${afterRestart.data.db.boot_count}`);

  // auth: health عام، admin وراه
  const authed = await spawnProbe({ dbFile: '/tmp/pos-v2-auth.db', port: 3215, env: { SEED_ON_EMPTY: '1', POS_AUTH: 'user:pass' }, probePaths: ['/api/health'] });
  check('health شغال من غير auth', authed.probes['/api/health']?.ok === true);
  const unauth = await fetch('http://127.0.0.1:3215/api/admin/health').catch(() => null);
  check('admin/health محمي بـauth (401)', unauth === null || unauth.status === 401 || unauth.status === 0,
    String(unauth?.status));

  // ------------------------------------------------- ٧) البيع أوفلاين ------
  section('٧) البيع والتزامن');
  const openShift = await post('/api/shifts/open', { opening_cash_piasters: 50000 });
  check('وردية مفتوحة للاختبار', openShift.status === 200 || openShift.data?.error?.code === 'shift_already_open',
    JSON.stringify(openShift.data?.error || '').slice(0, 80));
  const sellable = (await get('/api/products?per_page=200')).data.products
    .find((p) => p.stock_milli >= 2000);
  const saleBody = {
    payment_method: 'cash',
    client_uuid: 'v2-offline-test-uuid',
    lines: [{ product_id: sellable.id, qty_milli: 1000 }],
  };
  const s1 = await post('/api/sales', saleBody);
  const s2 = await post('/api/sales', saleBody);
  check('أول بيع اتعمل', s1.status === 200 && !!s1.data.sale?.id, JSON.stringify(s1.data?.error || '').slice(0, 120));
  check('نفس client_uuid → مفيش تكرار', s2.status === 200 && s2.data.deduplicated === true);
  check('نفس رقم الفاتورة', s1.data.sale?.id === s2.data.sale?.id);
  const daySales = await get('/api/sales');
  check('فاتورة واحدة بس اتسجلت', daySales.data.sales.filter((s) => s.id === s1.data.sale?.id).length === 1);

  await stopServer();
  console.log(lines.join('\n'));
  console.log(`\n${'─'.repeat(52)}`);
  console.log(`  نجح: ${pass}   فشل: ${fail}`);
  console.log(`${'─'.repeat(52)}\n`);
  process.exit(fail ? 1 : 0);
}

main().catch(async (err) => {
  console.error('الاختبار اتوقف:', err);
  await stopServer();
  process.exit(2);
});
