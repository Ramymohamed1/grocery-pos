// ============================================================================
//  اختبارات إصلاحات QA — كل فحص هنا بيقفل عيب اتلقط في مراجعة مستقلة.
//  Usage: node --no-warnings test/verify-qa-fixes.mjs
//  بيقوم لوحده بسيرفر على قاعدة مؤقتة (مش بيلمس قاعدة التطوير).
// ============================================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DB_FILE = '/tmp/pos-qa-fixes-test.db';
const PORT = 3311;
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0, fail = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  return ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, p, body, raw) {
  // الجسم الخام هنا JSON برضه — الهيدر لازم يوضّح كده، وإلا الرفض بيبقى 415
  const hasBody = body != null || raw != null;
  const res = await fetch(BASE + p, {
    method,
    headers: hasBody ? { 'content-type': 'application/json' } : undefined,
    body: raw != null ? raw : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}
const get = (p) => call('GET', p);
const post = (p, b) => call('POST', p, b);
const put = (p, b) => call('PUT', p, b);

try { fs.unlinkSync(DB_FILE); } catch { /* مفيش ملف قديم */ }
try { fs.unlinkSync(DB_FILE + '-wal'); } catch { /* */ }
try { fs.unlinkSync(DB_FILE + '-shm'); } catch { /* */ }

const server = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, POS_DB: DB_FILE, PORT: String(PORT), POS_AUTH: '', SEED_ON_EMPTY: '1', POS_ALLOW_EPHEMERAL: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => process.stderr.write(d));
let up = false;
for (let i = 0; i < 100; i++) {
  try { const r = await fetch(`${BASE}/api/health`); if (r.ok) { up = true; break; } } catch { /* لسه */ }
  await sleep(150);
}
if (!up) { console.error('❌ السيرفر ماقامش'); server.kill('SIGTERM'); process.exit(1); }

lines.push('\n١) مسار فيه %-encoding بايظ مايوقّعش السيرفر');
{
  const bad = await fetch(`${BASE}/%E0%A4%A`).catch(() => null);
  check('طلب static بترميز بايظ بيرجع 400', bad && bad.status === 400, `status=${bad && bad.status}`);
  const alive = await get('/api/health');
  check('السيرفر فضل عايش بعد الطلب', alive.status === 200);
  const apiBad = await get('/api/products/%E0%A4%A');
  check('نفس الترميز في مسار API بيرجع 400 مش 500', apiBad.status === 400, `status=${apiBad.status}`);
}

lines.push('\n٢) الطلب الكبير بيرجع 413 حقيقي');
{
  const big = JSON.stringify({ payment_method: 'cash', lines: [], pad: 'A'.repeat(2_500_000) });
  const r = await call('POST', '/api/sales', null, big);
  check('2.5MB => 413 too_large', r.status === 413 && r.data?.error?.code === 'too_large', `status=${r.status}`);
  check('السيرفر فضل عايش بعد الطلب الكبير', (await get('/api/health')).status === 200);
}

lines.push('\n٣) 405 و400 بيرجعوا كود صح');
{
  const r = await call('DELETE', '/api/state');
  check('DELETE /api/state => 405 method_not_allowed', r.status === 405 && r.data?.error?.code === 'method_not_allowed', `status=${r.status} code=${r.data?.error?.code}`);
  for (const d of ['notadate', '2026-13-45', '2026-02-30', '21-12-2026']) {
    const rr = await get(`/api/report/daily?date=${d}`);
    check(`تاريخ غير صحيح '${d}' => 400 invalid_date`, rr.status === 400 && rr.data?.error?.code === 'invalid_date', `status=${rr.status}`);
  }
  const ok = await get('/api/report/daily?date=2026-12-20');
  check('تاريخ صحيح لسه شغال', ok.status === 200 && ok.data?.day === '2026-12-20');
}

lines.push('\n٤) المرتجع idempotent (إعادة الإرسال مش بتخصم مرتين)');
{
  const open = await post('/api/shifts/open', { opening_cash_piasters: 10000 });
  check('وردية اتفتحت', open.status === 200 && open.data?.shift?.id > 0);
  const sale = await post('/api/sales', { client_uuid: 'qa-fix-sale', payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 2000 }] });
  check('بيع اتسجل', sale.status === 200 && sale.data?.sale?.id > 0);
  const body = { client_uuid: 'qa-fix-return-1', refund_method: 'cash', lines: [{ product_id: 1, qty_milli: 500, reason: 'عيب' }] };
  const r1 = await post('/api/returns', body);
  const r2 = await post('/api/returns', body);
  check('أول مرتجع اتسجل', r1.status === 200 && r1.data?.return?.id > 0);
  check('إعادة نفس المرتجع رجّعت نفس الرقم', r2.status === 200 && r2.data?.return?.id === r1.data?.return?.id,
    `${r1.data?.return?.id} vs ${r2.data?.return?.id}`);
  check('إعادة نفس المرتجع متعلّمة deduplicated', r2.data?.return?.deduplicated === true);
  const db = new DatabaseSync(DB_FILE);
  const n = db.prepare("SELECT COUNT(*) AS n FROM returns WHERE client_uuid = 'qa-fix-return-1'").get().n;
  check('صف واحد بس في قاعدة البيانات', n === 1, `rows=${n}`);
  db.close();
  const different = await post('/api/returns', { refund_method: 'cash', lines: [{ product_id: 1, qty_milli: 200, reason: 'عيب' }] });
  check('مرتجع جديد من غير مفتاح لسه بيتسجل', different.status === 200 && different.data?.return?.id !== r1.data?.return?.id);
}

