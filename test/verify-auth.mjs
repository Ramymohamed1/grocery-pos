// ============================================================================
//  اختبارات F1 — تسجيل الدخول، الصلاحيات، وسجل التدقيق
//  Usage: node --no-warnings test/verify-auth.mjs
//  بيقوم لوحده بسيرفر على قاعدة مؤقتة (مش بيلمس قاعدة التطوير).
// ============================================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DB_FILE = '/tmp/pos-auth-test.db';
const PORT = 3314;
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
  const setCookie = res.headers.get('set-cookie');
  return { status: res.status, data, setCookie };
}
const cookieOf = (r) => (r.setCookie || '').split(';')[0];

for (const f of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm']) { try { fs.unlinkSync(f); } catch { /* */ } }
const server = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, POS_DB: DB_FILE, PORT: String(PORT), POS_AUTH: '', POS_REQUIRE_AUTH: '1', SEED_ON_EMPTY: '1',
         POS_ALLOW_EPHEMERAL: '1', POS_ADMIN_USER: 'manager', POS_ADMIN_PASSWORD: 'manager-pass-123' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let bootLog = '';
server.stdout.on('data', (d) => { bootLog += d; });
server.stderr.on('data', (d) => { bootLog += d; });
let up = false;
for (let i = 0; i < 100; i++) { try { const r = await fetch(`${BASE}/api/health`); if (r.ok) { up = true; break; } } catch { /* */ } await sleep(150); }
if (!up) { console.error('❌ السيرفر ماقامش\n' + bootLog); server.kill('SIGTERM'); process.exit(1); }

lines.push('\n١) أول إقلاع: مستخدم المدير اتكوّن من البيئة، والكلمة متخزنة مشفّرة');
const db = new DatabaseSync(DB_FILE);
const admin = db.prepare('SELECT id, username, password_hash, role FROM users').get();
check('مستخدم المدير موجود', admin && admin.username === 'manager' && admin.role === 'manager');
check('كلمة السر متخزنة كـscrypt مش نص', admin && /^scrypt\$16384\$8\$1\$/.test(admin.password_hash), admin && admin.password_hash.slice(0, 24));
const dump = db.prepare('SELECT * FROM users').all().map((r) => JSON.stringify(r)).join(' ');
check('الكلمة الأصلية مش موجودة في القاعدة', !dump.includes('manager-pass-123'));

lines.push('\n٢) من غير جلسة: الـAPI مقفول');
const anon = await call('GET', '/api/products');
check('GET /api/products من غير جلسة => 401 not_authenticated', anon.status === 401 && anon.data?.error?.code === 'not_authenticated', `status=${anon.status} code=${anon.data?.error?.code}`);
const anonHealth = await call('GET', '/api/health');
check('/api/health لسه عام', anonHealth.status === 200);
const anonMe = await call('GET', '/api/auth/me');
check('GET /api/auth/me من غير جلسة => 200 user=null وauth_required=true',
  anonMe.status === 200 && anonMe.data?.user === null && anonMe.data?.auth_required === true && anonMe.data?.demo === false,
  `status=${anonMe.status} data=${JSON.stringify(anonMe.data)}`);

lines.push('\n٣) تسجيل الدخول');
const bad = await call('POST', '/api/auth/login', { username: 'manager', password: 'wrong-password' });
check('كلمة سر غلط => 401 invalid_credentials', bad.status === 401 && bad.data?.error?.code === 'invalid_credentials');
const good = await call('POST', '/api/auth/login', { username: 'manager', password: 'manager-pass-123' });
check('دخول صحيح => 200', good.status === 200 && good.data?.user?.username === 'manager');
check('كوكي HttpOnly + SameSite', /HttpOnly/i.test(good.setCookie || '') && /SameSite=Lax/i.test(good.setCookie || ''), good.setCookie);
const mgr = cookieOf(good);
check('الجلسة بتفتح الـAPI', (await call('GET', '/api/products', null, mgr)).status === 200);
const managerMe = await call('GET', '/api/auth/me', null, mgr);
check('GET /api/auth/me للمدير بيرجع جلسته ودوره',
  managerMe.status === 200 && managerMe.data?.user?.username === 'manager' && managerMe.data?.user?.role === 'manager' && managerMe.data?.auth_required === true,
  `status=${managerMe.status} data=${JSON.stringify(managerMe.data)}`);

lines.push('\n٤) التوكن مش متخزن كنص في القاعدة');
const token = decodeURIComponent(mgr.split('=')[1]);
const sess = db.prepare('SELECT token_hash FROM sessions').all();
check('الجدول فيه hash بس', sess.length === 1 && sess[0].token_hash !== token && /^[0-9a-f]{64}$/.test(sess[0].token_hash));

lines.push('\n٥) الأدوار: الكاشير ميقدرش يلمس الأصناف أو الإعدادات أو التقارير');
const mk = await call('POST', '/api/users', { username: 'cashier1', password: 'cashier-pass-1', role: 'cashier', display_name: 'كاشير' }, mgr);
check('المدير يقدر يعمل مستخدم كاشير', mk.status === 200 && mk.data?.user?.role === 'cashier', JSON.stringify(mk.data).slice(0, 160));
const cash = await call('POST', '/api/auth/login', { username: 'cashier1', password: 'cashier-pass-1' });
const ck = cookieOf(cash);
check('الكاشير بيدخل', cash.status === 200);
const cashierMe = await call('GET', '/api/auth/me', null, ck);
check('GET /api/auth/me للكاشير بيرجع جلسته ودوره',
  cashierMe.status === 200 && cashierMe.data?.user?.username === 'cashier1' && cashierMe.data?.user?.role === 'cashier' && cashierMe.data?.auth_required === true,
  `status=${cashierMe.status} data=${JSON.stringify(cashierMe.data)}`);
const openShift = await call('POST', '/api/shifts/open', { opening_cash_piasters: 10000 }, ck);
check('الكاشير يفتح وردية', openShift.status === 200, `status=${openShift.status}`);
const sell = await call('POST', '/api/sales', { client_uuid: 'auth-sale-1', payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }] }, ck);
check('الكاشير يبيع', sell.status === 200, `status=${sell.status}`);
const readProducts = await call('GET', '/api/products', null, ck);
check('الكاشير يقرأ الأصناف', readProducts.status === 200);
const newProduct = await call('POST', '/api/products', { name_ar: 'صنف من الكاشير', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200 }, ck);
check('الكاشير ميعملش صنف => 403 forbidden', newProduct.status === 403 && newProduct.data?.error?.code === 'forbidden', `status=${newProduct.status}`);
const settings = await call('PUT', '/api/settings', { shop_name: 'اسم' }, ck);
check('الكاشير ميغيّرش الإعدادات => 403', settings.status === 403);
const report = await call('GET', '/api/report/daily', null, ck);
check('الكاشير ميشوفش تقرير اليوم => 403', report.status === 403);
const users = await call('GET', '/api/users', null, ck);
check('الكاشير ميشوفش المستخدمين => 403', users.status === 403);
const auditAsCashier = await call('GET', '/api/audit', null, ck);
check('الكاشير ميشوفش سجل التدقيق => 403', auditAsCashier.status === 403);
const adjust = await call('POST', '/api/products/1/adjust', { delta_milli: 1000, reason: 'من الكاشير' }, ck);
check('الكاشير ميعملش تسوية مخزون => 403', adjust.status === 403);

