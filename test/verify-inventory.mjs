// ============================================================================
//  اختبارات الجرد الكامل — صلاحيات، snapshot، حفظ/استكمال، تعارض، اعتماد ذري
//  Usage: node --no-warnings test/verify-inventory.mjs
// ============================================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DB_FILE = '/tmp/pos-inventory-test.db';
const PORT = 3316;
const BASE = `http://127.0.0.1:${PORT}`;
let pass = 0, fail = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  return ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, p, body, cookie) {
  const res = await fetch(BASE + p, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') };
}
const cookieOf = (r) => (r.setCookie || '').split(';')[0];

for (const f of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm']) {
  try { fs.unlinkSync(f); } catch { /* */ }
}
const server = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env, POS_DB: DB_FILE, PORT: String(PORT), POS_AUTH: '',
    POS_REQUIRE_AUTH: '1', SEED_ON_EMPTY: '1', POS_ALLOW_EPHEMERAL: '1',
    POS_ADMIN_USER: 'manager', POS_ADMIN_PASSWORD: 'manager-pass-123',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let bootLog = '';
server.stdout.on('data', (d) => { bootLog += d; });
server.stderr.on('data', (d) => { bootLog += d; });
let up = false;
for (let i = 0; i < 100; i++) {
  try { const r = await fetch(`${BASE}/api/health`); if (r.ok) { up = true; break; } } catch { /* */ }
  await sleep(150);
}
if (!up) { console.error('❌ السيرفر ماقامش\n' + bootLog); server.kill('SIGTERM'); process.exit(1); }

try {
  lines.push('\n١) الصلاحيات والتجهيز');
  check('المجهول ما يشوفش الجرد', (await call('GET', '/api/inventory-counts')).status === 401);
  check('المجهول ما يبدأش جرد', (await call('POST', '/api/inventory-counts', {})).status === 401);
  const mgr = cookieOf(await call('POST', '/api/auth/login', { username: 'manager', password: 'manager-pass-123' }));
  await call('POST', '/api/users', {
    username: 'cashier1', password: 'cashier-pass-1', role: 'cashier', display_name: 'كاشير الجرد',
  }, mgr);
  const ck = cookieOf(await call('POST', '/api/auth/login', { username: 'cashier1', password: 'cashier-pass-1' }));

  const mk = async (body) => (await call('POST', '/api/products', body, mgr)).data.product;
  const a = await mk({ name_ar: 'صنف جرد أ', barcode: '9901001', unit: 'piece', purchase_price_piasters: 1000, sale_price_piasters: 1500, stock_milli: 10000 });
  const b = await mk({ name_ar: 'صنف جرد بالكيلو', barcode: '9901002', unit: 'kilo', purchase_price_piasters: 2000, sale_price_piasters: 3000, stock_milli: 2500 });
  const c = await mk({ name_ar: 'صنف جرد ج', barcode: '9901003', unit: 'piece', purchase_price_piasters: 500, sale_price_piasters: 800, stock_milli: 4000 });
  const inactive = await mk({ name_ar: 'صنف جرد موقوف', barcode: '9901004', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200, stock_milli: 9000, is_active: 0 });
  check('أصناف الاختبار اتعملت', !!(a && b && c && inactive));

  lines.push('\n٢) الكاشير يبدأ snapshot ويعدّ ويحفظ');
  const started = await call('POST', '/api/inventory-counts', { note: 'جرد اختبار' }, ck);
  const id = started.data?.inventory_count?.id;
  check('الكاشير بدأ جلسة جرد', started.status === 200 && id > 0, JSON.stringify(started.data).slice(0, 200));
  check('سعر الشراء مخفي عن الكاشير في ملخص الجلسة',
    started.data.inventory_count.shortage_value_piasters === undefined);
  const duplicate = await call('POST', '/api/inventory-counts', {}, ck);
  check('مفيش جلستين مفتوحين', duplicate.status === 409 && duplicate.data.error.code === 'inventory_count_already_open');

  const detailA = await call('GET', `/api/inventory-counts/${id}?q=9901001`, null, ck);
  const lineA0 = detailA.data.lines[0];
  check('snapshot الصنف النشط بكمية النظام', lineA0?.product_id === a.id && lineA0.system_qty_milli === 10000);
  check('سعر الشراء مخفي عن الكاشير في السطر', lineA0.purchase_price_piasters === undefined);
  const detailInactive = await call('GET', `/api/inventory-counts/${id}?q=9901004`, null, mgr);
  check('الصنف الموقوف برّه الجرد', detailInactive.data.total_count === 0);
  const managerDetailA = await call('GET', `/api/inventory-counts/${id}?q=9901001`, null, mgr);
  check('المدير يشوف سعر الشراء snapshot', managerDetailA.data.lines[0].purchase_price_piasters === 1000);

  const scan1 = await call('POST', `/api/inventory-counts/${id}/count-by-barcode`, { barcode: '9901001' }, ck);
  const scan2 = await call('POST', `/api/inventory-counts/${id}/count-by-barcode`, { barcode: '9901001' }, ck);
  check('مسح الباركود بيزود قطعة كل مرة', scan1.data.line.counted_qty_milli === 1000 && scan2.data.line.counted_qty_milli === 2000);
  const kiloNoQty = await call('POST', `/api/inventory-counts/${id}/count-by-barcode`, { barcode: '9901002' }, ck);
  check('الكيلو لازم وزن صريح', kiloNoQty.status === 400 && kiloNoQty.data.error.code === 'missing_counted_qty_milli');
  await call('PUT', `/api/inventory-counts/${id}/lines/${a.id}`, { counted_qty_milli: 8000 }, ck);
  await call('PUT', `/api/inventory-counts/${id}/lines/${b.id}`, { counted_qty_milli: 2000 }, ck);
  const resumed = await call('GET', `/api/inventory-counts/${id}?filter=differences&q=صنف جرد`, null, ck);
  check('الحفظ والاستكمال وفلتر الفروق شغالين',
    resumed.data.inventory_count.counted_lines === 2 && resumed.data.total_count === 2,
    JSON.stringify(resumed.data.inventory_count));
  const stockBeforeApprove = await call('GET', `/api/products/${a.id}`, null, mgr);
  check('العدّ ما لمسش المخزون قبل الاعتماد', stockBeforeApprove.data.product.stock_milli === 10000);

  lines.push('\n٣) الاعتماد للمدير بس، وغير المعدود اختيار صريح');
  check('الكاشير ما يعتمدش', (await call('POST', `/api/inventory-counts/${id}/approve`, { uncounted_policy: 'keep' }, ck)).status === 403);
  check('الكاشير ما يلغيش', (await call('POST', `/api/inventory-counts/${id}/cancel`, {}, ck)).status === 403);
  check('الكاشير ما يصدّرش أسعار الشراء', (await call('GET', `/api/inventory-counts/${id}/export`, null, ck)).status === 403);
  const noPolicy = await call('POST', `/api/inventory-counts/${id}/approve`, {}, mgr);
  check('الاعتماد من غير اختيار غير المعدود مرفوض',
    noPolicy.status === 409 && noPolicy.data.error.code === 'inventory_uncounted_policy_required');

  lines.push('\n٤) تعارض المخزون أثناء الجرد يوقف الاعتماد كله');
  await call('POST', `/api/products/${a.id}/adjust`, { delta_milli: 1000, reason: 'حركة أثناء الجرد' }, mgr);
  const conflict = await call('POST', `/api/inventory-counts/${id}/approve`, { uncounted_policy: 'keep' }, mgr);
  check('الاعتماد اترفض بسبب التعارض', conflict.status === 409 && conflict.data.error.code === 'inventory_stock_changed',
    JSON.stringify(conflict.data));
  const bAfterConflict = await call('GET', `/api/products/${b.id}`, null, mgr);
  const sessionAfterConflict = await call('GET', `/api/inventory-counts/${id}`, null, mgr);
  check('مفيش تطبيق جزئي وقت التعارض',
    bAfterConflict.data.product.stock_milli === 2500 && sessionAfterConflict.data.inventory_count.status === 'open');
  await call('POST', `/api/products/${a.id}/adjust`, { delta_milli: -1000, reason: 'رجوع لكمية snapshot للاختبار' }, mgr);

  const approved = await call('POST', `/api/inventory-counts/${id}/approve`, { uncounted_policy: 'keep' }, mgr);
  check('المدير اعتمد بعد حل التعارض', approved.status === 200 && approved.data.adjustments === 2,
    JSON.stringify(approved.data).slice(0, 300));
  check('قيمة العجز بسعر الشراء صح (قطعتين + نص كيلو)',
    approved.data.inventory_count.shortage_value_piasters === 3000
      && approved.data.inventory_count.net_difference_piasters === -3000,
    JSON.stringify(approved.data.inventory_count));
  const aAfter = await call('GET', `/api/products/${a.id}`, null, mgr);
  const bAfter = await call('GET', `/api/products/${b.id}`, null, mgr);
  const cAfter = await call('GET', `/api/products/${c.id}`, null, mgr);
  check('المخزون اتطبق وغير المعدود فضل زي النظام',
    aAfter.data.product.stock_milli === 8000 && bAfter.data.product.stock_milli === 2000 && cAfter.data.product.stock_milli === 4000);
  const duplicateApprove = await call('POST', `/api/inventory-counts/${id}/approve`, { uncounted_policy: 'keep' }, mgr);
  check('الاعتماد المكرر مرفوض', duplicateApprove.status === 409 && duplicateApprove.data.error.code === 'inventory_count_not_open');
  check('إلغاء المعتمد مرفوض', (await call('POST', `/api/inventory-counts/${id}/cancel`, {}, mgr)).status === 409);

  const db = new DatabaseSync(DB_FILE, { readOnly: true });
  const adjustments = db.prepare(
    'SELECT product_id, delta_milli, inventory_count_id, actor FROM stock_adjustments WHERE inventory_count_id = ? ORDER BY product_id').all(id);
  check('تسويات الجرد مربوطة بالجلسة وبالمدير',
    adjustments.length === 2 && adjustments.every((r) => r.inventory_count_id === id && r.actor === 'مدير المحل'));
  const auditRows = db.prepare(
    "SELECT action FROM audit_log WHERE entity = 'inventory_count' AND entity_id = ?").all(String(id));
  check('بدء واعتماد الجرد في التدقيق',
    auditRows.some((r) => r.action === 'inventory_count_started')
      && auditRows.some((r) => r.action === 'inventory_count_approved'));
  db.close();

  lines.push('\n٥) غير المعدود صفر بتأكيد، والإلغاء ما يغيرش مخزون');
  const second = await call('POST', '/api/inventory-counts', {}, ck);
  const secondId = second.data.inventory_count.id;
  await call('PUT', `/api/inventory-counts/${secondId}/lines/${a.id}`, { counted_qty_milli: 8000 }, ck);
  const zeroNoConfirm = await call('POST', `/api/inventory-counts/${secondId}/uncounted-zero`, {}, ck);
  check('صفر غير المعدود من غير تأكيد مرفوض', zeroNoConfirm.status === 400);
  const zero = await call('POST', `/api/inventory-counts/${secondId}/uncounted-zero`, { confirm: true }, ck);
  check('صفر غير المعدود بتأكيد صريح', zero.status === 200 && zero.data.inventory_count.uncounted_lines === 0);
  const cancelled = await call('POST', `/api/inventory-counts/${secondId}/cancel`, { reason: 'اختبار' }, mgr);
  const cAfterCancel = await call('GET', `/api/products/${c.id}`, null, mgr);
  check('المدير ألغى والمخزون ما اتغيرش',
    cancelled.status === 200 && cAfterCancel.data.product.stock_milli === 4000);

  lines.push('\n٦) زيادة وتصدير وسجل جلسات');
  const third = await call('POST', '/api/inventory-counts', {}, mgr);
  const thirdId = third.data.inventory_count.id;
  await call('PUT', `/api/inventory-counts/${thirdId}/lines/${c.id}`, { counted_qty_milli: 6000 }, ck);
  const thirdApproved = await call('POST', `/api/inventory-counts/${thirdId}/approve`, { uncounted_policy: 'keep' }, mgr);
  check('الزيادة اتحسبت واتطبقت',
    thirdApproved.status === 200 && thirdApproved.data.inventory_count.surplus_value_piasters === 1000);
  const exported = await call('GET', `/api/inventory-counts/${thirdId}/export`, null, mgr);
  check('تصدير CSV للمدير فيه السطور والقيم',
    exported.status === 200 && exported.data.csv.includes('صنف جرد ج') && exported.data.csv.includes('10.00'));
  const history = await call('GET', '/api/inventory-counts?limit=10', null, ck);
  check('سجل الجلسات السابقة ظاهر للكاشير من غير قيم شراء',
    history.data.inventory_counts.length >= 3
      && history.data.inventory_counts[0].shortage_value_piasters === undefined);

  lines.push('\n٧) واجهة الجرد موجودة ومربوطة');
  const index = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const inventoryJs = fs.readFileSync(path.join(ROOT, 'public/js/inventory.js'), 'utf8');
  const screens = fs.readFileSync(path.join(ROOT, 'public/js/screens.js'), 'utf8');
  check('تاب وشاشة الجرد في الواجهة', index.includes('data-view="inventory"') && index.includes('جرد كامل للمحل'));
  check('الواجهة فيها باركود واختيار غير المعدود واعتماد مدير',
    inventoryJs.includes('count-by-barcode') && inventoryJs.includes('inventoryUncounted')
      && inventoryJs.includes('الاعتماد أو الإلغاء من حساب المدير بس'));
  check('شاشة الجرد مربوطة بالتنقل', screens.includes('initInventory') && screens.includes("case 'inventory'"));
} finally {
  server.kill('SIGTERM');
  await sleep(200);
}

console.log(lines.join('\n'));
console.log('\n────────────────────────────────────────────────────');
console.log(`  نجح: ${pass}   فشل: ${fail}`);
console.log('────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