lines.push('\n٥) تعديل الصنف مش بيكتب المخزون بالرقم المطلق');
{
  const p = (await get('/api/products/1')).data.product;
  const stale = await put('/api/products/1', {
    name_ar: p.name_ar, barcode: p.barcode, unit: p.unit,
    purchase_price_piasters: p.purchase_price_piasters, sale_price_piasters: p.sale_price_piasters,
    stock_milli: p.stock_milli + 5000, min_stock_milli: p.min_stock_milli,
    tracks_serial: p.tracks_serial, warranty_months: p.warranty_months, is_spice: p.is_spice, is_active: p.is_active,
  });
  check('تغيير المخزون من PUT مرفوض 409 stock_requires_adjustment',
    stale.status === 409 && stale.data?.error?.code === 'stock_requires_adjustment', `status=${stale.status}`);
  const okPut = await put('/api/products/1', {
    name_ar: p.name_ar, barcode: p.barcode, unit: p.unit,
    purchase_price_piasters: p.purchase_price_piasters, sale_price_piasters: p.sale_price_piasters + 1,
    stock_milli: p.stock_milli, min_stock_milli: p.min_stock_milli,
    tracks_serial: p.tracks_serial, warranty_months: p.warranty_months, is_spice: p.is_spice, is_active: p.is_active,
  });
  check('تعديل السعر مع نفس المخزون بينجح', okPut.status === 200 && okPut.data?.product?.sale_price_piasters === p.sale_price_piasters + 1);
  const after = (await get('/api/products/1')).data.product;
  check('المخزون ما اتغيّرش', after.stock_milli === p.stock_milli, `${after.stock_milli} vs ${p.stock_milli}`);
}

lines.push('\n٦) البوليان النصي بيتفهم صح مش truthy');
{
  const r = await post('/api/products', {
    name_ar: 'صنف بوليان نصي', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200,
    is_active: 'false', tracks_serial: '0',
  });
  check('is_active:"false" => 0', r.status === 200 && r.data?.product?.is_active === 0, `is_active=${r.data?.product?.is_active}`);
  check('tracks_serial:"0" => 0', r.data?.product?.tracks_serial === 0);
  const bad = await post('/api/products', { name_ar: 'بوليان غلط', unit: 'piece', purchase_price_piasters: 1, sale_price_piasters: 1, is_active: 'yes' });
  check('قيمة بوليان غير معروفة => 400', bad.status === 400 && bad.data?.error?.code === 'invalid_is_active');
}

lines.push('\n٧) تسوية المخزون بتسجل مين عملها');
{
  const r = await post('/api/products/1/adjust', { delta_milli: 500, reason: 'جرد', actor: 'محمد الكاشير' });
  check('التسوية نجحت', r.status === 200);
  const db = new DatabaseSync(DB_FILE);
  const row = db.prepare('SELECT actor FROM stock_adjustments ORDER BY id DESC LIMIT 1').get();
  check('اسم اللي عمل التسوية متسجل', row && row.actor === 'محمد الكاشير', `actor=${row && row.actor}`);
  db.close();
}

server.kill('SIGTERM');
await sleep(200);
console.log(lines.join('\n'));
console.log('\n────────────────────────────────────────────────────');
console.log(`  نجح: ${pass}   فشل: ${fail}`);
console.log('────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