lines.push('\n٦) المدير بيعمل كل حاجة');
const mgrProduct = await call('POST', '/api/products', { name_ar: 'صنف من المدير', unit: 'piece', purchase_price_piasters: 100, sale_price_piasters: 200 }, mgr);
check('المدير يعمل صنف', mgrProduct.status === 200, `status=${mgrProduct.status}`);
check('المدير يغيّر الإعدادات', (await call('PUT', '/api/settings', { shop_name: 'بقالة النور' }, mgr)).status === 200);
check('المدير يشوف التقرير', (await call('GET', '/api/report/daily', null, mgr)).status === 200);
check('المدير يشوف المستخدمين', (await call('GET', '/api/users', null, mgr)).status === 200);

lines.push('\n٧) سجل التدقيق: مين عمل إيه ومن أنهي وردية');
const auditRes = await call('GET', '/api/audit?limit=50', null, mgr);
const entries = auditRes.data?.entries || [];
const saleRow = entries.find((e) => e.action === 'post /api/sales');
check('البيع متسجل في التدقيق', !!saleRow, JSON.stringify(entries.slice(0, 3)).slice(0, 200));
check('التدقيق فيه اسم المستخدم والدور', saleRow && saleRow.username === 'cashier1' && saleRow.role === 'cashier', saleRow && `${saleRow.username}/${saleRow.role}`);
check('التدقيق فيه رقم الوردية والمبلغ', saleRow && saleRow.details && saleRow.details.shift_id > 0 && saleRow.details.total_piasters > 0, saleRow && JSON.stringify(saleRow.details));
check('محاولة الدخول الغلط متسجلة', entries.some((e) => e.action === 'login_failed'));
check('محاولة الكاشير الممنوعة متسجلة', entries.some((e) => e.action === 'forbidden'));
check('تعديل الصنف متسجل', entries.some((e) => e.action === 'post /api/products'));

