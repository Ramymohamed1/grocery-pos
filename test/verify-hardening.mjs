// ============================================================================
//  اختبارات التصلّيب — كل فحص هنا بيفشل على 534fdf4 (قبل الإصلاحات) وينجح بعدها.
//  Usage: node --no-warnings test/verify-hardening.mjs
//
//  ١) الأرقام العربية-الهندية والممتدة بتتطبّع على كل حقل رقمي (مش بتترفض)
//  ٢) CSRF: content-type مش JSON => 415، وأصل مختلف => 403
//  ٣) throttle على Basic auth: 429 + retry hint، وكلمة السر الصح مش بتتقفل
//  ٤) 413 على كل مسار بيقرا body، من غير قطع الاتصال
//  ٥) idempotency متوازي على كل مسار بيغيّر حالة: صف واحد ونفس المُعرِّف
//  ٦) lost update بين تابين: بيع في تاب مايتمسحش لما التاني يحفظ
//  ٧) مسارات بايظة (null byte، ترميز غلط، traversal) بترجع 4xx والسيرفر عايش
// ============================================================================
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');

const AUTH_USER = 'admin';
const AUTH_PASS = 's3cret-hardening';
const AUTH_HEADER = 'Basic ' + Buffer.from(`${AUTH_USER}:${AUTH_PASS}`).toString('base64');
const badAuth = (cred) => 'Basic ' + Buffer.from(cred).toString('base64');