lines.push('\n٨) الخروج وإنهاء الجلسة');
const out = await call('POST', '/api/auth/logout', null, ck);
check('الخروج نجح', out.status === 200);
check('الجلسة بقت مرفوضة', (await call('GET', '/api/products', null, ck)).status === 401);

lines.push('\n٩) تغيير كلمة السر بيقتل الجلسات القديمة');
const cash2 = cookieOf(await call('POST', '/api/auth/login', { username: 'cashier1', password: 'cashier-pass-1' }));
check('دخل تاني', (await call('GET', '/api/products', null, cash2)).status === 200);
await call('PUT', `/api/users/${mk.data.user.id}`, { password: 'new-cashier-pass' }, mgr);
check('الجلسة القديمة ماتت بعد تغيير الكلمة', (await call('GET', '/api/products', null, cash2)).status === 401);
check('الكلمة الجديدة بتشتغل', (await call('POST', '/api/auth/login', { username: 'cashier1', password: 'new-cashier-pass' })).status === 200);

lines.push('\n١٠) قفل المحاولات المتكررة');
for (let i = 0; i < 5; i++) await call('POST', '/api/auth/login', { username: 'cashier1', password: 'wrong-' + i });
const locked = await call('POST', '/api/auth/login', { username: 'cashier1', password: 'new-cashier-pass' });
check('بعد ٥ محاولات غلط => 429 too_many_attempts', locked.status === 429 && locked.data?.error?.code === 'too_many_attempts', `status=${locked.status}`);

lines.push('\n١١) وضع الديمو: زرع تلقائي على قاعدة فارغة، دخول، وحفظ البيانات عند إعادة التشغيل');
const DEMO_DB_FILE = '/tmp/pos-auth-demo-test.db';
const DEMO_PORT = 3315;
const DEMO_BASE = `http://127.0.0.1:${DEMO_PORT}`;
for (const f of [DEMO_DB_FILE, DEMO_DB_FILE + '-wal', DEMO_DB_FILE + '-shm']) { try { fs.unlinkSync(f); } catch { /* */ } }
let demoBootLog = '';
function startDemoServer() {
  const child = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
    cwd: ROOT,
    // من غير SEED_ON_EMPTY وفي production: POS_DEMO وحده لازم يزرع القاعدة الفارغة.
    env: { ...process.env, POS_DB: DEMO_DB_FILE, PORT: String(DEMO_PORT), POS_AUTH: '', POS_REQUIRE_AUTH: '1', POS_DEMO: '1',
           SEED_ON_EMPTY: '', NODE_ENV: 'production', POS_ALLOW_EPHEMERAL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => { demoBootLog += d; });
  child.stderr.on('data', (d) => { demoBootLog += d; });
  return child;
}
async function waitDemoUp() {
  for (let i = 0; i < 100; i++) { try { const r = await fetch(`${DEMO_BASE}/api/health`); if (r.ok) return true; } catch { /* */ } await sleep(150); }
  return false;
}
async function stopDemoServer(child) {
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  await Promise.race([exited, sleep(3000)]);
}
let demoServer = startDemoServer();
async function demoCall(method, p, body, cookie) {
  const res = await fetch(DEMO_BASE + p, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, setCookie: res.headers.get('set-cookie') };
}
const demoUp = await waitDemoUp();
check('سيرفر الديمو قام على قاعدة فارغة في production من غير SEED_ON_EMPTY', demoUp, demoBootLog.slice(-300));
if (demoUp) {
  const demoAnonMe = await demoCall('GET', '/api/auth/me');
  check('GET /api/auth/me في الديمو من غير جلسة => user=null وdemo=true',
    demoAnonMe.status === 200 && demoAnonMe.data?.user === null && demoAnonMe.data?.auth_required === true && demoAnonMe.data?.demo === true && !!demoAnonMe.data?.demo_note,
    `status=${demoAnonMe.status} data=${JSON.stringify(demoAnonMe.data)}`);
  const demoLogin = await demoCall('POST', '/api/auth/demo', {});
  const demoCookie = cookieOf(demoLogin);
  check('دخول الديمو نجح', demoLogin.status === 200 && demoLogin.data?.user?.username === 'demo', `status=${demoLogin.status}`);
  const demoMe = await demoCall('GET', '/api/auth/me', null, demoCookie);
  check('GET /api/auth/me بعد دخول الديمو بيرجع مستخدم الديمو',
    demoMe.status === 200 && demoMe.data?.user?.username === 'demo' && demoMe.data?.demo === true && demoMe.data?.auth_required === true,
    `status=${demoMe.status} data=${JSON.stringify(demoMe.data)}`);
  const demoUsers = await demoCall('GET', '/api/users', null, demoCookie);
  check('جلسة الديمو لسه ممنوعة من المستخدمين => 403', demoUsers.status === 403 && demoUsers.data?.error?.code === 'forbidden', `status=${demoUsers.status}`);
  const demoProducts = await demoCall('GET', '/api/products?snapshot=1', null, demoCookie);
  check('POS_DEMO زرع كتالوج الديمو تلقائيًا على القاعدة الفارغة',
    demoProducts.status === 200 && demoProducts.data?.count > 0 && demoProducts.data.products.length === demoProducts.data.count,
    `status=${demoProducts.status} count=${demoProducts.data?.count}`);
  check('كتالوج الديمو من غير عطارة أو شرائح وزن',
    demoProducts.data.products.every((p) => !('is_spice' in p) && !('tiers' in p)));
  const demoInventory = await demoCall('POST', '/api/inventory-counts', { note: 'جرد بعد زرع الديمو' }, demoCookie);
  check('الجرد بعد زرع الديمو مش 0/0',
    demoInventory.status === 200 && demoInventory.data?.inventory_count?.total_lines === demoProducts.data.count,
    `status=${demoInventory.status} total=${demoInventory.data?.inventory_count?.total_lines} products=${demoProducts.data?.count}`);

  // عدّل بيانات موجودة ثم أعد التشغيل: لا إعادة زرع ولا مسح.
  const seededCount = demoProducts.data.count;
  const markerId = demoProducts.data.products[0].id;
  await stopDemoServer(demoServer);
  const demoDb = new DatabaseSync(DEMO_DB_FILE);
  demoDb.prepare("UPDATE products SET name_ar = 'صنف محفوظ قبل إعادة التشغيل', stock_milli = 123000 WHERE id = ?").run(markerId);
  demoDb.prepare("INSERT INTO customers (name_ar, created_at) VALUES ('عميل محفوظ قبل إعادة التشغيل', ?)").run(new Date().toISOString());
  demoDb.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('shop_name', 'محل محفوظ')").run();
  const customersBeforeRestart = demoDb.prepare('SELECT COUNT(*) AS n FROM customers').get().n;
  demoDb.close();

  demoServer = startDemoServer();
  const demoRestartUp = await waitDemoUp();
  check('سيرفر الديمو قام بعد إعادة التشغيل على نفس القاعدة', demoRestartUp, demoBootLog.slice(-300));
  if (demoRestartUp) {
    const restartLogin = await demoCall('POST', '/api/auth/demo', {});
    const restartCookie = cookieOf(restartLogin);
    const restartProducts = await demoCall('GET', '/api/products?snapshot=1', null, restartCookie);
    const marker = restartProducts.data?.products?.find((p) => p.id === markerId);
    check('إعادة تشغيل الديمو ما زرعتش الكتالوج تاني',
      restartProducts.data?.count === seededCount,
      `before=${seededCount} after=${restartProducts.data?.count}`);
    check('إعادة تشغيل الديمو ما مسحتش تعديلات المنتجات',
      marker?.name_ar === 'صنف محفوظ قبل إعادة التشغيل' && marker?.stock_milli === 123000,
      JSON.stringify(marker));
    const restartDb = new DatabaseSync(DEMO_DB_FILE);
    const customersAfterRestart = restartDb.prepare('SELECT COUNT(*) AS n FROM customers').get().n;
    const markerCustomer = restartDb.prepare("SELECT name_ar FROM customers WHERE name_ar = 'عميل محفوظ قبل إعادة التشغيل'").get();
    const shopName = restartDb.prepare("SELECT value FROM settings WHERE key = 'shop_name'").get()?.value;
    restartDb.close();
    check('إعادة تشغيل الديمو ما مسحتش العملاء أو الإعدادات',
      customersAfterRestart === customersBeforeRestart && !!markerCustomer && shopName === 'محل محفوظ',
      `customers ${customersBeforeRestart}->${customersAfterRestart} shop=${shopName}`);
  }
}
await stopDemoServer(demoServer);

db.close();
server.kill('SIGTERM');
await sleep(200);
console.log(lines.join('\n'));
console.log('\n────────────────────────────────────────────────────');
console.log(`  نجح: ${pass}   فشل: ${fail}`);
console.log('────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