let pass = 0, fail = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  return ok;
}
const section = (t) => lines.push(`\n${t}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanDb(file) {
  for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(file + s); } catch { /* مفيش ملف قديم */ } }
}

async function startServer({ dbFile, port, env = {} }) {
  cleanDb(dbFile);
  const proc = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
    cwd: ROOT,
    env: {
      ...process.env, POS_DB: dbFile, PORT: String(port), POS_ALLOW_EPHEMERAL: '1',
      SEED_ON_EMPTY: '1', POS_AUTH: `${AUTH_USER}:${AUTH_PASS}`, ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  proc.stdout.on('data', () => {});
  proc.stderr.on('data', (d) => { stderr += String(d); });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 120; i++) {
    try { const r = await fetch(base + '/api/health'); if (r.ok) return { proc, base, dbFile, getStderr: () => stderr }; } catch { /* لسه */ }
    await sleep(150);
  }
  proc.kill('SIGKILL');
  throw new Error('السيرفر ماقامش: ' + stderr.slice(-400));
}

async function stopServer(srv) {
  if (!srv) return;
  srv.proc.kill('SIGTERM');
  await sleep(250);
}

function alive(srv) {
  return srv.proc.exitCode === null && srv.proc.signalCode === null;
}

/** طلب واحد — الهيدرز الافتراضية JSON + auth، وكل حاجة قابلة للتغيير */
async function call(srv, method, p, { body, raw, headers = {}, auth = AUTH_HEADER, json = true } = {}) {
  const h = { ...headers };
  if (auth) h.authorization = auth;
  const hasBody = body !== undefined || raw !== undefined;
  if (hasBody && json && !h['content-type']) h['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(srv.base + p, {
      method, headers: h,
      body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    return { status: 0, error: err.message, data: null, headers: new Headers(), text: '' };
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, headers: res.headers, text };
}
/**
 * طلب HTTP خام: الـfetch بيعمل normalize للـURL قبل ما يبعته، فمحاولات
 * الـtraversal لازم تتبعت على السلك بالحرف عشان نختبر السيرفر نفسه.
 */
function rawRequest(port, target, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const lines = [`${method} ${target} HTTP/1.1`, 'Host: 127.0.0.1', 'Connection: close'];
      for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
      sock.write(lines.join('\r\n') + '\r\n\r\n');
    });
    let out = '';
    sock.on('data', (d) => { out += d.toString('latin1'); });
    sock.on('close', () => {
      const m = /^HTTP\/1\.1 (\d{3})/.exec(out);
      resolve({ status: m ? Number(m[1]) : 0, text: out });
    });
    sock.on('error', () => resolve({ status: 0, text: '' }));
    setTimeout(() => { sock.destroy(); resolve({ status: 0, text: '' }); }, 5000);
  });
}

const get = (s, p, o) => call(s, 'GET', p, o);
const post = (s, p, o) => call(s, 'POST', p, o);
const put = (s, p, o) => call(s, 'PUT', p, o);
const del = (s, p, o) => call(s, 'DELETE', p, o);

function dbRows(file, sql, ...params) {
  const db = new DatabaseSync(file);
  try { return db.prepare(sql).all(...params); } finally { db.close(); }
}
function dbOne(file, sql, ...params) {
  const rows = dbRows(file, sql, ...params);
  return rows[0];
}

const DB = '/tmp/pos-hardening-test.db';
const PORT = 3312;

const srv = await startServer({ dbFile: DB, port: PORT });

try {
  // ------------------------------------------------------------------------
  section('١) الـidempotency على فتح/إقفال الوردية + الأرقام العربية في نفس الطلب');
  {
    const [a, b] = await Promise.all([
      post(srv, '/api/shifts/open', { body: { opening_cash_piasters: '١٠٠٠٠', client_uuid: 'idem-shift-open' } }),
      post(srv, '/api/shifts/open', { body: { opening_cash_piasters: '١٠٠٠٠', client_uuid: 'idem-shift-open' } }),
    ]);
    check('فتح وردية بعُهدة عربية ١٠٠٠٠ => 200', a.status === 200 && a.data?.shift?.opening_cash_piasters === 10000,
      `status=${a.status} opening=${a.data?.shift?.opening_cash_piasters}`);
    check('طلبين متوازيين بنفس المفتاح رجّعوا نفس الوردية', a.data?.shift?.id === b.data?.shift?.id,
      `${a.data?.shift?.id} vs ${b.data?.shift?.id}`);
    const n = dbOne(DB, 'SELECT COUNT(*) AS n FROM shifts').n;
    check('وردية واحدة بس اتفتحت', n === 1, `rows=${n}`);

    const [c, d] = await Promise.all([
      post(srv, '/api/shifts/close', { body: { counted_cash_piasters: '١٠٠٠٠', client_uuid: 'idem-shift-close' } }),
      post(srv, '/api/shifts/close', { body: { counted_cash_piasters: '١٠٠٠٠', client_uuid: 'idem-shift-close' } }),
    ]);
    check('إقفال الوردية بالعدّ العربي ١٠٠٠٠ => 200', c.status === 200 && c.data?.shift?.counted_cash_piasters === 10000,
      `status=${c.status}`);
    check('إقفال متوازي بنفس المفتاح رجّع نفس الوردية', c.data?.shift?.id === d.data?.shift?.id);
    check('وردية واحدة بس اتقفلت', dbOne(DB, "SELECT COUNT(*) AS n FROM shifts WHERE status='closed'").n === 1);

    const open = await post(srv, '/api/shifts/open', { body: { opening_cash_piasters: 50000 } });
    check('وردية جديدة اتفتحت لباقي الفحوصات', open.status === 200 && open.data?.shift?.id === 2, `status=${open.status}`);
  }

  // ------------------------------------------------------------------------
  section('٢) الأرقام العربية-الهندية (٠-٩) والممتدة (۰-۹) بتتطبّع على كل حقل رقمي');
  {
    const sale = await post(srv, '/api/sales', {
      body: { client_uuid: 'digits-sale-1', payment_method: 'cash', tendered_piasters: '١٠٠٠٠', lines: [{ product_id: 1, qty_milli: '٥٠٠' }] },
    });
    check('كمية ٥٠٠ في البيع => 200 (كانت 400)', sale.status === 200, `status=${sale.status} ${JSON.stringify(sale.data?.error || '')}`);
    check('الكمية اتخزنت 500', sale.data?.sale?.lines?.[0]?.qty_milli === 500, `qty=${sale.data?.sale?.lines?.[0]?.qty_milli}`);
    check('المستلم ١٠٠٠٠ اتخزن 10000', sale.data?.sale?.tendered_piasters === 10000);

    const ext = await post(srv, '/api/sales', {
      body: { client_uuid: 'digits-sale-2', payment_method: 'cash', lines: [{ product_id: 1, qty_milli: '۵۰۰' }] },
    });
    check('الكمية الممتدة ۵۰۰ => 500', ext.status === 200 && ext.data?.sale?.lines?.[0]?.qty_milli === 500,
      `status=${ext.status}`);

    const prod = await post(srv, '/api/products', {
      body: { client_uuid: 'digits-product', name_ar: 'صنف أرقام عربية ٥ كيلو', unit: 'piece', purchase_price_piasters: '١٠٠', sale_price_piasters: '٢٠٠', stock_milli: '۵۰۰۰' },
    });
    check('صنف بأسعار عربية => 200 (كان 400)', prod.status === 200, `status=${prod.status} ${JSON.stringify(prod.data?.error || '')}`);
    check('سعر الشراء ١٠٠ => 100', prod.data?.product?.purchase_price_piasters === 100);
    check('سعر البيع ٢٠٠ => 200', prod.data?.product?.sale_price_piasters === 200);
    check('المخزون الممتد ۵۰۰۰ => 5000', prod.data?.product?.stock_milli === 5000);
    check('اسم الصنف النصي ما اتغيّرش', prod.data?.product?.name_ar === 'صنف أرقام عربية ٥ كيلو', prod.data?.product?.name_ar);

    const pid = prod.data?.product?.id;
    const adj = await post(srv, `/api/products/${pid}/adjust`, { body: { delta_milli: '٢٥٠', reason: 'جرد' } });
    check('تسوية +٢٥٠ => المخزون 5250', adj.status === 200 && adj.data?.product?.stock_milli === 5250, `stock=${adj.data?.product?.stock_milli}`);

    const page = await get(srv, '/api/products?page=%D9%A2&per_page=5');
    check('page=٢ في الكويري => صفحة 2', page.status === 200 && page.data?.page === 2, `status=${page.status} page=${page.data?.page}`);

    const byId = await get(srv, '/api/products/%D9%A1');
    check('مسار /api/products/١ => الصنف 1', byId.status === 200 && byId.data?.product?.id === 1, `status=${byId.status}`);

    const report = await get(srv, '/api/report/daily?date=%D9%A2%D9%A0%D9%A2%D9%A6-%D9%A1%D9%A2-%D9%A2%D9%A0');
    check('تاريخ عربي في الكويري => 2026-12-20', report.status === 200 && report.data?.day === '2026-12-20',
      `status=${report.status} day=${report.data?.day}`);

    const cust = await post(srv, '/api/customers', { body: { client_uuid: 'digits-customer', name_ar: 'عميل أرقام' } });
    const cid = cust.data?.customer?.id;
    const credit = await post(srv, '/api/sales', {
      body: { client_uuid: 'digits-credit', payment_method: 'credit', customer_id: cid, lines: [{ product_id: 1, qty_milli: 1000 }] },
    });
    const pay = await post(srv, `/api/customers/${cid}/payments`, { body: { client_uuid: 'digits-payment', amount_piasters: '٣٠٠٠' } });
    check('دفعة عربية ٣٠٠٠ اتخصمت 3000', pay.status === 200 && credit.status === 200
      && pay.data?.balance_piasters === credit.data.sale.total_piasters - 3000,
      `status=${pay.status} balance=${pay.data?.balance_piasters}`);

    const bool = await post(srv, '/api/products', {
      body: { name_ar: 'صنف بوليان عربي', unit: 'piece', purchase_price_piasters: 10, sale_price_piasters: 20, is_active: '١' },
    });
    check('بوليان "١" => 1', bool.status === 200 && bool.data?.product?.is_active === 1, `status=${bool.status}`);
  }

  // ------------------------------------------------------------------------
  section('٣) CSRF: content-type مش JSON => 415، وأصل مختلف => 403');
  {
    const salesBefore = dbOne(DB, 'SELECT COUNT(*) AS n FROM sales').n;
    const jsonBody = { payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }] };

    const plain = await post(srv, '/api/sales', { body: jsonBody, headers: { 'content-type': 'text/plain' }, json: false });
    check('POST text/plain => 415 unsupported_media_type',
      plain.status === 415 && plain.data?.error?.code === 'unsupported_media_type', `status=${plain.status} code=${plain.data?.error?.code}`);
    const form = await post(srv, '/api/sales', { body: jsonBody, headers: { 'content-type': 'application/x-www-form-urlencoded' }, json: false });
    check('POST form-urlencoded => 415', form.status === 415 && form.data?.error?.code === 'unsupported_media_type', `status=${form.status}`);
    check('مفيش فاتورة اتسجلت من الطلبات المرفوضة', dbOne(DB, 'SELECT COUNT(*) AS n FROM sales').n === salesBefore);

    const cross = await post(srv, '/api/sales', { body: jsonBody, headers: { origin: 'https://evil.example' } });
    check('POST بـOrigin مختلف => 403 cross_origin',
      cross.status === 403 && cross.data?.error?.code === 'cross_origin', `status=${cross.status} code=${cross.data?.error?.code}`);
    const nullOrigin = await post(srv, '/api/sales', { body: jsonBody, headers: { origin: 'null' } });
    check('POST بـOrigin: null => 403', nullOrigin.status === 403 && nullOrigin.data?.error?.code === 'cross_origin', `status=${nullOrigin.status}`);
    const crossSite = await post(srv, '/api/sales', { body: jsonBody, headers: { 'sec-fetch-site': 'cross-site' } });
    check('POST بـSec-Fetch-Site: cross-site => 403', crossSite.status === 403 && crossSite.data?.error?.code === 'cross_origin', `status=${crossSite.status}`);
    check('مفيش فاتورة اتسجلت من أصل تاني', dbOne(DB, 'SELECT COUNT(*) AS n FROM sales').n === salesBefore);

    const sameOrigin = await post(srv, '/api/sales', {
      body: { client_uuid: 'csrf-same-origin', ...jsonBody },
      headers: { origin: srv.base },
    });
    check('POST من نفس الأصل => 200', sameOrigin.status === 200 && sameOrigin.data?.sale?.id > 0,
      `status=${sameOrigin.status} ${JSON.stringify(sameOrigin.data?.error || '')}`);
    const readCross = await get(srv, '/api/state', { headers: { origin: 'https://evil.example' } });
    check('GET من أصل تاني لسه شغال (القراءة مش بتتغير)', readCross.status === 200);
  }

  // ------------------------------------------------------------------------
  section('٤) idempotency متوازي على كل مسار بيغيّر حالة');
  {
    // POST /api/products
    const prodBody = {
      client_uuid: 'idem-product-create', name_ar: 'صنف تكرار متوازي', unit: 'piece',
      purchase_price_piasters: 1000, sale_price_piasters: 1500, stock_milli: 3000,
    };
    const [p1, p2] = await Promise.all([post(srv, '/api/products', { body: prodBody }), post(srv, '/api/products', { body: prodBody })]);
    const pid = p1.data?.product?.id;
    check('POST /api/products: الطلبين 200', p1.status === 200 && p2.status === 200, `${p1.status}/${p2.status}`);
    check('POST /api/products: نفس رقم الصنف', pid > 0 && pid === p2.data?.product?.id, `${pid} vs ${p2.data?.product?.id}`);
    check('POST /api/products: صف واحد بس', dbOne(DB, 'SELECT COUNT(*) AS n FROM products WHERE name_ar = ?', 'صنف تكرار متوازي').n === 1);

    // PUT /api/products/:id — تغيير سعر (بيسجل صف في price_history)
    const putBody = {
      client_uuid: 'idem-product-put', name_ar: 'صنف تكرار متوازي', unit: 'piece',
      purchase_price_piasters: 1000, sale_price_piasters: 1800, stock_milli: 3000,
    };
    const [u1, u2] = await Promise.all([
      put(srv, `/api/products/${pid}`, { body: putBody }),
      put(srv, `/api/products/${pid}`, { body: putBody }),
    ]);
    check('PUT /api/products/:id: الطلبين 200', u1.status === 200 && u2.status === 200, `${u1.status}/${u2.status}`);
    check('PUT /api/products/:id: نفس السعر في الردين', u1.data?.product?.sale_price_piasters === 1800 && u2.data?.product?.sale_price_piasters === 1800);
    check('PUT /api/products/:id: تغيير سعر واحد بس في السجل',
      dbOne(DB, 'SELECT COUNT(*) AS n FROM price_history WHERE product_id = ?', pid).n === 1);

    // POST /api/products/:id/adjust
    const adjBody = { client_uuid: 'idem-adjust', delta_milli: 700, reason: 'تسوية تكرار متوازي' };
    const [a1, a2] = await Promise.all([
      post(srv, `/api/products/${pid}/adjust`, { body: adjBody }),
      post(srv, `/api/products/${pid}/adjust`, { body: adjBody }),
    ]);
    check('POST adjust: الطلبين 200', a1.status === 200 && a2.status === 200, `${a1.status}/${a2.status}`);
    check('POST adjust: تسوية واحدة بس اتسجلت',
      dbOne(DB, "SELECT COUNT(*) AS n FROM stock_adjustments WHERE reason = 'تسوية تكرار متوازي'").n === 1);
    check('POST adjust: المخزون زاد مرة واحدة', dbOne(DB, 'SELECT stock_milli FROM products WHERE id = ?', pid).stock_milli === 3700,
      `stock=${dbOne(DB, 'SELECT stock_milli FROM products WHERE id = ?', pid).stock_milli}`);

    // POST /api/customers
    const custBody = { client_uuid: 'idem-customer', name_ar: 'عميل تكرار متوازي' };
    const [c1, c2] = await Promise.all([post(srv, '/api/customers', { body: custBody }), post(srv, '/api/customers', { body: custBody })]);
    const cid = c1.data?.customer?.id;
    check('POST /api/customers: نفس رقم العميل', c1.status === 200 && cid === c2.data?.customer?.id, `${cid} vs ${c2.data?.customer?.id}`);
    check('POST /api/customers: صف واحد بس', dbOne(DB, 'SELECT COUNT(*) AS n FROM customers WHERE name_ar = ?', 'عميل تكرار متوازي').n === 1);

    // بيع آجل عشان العميل يبقى عليه رصيد، وبعدها دفعة متوازية
    await post(srv, '/api/sales', { body: { client_uuid: 'idem-credit-sale', payment_method: 'credit', customer_id: cid, lines: [{ product_id: 1, qty_milli: 2000 }] } });
    const payBody = { client_uuid: 'idem-payment', amount_piasters: 5000 };
    const [pay1, pay2] = await Promise.all([
      post(srv, `/api/customers/${cid}/payments`, { body: payBody }),
      post(srv, `/api/customers/${cid}/payments`, { body: payBody }),
    ]);
    check('POST payments: الطلبين 200', pay1.status === 200 && pay2.status === 200, `${pay1.status}/${pay2.status}`);
    check('POST payments: دفعة واحدة بس', dbOne(DB, 'SELECT COUNT(*) AS n FROM customer_payments WHERE customer_id = ?', cid).n === 1);
    check('POST payments: الرصيد اتخصم مرة واحدة', pay1.data?.balance_piasters === pay2.data?.balance_piasters);

    // POST /api/sales
    const saleBody = { client_uuid: 'idem-sale', payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }] };
    const [s1, s2] = await Promise.all([post(srv, '/api/sales', { body: saleBody }), post(srv, '/api/sales', { body: saleBody })]);
    check('POST /api/sales: نفس رقم الفاتورة', s1.status === 200 && s1.data?.sale?.id === s2.data?.sale?.id,
      `${s1.data?.sale?.id} vs ${s2.data?.sale?.id}`);
    check('POST /api/sales: صف واحد بس', dbOne(DB, "SELECT COUNT(*) AS n FROM sales WHERE client_uuid = 'idem-sale'").n === 1);

    // POST /api/returns
    const retBody = { client_uuid: 'idem-return', refund_method: 'cash', lines: [{ product_id: 1, qty_milli: 200, reason: 'عيب' }] };
    const [r1, r2] = await Promise.all([post(srv, '/api/returns', { body: retBody }), post(srv, '/api/returns', { body: retBody })]);
    check('POST /api/returns: نفس رقم المرتجع', r1.status === 200 && r1.data?.return?.id === r2.data?.return?.id,
      `${r1.data?.return?.id} vs ${r2.data?.return?.id}`);
    check('POST /api/returns: صف واحد بس', dbOne(DB, "SELECT COUNT(*) AS n FROM returns WHERE client_uuid = 'idem-return'").n === 1);

    // PUT /api/settings
    const setBody = { client_uuid: 'idem-settings', shop_name: 'بقالة التصلّيب' };
    const [st1, st2] = await Promise.all([put(srv, '/api/settings', { body: setBody }), put(srv, '/api/settings', { body: setBody })]);
    check('PUT /api/settings: الطلبين 200', st1.status === 200 && st2.status === 200, `${st1.status}/${st2.status}`);
    check('PUT /api/settings: نفس الإعدادات في الردين',
      JSON.stringify(st1.data?.settings) === JSON.stringify(st2.data?.settings));
    check('PUT /api/settings: الإعادة متعلّمة deduplicated', st2.data?.deduplicated === true);
    check('PUT /api/settings: صف إعداد واحد', dbOne(DB, "SELECT COUNT(*) AS n FROM settings WHERE key = 'shop_name'").n === 1);

    // DELETE /api/products/:id بمفتاح في الهيدر (المسار ملهوش body)
    const throwaway = await post(srv, '/api/products', {
      body: { client_uuid: 'idem-delete-create', name_ar: 'صنف هيتحذف متوازي', unit: 'piece', purchase_price_piasters: 10, sale_price_piasters: 20 },
    });
    const did = throwaway.data?.product?.id;
    const [d1, d2] = await Promise.all([
      del(srv, `/api/products/${did}`, { headers: { 'idempotency-key': 'idem-delete' } }),
      del(srv, `/api/products/${did}`, { headers: { 'idempotency-key': 'idem-delete' } }),
    ]);
    check('DELETE /api/products/:id: الطلبين 200', d1.status === 200 && d2.status === 200, `${d1.status}/${d2.status}`);
    check('DELETE /api/products/:id: نفس المُعرِّف', d1.data?.product_id === did && d2.data?.product_id === did);
    check('DELETE /api/products/:id: أثر حذف واحد', dbOne(DB, 'SELECT COUNT(*) AS n FROM product_tombstones WHERE product_id = ?', did).n === 1);

    // مفتاح واحد على مسارين مختلفين => 409 واضح
    const reused = await post(srv, '/api/customers', { body: { client_uuid: 'idem-sale', name_ar: 'عميل بمفتاح مستعمل' } });
    check('نفس المفتاح على مسار تاني => 409 idempotency_key_reused',
      reused.status === 409 && reused.data?.error?.code === 'idempotency_key_reused', `status=${reused.status}`);
  }

  // ------------------------------------------------------------------------
  section('٥) تابين: بيع في تاب مايتمسحش لما التاني يحفظ (lost update)');
  {
    const target = 1;
    const tabA = (await get(srv, `/api/products/${target}`)).data.product;
    const tabB = (await get(srv, `/api/products/${target}`)).data.product;
    check('التابين قرأوا نفس المخزون', tabA.stock_milli === tabB.stock_milli, `${tabA.stock_milli} vs ${tabB.stock_milli}`);

    const sold = await post(srv, '/api/sales', { body: { client_uuid: 'lost-update-sale', payment_method: 'cash', lines: [{ product_id: target, qty_milli: 1000 }] } });
    const afterSale = dbOne(DB, 'SELECT stock_milli FROM products WHERE id = ?', target).stock_milli;
    check('البيع في تاب أ نقّص المخزون', sold.status === 200 && afterSale === tabA.stock_milli - 1000, `${tabA.stock_milli} -> ${afterSale}`);

    const stalePut = await put(srv, `/api/products/${target}`, {
      body: {
        name_ar: tabB.name_ar, barcode: tabB.barcode, unit: tabB.unit,
        purchase_price_piasters: tabB.purchase_price_piasters, sale_price_piasters: tabB.sale_price_piasters,
        stock_milli: tabB.stock_milli, min_stock_milli: tabB.min_stock_milli,
        tracks_serial: tabB.tracks_serial, warranty_months: tabB.warranty_months, is_spice: tabB.is_spice, is_active: tabB.is_active,
      },
    });
    check('حفظ تاب ب برقم المخزون القديم => 409 stock_requires_adjustment',
      stalePut.status === 409 && stalePut.data?.error?.code === 'stock_requires_adjustment', `status=${stalePut.status}`);
    check('المخزون ماتمسحش بالبيع', dbOne(DB, 'SELECT stock_milli FROM products WHERE id = ?', target).stock_milli === afterSale,
      `stock=${dbOne(DB, 'SELECT stock_milli FROM products WHERE id = ?', target).stock_milli}`);

    const uiPut = await put(srv, `/api/products/${target}`, {
      body: {
        name_ar: tabB.name_ar, barcode: tabB.barcode, unit: tabB.unit,
        purchase_price_piasters: tabB.purchase_price_piasters, sale_price_piasters: tabB.sale_price_piasters,
        min_stock_milli: tabB.min_stock_milli, tracks_serial: tabB.tracks_serial,
        warranty_months: tabB.warranty_months, is_spice: tabB.is_spice, is_active: tabB.is_active,
      },
    });
    check('حفظ تاب ب من غير حقل المخزون (زي الواجهة) => 200', uiPut.status === 200, `status=${uiPut.status}`);
    check('المخزون فضل صح بعد الحفظ', uiPut.data?.product?.stock_milli === afterSale, `stock=${uiPut.data?.product?.stock_milli}`);

    const staleAdjust = await post(srv, `/api/products/${target}/adjust`, {
      body: { delta_milli: 2000, reason: 'جرد من تاب قديم', expected_stock_milli: tabB.stock_milli },
    });
    check('تسوية مبنية على قراءة قديمة => 409 stock_changed',
      staleAdjust.status === 409 && staleAdjust.data?.error?.code === 'stock_changed', `status=${staleAdjust.status}`);
    check('التسوية القديمة ماتنفذتش', dbOne(DB, 'SELECT stock_milli FROM products WHERE id = ?', target).stock_milli === afterSale);

    const freshAdjust = await post(srv, `/api/products/${target}/adjust`, {
      body: { delta_milli: 2000, reason: 'جرد بعد تحديث', expected_stock_milli: afterSale },
    });
    check('تسوية على القراءة المحدّثة => 200', freshAdjust.status === 200 && freshAdjust.data?.product?.stock_milli === afterSale + 2000,
      `status=${freshAdjust.status} stock=${freshAdjust.data?.product?.stock_milli}`);
  }

  // ------------------------------------------------------------------------
  section('٦) 413 على كل مسار بيقرا body (من غير قطع الاتصال)');
  {
    const big = (pad) => JSON.stringify({ pad: 'A'.repeat(pad) });
    const routes = [
      ['POST', '/api/sales', 'بيع'],
      ['POST', '/api/returns', 'مرتجع'],
      ['POST', '/api/products', 'إضافة صنف'],
      ['PUT', '/api/products/1', 'تعديل صنف'],
      ['POST', '/api/products/1/adjust', 'تسوية مخزون'],
      ['POST', '/api/customers', 'إضافة عميل'],
      ['POST', '/api/customers/1/payments', 'دفعة'],
      ['POST', '/api/shifts/open', 'فتح وردية'],
      ['POST', '/api/shifts/close', 'إقفال وردية'],
      ['PUT', '/api/settings', 'إعدادات'],
    ];
    for (const [method, route, label] of routes) {
      const small = await call(srv, method, route, { raw: big(3 * 1024 * 1024) });
      check(`${label} (${method} ${route}): 3MB => 413 too_large`,
        small.status === 413 && small.data?.error?.code === 'too_large', `status=${small.status} err=${small.error || ''}`);
      const huge = await call(srv, method, route, { raw: big(11 * 1024 * 1024) });
      check(`${label}: 11MB => 413 مش ECONNRESET`,
        huge.status === 413 && huge.data?.error?.code === 'too_large', `status=${huge.status} err=${huge.error || ''}`);
    }
    check('السيرفر عايش بعد كل الطلبات الكبيرة', alive(srv) && (await get(srv, '/api/health')).status === 200);
    const envelope = await call(srv, 'POST', '/api/sales', { raw: big(3 * 1024 * 1024) });
    check('413 بيرجع JSON + content-type json',
      String(envelope.headers.get('content-type') || '').includes('application/json') && typeof envelope.data?.error?.message === 'string');
  }

  // ------------------------------------------------------------------------
  section('٧) مسارات بايظة: 4xx والسيرفر عايش');
  {
    const cases = [
      '/%00', '/api/products/%00', '/%E0%A4%A', '/api/products/%E0%A4%A', '/%', '/%zz',
      '/api/products/%', '/api/products/%zz', '/%C0%80', '/api/products/%C0%80',
      '/api/products/..%2f..%2fsrc',
      '/api/products/' + 'A'.repeat(4000), '/api/products/barcode/' + 'B'.repeat(5000),
      '/api/products?page=%00', '/api/products?page=%zz', '/api/report/daily?date=%00',
      '/api/products/barcode/%00',
    ];
    let bad = [];
    for (const c of cases) {
      const r = await get(srv, c);
      if (!(r.status >= 400 && r.status < 500)) bad.push(`${c.slice(0, 40)} => ${r.status || r.error}`);
    }
    check(`${cases.length} مسار بايظ كلهم 4xx`, bad.length === 0, bad.join(' | '));

    const traversal = ['/../src/server.mjs', '/%2e%2e/%2e%2e/etc/passwd', '/%252e%252e/etc/passwd', '/..%5c..%5csrc/server.mjs', '/public/../src/server.mjs'];
    const traversalBad = [];
    for (const t of traversal) {
      const r = await rawRequest(PORT, t);
      if (!(r.status >= 400 && r.status < 500)) traversalBad.push(`${t} => ${r.status}`);
      if (r.text.includes('node:http') || r.text.includes('createServer')) traversalBad.push(`${t} => سرّب كود`);
    }
    check(`${traversal.length} محاولة خروج من public/ كلها 4xx`, traversalBad.length === 0, traversalBad.join(' | '));
    // كويري فيه %00 على حقل المسار مش بيقراه: بيتجاهل ويرجع 200 عادي (مش تسريب)
    const ignored = await get(srv, '/api/sales?x=%00');
    check('كويري زيادة فيه %00 بيتجاهل => 200 عادي', ignored.status === 200 && Array.isArray(ignored.data?.sales));
    check('السيرفر عايش بعد المسارات البايظة', alive(srv) && (await get(srv, '/api/health')).status === 200);
  }

  // ------------------------------------------------------------------------
  section('٨) throttle على Basic auth: قفل + استرجاع، وكلمة السر الصح مش بتتقفل');
  {
    const throttled = await startServer({
      dbFile: '/tmp/pos-hardening-throttle.db', port: 3313,
      env: { POS_AUTH_MAX_ATTEMPTS: '3', POS_AUTH_LOCKOUT_SECONDS: '2' },
    });
    try {
      const ok0 = await get(throttled, '/api/state');
      check('كلمة السر الصح قبل أي محاولة => 200', ok0.status === 200);

      const statuses = [];
      for (let i = 0; i < 3; i++) {
        const r = await get(throttled, '/api/state', { auth: badAuth(`admin:wrong-${i}`) });
        statuses.push(r.status);
      }
      check('أول ٣ محاولات غلط => 401', statuses.join(',') === '401,401,401', statuses.join(','));

      const locked = await get(throttled, '/api/state', { auth: badAuth('admin:wrong-again') });
      check('المحاولة الرابعة => 429 too_many_attempts',
        locked.status === 429 && locked.data?.error?.code === 'too_many_attempts', `status=${locked.status} code=${locked.data?.error?.code}`);
      check('429 بيرجع retry-after و retry_after_seconds',
        Number(locked.headers.get('retry-after')) > 0 && locked.data?.error?.retry_after_seconds > 0,
        `retry-after=${locked.headers.get('retry-after')}`);

      const correctDuringLock = await get(throttled, '/api/state');
      check('كلمة السر الصح مش بتتقفل بسبب محاولات بيانات تانية => 200', correctDuringLock.status === 200,
        `status=${correctDuringLock.status}`);

      await sleep(2300);
      const afterWindow = await get(throttled, '/api/state', { auth: badAuth('admin:still-wrong') });
      check('بعد نافذة القفل المحاولة الغلط بترجع 401 تاني (استرجاع)', afterWindow.status === 401, `status=${afterWindow.status}`);
      const correctAfter = await get(throttled, '/api/state');
      check('وبعد القفل كلمة السر الصح شغالة', correctAfter.status === 200);
    } finally {
      await stopServer(throttled);
    }

    // قفل بيانات الاعتماد نفسها (مش الـIP بس)
    const cred = await startServer({
      dbFile: '/tmp/pos-hardening-cred.db', port: 3314,
      env: { POS_AUTH_MAX_ATTEMPTS: '2', POS_AUTH_LOCKOUT_SECONDS: '30' },
    });
    try {
      const sameWrong = badAuth('admin:one-wrong-password');
      const r1 = await get(cred, '/api/state', { auth: sameWrong });
      const r2 = await get(cred, '/api/state', { auth: sameWrong });
      const r3 = await get(cred, '/api/state', { auth: sameWrong });
      check('نفس بيانات الاعتماد الغلط: 401 ثم 401 ثم 429',
        r1.status === 401 && r2.status === 401 && r3.status === 429, `${r1.status},${r2.status},${r3.status}`);
      const good = await get(cred, '/api/state');
      check('كلمة السر الصح لسه بتعدي والقفل على بيانات تانية', good.status === 200, `status=${good.status}`);
      const otherWrong = await get(cred, '/api/state', { auth: badAuth('admin:another-wrong') });
      check('بيانات اعتماد غلط تانية بترجع 429 برضه (قفل الـIP)', otherWrong.status === 429, `status=${otherWrong.status}`);
    } finally {
      await stopServer(cred);
    }
  }
} finally {
  await stopServer(srv);
}

console.log(lines.join('\n'));
console.log('\n────────────────────────────────────────────────────');
console.log(`  نجح: ${pass}   فشل: ${fail}`);
console.log('────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
