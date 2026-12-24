// ============================================================================
//  نظام كاشير البقالة — HTTP API + static file server (zero dependencies)
//  Run:  node src/server.mjs        (or: npm start)
// ============================================================================
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

import { openDb, tx, all, get, run, nextProductId, reserveDeletedProductId, ensureNameSearch,
         registerBoot, metaState, SCHEMA_VERSION } from './db.mjs';
import { nowIso, cairoDayRange, todayCairo, fmtCairo, TZ } from './time.mjs';
import { seedIfEmpty } from './seed.mjs';
import { uploadBackup, offsiteConfig } from './offsite.mjs';
import { hashPassword, verifyPassword, createSession, sessionUser, destroySession, purgeExpiredSessions,
         roleCan, ROLES, loginBlocked, noteLoginFailure, clearLoginFailures, audit } from './auth.mjs';
import { normalize_ar, searchTokens, NORMALIZER_VERSION, toAsciiDigits, toAsciiNumber } from './normalize.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const DB_FILE = process.env.POS_DB || path.join(ROOT, 'data', 'pos.db');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const AUTH = process.env.POS_AUTH || ''; // "user:pass" to require Basic auth
// حد المحاولات الفاشلة ومدّة القفل — قيم قابلة للتظبيط عشان الاختبارات والطوارئ
const AUTH_MAX_ATTEMPTS = Math.max(1, Number(process.env.POS_AUTH_MAX_ATTEMPTS || 5) || 5);
const AUTH_LOCKOUT_SECONDS = Math.max(1, Number(process.env.POS_AUTH_LOCKOUT_SECONDS || 900) || 900);
const AUTH_LOCKOUT_MS = AUTH_LOCKOUT_SECONDS * 1000;
// حد جسم الطلب: ٢ ميجابايت، وفوقه 413 بكود too_large على كل مسار بيقرا body
const BODY_LIMIT = 2 * 1024 * 1024;
// الميثودات اللي بتغيّر حالة — عليها فحص CSRF وidempotency
const STATE_CHANGING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// --- الإقلاع: فحص المسار والماونت، منع الزرع الصامت، وتسجيل الـmeta ---------
const DATA_DIR = process.env.POS_DATA_DIR || '/var/data';
const IS_PROD = process.env.NODE_ENV === 'production';
const ALLOW_EPHEMERAL = process.env.POS_ALLOW_EPHEMERAL === '1';
// وضع الديمو: نسخة بتتفرج عليها، مش محل شغال. لازم يتقال صريح في الشاشة،
// والبيانات بتتصفّر كل مدة — قبل التصفير بناخد نسخة، فمفيش حاجة بتضيع بلا رجعة.
const DEMO = process.env.POS_DEMO === '1';
// 0 = مفيش تصفير تلقائي (الافتراضي): مفيش داتا بتتمسح من غير طلب صريح من المدير
const DEMO_RESET_HOURS = Math.max(0, Number(process.env.POS_DEMO_RESET_HOURS || 0));
const DEMO_NOTE = DEMO_RESET_HOURS
  ? `نسخة تجريبية: البيانات بتتصفّر كل ${DEMO_RESET_HOURS} ساعة، ومش بيانات محل حقيقي.`
  : 'نسخة تجريبية للتجربة بس: مش بيانات محل حقيقي، ومفيش دفع حقيقي.';
const DB_ENV = (process.env.POS_DB || '').trim();
const DB_ABS = path.resolve(DB_ENV || path.join(ROOT, 'data', 'pos.db'));

/** خروج واضح بكود خطأ معروف — مفيش تشغيل نص-نص */
function fatal(code, lines, exitCode = 78) {
  console.error(`\n❌ ${code}`);
  for (const l of lines) console.error(`   ${l}`);
  console.error(JSON.stringify({ error: code }));
  process.exit(exitCode);
}

function mountInfo() {
  const dir = path.dirname(DB_ABS);
  const dirExists = fs.existsSync(dir);
  const probe = dirExists ? dir : path.dirname(dir);
  let dev = null;
  let rootDev = null;
  try { dev = fs.statSync(probe).dev; } catch { /* المسار مش موجود */ }
  try { rootDev = fs.statSync('/').dev; } catch { /* مش متوقع */ }
  return {
    dir,
    dir_exists: dirExists,
    device: dev,
    root_device: rootDev,
    same_device_as_root: dev != null && rootDev != null && dev === rootDev,
    inside_data_dir: DB_ABS === DATA_DIR || DB_ABS.startsWith(DATA_DIR + path.sep),
  };
}

const mount = mountInfo();

if (!DB_ENV && !ALLOW_EPHEMERAL) {
  fatal('db_path_missing', [
    'POS_DB مش متظبط — مفيش مسار داتابيز صريح.',
    'ظبط POS_DB على ملف جوّه القرص الدائم (مثلاً /var/data/pos.db).',
    'لو ده تشغيل محلي مؤقت: POS_ALLOW_EPHEMERAL=1.',
  ]);
}
if (mount.same_device_as_root && !ALLOW_EPHEMERAL) {
  fatal('db_path_not_persistent', [
    `فولدر الداتابيز (${mount.dir}) على نفس جهاز الجذر (st_dev=${mount.device}) — يعني مساحة مؤقتة بتتمسح.`,
    `المسار المطلوب يكون جوّه القرص الدائم: ${DATA_DIR}`,
    'لو ده تشغيل محلي مؤقت: POS_ALLOW_EPHEMERAL=1.',
  ]);
}

console.log(`      قاعدة البيانات: ${DB_ABS}`);
console.log(`      القرص الدائم:   ${DATA_DIR} — ${mount.inside_data_dir ? 'المسار جوّاه ✅' : 'المسار برّه ⚠️'}`);
if (mount.same_device_as_root) {
  console.warn('      ⚠️  الداتا على نفس جهاز الجذر — أي إعادة تشغيل أو نشر هتمسح الفواتير (مسموح بـPOS_ALLOW_EPHEMERAL=1)');
}
if (!mount.dir_exists) {
  console.warn(`      ⚠️  الفولدر ${mount.dir} مش موجود — هيتعمل جديد، ومحتواه مش مضمون`);
}

const db = openDb(DB_FILE);
const isEmpty = get(db, 'SELECT COUNT(*) AS n FROM products').n === 0;
const seedAllowed = process.env.SEED_ON_EMPTY === '1';   // الاسم الوحيد المعتمد
let seedResult = { seeded: false, products: 0 };

if (isEmpty) {
  if (seedAllowed && IS_PROD) {
    fatal('db_empty_seed_not_allowed', [
      'SEED_ON_EMPTY=1 مرفوض في الإنتاج — القاعدة فاضية ومش هنزرع داتا تجريبية.',
      `المسار: ${DB_ABS}`,
    ]);
  }
  if (seedAllowed) {
    seedResult = seedIfEmpty(db);
    console.log(`      تم تجهيز محل تجريبي: ${seedResult.products ?? ''} صنف (SEED_ON_EMPTY=1)`);
    console.warn('      ⚠️  الزرع الأول خلص — شيل SEED_ON_EMPTY واعمل ديبلوي تاني. لو فضل متظبط، أي قرص يتمسح هيعيد الزرع في صمت.');
  } else if (IS_PROD) {
    fatal('db_empty_seed_not_allowed', [
      'قاعدة البيانات فاضية في الإنتاج — مفيش منتجات خالص.',
      `المسار: ${DB_ABS} | القرص الدائم: ${DATA_DIR}`,
      'الزرع التلقائي متوقف بقصد. راجع القرص أو ارفع نسخة داتا حقيقية.',
    ]);
  } else {
    console.warn('      ⚠️  القاعدة فاضية ومفيش SEED_ON_EMPTY=1 — الشغل هيبدأ من غير بيانات تجريبية.');
  }
}
// الزرع بيحصل بعد الميجريشن — نتأكد إن name_search مبني على النسخة الحالية
ensureNameSearch(db);

// لو العلم لسه متظبط على قاعدة فيها داتا: تحذير كل إقلاع (مش بنزرع، بس الخطر قايم)
if (seedAllowed && !isEmpty) {
  console.warn('      ⚠️  SEED_ON_EMPTY لسه متظبط والقاعدة فيها داتا — شيله. أي قرص يتمسح هيعيد الزرع في صمت.');
}

// تسجيل الإقلاع + طبع عدد الصفوف
const boot = registerBoot(db);
const counts = {
  products: get(db, 'SELECT COUNT(*) AS n FROM products').n,
  customers: get(db, 'SELECT COUNT(*) AS n FROM customers').n,
  sales: get(db, 'SELECT COUNT(*) AS n FROM sales').n,
  returns: get(db, 'SELECT COUNT(*) AS n FROM returns').n,
};
const STARTED_AT = Date.now();
console.log(`      صفوف: ${counts.products} صنف · ${counts.customers} عميل · ${counts.sales} فاتورة · ${counts.returns} مرتجع`);
console.log(`      db_id: ${boot.db_id} · إقلاع #${boot.boot_count} · أول تشغيل: ${boot.first_boot_at}`);

// ---------------------------------------------------------------------------
// errors + tiny helpers
// ---------------------------------------------------------------------------
class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (code, message) => new ApiError(400, code, message);

/**
 * الحقول الرقمية بتتطبّع على حدود الـAPI: "٥٠٠" و"۵۰۰" بيبقوا 500،
 * بدل ما يترفضوا بـ400. نفس سلوك تطبيق الأسنان.
 */
function needInt(value, field, { min = null, max = null } = {}) {
  let n = value;
  if (typeof n === 'string') {
    const normalized = toAsciiNumber(n).trim();
    // أرقام عشرية بس: Number('0x10') = 16 وNumber('1e3') = 1000 كانوا بيعدّوا
    if (normalized !== '' && !/^[+-]?\d+$/.test(normalized)) {
      throw bad('invalid_' + field, `قيمة غير صحيحة في الحقل: ${field}`);
    }
    if (normalized !== '') n = Number(normalized);
  }
  if (typeof n !== 'number' || !Number.isFinite(n) || !Number.isInteger(n)) {
    throw bad('invalid_' + field, `قيمة غير صحيحة في الحقل: ${field}`);
  }
  if (min !== null && n < min) throw bad('invalid_' + field, `القيمة أصغر من المسموح في الحقل: ${field}`);
  if (max !== null && n > max) throw bad('invalid_' + field, `القيمة أكبر من المسموح في الحقل: ${field}`);
  return n;
}

/** بوليان صريح: "false" النصية مكانتش تتحوّل لـ1 بالغلط */
function needBool(value, field) {
  const v = typeof value === 'string' ? toAsciiNumber(value).trim() : value;
  if (v === true || v === 1 || v === '1' || v === 'true') return 1;
  if (v === false || v === 0 || v === '0' || v === 'false') return 0;
  throw bad('invalid_' + field, `قيمة غير صحيحة في الحقل: ${field}`);
}

/** تاريخ يوم بصيغة YYYY-MM-DD وبس — "notadate" و2026-13-45 كانوا بيوصلوا للـDate ويرموا 500 */
function needDate(value) {
  if (value == null || String(value).trim() === '') return null;
  const s = toAsciiNumber(String(value)).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad('invalid_date', 'التاريخ لازم يكون بالشكل YYYY-MM-DD.');
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) {
    throw bad('invalid_date', 'التاريخ غير موجود في التقويم.');
  }
  return s;
}

function needText(value, field, { max = 200 } = {}) {
  const s = value == null ? '' : String(value).trim();
  if (!s) throw bad('missing_' + field, `الحقل مطلوب: ${field}`);
  if (s.length > max) throw bad('invalid_' + field, `النص طويل جدًا في الحقل: ${field}`);
  return s;
}

function mapSqliteError(err) {
  const msg = String(err && err.message || '');
  if (msg.includes('shift_not_open')) return new ApiError(409, 'shift_not_open', 'الوردية مقفولة. افتح وردية الأول قبل البيع.');
  if (msg.includes('insufficient_stock')) return new ApiError(409, 'insufficient_stock', 'الكمية المطلوبة أكبر من المخزون المتاح.');
  if (msg.includes('return_exceeds_sold')) return new ApiError(409, 'return_exceeds_sold', 'المرتجع أكبر من الكمية المباعة من الصنف.');
  if (msg.includes('credit_needs_customer')) return new ApiError(400, 'credit_needs_customer', 'البيع الآجل لازم يكون باسم عميل.');
  if (msg.includes('UNIQUE constraint failed: sales.client_uuid')) return new ApiError(409, 'duplicate_sale', 'الفاتورة مسجلة بالفعل.');
  if (msg.includes('UNIQUE constraint failed: sale_line_serials.serial')) {
    return new ApiError(409, 'serial_already_sold', 'السيريال ده متسجل على فاتورة قبل كده.');
  }
  if (msg.includes('UNIQUE constraint failed: products.barcode')) return new ApiError(409, 'duplicate_barcode', 'الباركود مستخدم لصنف تاني.');
  if (msg.includes('UNIQUE constraint failed: returns.client_uuid')) return new ApiError(409, 'duplicate_return', 'المرتجع ده مسجل بالفعل.');
  if (msg.includes('CHECK constraint failed')) return new ApiError(400, 'check_failed', 'بيانات غير مقبولة.');
  // قاعدة البيانات مشغولة/مقفولة: ده مؤقت، فالمفروض 503 قابل لإعادة المحاولة مش 500
  const busy = err && (err.errcode === 5 || err.errcode === 6);
  if (busy || /database is (locked|busy)/i.test(msg)) {
    return new ApiError(503, 'db_busy', 'قاعدة البيانات مشغولة دلوقتي. جرّب تاني بعد لحظة.');
  }
  return err;
}

// ---------------------------------------------------------------------------
// read models
// ---------------------------------------------------------------------------
function getProduct(id) {
  return get(db, 'SELECT * FROM products WHERE id = ?', id);
}

function getSetting(key, fallback = null) {
  const row = get(db, 'SELECT value FROM settings WHERE key = ?', key);
  return row ? row.value : fallback;
}

function actorName(body, user = null) {
  // المستخدم المسجّل هو المصدر: اسم العميل نص بيبعته المتصفح، مش هوية
  if (user) return String(user.display_name || user.username).slice(0, 80);
  const a = body && body.actor ? String(body.actor).trim() : '';
  return (a || getSetting('cashier_name', 'الكاشير')).slice(0, 80);
}

/** سعر الوحدة حسب الوزن: أرخص للكمية الأكبر */
function unitPriceFor(product, qtyMilli) {
  const tiers = all(db, `SELECT min_qty_milli, unit_price_piasters FROM product_tiers
                          WHERE product_id = ? ORDER BY min_qty_milli DESC`, product.id);
  for (const t of tiers) {
    if (qtyMilli >= t.min_qty_milli) return { price: t.unit_price_piasters, tier_min: t.min_qty_milli };
  }
  return { price: product.sale_price_piasters, tier_min: null };
}

function addMonths(iso, months) {
  if (!months) return null;
  const d = new Date(iso);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return d.toISOString();
}

function saleReceipt(id) {
  const s = get(db, `
    SELECT s.*, c.name_ar AS customer_name, sh.opened_at AS shift_opened_at
      FROM sales s
      LEFT JOIN customers c ON c.id = s.customer_id
      JOIN shifts sh ON sh.id = s.shift_id
     WHERE s.id = ?`, id);
  if (!s) return null;
  const lines = all(db, `
    SELECT id, product_id, name_snapshot AS name_ar, barcode_snapshot AS barcode,
           unit_snapshot AS unit, unit_price_piasters, qty_milli,
           discount_piasters, gross_piasters, total_piasters
      FROM sale_lines WHERE sale_id = ? ORDER BY id`, id);
  for (const line of lines) {
    line.serials = all(db, `SELECT serial, warranty_months, warranty_until FROM sale_line_serials
                             WHERE sale_line_id = ? ORDER BY id`, line.id);
  }
  return {
    id: s.id,
    number: String(s.id),
    created_at: s.created_at,
    created_at_local: fmtCairo(s.created_at),
    shift_id: s.shift_id,
    payment_method: s.payment_method,
    cashier_name: s.cashier_name,
    customer: s.customer_id ? { id: s.customer_id, name_ar: s.customer_name } : null,
    lines,
    subtotal_piasters: s.subtotal_piasters,
    discount_piasters: s.discount_piasters,
    total_piasters: s.total_piasters,
    tendered_piasters: s.tendered_piasters,
    change_piasters: s.tendered_piasters == null ? null : s.tendered_piasters - s.total_piasters,
    item_count: lines.length,
    synced_offline: s.synced_offline,
    stock_conflict: s.stock_conflict,
  };
}

function returnView(id) {
  const r = get(db, `
    SELECT r.*, c.name_ar AS customer_name FROM returns r
    LEFT JOIN customers c ON c.id = r.customer_id WHERE r.id = ?`, id);
  if (!r) return null;
  const lines = all(db, `
    SELECT id, product_id, name_snapshot AS name_ar, unit_snapshot AS unit,
           unit_price_piasters, qty_milli, reason, total_piasters
      FROM return_lines WHERE return_id = ? ORDER BY id`, id);
  return {
    id: r.id, number: String(r.id), created_at: r.created_at, created_at_local: fmtCairo(r.created_at),
    reason: r.reason, refund_method: r.refund_method,
    customer: r.customer_id ? { id: r.customer_id, name_ar: r.customer_name } : null,
    lines, total_piasters: r.total_piasters, item_count: lines.length,
  };
}

function openShift() {
  return get(db, "SELECT * FROM shifts WHERE status = 'open' ORDER BY id DESC LIMIT 1");
}

function shiftMoney(shiftId) {
  const s = (sql) => get(db, sql, shiftId) || {};
  const cashSales = s("SELECT COALESCE(SUM(total_piasters),0) v, COUNT(*) n FROM sales WHERE shift_id = ? AND payment_method = 'cash'");
  const walletSales = s("SELECT COALESCE(SUM(total_piasters),0) v, COUNT(*) n FROM sales WHERE shift_id = ? AND payment_method = 'wallet'");
  const creditSales = s("SELECT COALESCE(SUM(total_piasters),0) v, COUNT(*) n FROM sales WHERE shift_id = ? AND payment_method = 'credit'");
  const cashReturns = s("SELECT COALESCE(SUM(total_piasters),0) v, COUNT(*) n FROM returns WHERE shift_id = ? AND refund_method = 'cash'");
  const creditReturns = s("SELECT COALESCE(SUM(total_piasters),0) v, COUNT(*) n FROM returns WHERE shift_id = ? AND refund_method = 'credit'");
  const cashPayments = s("SELECT COALESCE(SUM(amount_piasters),0) v, COUNT(*) n FROM customer_payments WHERE shift_id = ? AND method = 'cash'");
  const walletPayments = s("SELECT COALESCE(SUM(amount_piasters),0) v, COUNT(*) n FROM customer_payments WHERE shift_id = ? AND method = 'wallet'");
  return {
    cash_sales_piasters: cashSales.v, wallet_sales_piasters: walletSales.v, credit_sales_piasters: creditSales.v,
    sales_count: cashSales.n + walletSales.n + creditSales.n,
    cash_returns_piasters: cashReturns.v, credit_returns_piasters: creditReturns.v,
    returns_count: cashReturns.n + creditReturns.n,
    cash_payments_piasters: cashPayments.v, wallet_payments_piasters: walletPayments.v,
    payments_count: cashPayments.n + walletPayments.n,
  };
}

function shiftView(shift) {
  const m = shiftMoney(shift.id);
  const expected = shift.opening_cash_piasters + m.cash_sales_piasters - m.cash_returns_piasters + m.cash_payments_piasters;
  return {
    ...shift,
    opened_at_local: fmtCairo(shift.opened_at),
    closed_at_local: shift.closed_at ? fmtCairo(shift.closed_at) : null,
    totals: m,
    expected_cash_piasters: expected,
    total_sales_piasters: m.cash_sales_piasters + m.wallet_sales_piasters + m.credit_sales_piasters,
    net_sales_piasters: m.cash_sales_piasters + m.wallet_sales_piasters + m.credit_sales_piasters
      - m.cash_returns_piasters - m.credit_returns_piasters,
  };
}

function resolveShiftId(body) {
  if (body && body.shift_id != null) {
    const sh = get(db, 'SELECT * FROM shifts WHERE id = ?', needInt(body.shift_id, 'shift_id', { min: 1 }));
    if (!sh || sh.status !== 'open') throw new ApiError(409, 'shift_not_open', 'الوردية مقفولة. افتح وردية الأول قبل البيع.');
    return sh.id;
  }
  const sh = openShift();
  if (!sh) throw new ApiError(409, 'shift_not_open', 'مفيش وردية مفتوحة. افتح وردية الأول.');
  return sh.id;
}

const OFFLINE_MAX_AGE_MS = 7 * 24 * 3600 * 1000;
// هامش تأخير ساعة الجهاز: دقايق مش ساعات
const SHIFT_SKEW_MS = 5 * 60 * 1000;

/**
 * وقت الفاتورة. البيع الأوفلاين بييجي بوقت الجهاز، وده وقت حقيقي لازم يتسجل زي ما هو،
 * بس بحدود واضحة: بنرفض بدل ما نصلّح الوقت بصمت (كان بيحوّل المستقبل لـ"دلوقتي"
 * والأقدم من ٧ أيام لـ٧ أيام، فالفاتورة كانت بتتسجل بوقت غلط من غير ما حد يعرف).
 */
function saleCreatedAt(body) {
  if (body.offline !== true) return nowIso();
  if (body.created_at == null || String(body.created_at).trim() === '') return nowIso();
  const t = new Date(String(body.created_at));
  if (Number.isNaN(t.getTime())) throw bad('invalid_created_at', 'وقت الفاتورة مش صحيح.');
  const now = Date.now();
  if (t.getTime() > now + 5 * 60 * 1000) throw bad('sale_in_future', 'وقت الفاتورة في المستقبل — راجع ساعة الجهاز.');
  if (t.getTime() < now - OFFLINE_MAX_AGE_MS) throw bad('sale_too_old', 'الفاتورة أقدم من ٧ أيام — مش هتتسجل.');
  return t.toISOString();
}

/**
 * الوردية اللي الفاتورة بتتسجل عليها. البيع الأوفلاين بيتربط بالوردية اللي كانت
 * مفتوحة وقت البيع، مش بالوردية المفتوحة وقت المزامنة — وإلا درج الوردية الجديدة
 * بيتحمّل بفلوس وردية تانية والفرق بيطلع غلط.
 */
function resolveShiftForSale(body, createdAt) {
  const offline = body.offline === true;
  if (body.shift_id != null) {
    const id = needInt(body.shift_id, 'shift_id', { min: 1 });
    const sh = get(db, 'SELECT * FROM shifts WHERE id = ?', id);
    if (!sh) throw new ApiError(409, 'shift_not_found', 'الوردية غير موجودة.');
    if (sh.status === 'open') return sh.id;
    if (offline && sh.closed_at && createdAt >= sh.opened_at && createdAt <= sh.closed_at) return sh.id;
    throw new ApiError(409, 'shift_not_open', 'الوردية مقفولة. افتح وردية الأول قبل البيع.');
  }
  if (offline) {
    const byTime = get(db, `SELECT id FROM shifts
                             WHERE opened_at <= ? AND (closed_at IS NULL OR closed_at >= ?)
                             ORDER BY opened_at DESC LIMIT 1`, createdAt, createdAt);
    if (byTime) return byTime.id;
    // ساعة الجهاز بتتأخر شوية: بنسمح بهامش صغير قبل فتح الوردية، مش أكتر.
    const open = openShift();
    if (open && Date.parse(createdAt) >= Date.parse(open.opened_at) - SHIFT_SKEW_MS) return open.id;
    throw new ApiError(409, 'no_shift_for_time', 'مفيش وردية مفتوحة وقت الفاتورة ده.');
  }
  const sh = openShift();
  if (!sh) throw new ApiError(409, 'shift_not_open', 'مفيش وردية مفتوحة. افتح وردية الأول قبل البيع.');
  return sh.id;
}

// ---------------------------------------------------------------------------
// sales
// ---------------------------------------------------------------------------
function createSale(body, user = null) {
  const clientUuid = body.client_uuid ? String(body.client_uuid).slice(0, 100) : null;
  if (clientUuid) {
    const existing = get(db, 'SELECT id FROM sales WHERE client_uuid = ?', clientUuid);
    if (existing) return { sale: saleReceipt(existing.id), deduplicated: true };
  }

  const offline = body.offline === true;
  const method = String(body.payment_method || '');
  if (!['cash', 'wallet', 'credit'].includes(method)) throw bad('invalid_payment_method', 'طريقة الدفع غير معروفة.');
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length) throw bad('empty_cart', 'السلة فاضية.');
  if (lines.length > 200) throw bad('too_many_lines', 'عدد الأصناف في الفاتورة كبير جدًا.');

  let customerId = null;
  if (method === 'credit' || body.customer_id != null) {
    customerId = needInt(body.customer_id, 'customer_id', { min: 1 });
    const c = get(db, 'SELECT id FROM customers WHERE id = ? AND is_active = 1', customerId);
    if (!c) throw bad('unknown_customer', 'العميل غير موجود.');
  }

  const createdAt = saleCreatedAt(body);
  const shiftId = resolveShiftForSale(body, createdAt);

  const cashier = actorName(body, user);

  // --- تجهيز السطور: كل سطر صنف واحد ---
  const prepared = lines.map((raw) => {
    const discount = raw.discount_piasters == null ? 0 : needInt(raw.discount_piasters, 'discount_piasters', { min: 0 });

    const p = getProduct(needInt(raw.product_id, 'product_id', { min: 1 }));
    if (!p) throw bad('unknown_product', 'الصنف غير موجود.');
    if (!p.is_active) throw bad('inactive_product', `الصنف موقوف: ${p.name_ar}`);
    const qty = needInt(raw.qty_milli, 'qty_milli', { min: 1, max: 100_000_000 });
    const { price } = unitPriceFor(p, qty);
    const gross = Math.round(price * qty / 1000);
    if (discount > gross) throw bad('discount_too_big', `الخصم أكبر من قيمة السطر: ${p.name_ar}`);

    let serials = [];
    if (p.tracks_serial) {
      const pieces = Math.round(qty / 1000);
      const rawSerials = Array.isArray(raw.serials) ? raw.serials : [];
      serials = rawSerials.map((s) => {
        const serial = String(typeof s === 'object' ? s.serial : s || '').trim();
        const months = typeof s === 'object' && s.warranty_months != null
          ? needInt(s.warranty_months, 'warranty_months', { min: 0, max: 120 })
          : p.warranty_months;
        return { serial, warranty_months: months };
      }).filter((s) => s.serial);
      if (serials.length !== pieces) {
        throw bad('serials_required', `«${p.name_ar}» محتاج سيريال لكل قطعة (${pieces} سيريال).`);
      }
      const seen = new Set();
      for (const s of serials) {
        if (seen.has(s.serial)) throw bad('duplicate_serial', `السيريال ${s.serial} مكرر في نفس الفاتورة.`);
        seen.add(s.serial);
      }
    }

    return {
      name: p.name_ar, unit: p.unit, barcode: p.barcode, qty_milli: qty,
      unitPrice: price, purchasePrice: p.purchase_price_piasters, discount,
      gross, total: gross - discount, serials, product: p,
    };
  });

  return tx(db, () => {
    let stockConflict = 0;

    // Offline sales can arrive after the shelf count moved. The money is real,
    // so the sale is kept: we top the shelf up and log the adjustment.
    if (offline) {
      for (const line of prepared) {
        {
          const p = getProduct(line.product.id);
          if (p.stock_milli < line.qty_milli) {
            const deficit = line.qty_milli - p.stock_milli;
            run(db, `INSERT INTO stock_adjustments (product_id, created_at, delta_milli, reason, actor)
                     VALUES (?, ?, ?, ?, ?)`, p.id, createdAt, deficit, 'تسوية مخزون بعد بيع أوفلاين', cashier);
            run(db, 'UPDATE products SET stock_milli = stock_milli + ? WHERE id = ?', deficit, p.id);
            stockConflict = 1;
          }
        }
      }
    }

    const info = run(db, `
      INSERT INTO sales (shift_id, created_at, client_uuid, synced_offline, stock_conflict,
                         payment_method, customer_id, cashier_name)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      shiftId, createdAt, clientUuid, offline ? 1 : 0, stockConflict, method, customerId, cashier);
    const saleId = Number(info.lastInsertRowid);

    const insertLine = db.prepare(`
      INSERT INTO sale_lines (sale_id, product_id, name_snapshot, barcode_snapshot, unit_snapshot,
                              unit_price_piasters, purchase_price_piasters, qty_milli,
                              discount_piasters, gross_piasters, total_piasters)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insertSerial = db.prepare(`
      INSERT INTO sale_line_serials (sale_line_id, product_id, serial, warranty_months, warranty_until, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`);

    for (const line of prepared) {
      const lineInfo = insertLine.run(
        saleId, line.product.id, line.name, line.barcode, line.unit,
        line.unitPrice, line.purchasePrice, line.qty_milli, line.discount, line.gross, line.total
      );
      const lineId = Number(lineInfo.lastInsertRowid);

      for (const s of line.serials) {
        insertSerial.run(lineId, line.product.id, s.serial, s.warranty_months,
          addMonths(createdAt, s.warranty_months), createdAt);
      }
    }

    const sale = get(db, 'SELECT * FROM sales WHERE id = ?', saleId);

    if (method === 'cash' && body.tendered_piasters != null) {
      const tendered = needInt(body.tendered_piasters, 'tendered_piasters', { min: 0 });
      if (tendered < sale.total_piasters) throw bad('tendered_too_low', 'المبلغ المستلم أقل من الإجمالي.');
      run(db, 'UPDATE sales SET tendered_piasters = ? WHERE id = ?', tendered, saleId);
    }

    if (method === 'credit') {
      run(db, `INSERT INTO credit_ledger (customer_id, kind, amount_piasters, sale_id, note, created_at)
               VALUES (?, 'credit_sale', ?, ?, ?, ?)`,
        customerId, sale.total_piasters, saleId, `فاتورة آجل رقم ${saleId}`, createdAt);
    }

    return { sale: saleReceipt(saleId), deduplicated: false };
  });
}

// ---------------------------------------------------------------------------
// returns
// ---------------------------------------------------------------------------
function createReturn(body, user = null) {
  const method = String(body.refund_method || 'cash');
  if (!['cash', 'credit'].includes(method)) throw bad('invalid_refund_method', 'طريقة الاسترداد غير معروفة.');
  const clientUuid = body.client_uuid ? String(body.client_uuid).slice(0, 100) : null;
  const lines = Array.isArray(body.lines) ? body.lines : [];
  if (!lines.length) throw bad('empty_return', 'المرتجع فاضي: اختر صنف وكمية.');
  if (lines.length > 50) throw bad('too_many_lines', 'عدد الأصناف في المرتجع كبير جدًا.');

  let customerId = null;
  if (method === 'credit') {
    customerId = needInt(body.customer_id, 'customer_id', { min: 1 });
    const c = get(db, 'SELECT id FROM customers WHERE id = ? AND is_active = 1', customerId);
    if (!c) throw bad('unknown_customer', 'اختر العميل اللي هيتخصم من رصيده.');
  }

  const headerReason = body.reason ? needText(body.reason, 'reason', { max: 200 }) : null;
  const shiftId = resolveShiftId(body);
  const createdAt = nowIso();

  // مرتجع على فاتورة معيّنة (اختياري) — بيخلّي حالة الفاتورة تتحدّث بدقة
  let saleId = null;
  if (body.sale_id != null && body.sale_id !== '') {
    saleId = needInt(body.sale_id, 'sale_id', { min: 1 });
    if (!get(db, 'SELECT id FROM sales WHERE id = ?', saleId)) throw bad('unknown_sale', 'الفاتورة غير موجودة.');
  }

  return tx(db, () => {
    // إعادة إرسال نفس المرتجع (شبكة قطعت والكاشير جرّب تاني) مش المفروض تخصم مرتين
    if (clientUuid) {
      const dup = get(db, 'SELECT id FROM returns WHERE client_uuid = ?', clientUuid);
      if (dup) return { ...returnView(dup.id), deduplicated: true };
    }
    const reasons = new Set();
    for (const raw of lines) if (raw.reason) reasons.add(String(raw.reason).trim());
    const summary = headerReason || [...reasons].join(' / ') || 'مرتجع';

    const info = run(db, `INSERT INTO returns (shift_id, sale_id, created_at, reason, refund_method, customer_id, cashier_name, client_uuid)
                          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, shiftId, saleId, createdAt, summary.slice(0, 200), method, customerId, actorName(body, user), clientUuid);
    const returnId = Number(info.lastInsertRowid);

    const insertLine = db.prepare(`
      INSERT INTO return_lines (return_id, product_id, name_snapshot, unit_snapshot,
                                unit_price_piasters, qty_milli, reason, total_piasters)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);

    for (const raw of lines) {
      const pid = needInt(raw.product_id, 'product_id', { min: 1 });
      const qty = needInt(raw.qty_milli, 'qty_milli', { min: 1, max: 100_000_000 });
      const reason = needText(raw.reason || headerReason, 'reason', { max: 200 });
      const p = getProduct(pid);
      if (!p) throw bad('unknown_product', 'الصنف غير موجود.');
      const total = Math.round(p.sale_price_piasters * qty / 1000);
      insertLine.run(returnId, pid, p.name_ar, p.unit, p.sale_price_piasters, qty, reason, total);
    }

    const ret = get(db, 'SELECT * FROM returns WHERE id = ?', returnId);
    if (method === 'credit') {
      run(db, `INSERT INTO credit_ledger (customer_id, kind, amount_piasters, return_id, note, created_at)
               VALUES (?, 'return_credit', ?, ?, ?, ?)`,
        customerId, -ret.total_piasters, returnId, `مرتجع رقم ${returnId}`, createdAt);
    }
    return returnView(returnId);
  });
}

function returnableFor(productId) {
  const sold = get(db, 'SELECT COALESCE(SUM(qty_milli),0) v FROM sale_lines WHERE product_id = ?', productId).v;
  const returned = get(db, 'SELECT COALESCE(SUM(qty_milli),0) v FROM return_lines WHERE product_id = ?', productId).v;
  return { sold_milli: sold, returned_milli: returned, returnable_milli: Math.max(0, sold - returned) };
}

// ---------------------------------------------------------------------------
// daily report
// ---------------------------------------------------------------------------
function dailyReport(day) {
  const range = cairoDayRange(day);
  const P = [range.start, range.end];

  const sales = get(db, `SELECT COUNT(*) n, COALESCE(SUM(total_piasters),0) total,
                                COALESCE(SUM(discount_piasters),0) discounts,
                                COALESCE(SUM(subtotal_piasters),0) subtotal
                           FROM sales WHERE created_at >= ? AND created_at < ?`, ...P);
  const byMethod = all(db, `SELECT payment_method, COUNT(*) n, COALESCE(SUM(total_piasters),0) total
                              FROM sales WHERE created_at >= ? AND created_at < ?
                             GROUP BY payment_method`, ...P);
  const returns = get(db, `SELECT COUNT(*) n, COALESCE(SUM(total_piasters),0) total
                             FROM returns WHERE created_at >= ? AND created_at < ?`, ...P);
  const returnsByMethod = all(db, `SELECT refund_method, COUNT(*) n, COALESCE(SUM(total_piasters),0) total
                                     FROM returns WHERE created_at >= ? AND created_at < ?
                                    GROUP BY refund_method`, ...P);
  const payments = get(db, `SELECT COUNT(*) n, COALESCE(SUM(amount_piasters),0) total
                              FROM customer_payments WHERE created_at >= ? AND created_at < ?`, ...P);
  const paymentsCash = get(db, `SELECT COALESCE(SUM(amount_piasters),0) total FROM customer_payments
                                 WHERE created_at >= ? AND created_at < ? AND method = 'cash'`, ...P);
  const paymentsWallet = get(db, `SELECT COALESCE(SUM(amount_piasters),0) total FROM customer_payments
                                   WHERE created_at >= ? AND created_at < ? AND method = 'wallet'`, ...P);
  const offline = get(db, `SELECT COUNT(*) n FROM sales WHERE created_at >= ? AND created_at < ? AND synced_offline = 1`, ...P);
  const conflicts = get(db, `SELECT COUNT(*) n FROM sales WHERE created_at >= ? AND created_at < ? AND stock_conflict = 1`, ...P);

  const m = Object.fromEntries(byMethod.map((r) => [r.payment_method, r]));
  const cashSales = m.cash ? m.cash.total : 0;
  const walletSales = m.wallet ? m.wallet.total : 0;
  const creditSales = m.credit ? m.credit.total : 0;
  const cashReturns = (returnsByMethod.find((r) => r.refund_method === 'cash') || { total: 0 }).total;

  const top = all(db, `
    SELECT sl.product_id, MAX(sl.name_snapshot) AS name_ar, p.unit,
           SUM(sl.qty_milli) AS qty_milli,
           SUM(sl.total_piasters) AS revenue_piasters
      FROM sale_lines sl
      JOIN sales s ON s.id = sl.sale_id
      JOIN products p ON p.id = sl.product_id
     WHERE s.created_at >= ? AND s.created_at < ?
     GROUP BY sl.product_id
     ORDER BY revenue_piasters DESC
     LIMIT 10`, ...P);

  const returnedQty = all(db, `
    SELECT rl.product_id, SUM(rl.qty_milli) qty_milli
      FROM return_lines rl JOIN returns r ON r.id = rl.return_id
     WHERE r.created_at >= ? AND r.created_at < ?
     GROUP BY rl.product_id`, ...P);
  const returnedMap = new Map(returnedQty.map((r) => [r.product_id, r.qty_milli]));
  for (const t of top) t.returned_qty_milli = returnedMap.get(t.product_id) || 0;

  const lowStock = all(db, `SELECT id, name_ar, unit, stock_milli, min_stock_milli FROM products
                             WHERE is_active = 1 AND stock_milli <= min_stock_milli
                             ORDER BY (stock_milli - min_stock_milli) ASC LIMIT 50`);

  const shifts = all(db, `SELECT * FROM shifts WHERE opened_at < ? AND (closed_at IS NULL OR closed_at >= ?)
                          ORDER BY id`, range.end, range.start).map(shiftView);

  return {
    day: range.day,
    range_utc: { start: range.start, end: range.end },
    timezone: TZ,
    generated_at: nowIso(),
    sales: {
      count: sales.n,
      gross_piasters: sales.subtotal,
      discounts_piasters: sales.discounts,
      net_piasters: sales.total,
      cash_piasters: cashSales, wallet_piasters: walletSales, credit_piasters: creditSales,
      cash_count: m.cash ? m.cash.n : 0, wallet_count: m.wallet ? m.wallet.n : 0, credit_count: m.credit ? m.credit.n : 0,
      offline_synced: offline.n, stock_conflicts: conflicts.n,
    },
    returns: {
      count: returns.n, total_piasters: returns.total, cash_piasters: cashReturns,
      credit_piasters: returns.total - cashReturns,
    },
    net_revenue_piasters: sales.total - returns.total,
    credit_given_piasters: creditSales,
    payments_collected: { count: payments.n, total_piasters: payments.total, cash_piasters: paymentsCash.total, wallet_piasters: paymentsWallet.total },
    cash_in_drawer_piasters: cashSales - cashReturns + paymentsCash.total,
    top_products: top,
    low_stock: lowStock,
    shifts,
  };
}

// ---------------------------------------------------------------------------
// customers
// ---------------------------------------------------------------------------
function customerView(id) {
  const c = get(db, `SELECT c.*, COALESCE((SELECT SUM(amount_piasters) FROM credit_ledger WHERE customer_id = c.id),0) AS balance_piasters
                       FROM customers c WHERE c.id = ?`, id);
  if (!c) return null;
  const ledger = all(db, `
    SELECT l.id, l.kind, l.amount_piasters, l.sale_id, l.return_id, l.payment_id, l.note, l.created_at
      FROM credit_ledger l WHERE l.customer_id = ? ORDER BY l.created_at, l.id`, id);
  let running = 0;
  const rows = ledger.map((l) => {
    running += l.amount_piasters;
    return { ...l, created_at_local: fmtCairo(l.created_at), balance_after_piasters: running };
  });
  const totals = get(db, `SELECT
      COALESCE(SUM(CASE WHEN kind='credit_sale' THEN amount_piasters END),0) credit_sales,
      COALESCE(SUM(CASE WHEN kind='payment' THEN -amount_piasters END),0) payments,
      COALESCE(SUM(CASE WHEN kind='return_credit' THEN -amount_piasters END),0) return_credits
    FROM credit_ledger WHERE customer_id = ?`, id);
  return { customer: c, balance_piasters: c.balance_piasters, ledger: rows, totals };
}

// ---------------------------------------------------------------------------
// routes
// ---------------------------------------------------------------------------
const routes = [];
function route(method, pattern, handler) {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:[A-Za-z_]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
  routes.push({ method, pattern, re, keys, handler, perm: 'manage' });
}

// --- meta ------------------------------------------------------------------
// بصمة البناء: مينفعش تقول «اللايف مطابق للمراجعة» وإحنا مش عارفين اللايف شغال أنهي كود.
// POS_COMMIT بينحط وقت النشر (Render بيوفّره كـ RENDER_GIT_COMMIT)، وبيظهر في /api/health.
const BUILD = {
  commit: (process.env.POS_COMMIT || process.env.RENDER_GIT_COMMIT || '').trim().slice(0, 64) || null,
  built_at: (process.env.POS_BUILD_AT || '').trim().slice(0, 40) || null,
  node: process.version,
  schema_version: SCHEMA_VERSION,
};
route('GET', '/api/health', () => ({ ok: true, now: nowIso(), today: todayCairo(), commit: BUILD.commit, build: BUILD }));

// --- حالة النظام (ورا auth) -------------------------------------------------
// --- النسخ الاحتياطي ---------------------------------------------------------
// القرص الدائم بيحمي من إعادة التشغيل، مش من الغلط البشري أو تلف الملف.
// النسخة الاحتياطية نسخة كاملة من الداتابيز في لحظة متسقة، وبتتحقق بعد كتابتها.
const BACKUP_DIR = process.env.POS_BACKUP_DIR || path.join(path.dirname(DB_ABS), 'backups');
const BACKUP_KEEP = Math.max(1, Number(process.env.POS_BACKUP_KEEP || 14));
// أسماء عربية مسموحة؛ الممنوع بس فاصل مسار أو بادئة نقطة
const BACKUP_NAME = /^(?!\.)[^/\\]+\.db$/;

function shopSlug() {
  const raw = String(getSetting('shop_name', 'shop') || 'shop');
  return raw.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'shop';
}

/** نسخة متسقة (VACUUM INTO) + تحقق فعلي من الملف الناتج قبل ما نعتبره نسخة */
function backupNow(reason = 'manual') {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const name = `${shopSlug()}-${stamp}-${reason}.db`;
  const target = path.join(BACKUP_DIR, name);
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);

  let integrity = 'unknown';
  let sales = null;
  let products = null;
  try {
    const snap = new DatabaseSync(target, { readOnly: true });
    integrity = get(snap, 'PRAGMA integrity_check').integrity_check;
    sales = get(snap, 'SELECT COUNT(*) n FROM sales').n;
    products = get(snap, 'SELECT COUNT(*) n FROM products').n;
    snap.close();
  } catch (err) {
    integrity = 'unreadable: ' + String(err && err.message).slice(0, 120);
  }
  const bytes = fs.statSync(target).size;
  if (integrity !== 'ok') {
    // نسخة مش مقروءة أسوأ من مفيش نسخة: بنفشل بصوت عالي وبنحتفظ بالملف للفحص
    throw new ApiError(500, 'backup_unverified', `النسخة الاحتياطية مش سليمة (${integrity}).`);
  }
  pruneBackups();
  const rec = { file: name, bytes, integrity, sales, products, at: nowIso() };

  // النسخة اللي برّه الجهاز: لو الإعداد موجود بترفع، ولو مش موجود بتتحط علامة واضحة
  const cfg = offsiteConfig();
  if (!cfg.configured) {
    if (!backupNow._warned) {
      backupNow._warned = true;
      console.warn(`      ⚠️  مفيش نسخة برّه الجهاز (${cfg.missing.join(', ')}) — النسخ محلي بس.`);
    }
    rec.offsite = { skipped: true, reason: 'not_configured' };
  } else {
    rec.offsite = { pending: true };
    // الوعد محفوظ مش عشان يتحسب تاني، عشان اللي عايز يستنى يقدر يستنى نفس الرفع
    const p = uploadBackup(target)
      .then((r) => { rec.offsite = r; if (!r.ok) console.error('⚠️  رفع النسخة برّه فشل:', r.reason); return r; })
      .catch((e) => { rec.offsite = { ok: false, reason: String(e && e.message) }; return rec.offsite; });
    Object.defineProperty(rec, '_offsitePromise', { value: p, enumerable: false });
  }
  return rec;
}

function listBackups() {
  let names = [];
  try { names = fs.readdirSync(BACKUP_DIR).filter((n) => BACKUP_NAME.test(n)); } catch { return []; }
  return names.sort().reverse().map((file) => {
    const st = fs.statSync(path.join(BACKUP_DIR, file));
    return { file, bytes: st.size, at: st.mtime.toISOString() };
  });
}

/** الاحتفاظ بآخر N نسخة فقط — القرص في المحل صغير */
function pruneBackups() {
  const files = listBackups();
  for (const old of files.slice(BACKUP_KEEP)) {
    try { fs.unlinkSync(path.join(BACKUP_DIR, old.file)); } catch { /* مش مشكلة */ }
  }
  return files.length;
}

route('GET', '/api/admin/backups', () => {
  const cfg = offsiteConfig();
  return {
    dir: BACKUP_DIR, keep: BACKUP_KEEP, count: listBackups().length, backups: listBackups(),
    offsite: { configured: cfg.configured, missing: cfg.missing, endpoint: cfg.configured ? cfg.endpoint : null, bucket: cfg.configured ? cfg.bucket : null, prefix: cfg.prefix },
  };
});

route('POST', '/api/admin/backup', async ({ user }) => {
  const b = backupNow('manual');
  // في الطلب اليدوي بنستنى نفس الرفع اللي بدأ خلاص — مش بنرفع تاني
  if (b._offsitePromise) b.offsite = await b._offsitePromise;
  audit(db, { user, action: 'backup', entity: 'db', entityId: b.file, details: { bytes: b.bytes, sales: b.sales } });
  return { backup: b, keep: BACKUP_KEEP, count: listBackups().length };
});

// --- تصفير الديمو -----------------------------------------------------------
// بيتنفّذ عند الإقلاع لو الوضع ديمو والموعد فات: نسخة أولًا، بعدها إعادة تجهيز.
function demoResetDue() {
  if (!DEMO_RESET_HOURS) return false;   // التصفير التلقائي مقفول
  const row = get(db, "SELECT value FROM settings WHERE key = 'demo_reset_at'");
  if (!row) return true;
  const ageHours = (Date.now() - Date.parse(row.value)) / 3600000;
  return !Number.isFinite(ageHours) || ageHours >= DEMO_RESET_HOURS;
}

function demoReset(reason = 'scheduled') {
  const hadData = get(db, 'SELECT COUNT(*) AS n FROM sales').n > 0;
  let snapshot = null;
  if (hadData) {
    try { snapshot = backupNow(`demo-reset-${reason}`); }
    catch (err) { console.error('⚠️  نسخة قبل تصفير الديمو فشلت:', err && err.message); }
  }
  const seeded = seedIfEmpty(db, { force: true });
  run(db, "INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_reset_at', ?)", nowIso());
  console.log(`      🔄 تصفير الديمو (${reason}): ${seeded.products} صنف · نسخة قبل التصفير: ${snapshot ? snapshot.file : 'مفيش داتا'}`);
  return { seeded: seeded.products, snapshot: snapshot ? snapshot.file : null };
}

if (DEMO && demoResetDue()) {
  try { demoReset('boot'); } catch (err) { console.error('⚠️  تصفير الديمو فشل:', err && err.message); }
}
if (DEMO) {
  console.log(DEMO_RESET_HOURS
    ? `      🧪 وضع الديمو شغال — تصفير تلقائي كل ${DEMO_RESET_HOURS} ساعة (بنسخة قبلها).`
    : '      🧪 وضع الديمو شغال — مفيش تصفير تلقائي؛ التصفير بطلب من المدير وبنسخة قبله.');
}

route('POST', '/api/admin/demo-reset', ({ user }) => {
  if (!DEMO) throw new ApiError(409, 'not_demo', 'ده مش وضع ديمو.');
  const r = demoReset('manual');
  audit(db, { user, action: 'demo_reset', entity: 'shop', entityId: null, details: { products: r.seeded, snapshot: r.snapshot } });
  return { ok: true, ...r, note: DEMO_NOTE };
});

// تنزيل نسخة بعينها — بس ملفات النسخ اللي في الفهرس، مفيش مسارات من العميل
route('GET', '/api/admin/backup/:file', ({ params }) => {
  const file = String(params.file || '');
  if (!BACKUP_NAME.test(file) || !listBackups().some((b) => b.file === file)) {
    throw new ApiError(404, 'not_found', 'النسخة دي مش موجودة.');
  }
  return { _file: path.join(BACKUP_DIR, file), _download: file };
});

route('GET', '/api/admin/health', () => {
  let size = null;
  let mtime = null;
  let walSize = null;
  try {
    const st = fs.statSync(DB_ABS);
    size = st.size;
    mtime = st.mtime.toISOString();
    walSize = fs.statSync(`${DB_ABS}-wal`).size;
  } catch { /* الملف لسه ما اتعملش، أو مفيش WAL */ }
  const journal = get(db, 'PRAGMA journal_mode').journal_mode;
  const meta = metaState(db);
  const count = (t) => get(db, `SELECT COUNT(*) AS n FROM ${t}`).n;
  return {
    ok: true,
    now: nowIso(),
    uptime_seconds: Math.round((Date.now() - STARTED_AT) / 1000),
    db: {
      path: DB_ABS,
      size_bytes: size,
      wal_size_bytes: walSize,
      mtime,
      journal_mode: journal,
      schema_version: meta.schema_version ?? SCHEMA_VERSION,
      db_id: meta.db_id,
      first_boot_at: meta.first_boot_at,
      boot_count: meta.boot_count,
      last_write_at: meta.last_write_at,
      tables: {
        products: count('products'),
        product_tiers: count('product_tiers'),
        customers: count('customers'),
        sales: count('sales'),
        sale_lines: count('sale_lines'),
        returns: count('returns'),
        shifts: count('shifts'),
        product_tombstones: count('product_tombstones'),
        inventory_counts: count('inventory_counts'),
        inventory_count_lines: count('inventory_count_lines'),
      },
    },
    mount: {
      data_dir: DATA_DIR,
      db_dir: mount.dir,
      inside_data_dir: mount.inside_data_dir,
      same_device_as_root: mount.same_device_as_root,
      dir_exists: mount.dir_exists,
      device: mount.device,
      root_device: mount.root_device,
    },
    env: { production: IS_PROD, allow_ephemeral: ALLOW_EPHEMERAL, seed_on_empty: seedAllowed },
  };
});


route('GET', '/api/state', ({ user }) => {
  const sh = openShift();
  const low = get(db, 'SELECT COUNT(*) n FROM products WHERE is_active = 1 AND stock_milli <= min_stock_milli').n;
  const today = dailyReport(todayCairo());
  return {
    now: nowIso(), today: todayCairo(), timezone: TZ,
    shift: sh ? shiftView(sh) : null,
    low_stock_count: low,
    today_sales_piasters: today.sales.net_piasters,
    today_sales_count: today.sales.count,
    pending_credit_piasters: get(db, 'SELECT COALESCE(SUM(amount_piasters),0) v FROM credit_ledger').v,
    // المستخدم المسجّل هو اللي اسمه يظهر على الترويسة والفاتورة؛
    // الإعداد بيفضل للوضع المفتوح (تطوير من غير مستخدمين).
    cashier_name: user ? String(user.display_name || user.username).slice(0, 80) : getSetting('cashier_name', 'الكاشير'),
    demo: DEMO,
    demo_note: DEMO ? DEMO_NOTE : null,
    shop_name: getSetting('shop_name', 'بقالة النور'),
    shop_phone: getSetting('shop_phone', ''),
    print_mode: getSetting('print_mode', 'none'),
  };
});

// --- products --------------------------------------------------------------

/** يضيف شرائح الأسعار لصفوف الأصناف (استعلام واحد لكل الرد) */
function stripInternal(p) {
  if (p && Object.prototype.hasOwnProperty.call(p, 'name_search')) delete p.name_search;
  return p;
}

function attachTiers(rows) {
  if (!rows.length) return rows;
  const tiers = all(db, 'SELECT product_id, min_qty_milli, unit_price_piasters FROM product_tiers ORDER BY min_qty_milli');
  const byProduct = new Map();
  for (const t of tiers) {
    if (!byProduct.has(t.product_id)) byProduct.set(t.product_id, []);
    byProduct.get(t.product_id).push(t);
  }
  for (const p of rows) { p.tiers = byProduct.get(p.id) || []; stripInternal(p); }
  return rows;
}

const SNAPSHOT_MAX_ROWS = Math.max(1, Number(process.env.SNAPSHOT_MAX_ROWS || 20000) || 20000);
const SNAPSHOT_OVERLAP_MS = 5000;
const SNAPSHOT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/** snapshot=1 — كتالوج كامل أول مرة، وبعده دلتا بـupdated_since */
function productsSnapshot(query) {
  const now = nowIso();
  const raw = toAsciiNumber((query.get('updated_since') || '')).trim();
  let full = true;
  let sinceMs = 0;
  if (raw) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed) && Date.now() - parsed <= SNAPSHOT_MAX_AGE_MS) {
      full = false;
      sinceMs = parsed;
    }
  }

  if (full) {
    const rows = all(db, `SELECT * FROM products WHERE is_active = 1
                           ORDER BY name_ar, id LIMIT ${SNAPSHOT_MAX_ROWS + 1}`);
    if (rows.length > SNAPSHOT_MAX_ROWS) {
      throw new ApiError(413, 'snapshot_too_large',
        `الكتالوج أكبر من ${SNAPSHOT_MAX_ROWS} صنف — استخدم البحث بالصفحات بدل التحميل الكامل.`);
    }
    attachTiers(rows);
    return { count: rows.length, products: rows, deleted_ids: [], deleted: [], server_time: now, full: true,
             normalizer_version: NORMALIZER_VERSION };
  }

  // طرح ٥ ثواني overlap — العميل بيدوبليكيت بـid
  const since = new Date(sinceMs - SNAPSHOT_OVERLAP_MS).toISOString();
  const rows = all(db, `SELECT * FROM products WHERE updated_at >= ?
                         ORDER BY updated_at, id LIMIT ${SNAPSHOT_MAX_ROWS + 1}`, since);
  if (rows.length > SNAPSHOT_MAX_ROWS) {
    throw new ApiError(413, 'snapshot_too_large',
      `التغييرات من ${raw} أكتر من ${SNAPSHOT_MAX_ROWS} صنف — اعمل refresh كامل.`);
  }
  const deleted = all(db, 'SELECT product_id, removed_at FROM product_tombstones WHERE removed_at >= ? ORDER BY product_id', since);
  attachTiers(rows);
  return {
    count: rows.length, products: rows,
    deleted_ids: deleted.map((r) => r.product_id),
    // العميل بيطبّق الحذف بس لو removed_at أحدث من updated_at اللي عنده
    deleted,
    server_time: now, full: false, normalizer_version: NORMALIZER_VERSION,
  };
}

/** وضع الأدمن: صفحات + بحث عربي + ترتيب */
function productsPage(query) {
  const intParam = (name, fallback, min, max) => {
    const raw = query.get(name);
    if (raw == null || raw === '') return fallback;
    const n = Number(toAsciiNumber(raw).trim());
    if (!Number.isFinite(n) || !Number.isInteger(n)) {
      throw new ApiError(400, 'validation', `قيمة غير صحيحة في الحقل: ${name}`);
    }
    return Math.min(max, Math.max(min, n));
  };

  let page = intParam('page', 1, 1, 1_000_000);
  if (page < 1) page = 1;
  const perPage = intParam('per_page', 50, 1, 200);

  const active = (query.get('active') || '1').toLowerCase();
  let activeSql = 'is_active = 1';
  if (query.get('all') === '1' || active === 'all') activeSql = '1 = 1';
  else if (active === '0') activeSql = 'is_active = 0';
  else if (active !== '1') throw new ApiError(400, 'validation', 'قيمة غير صحيحة في الحقل: active');

  const q = (query.get('q') || '').trim();
  const tokens = searchTokens(q);
  const where = [activeSql];
  const params = [];
  if (tokens.length) {
    const nameConds = tokens.map(() => 'name_search LIKE ?').join(' AND ');
    where.push(`((${nameConds}) OR barcode LIKE ?)`);
    for (const t of tokens) params.push(`%${t}%`);
    params.push(`${q}%`);
  }
  if (query.get('low') === '1') where.push('stock_milli <= min_stock_milli');
  if (query.get('spice') === '1') where.push('is_spice = 1');
  const whereSql = where.join(' AND ');

  const sort = (query.get('sort') || 'name').toLowerCase();
  const order = sort === 'stock' ? 'stock_milli ASC, id ASC'
    : sort === 'updated' ? 'updated_at DESC, id ASC'
      : 'name_ar ASC, id ASC';

  const orderParts = [];
  const orderParams = [];
  if (tokens.length) { orderParts.push('(barcode = ?) DESC'); orderParams.push(q); }
  orderParts.push(order);

  const total = get(db, `SELECT COUNT(*) AS n FROM products WHERE ${whereSql}`, ...params).n;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const rows = page > pages ? [] : all(db, `SELECT * FROM products WHERE ${whereSql}
                                             ORDER BY ${orderParts.join(', ')}
                                             LIMIT ? OFFSET ?`,
    ...params, ...orderParams, perPage, (page - 1) * perPage);
  attachTiers(rows);
  return { page, per_page: perPage, pages, total_count: total, products: rows };
}

route('GET', '/api/products', ({ query }) => {
  if (query.get('snapshot') === '1') return productsSnapshot(query);

  const paginated = ['page', 'per_page', 'active', 'sort'].some((k) => query.has(k));
  if (paginated) return productsPage(query);

  // ---- الوضع القديم (توافق خلفي بالحرف) ----
  console.warn('[deprecated] /api/products بدون page/per_page/snapshot — استخدم snapshot=1 أو الصفحات');
  const q = (query.get('q') || '').trim();
  const includeInactive = query.get('all') === '1';
  const where = [];
  const params = [];
  if (!includeInactive) where.push('is_active = 1');
  if (q) { where.push('(name_ar LIKE ? OR barcode LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
  const limit = Math.min(Number(toAsciiNumber(query.get('limit') || '500')) || 500, 2000);
  const rows = all(db, `SELECT * FROM products ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
                         ORDER BY is_active DESC, name_ar LIMIT ${limit}`, ...params);
  attachTiers(rows);
  return { count: rows.length, products: rows };
});

route('GET', '/api/products/barcode/:code', ({ params }) => {
  const p = get(db, 'SELECT * FROM products WHERE barcode = ?', params.code);
  if (!p) throw new ApiError(404, 'not_found', 'مفيش صنف بالباركود ده.');
  return { product: stripInternal(p) };
});

route('GET', '/api/products/:id', ({ params }) => {
  const p = getProduct(needInt(params.id, 'id', { min: 1 }));
  if (!p) throw new ApiError(404, 'not_found', 'الصنف غير موجود.');
  const tiers = all(db, `SELECT min_qty_milli, unit_price_piasters FROM product_tiers
                          WHERE product_id = ? ORDER BY min_qty_milli`, p.id);
  const history = all(db, `SELECT * FROM price_history WHERE product_id = ? ORDER BY changed_at DESC LIMIT 100`, p.id);
  return { product: stripInternal(p), tiers, price_history: history, returnable: returnableFor(p.id) };
});

route('GET', '/api/products/:id/returnable', ({ params }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const p = getProduct(id);
  if (!p) throw new ApiError(404, 'not_found', 'الصنف غير موجود.');
  return { product_id: id, ...returnableFor(id) };
});

function productPayload(body, existing = null) {
  const name_ar = needText(body.name_ar, 'name_ar', { max: 120 });
  const unit = String(body.unit || 'piece');
  if (!['piece', 'kilo'].includes(unit)) throw bad('invalid_unit', 'الوحدة لازم تكون قطعة أو كيلو.');
  const barcodeRaw = body.barcode == null ? '' : String(body.barcode).trim();
  const barcode = barcodeRaw === '' ? null : barcodeRaw.slice(0, 60);
  const purchase = needInt(body.purchase_price_piasters, 'purchase_price_piasters', { min: 0 });
  const sale = needInt(body.sale_price_piasters, 'sale_price_piasters', { min: 0 });
  const stock = body.stock_milli == null ? (existing ? existing.stock_milli : 0) : needInt(body.stock_milli, 'stock_milli', { min: 0 });
  const minStock = body.min_stock_milli == null ? (existing ? existing.min_stock_milli : 0) : needInt(body.min_stock_milli, 'min_stock_milli', { min: 0 });
  const isActive = body.is_active == null ? (existing ? existing.is_active : 1) : needBool(body.is_active, 'is_active');
  const tracksSerial = body.tracks_serial == null ? (existing ? existing.tracks_serial : 0) : needBool(body.tracks_serial, 'tracks_serial');
  const warranty = body.warranty_months == null ? (existing ? existing.warranty_months : 0) : needInt(body.warranty_months, 'warranty_months', { min: 0, max: 120 });
  const isSpice = body.is_spice == null ? (existing ? existing.is_spice : 0) : needBool(body.is_spice, 'is_spice');
  return { name_ar, barcode, unit, purchase, sale, stock, minStock, isActive, tracksSerial, warranty, isSpice,
           name_search: normalize_ar(name_ar) };
}

/** يستبدل شرائح أسعار الوزن لصنف */
function replaceTiers(productId, tiers) {
  if (!Array.isArray(tiers)) return;
  run(db, 'DELETE FROM product_tiers WHERE product_id = ?', productId);
  for (const t of tiers) {
    const minQty = needInt(t.min_qty_milli, 'min_qty_milli', { min: 1 });
    const price = needInt(t.unit_price_piasters, 'unit_price_piasters', { min: 0 });
    run(db, 'INSERT INTO product_tiers (product_id, min_qty_milli, unit_price_piasters) VALUES (?,?,?)',
      productId, minQty, price);
  }
}

/** الباركود فريد — رسالة واضحة بدل خطأ قاعدة بيانات */
function assertBarcodeFree(barcode, excludeId = null) {
  if (!barcode) return;
  const clash = get(db, 'SELECT id, name_ar FROM products WHERE barcode = ? AND id <> ?',
    barcode, excludeId == null ? -1 : excludeId);
  if (clash) {
    throw new ApiError(409, 'duplicate_barcode', `الباركود ${barcode} مستخدم بالفعل في «${clash.name_ar}».`);
  }
}

route('POST', '/api/products', ({ body, user }) => {
  const p = productPayload(body);
  const now = nowIso();
  assertBarcodeFree(p.barcode);
  return tx(db, () => {
    // id من عدّاد خاص — الحذف مينفعش يسمح بإعادة استخدام id (بيكسر الـtombstones)
    const id = nextProductId(db);
    run(db, `INSERT INTO products (id, name_ar, barcode, unit, purchase_price_piasters, sale_price_piasters,
                                   stock_milli, min_stock_milli, tracks_serial, warranty_months, is_spice,
                                   is_active, created_at, updated_at, name_search)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      id, p.name_ar, p.barcode, p.unit, p.purchase, p.sale, p.stock, p.minStock,
      p.tracksSerial, p.warranty, p.isSpice, p.isActive, now, now, p.name_search);
    replaceTiers(id, body.tiers);
    if (p.stock > 0) {
      run(db, `INSERT INTO stock_adjustments (product_id, created_at, delta_milli, reason, actor)
               VALUES (?,?,?,?,?)`, id, now, p.stock, 'رصيد افتتاحي', actorName(body, user));
    }
    return { product: stripInternal(getProduct(id)), tiers: all(db, 'SELECT * FROM product_tiers WHERE product_id = ?', id) };
  });
});

route('PUT', '/api/products/:id', ({ params, body, user }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const existing = getProduct(id);
  if (!existing) throw new ApiError(404, 'not_found', 'الصنف غير موجود.');
  // المخزون مش بيتكتب بالرقم المطلق من هنا: الكتابة المطلقة بتمسح أي بيع حصل في النص
  // (lost update). التعديل لازم يعدّي على /adjust عشان يتسجل كتسوية باسم اللي عملها.
  if (body.stock_milli != null) {
    const asked = needInt(body.stock_milli, 'stock_milli', { min: 0 });
    if (asked !== existing.stock_milli) {
      throw new ApiError(409, 'stock_requires_adjustment',
        'المخزون بيتعدّل من شاشة التسوية (POST /api/products/:id/adjust) مش من تعديل الصنف.');
    }
  }
  const p = productPayload(body, existing);
  const who = actorName(body, user);
  assertBarcodeFree(p.barcode, id);
  return tx(db, () => {
    // سجل تغيير السعر: مين غيّره وامتى وقبل وبعد
    const priceChanged = p.sale !== existing.sale_price_piasters || p.purchase !== existing.purchase_price_piasters;
    if (priceChanged) {
      run(db, `INSERT INTO price_history (product_id, changed_at, changed_by,
                                         old_purchase_piasters, new_purchase_piasters,
                                         old_sale_piasters, new_sale_piasters, note)
               VALUES (?,?,?,?,?,?,?,?)`,
        id, nowIso(), who, existing.purchase_price_piasters, p.purchase,
        existing.sale_price_piasters, p.sale, body.note || null);
    }
    run(db, `UPDATE products SET name_ar=?, barcode=?, unit=?, purchase_price_piasters=?, sale_price_piasters=?,
                                stock_milli=?, min_stock_milli=?, tracks_serial=?, warranty_months=?, is_spice=?,
                                is_active=?, updated_at=?, name_search=? WHERE id=?`,
      p.name_ar, p.barcode, p.unit, p.purchase, p.sale, p.stock, p.minStock,
      p.tracksSerial, p.warranty, p.isSpice, p.isActive, nowIso(), p.name_search, id);
    replaceTiers(id, body.tiers);
    return { product: stripInternal(getProduct(id)), price_changed: priceChanged };
  });
});

/** حذف نهائي: أثر في product_tombstones، وممنوع لو الصنف اتباع قبل كده */
route('DELETE', '/api/products/:id', ({ params }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const p = getProduct(id);
  if (!p) throw new ApiError(404, 'not_found', 'الصنف غير موجود.');
  const used = get(db, 'SELECT (SELECT COUNT(*) FROM sale_lines WHERE product_id = ?) + (SELECT COUNT(*) FROM return_lines WHERE product_id = ?) AS n', id, id).n;
  if (used > 0) {
    throw new ApiError(409, 'product_in_use',
      'الصنف ده عليه فواتير أو مرتجعات — اعملّه تعطيل بدل الحذف.');
  }
  const now = nowIso();
  return tx(db, () => {
    run(db, 'DELETE FROM product_tiers WHERE product_id = ?', id);
    run(db, 'DELETE FROM stock_adjustments WHERE product_id = ?', id);
    run(db, 'DELETE FROM price_history WHERE product_id = ?', id);
    run(db, 'DELETE FROM products WHERE id = ?', id);
    run(db, 'INSERT OR REPLACE INTO product_tombstones (product_id, removed_at) VALUES (?,?)', id, now);
    reserveDeletedProductId(db, id);
    return { deleted: true, product_id: id, removed_at: now };
  });
});

route('POST', '/api/products/:id/adjust', ({ params, body, user }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const p = getProduct(id);
  if (!p) throw new ApiError(404, 'not_found', 'الصنف غير موجود.');
  const delta = needInt(body.delta_milli, 'delta_milli');
  const reason = needText(body.reason, 'reason', { max: 200 });
  // قراءة قديمة؟ العميل بيبعت المخزون اللي شافه وقت ما فتح الشاشة — لو اتغير
  // في النص (بيع في تاب تاني) بنرفض بدل ما نطبّق فرق مبني على رقم بايت.
  if (body.expected_stock_milli != null) {
    const expected = needInt(body.expected_stock_milli, 'expected_stock_milli', { min: 0 });
    if (expected !== p.stock_milli) {
      throw new ApiError(409, 'stock_changed',
        `المخزون اتغير من ${expected / 1000} لـ${p.stock_milli / 1000} بعد ما فتحت الشاشة. راجع العدّ وحاول تاني.`);
    }
  }
  if (p.stock_milli + delta < 0) throw bad('negative_stock', 'التسوية هتخلي المخزون بالسالب.');
  return tx(db, () => {
    run(db, 'INSERT INTO stock_adjustments (product_id, created_at, delta_milli, reason, actor) VALUES (?,?,?,?,?)',
      id, nowIso(), delta, reason, actorName(body, user));
    run(db, 'UPDATE products SET stock_milli = stock_milli + ?, updated_at = ? WHERE id = ?', delta, nowIso(), id);
    return { product: stripInternal(getProduct(id)) };
  });
});

// --- full-store inventory count (جرد كامل للمحل) --------------------------
// الكاشير يبدأ ويعدّ ويحفظ؛ المدير بس يعتمد أو يلغي أو يصدّر أسعار الشراء.
// العدّ نفسه ما بيلمسش المخزون. الاعتماد معاملة واحدة: لو أي صنف هيتطبق
// مخزونه اتغير بعد snapshot الجرد (بيع/مرتجع/تسوية)، بنرفض الكل بدل ما
// نمسح حركة حقيقية برقم عدّ قديم.
const INVENTORY_STATUSES = new Set(['open', 'approved', 'cancelled']);

function inventoryActor(user) {
  return {
    id: user ? user.id : null,
    name: user ? String(user.display_name || user.username).slice(0, 80) : actorName(null, null),
  };
}

function inventoryIsManager(user) {
  // user=null لا يحصل إلا لو auth مقفول صراحة في التطوير/الاختبارات القديمة؛
  // مع auth شغال الـdispatcher بيرفض المجهول والكاشير قبل ما يوصل هنا.
  return !user || user.role === 'manager';
}

function inventoryValuePiasters(qtyMilli, purchasePricePiasters) {
  return Math.round((Number(qtyMilli || 0) * Number(purchasePricePiasters || 0)) / 1000);
}

function inventorySummary(countId) {
  const row = get(db, `
    SELECT
      COUNT(*) AS total_lines,
      COALESCE(SUM(CASE WHEN l.counted_qty_milli IS NOT NULL THEN 1 ELSE 0 END), 0) AS counted_lines,
      COALESCE(SUM(CASE WHEN l.counted_qty_milli IS NOT NULL
                          AND l.counted_qty_milli <> l.system_qty_milli THEN 1 ELSE 0 END), 0) AS difference_lines,
      COALESCE(SUM(CASE WHEN p.id IS NULL OR p.stock_milli <> l.system_qty_milli THEN 1 ELSE 0 END), 0) AS conflict_lines,
      COALESCE(SUM(CAST(ROUND(l.system_qty_milli * l.purchase_price_piasters / 1000.0) AS INTEGER)), 0) AS system_value_piasters,
      COALESCE(SUM(CASE WHEN l.counted_qty_milli IS NULL THEN 0
                        ELSE CAST(ROUND(l.counted_qty_milli * l.purchase_price_piasters / 1000.0) AS INTEGER) END), 0) AS counted_value_piasters,
      COALESCE(SUM(CASE WHEN l.counted_qty_milli IS NOT NULL AND l.counted_qty_milli < l.system_qty_milli
                        THEN CAST(ROUND((l.system_qty_milli - l.counted_qty_milli) * l.purchase_price_piasters / 1000.0) AS INTEGER)
                        ELSE 0 END), 0) AS shortage_value_piasters,
      COALESCE(SUM(CASE WHEN l.counted_qty_milli IS NOT NULL AND l.counted_qty_milli > l.system_qty_milli
                        THEN CAST(ROUND((l.counted_qty_milli - l.system_qty_milli) * l.purchase_price_piasters / 1000.0) AS INTEGER)
                        ELSE 0 END), 0) AS surplus_value_piasters
    FROM inventory_count_lines l
    LEFT JOIN products p ON p.id = l.product_id
    WHERE l.inventory_count_id = ?`, countId);
  const total = Number(row.total_lines || 0);
  const counted = Number(row.counted_lines || 0);
  return {
    total_lines: total,
    counted_lines: counted,
    uncounted_lines: total - counted,
    difference_lines: Number(row.difference_lines || 0),
    conflict_lines: Number(row.conflict_lines || 0),
    system_value_piasters: Number(row.system_value_piasters || 0),
    counted_value_piasters: Number(row.counted_value_piasters || 0),
    shortage_value_piasters: Number(row.shortage_value_piasters || 0),
    surplus_value_piasters: Number(row.surplus_value_piasters || 0),
    net_difference_piasters: Number(row.surplus_value_piasters || 0) - Number(row.shortage_value_piasters || 0),
  };
}

function inventorySessionView(row, user) {
  if (!row) return null;
  const summary = inventorySummary(row.id);
  const view = {
    id: row.id,
    status: row.status,
    note: row.note,
    created_at: row.created_at,
    created_at_local: fmtCairo(row.created_at),
    created_by_user_id: row.created_by_user_id,
    created_by_name: row.created_by_name,
    approved_at: row.approved_at,
    approved_at_local: row.approved_at ? fmtCairo(row.approved_at) : null,
    approved_by_user_id: row.approved_by_user_id,
    approved_by_name: row.approved_by_name,
    cancelled_at: row.cancelled_at,
    cancelled_at_local: row.cancelled_at ? fmtCairo(row.cancelled_at) : null,
    cancelled_by_user_id: row.cancelled_by_user_id,
    cancelled_by_name: row.cancelled_by_name,
    uncounted_policy: row.uncounted_policy,
    updated_at: row.updated_at,
    total_lines: summary.total_lines,
    counted_lines: summary.counted_lines,
    uncounted_lines: summary.uncounted_lines,
    difference_lines: summary.difference_lines,
    conflict_lines: summary.conflict_lines,
  };
  if (inventoryIsManager(user)) {
    view.system_value_piasters = summary.system_value_piasters;
    view.counted_value_piasters = summary.counted_value_piasters;
    view.shortage_value_piasters = summary.shortage_value_piasters;
    view.surplus_value_piasters = summary.surplus_value_piasters;
    view.net_difference_piasters = summary.net_difference_piasters;
  }
  return view;
}

function getInventoryCount(id) {
  return get(db, 'SELECT * FROM inventory_counts WHERE id = ?', id);
}

function requireInventoryCount(id) {
  const row = getInventoryCount(id);
  if (!row) throw new ApiError(404, 'inventory_count_not_found', 'جلسة الجرد دي مش موجودة.');
  return row;
}

function requireOpenInventoryCount(id) {
  const row = requireInventoryCount(id);
  if (row.status !== 'open') {
    throw new ApiError(409, 'inventory_count_not_open', 'جلسة الجرد دي مقفولة ومش قابلة للتعديل.');
  }
  return row;
}

function inventoryLineView(row, user) {
  const counted = row.counted_qty_milli == null ? null : Number(row.counted_qty_milli);
  const system = Number(row.system_qty_milli || 0);
  const current = row.current_stock_milli == null ? null : Number(row.current_stock_milli);
  const view = {
    id: row.id,
    inventory_count_id: row.inventory_count_id,
    product_id: row.product_id,
    name_ar: row.product_name_snapshot,
    barcode: row.barcode_snapshot,
    unit: row.unit_snapshot,
    system_qty_milli: system,
    current_stock_milli: current,
    counted_qty_milli: counted,
    difference_milli: counted == null ? null : counted - system,
    stock_changed: current == null || current !== system,
    counted_by_user_id: row.counted_by_user_id,
    counted_by_name: row.counted_by_name,
    counted_at: row.counted_at,
    counted_at_local: row.counted_at ? fmtCairo(row.counted_at) : null,
    adjustment_id: row.adjustment_id,
  };
  if (inventoryIsManager(user)) {
    view.purchase_price_piasters = Number(row.purchase_price_piasters || 0);
    view.system_value_piasters = inventoryValuePiasters(system, row.purchase_price_piasters);
    view.counted_value_piasters = counted == null ? null : inventoryValuePiasters(counted, row.purchase_price_piasters);
    view.difference_value_piasters = counted == null ? null
      : inventoryValuePiasters(counted - system, row.purchase_price_piasters);
  }
  return view;
}

function inventoryLineByProduct(countId, productId) {
  return get(db, `
    SELECT l.*, p.stock_milli AS current_stock_milli
      FROM inventory_count_lines l
      LEFT JOIN products p ON p.id = l.product_id
     WHERE l.inventory_count_id = ? AND l.product_id = ?`, countId, productId);
}

function saveInventoryCountedQty(countId, productId, countedQtyMilli, user) {
  const actor = inventoryActor(user);
  const now = nowIso();
  const info = run(db, `
    UPDATE inventory_count_lines
       SET counted_qty_milli = ?, counted_by_user_id = ?, counted_by_name = ?, counted_at = ?
     WHERE inventory_count_id = ? AND product_id = ?`,
    countedQtyMilli, actor.id, actor.name, countedQtyMilli == null ? null : now, countId, productId);
  if (!info.changes) {
    throw new ApiError(404, 'inventory_line_not_found', 'الصنف ده مش داخل جلسة الجرد دي.');
  }
  run(db, 'UPDATE inventory_counts SET updated_at = ? WHERE id = ?', now, countId);
  return inventoryLineView(inventoryLineByProduct(countId, productId), user);
}

route('GET', '/api/inventory-counts', ({ query, user }) => {
  const status = String(query.get('status') || '').trim();
  if (status && !INVENTORY_STATUSES.has(status)) {
    throw bad('invalid_inventory_status', 'حالة الجرد لازم تكون open أو approved أو cancelled.');
  }
  const limitRaw = query.get('limit');
  const limit = limitRaw == null || limitRaw === '' ? 50
    : Math.min(200, Math.max(1, needInt(limitRaw, 'limit', { min: 1, max: 200 })));
  const rows = status
    ? all(db, 'SELECT * FROM inventory_counts WHERE status = ? ORDER BY id DESC LIMIT ?', status, limit)
    : all(db, 'SELECT * FROM inventory_counts ORDER BY id DESC LIMIT ?', limit);
  const open = get(db, "SELECT * FROM inventory_counts WHERE status = 'open' ORDER BY id DESC LIMIT 1");
  return {
    count: rows.length,
    open_count_id: open ? open.id : null,
    inventory_counts: rows.map((row) => inventorySessionView(row, user)),
  };
});

route('POST', '/api/inventory-counts', ({ body, user }) => {
  const note = body.note == null || String(body.note).trim() === ''
    ? null : needText(body.note, 'note', { max: 300 });
  const actor = inventoryActor(user);
  const now = nowIso();
  return tx(db, () => {
    const open = get(db, "SELECT id FROM inventory_counts WHERE status = 'open' ORDER BY id DESC LIMIT 1");
    if (open) {
      throw new ApiError(409, 'inventory_count_already_open',
        `فيه جلسة جرد مفتوحة بالفعل (#${open.id}). كمّلها أو خلي المدير يلغيها قبل بدء جلسة جديدة.`);
    }
    const info = run(db, `
      INSERT INTO inventory_counts
        (status, note, created_at, created_by_user_id, created_by_name, updated_at)
      VALUES ('open', ?, ?, ?, ?, ?)`, note, now, actor.id, actor.name, now);
    const id = Number(info.lastInsertRowid);
    run(db, `
      INSERT INTO inventory_count_lines
        (inventory_count_id, product_id, product_name_snapshot, name_search_snapshot,
         barcode_snapshot, unit_snapshot, system_qty_milli, purchase_price_piasters)
      SELECT ?, id, name_ar, name_search, barcode, unit, stock_milli, purchase_price_piasters
        FROM products
       WHERE is_active = 1
       ORDER BY name_ar, id`, id);
    const summary = inventorySummary(id);
    run(db, `
      UPDATE inventory_counts
         SET total_lines = ?, system_value_piasters = ?, updated_at = ?
       WHERE id = ?`, summary.total_lines, summary.system_value_piasters, now, id);
    audit(db, {
      user, action: 'inventory_count_started', entity: 'inventory_count', entityId: id,
      details: { total_lines: summary.total_lines, note },
    });
    return { inventory_count: inventorySessionView(getInventoryCount(id), user) };
  });
});

route('GET', '/api/inventory-counts/:id', ({ params, query, user }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const session = requireInventoryCount(id);
  const filter = String(query.get('filter') || 'all').trim();
  if (!['all', 'counted', 'uncounted', 'differences', 'conflicts'].includes(filter)) {
    throw bad('invalid_inventory_filter', 'فلتر الجرد غير معروف.');
  }
  const page = Math.max(1, needInt(query.get('page') || 1, 'page', { min: 1, max: 1000000 }));
  const perPage = Math.min(200, Math.max(1, needInt(query.get('per_page') || 100, 'per_page', { min: 1, max: 200 })));
  const q = String(query.get('q') || '').trim();
  const tokens = searchTokens(q);
  const where = ['l.inventory_count_id = ?'];
  const args = [id];
  if (filter === 'counted') where.push('l.counted_qty_milli IS NOT NULL');
  if (filter === 'uncounted') where.push('l.counted_qty_milli IS NULL');
  if (filter === 'differences') {
    where.push('l.counted_qty_milli IS NOT NULL AND l.counted_qty_milli <> l.system_qty_milli');
  }
  if (filter === 'conflicts') where.push('(p.id IS NULL OR p.stock_milli <> l.system_qty_milli)');
  if (tokens.length) {
    const conds = tokens.map(() => 'l.name_search_snapshot LIKE ?').join(' AND ');
    where.push(`((${conds}) OR l.barcode_snapshot LIKE ?)`);
    for (const token of tokens) args.push(`%${token}%`);
    args.push(`${q}%`);
  }
  const whereSql = where.join(' AND ');
  const total = get(db, `
    SELECT COUNT(*) AS n
      FROM inventory_count_lines l
      LEFT JOIN products p ON p.id = l.product_id
     WHERE ${whereSql}`, ...args).n;
  const pages = Math.max(1, Math.ceil(total / perPage));
  const rows = page > pages ? [] : all(db, `
    SELECT l.*, p.stock_milli AS current_stock_milli
      FROM inventory_count_lines l
      LEFT JOIN products p ON p.id = l.product_id
     WHERE ${whereSql}
     ORDER BY (l.barcode_snapshot = ?) DESC, l.product_name_snapshot, l.id
     LIMIT ? OFFSET ?`, ...args, q, perPage, (page - 1) * perPage);
  return {
    inventory_count: inventorySessionView(session, user),
    page,
    per_page: perPage,
    pages,
    total_count: total,
    lines: rows.map((row) => inventoryLineView(row, user)),
  };
});

route('PUT', '/api/inventory-counts/:id/lines/:product_id', ({ params, body, user }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const productId = needInt(params.product_id, 'product_id', { min: 1 });
  requireOpenInventoryCount(id);
  if (!Object.prototype.hasOwnProperty.call(body, 'counted_qty_milli')) {
    throw bad('missing_counted_qty_milli', 'ابعت counted_qty_milli، أو null لمسح العدّ.');
  }
  const counted = body.counted_qty_milli == null
    ? null : needInt(body.counted_qty_milli, 'counted_qty_milli', { min: 0, max: 1000000000 });
  return tx(db, () => {
    requireOpenInventoryCount(id);
    const line = saveInventoryCountedQty(id, productId, counted, user);
    return { line, inventory_count: inventorySessionView(getInventoryCount(id), user) };
  });
});

route('POST', '/api/inventory-counts/:id/count-by-barcode', ({ params, body, user }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  requireOpenInventoryCount(id);
  const barcode = needText(body.barcode, 'barcode', { max: 80 });
  const hasQty = Object.prototype.hasOwnProperty.call(body, 'counted_qty_milli')
    && body.counted_qty_milli != null;
  const requestedQty = hasQty
    ? needInt(body.counted_qty_milli, 'counted_qty_milli', { min: 0, max: 1000000000 }) : null;
  return tx(db, () => {
    requireOpenInventoryCount(id);
    const row = get(db, `
      SELECT l.*, p.stock_milli AS current_stock_milli
        FROM inventory_count_lines l
        LEFT JOIN products p ON p.id = l.product_id
       WHERE l.inventory_count_id = ? AND l.barcode_snapshot = ?`, id, barcode);
    if (!row) {
      throw new ApiError(404, 'inventory_line_not_found', 'الباركود ده مش داخل جلسة الجرد دي.');
    }
    let counted = requestedQty;
    if (counted == null) {
      if (row.unit_snapshot !== 'piece') {
        throw bad('missing_counted_qty_milli', 'الصنف بالكيلو: اكتب الوزن الفعلي قبل الحفظ.');
      }
      counted = Number(row.counted_qty_milli || 0) + 1000;
    }
    const line = saveInventoryCountedQty(id, row.product_id, counted, user);
    return { line, inventory_count: inventorySessionView(getInventoryCount(id), user) };
  });
});

route('POST', '/api/inventory-counts/:id/uncounted-zero', ({ params, body, user }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  requireOpenInventoryCount(id);
  if (body.confirm !== true && body.confirm !== 1 && body.confirm !== 'true') {
    throw bad('missing_confirm', 'لازم تأكيد صريح قبل اعتبار غير المعدود صفر.');
  }
  const actor = inventoryActor(user);
  const now = nowIso();
  return tx(db, () => {
    requireOpenInventoryCount(id);
    const info = run(db, `
      UPDATE inventory_count_lines
         SET counted_qty_milli = 0, counted_by_user_id = ?, counted_by_name = ?, counted_at = ?
       WHERE inventory_count_id = ? AND counted_qty_milli IS NULL`,
      actor.id, actor.name, now, id);
    run(db, 'UPDATE inventory_counts SET updated_at = ? WHERE id = ?', now, id);
    audit(db, {
      user, action: 'inventory_uncounted_marked_zero', entity: 'inventory_count', entityId: id,
      details: { lines: Number(info.changes || 0) },
    });
    return {
      marked_zero: Number(info.changes || 0),
      inventory_count: inventorySessionView(getInventoryCount(id), user),
    };
  });
});

route('POST', '/api/inventory-counts/:id/approve', ({ params, body, user, req }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const policyRaw = body.uncounted_policy == null ? '' : String(body.uncounted_policy).trim();
  if (policyRaw && !['keep', 'zero'].includes(policyRaw)) {
    throw bad('invalid_uncounted_policy', 'اختيار غير المعدود لازم يكون keep أو zero.');
  }
  const actor = inventoryActor(user);
  const now = nowIso();
  return tx(db, () => {
    const session = requireInventoryCount(id);
    if (session.status !== 'open') {
      throw new ApiError(409, 'inventory_count_not_open', 'جلسة الجرد دي اتقفلت قبل كده ومش هتتعتمد مرتين.');
    }
    const before = inventorySummary(id);
    if (before.uncounted_lines > 0 && !policyRaw) {
      throw new ApiError(409, 'inventory_uncounted_policy_required',
        `فيه ${before.uncounted_lines} صنف غير معدود. اختار صراحة: يفضل زي النظام (keep) ولا يبقى صفر (zero).`);
    }
    const policy = policyRaw || 'keep';
    if (policy === 'zero' && before.uncounted_lines > 0) {
      run(db, `
        UPDATE inventory_count_lines
           SET counted_qty_milli = 0, counted_by_user_id = ?, counted_by_name = ?, counted_at = ?
         WHERE inventory_count_id = ? AND counted_qty_milli IS NULL`,
        actor.id, actor.name, now, id);
    }

    const lines = all(db, `
      SELECT l.*, p.stock_milli AS current_stock_milli, p.is_active AS product_is_active
        FROM inventory_count_lines l
        LEFT JOIN products p ON p.id = l.product_id
       WHERE l.inventory_count_id = ? AND l.counted_qty_milli IS NOT NULL
       ORDER BY l.id`, id);
    const conflicts = lines.filter((line) => line.current_stock_milli == null
      || Number(line.current_stock_milli) !== Number(line.system_qty_milli));
    if (conflicts.length) {
      const names = conflicts.slice(0, 5).map((line) => `«${line.product_name_snapshot}»`).join('، ');
      throw new ApiError(409, 'inventory_stock_changed',
        `المخزون اتغير أثناء الجرد في ${conflicts.length} صنف (${names}${conflicts.length > 5 ? '…' : ''}). الاعتماد وقف كله، راجع العدّ أو الغي الجلسة وابدأ snapshot جديد.`);
    }

    let adjustments = 0;
    for (const line of lines) {
      const delta = Number(line.counted_qty_milli) - Number(line.system_qty_milli);
      if (delta === 0) continue;
      const info = run(db, `
        INSERT INTO stock_adjustments
          (product_id, created_at, delta_milli, reason, inventory_count_id, actor)
        VALUES (?, ?, ?, ?, ?, ?)`,
        line.product_id, now, delta, `جرد كامل للمحل #${id}`, id, actor.name);
      run(db, 'UPDATE products SET stock_milli = ?, updated_at = ? WHERE id = ?',
        Number(line.counted_qty_milli), now, line.product_id);
      run(db, 'UPDATE inventory_count_lines SET adjustment_id = ? WHERE id = ?',
        Number(info.lastInsertRowid), line.id);
      adjustments += 1;
    }

    const summary = inventorySummary(id);
    run(db, `
      UPDATE inventory_counts
         SET status = 'approved', approved_at = ?, approved_by_user_id = ?, approved_by_name = ?,
             uncounted_policy = ?, total_lines = ?, counted_lines = ?, difference_lines = ?,
             system_value_piasters = ?, counted_value_piasters = ?, shortage_value_piasters = ?,
             surplus_value_piasters = ?, net_difference_piasters = ?, updated_at = ?
       WHERE id = ? AND status = 'open'`,
      now, actor.id, actor.name, policy, summary.total_lines, summary.counted_lines,
      summary.difference_lines, summary.system_value_piasters, summary.counted_value_piasters,
      summary.shortage_value_piasters, summary.surplus_value_piasters,
      summary.net_difference_piasters, now, id);
    audit(db, {
      user, action: 'inventory_count_approved', entity: 'inventory_count', entityId: id,
      details: {
        uncounted_policy: policy,
        adjustments,
        counted_lines: summary.counted_lines,
        uncounted_lines: summary.uncounted_lines,
        difference_lines: summary.difference_lines,
        shortage_value_piasters: summary.shortage_value_piasters,
        surplus_value_piasters: summary.surplus_value_piasters,
        net_difference_piasters: summary.net_difference_piasters,
      },
      ip: req.socket && req.socket.remoteAddress,
    });
    return {
      approved: true,
      adjustments,
      inventory_count: inventorySessionView(getInventoryCount(id), user),
    };
  });
});

route('POST', '/api/inventory-counts/:id/cancel', ({ params, body, user, req }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const actor = inventoryActor(user);
  const now = nowIso();
  return tx(db, () => {
    const session = requireInventoryCount(id);
    if (session.status !== 'open') {
      throw new ApiError(409, 'inventory_count_not_open', 'جلسة الجرد دي مقفولة ومش هتتلغي تاني.');
    }
    const summary = inventorySummary(id);
    run(db, `
      UPDATE inventory_counts
         SET status = 'cancelled', cancelled_at = ?, cancelled_by_user_id = ?,
             cancelled_by_name = ?, total_lines = ?, counted_lines = ?, difference_lines = ?,
             system_value_piasters = ?, counted_value_piasters = ?, shortage_value_piasters = ?,
             surplus_value_piasters = ?, net_difference_piasters = ?, updated_at = ?
       WHERE id = ? AND status = 'open'`,
      now, actor.id, actor.name, summary.total_lines, summary.counted_lines,
      summary.difference_lines, summary.system_value_piasters, summary.counted_value_piasters,
      summary.shortage_value_piasters, summary.surplus_value_piasters,
      summary.net_difference_piasters, now, id);
    audit(db, {
      user, action: 'inventory_count_cancelled', entity: 'inventory_count', entityId: id,
      details: {
        counted_lines: summary.counted_lines,
        uncounted_lines: summary.uncounted_lines,
        reason: body.reason ? String(body.reason).slice(0, 300) : null,
      },
      ip: req.socket && req.socket.remoteAddress,
    });
    return { cancelled: true, inventory_count: inventorySessionView(getInventoryCount(id), user) };
  });
});

route('GET', '/api/inventory-counts/:id/export', ({ params, user }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const session = requireInventoryCount(id);
  const rows = all(db, `
    SELECT l.*, p.stock_milli AS current_stock_milli
      FROM inventory_count_lines l
      LEFT JOIN products p ON p.id = l.product_id
     WHERE l.inventory_count_id = ?
     ORDER BY l.product_name_snapshot, l.id`, id);
  const csvCell = (value) => {
    const s = value == null ? '' : String(value);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const qty = (milli) => milli == null ? '' : String(Number(milli) / 1000);
  const egpValue = (piasters) => piasters == null ? '' : (Number(piasters) / 100).toFixed(2);
  const header = [
    'رقم الجرد', 'الحالة', 'الصنف', 'الباركود', 'الوحدة', 'كمية النظام',
    'الكمية الحالية', 'العد الفعلي', 'فرق الكمية', 'سعر الشراء بالجنيه',
    'قيمة فرق الشراء بالجنيه', 'عدّه', 'وقت العد',
  ];
  const lines = rows.map((row) => {
    const view = inventoryLineView(row, user);
    return [
      id, session.status, view.name_ar, view.barcode || '', view.unit === 'kilo' ? 'كيلو' : 'قطعة',
      qty(view.system_qty_milli), qty(view.current_stock_milli), qty(view.counted_qty_milli),
      qty(view.difference_milli), egpValue(view.purchase_price_piasters),
      egpValue(view.difference_value_piasters), view.counted_by_name || '', view.counted_at || '',
    ].map(csvCell).join(',');
  });
  return {
    filename: `inventory-count-${id}.csv`,
    content_type: 'text/csv; charset=utf-8',
    csv: '\uFEFF' + [header.map(csvCell).join(','), ...lines].join('\r\n') + '\r\n',
    inventory_count: inventorySessionView(session, user),
  };
});

// --- sales -----------------------------------------------------------------
route('POST', '/api/sales', ({ body, user }) => createSale(body, user));

route('GET', '/api/sales', ({ query }) => {
  // التاريخ لازم يتفحص هنا كمان — قيمة بايظة كانت بتوصل لـcairoDayRange وترمي 500
  const range = cairoDayRange(needDate(query.get('date')) || todayCairo());
  const rows = all(db, `SELECT s.id, s.created_at, s.payment_method, s.total_piasters, s.synced_offline,
                               c.name_ar AS customer_name,
                               (SELECT COUNT(*) FROM sale_lines WHERE sale_id = s.id) AS item_count
                          FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
                         WHERE s.created_at >= ? AND s.created_at < ?
                         ORDER BY s.id DESC LIMIT 200`, range.start, range.end);
  return { day: range.day, count: rows.length, sales: rows.map((r) => ({ ...r, created_at_local: fmtCairo(r.created_at) })) };
});

route('GET', '/api/sales/:id', ({ params }) => {
  const s = saleReceipt(needInt(params.id, 'id', { min: 1 }));
  if (!s) throw new ApiError(404, 'not_found', 'الفاتورة غير موجودة.');
  return { sale: s };
});

// --- invoices (شاشة الفواتير) ----------------------------------------------
/** نطاق الفواتير بالتاريخ المحلي (القاهرة) */
function invoiceRange(kind) {
  const today = todayCairo();
  const shiftDay = (day, n) => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  };
  if (kind === 'yesterday') {
    const d = shiftDay(today, -1);
    const r = cairoDayRange(d);
    return { kind, label: 'أمس', from: d, to: d, start: r.start, end: r.end };
  }
  if (kind === '7d') {
    const from = shiftDay(today, -6);
    return { kind, label: 'آخر ٧ أيام', from, to: today, start: cairoDayRange(from).start, end: cairoDayRange(today).end };
  }
  if (kind === 'month') {
    const from = `${today.slice(0, 8)}01`;
    return { kind, label: 'هذا الشهر', from, to: today, start: cairoDayRange(from).start, end: cairoDayRange(today).end };
  }
  const r = cairoDayRange(today);
  return { kind: 'today', label: 'اليوم', from: today, to: today, start: r.start, end: r.end };
}

function invoiceStatus(totalPiasters, returnedPiasters) {
  if (!returnedPiasters) return 'complete';
  return returnedPiasters >= totalPiasters ? 'returned' : 'partial';
}

route('GET', '/api/invoices', ({ query }) => {
  const range = invoiceRange(query.get('range') || 'today');
  const q = (query.get('q') || '').trim();
  // أرقام الكويري هنا مش بتترفض لو بايظة (توافق خلفي)، بس لازم تفضل منتهية:
  // Number('1e999') = Infinity و LIMIT Infinity بيرمي 500
  const finite = (raw, fallback) => {
    const n = Number(toAsciiNumber(String(raw == null ? '' : raw)).trim());
    return Number.isFinite(n) ? Math.floor(n) : fallback;
  };
  const page = Math.max(1, finite(query.get('page'), 1));
  const perPage = Math.min(100, Math.max(5, finite(query.get('per_page'), 20)));

  const filters = ['s.created_at >= ?', 's.created_at < ?'];
  const params = [range.start, range.end];
  if (q) {
    if (/^\d+$/.test(q)) { filters.push('s.id = ?'); params.push(Number(q)); }
    else { filters.push('CAST(s.id AS TEXT) LIKE ?'); params.push(`%${q}%`); }
  }
  const where = filters.join(' AND ');

  const agg = get(db, `SELECT COUNT(*) AS n, COALESCE(SUM(s.total_piasters),0) AS total
                        FROM sales s WHERE ${where}`, ...params);
  const rows = all(db, `
    SELECT s.id, s.created_at, s.payment_method, s.total_piasters, s.cashier_name,
           c.name_ar AS customer_name,
           (SELECT COUNT(*) FROM sale_lines WHERE sale_id = s.id) AS item_count,
           (SELECT COALESCE(SUM(total_piasters),0) FROM returns WHERE sale_id = s.id) AS returned_piasters
      FROM sales s LEFT JOIN customers c ON c.id = s.customer_id
     WHERE ${where}
     ORDER BY s.id DESC
     LIMIT ? OFFSET ?`, ...params, perPage, (page - 1) * perPage);

  const pages = Math.max(1, Math.ceil(agg.n / perPage));
  return {
    range: range.kind, label: range.label, from: range.from, to: range.to,
    page, per_page: perPage, pages, total_count: agg.n, total_piasters: agg.total,
    invoices: rows.map((r) => ({
      ...r,
      created_at_local: fmtCairo(r.created_at),
      status: invoiceStatus(r.total_piasters, r.returned_piasters),
    })),
  };
});

route('GET', '/api/invoices/:id', ({ params }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const sale = saleReceipt(id);
  if (!sale) throw new ApiError(404, 'not_found', 'الفاتورة غير موجودة.');
  const ret = get(db, `SELECT COUNT(*) AS n, COALESCE(SUM(total_piasters),0) AS total
                         FROM returns WHERE sale_id = ?`, id);
  return {
    sale,
    returned_piasters: ret.total,
    returned_count: ret.n,
    status: invoiceStatus(sale.total_piasters, ret.total),
  };
});

// --- returns ---------------------------------------------------------------
route('POST', '/api/returns', ({ body, user }) => ({ return: createReturn(body, user) }));

route('GET', '/api/returns', ({ query }) => {
  // التاريخ لازم يتفحص هنا كمان — قيمة بايظة كانت بتوصل لـcairoDayRange وترمي 500
  const range = cairoDayRange(needDate(query.get('date')) || todayCairo());
  const rows = all(db, `SELECT r.*, c.name_ar AS customer_name,
                               (SELECT COUNT(*) FROM return_lines WHERE return_id = r.id) AS item_count
                          FROM returns r LEFT JOIN customers c ON c.id = r.customer_id
                         WHERE r.created_at >= ? AND r.created_at < ?
                         ORDER BY r.id DESC LIMIT 200`, range.start, range.end);
  return { day: range.day, count: rows.length, returns: rows.map((r) => ({ ...r, created_at_local: fmtCairo(r.created_at) })) };
});

route('GET', '/api/returns/:id', ({ params }) => {
  const r = returnView(needInt(params.id, 'id', { min: 1 }));
  if (!r) throw new ApiError(404, 'not_found', 'المرتجع غير موجود.');
  return { return: r };
});

// --- customers -------------------------------------------------------------
route('GET', '/api/customers', ({ query }) => {
  const q = (query.get('q') || '').trim();
  const rows = all(db, `
    SELECT c.id, c.name_ar, c.note, c.created_at,
           COALESCE((SELECT SUM(amount_piasters) FROM credit_ledger WHERE customer_id = c.id),0) AS balance_piasters,
           (SELECT MAX(created_at) FROM credit_ledger WHERE customer_id = c.id) AS last_activity_at
      FROM customers c
     WHERE c.is_active = 1 ${q ? 'AND c.name_ar LIKE ?' : ''}
     ORDER BY balance_piasters DESC, c.name_ar LIMIT 500`, ...(q ? [`%${q}%`] : []));
  const total = rows.reduce((a, r) => a + r.balance_piasters, 0);
  return { count: rows.length, total_balance_piasters: total, customers: rows };
});

route('POST', '/api/customers', ({ body }) => {
  const name = needText(body.name_ar, 'name_ar', { max: 80 });
  const existing = get(db, 'SELECT id, name_ar FROM customers WHERE name_ar = ? AND is_active = 1', name);
  if (existing && body.allow_duplicate !== true) {
    throw new ApiError(409, 'duplicate_customer', `فيه عميل بنفس الاسم بالفعل (#${existing.id}). لو ده عميل تاني، أكد الإضافة.`);
  }
  const info = run(db, 'INSERT INTO customers (name_ar, note, created_at) VALUES (?,?,?)', name, body.note || null, nowIso());
  return customerView(Number(info.lastInsertRowid));
});

route('GET', '/api/customers/:id', ({ params }) => {
  const v = customerView(needInt(params.id, 'id', { min: 1 }));
  if (!v) throw new ApiError(404, 'not_found', 'العميل غير موجود.');
  return v;
});

route('POST', '/api/customers/:id/payments', ({ params, body }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const c = get(db, 'SELECT * FROM customers WHERE id = ? AND is_active = 1', id);
  if (!c) throw new ApiError(404, 'not_found', 'العميل غير موجود.');
  const amount = needInt(body.amount_piasters, 'amount_piasters', { min: 1 });
  const method = String(body.method || 'cash');
  if (!['cash', 'wallet'].includes(method)) throw bad('invalid_method', 'طريقة الدفع غير معروفة.');
  const balance = get(db, 'SELECT COALESCE(SUM(amount_piasters),0) v FROM credit_ledger WHERE customer_id = ?', id).v;
  if (amount > balance) {
    throw bad('overpayment', `المبلغ أكبر من رصيد العميل (${(balance / 100).toFixed(2)} ج.م).`);
  }
  const shiftId = resolveShiftId(body);
  return tx(db, () => {
    const now = nowIso();
    const info = run(db, 'INSERT INTO customer_payments (customer_id, shift_id, created_at, amount_piasters, method) VALUES (?,?,?,?,?)',
      id, shiftId, now, amount, method);
    run(db, `INSERT INTO credit_ledger (customer_id, kind, amount_piasters, payment_id, note, created_at)
             VALUES (?, 'payment', ?, ?, ?, ?)`, id, -amount, Number(info.lastInsertRowid),
      `دفعة نقدية ${(amount / 100).toFixed(2)} ج.م`, now);
    return customerView(id);
  });
});

// --- shifts ----------------------------------------------------------------
route('GET', '/api/shifts/current', () => {
  const sh = openShift();
  return { shift: sh ? shiftView(sh) : null };
});

route('GET', '/api/shifts', () => {
  const rows = all(db, 'SELECT * FROM shifts ORDER BY id DESC LIMIT 20');
  return { count: rows.length, shifts: rows.map(shiftView) };
});

route('POST', '/api/shifts/open', ({ body, user }) => {
  const opening = needInt(body.opening_cash_piasters, 'opening_cash_piasters', { min: 0 });
  if (openShift()) throw new ApiError(409, 'shift_already_open', 'فيه وردية مفتوحة بالفعل. اقفلها الأول.');
  const info = run(db, "INSERT INTO shifts (opened_at, opening_cash_piasters, cashier_name, status) VALUES (?,?,?,'open')",
    nowIso(), opening, actorName(body, user));
  return { shift: shiftView(get(db, 'SELECT * FROM shifts WHERE id = ?', Number(info.lastInsertRowid))) };
});

route('POST', '/api/shifts/close', ({ body }) => {
  const sh = openShift();
  if (!sh) throw new ApiError(409, 'no_open_shift', 'مفيش وردية مفتوحة.');
  const counted = needInt(body.counted_cash_piasters, 'counted_cash_piasters', { min: 0 });
  const expected = shiftView(sh).expected_cash_piasters;
  const closedAt = nowIso();
  run(db, `UPDATE shifts SET closed_at = ?, counted_cash_piasters = ?, expected_cash_piasters = ?,
                             difference_piasters = ?, status = 'closed' WHERE id = ?`,
    closedAt, counted, expected, counted - expected, sh.id);
  // نسخة عند إقفال الوردية: ده الوقت اللي اليوم بيتقفل فيه والفلوس بتتعد
  let backup = null;
  try { backup = backupNow('shift-close'); }
  catch (err) { console.error('⚠️  النسخة الاحتياطية فشلت بعد إقفال الوردية:', err && err.message); }
  return { shift: shiftView(get(db, 'SELECT * FROM shifts WHERE id = ?', sh.id)), backup };
});

// --- serials + settings + price history ------------------------------------
route('GET', '/api/serials', ({ query }) => {
  const q = (query.get('q') || '').trim();
  if (!q) return { count: 0, serials: [] };
  const rows = all(db, `
    SELECT s.serial, s.warranty_months, s.warranty_until, s.created_at AS sold_at,
           p.id AS product_id, p.name_ar AS product_name,
           sa.id AS sale_id, sa.total_piasters, sa.payment_method, c.name_ar AS customer_name
      FROM sale_line_serials s
      JOIN products p ON p.id = s.product_id
      JOIN sale_lines sl ON sl.id = s.sale_line_id
      JOIN sales sa ON sa.id = sl.sale_id
      LEFT JOIN customers c ON c.id = sa.customer_id
     WHERE s.serial LIKE ?
     ORDER BY s.created_at DESC LIMIT 50`, `%${q}%`);
  return {
    count: rows.length,
    serials: rows.map((r) => ({
      ...r,
      sold_at_local: fmtCairo(r.sold_at),
      warranty_until_local: r.warranty_until ? fmtCairo(r.warranty_until) : null,
    })),
  };
});

route('GET', '/api/settings', () => {
  const rows = all(db, 'SELECT key, value FROM settings');
  return { settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) };
});

route('PUT', '/api/settings', ({ body }) => {
  const allowed = ['shop_name', 'shop_address', 'shop_phone', 'cashier_name', 'print_mode'];
  return tx(db, () => {
    for (const key of allowed) {
      if (body[key] == null) continue;
      const value = String(body[key]).trim().slice(0, 120);
      if (!value) continue;
      run(db, 'INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', key, value);
    }
    const rows = all(db, 'SELECT key, value FROM settings');
    return { settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) };
  });
});

route('GET', '/api/price-history', ({ query }) => {
  const pid = query.get('product_id') ? needInt(query.get('product_id'), 'product_id', { min: 1 }) : null;
  const rows = pid
    ? all(db, `SELECT h.*, p.name_ar FROM price_history h JOIN products p ON p.id = h.product_id
                WHERE h.product_id = ? ORDER BY h.changed_at DESC LIMIT 200`, Number(pid))
    : all(db, `SELECT h.*, p.name_ar FROM price_history h JOIN products p ON p.id = h.product_id
                ORDER BY h.changed_at DESC LIMIT 200`);
  return {
    count: rows.length,
    changes: rows.map((r) => ({ ...r, changed_at_local: fmtCairo(r.changed_at) })),
  };
});

// --- report ----------------------------------------------------------------
route('GET', '/api/report/daily', ({ query }) => dailyReport(needDate(query.get('date')) || todayCairo()));

// ---------------------------------------------------------------------------
// auth: users, sessions, permissions
// ---------------------------------------------------------------------------
const COOKIE = 'pos_session';

function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isHttps(req) {
  return req.socket && req.socket.encrypted ? true : String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

function sessionCookie(req, token, maxAgeSeconds) {
  const bits = [`${COOKIE}=${encodeURIComponent(token)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${maxAgeSeconds}`];
  if (isHttps(req)) bits.push('Secure');
  return bits.join('; ');
}

function userCount() {
  return get(db, 'SELECT COUNT(*) AS n FROM users WHERE is_active = 1').n;
}

// --- أول تشغيل: مستخدم مدير من البيئة، وإلا الإنتاج مش بيقوم ---
if (userCount() === 0) {
  const adminUser = (process.env.POS_ADMIN_USER || '').trim().toLowerCase();
  const adminPass = process.env.POS_ADMIN_PASSWORD || '';
  if (adminUser && adminPass) {
    let hash;
    try { hash = hashPassword(adminPass); }
    catch { fatal('auth_bootstrap_failed', ['POS_ADMIN_PASSWORD لازم ٨ حروف على الأقل.']); }
    run(db, `INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
             VALUES (?,?,?,'manager',1,?)`, adminUser, 'مدير المحل', hash, nowIso());
    console.log(`      تم إنشاء مستخدم المدير: ${adminUser} (كلمة السر من POS_ADMIN_PASSWORD)`);
  } else if (IS_PROD) {
    fatal('auth_not_configured', [
      'مفيش أي مستخدم في القاعدة، والسيرفر مش بيقوم في الإنتاج من غير تسجيل دخول.',
      'ظبط POS_ADMIN_USER و POS_ADMIN_PASSWORD لأول إقلاع، وبعدها غيّر كلمة السر من شاشة المستخدمين.',
    ]);
  } else {
    console.warn('      ⚠️  مفيش مستخدمين لسه — الـAPI مفتوح في وضع التطوير. أنشئ مستخدم قبل النشر.');
  }
}

/** auth بيتفعّل أول ما يبقى فيه مستخدم. الإنتاج مش بيقوم من غير مستخدم. */
// Auth is enforced whenever accounts exist, in demo/production, or when
// explicitly required. Evaluated per request so creating the first manager
// immediately closes anonymous access without a restart.
function authEnforced() {
  return process.env.POS_REQUIRE_AUTH !== '0';
}
const PUBLIC_ROUTES = new Set([
  'GET /api/health',
  'POST /api/auth/login',
  'POST /api/auth/demo',
  'GET /api/auth/me',
  'POST /api/auth/logout',
]);

function currentUser(req) {
  return sessionUser(db, cookies(req)[COOKIE]);
}

route('POST', '/api/auth/login', ({ body, req }) => {
  const username = String(body.username || '').trim().toLowerCase();
  const password = String(body.password || '');
  const ip = req.socket && req.socket.remoteAddress;
  if (!username || !password) throw bad('missing_credentials', 'اكتب اسم المستخدم وكلمة السر.');

  const lockedFor = loginBlocked(username);
  if (lockedFor) {
    throw new ApiError(429, 'too_many_attempts', `محاولات كتير غلط. جرّب بعد ${Math.ceil(lockedFor / 60)} دقيقة.`);
  }
  const u = get(db, 'SELECT * FROM users WHERE username = ? AND is_active = 1', username);
  const ok = u && verifyPassword(password, u.password_hash);
  if (!ok) {
    noteLoginFailure(username);
    audit(db, { user: null, action: 'login_failed', entity: 'user', entityId: username, ip });
    throw new ApiError(401, 'invalid_credentials', 'اسم المستخدم أو كلمة السر غلط.');
  }
  clearLoginFailures(username);
  const s = createSession(db, u.id);
  run(db, 'UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), u.id);
  const user = { id: u.id, username: u.username, display_name: u.display_name, role: u.role };
  audit(db, { user, action: 'login', entity: 'user', entityId: u.id, ip });
  return { user, expires_at: s.expiresAt, _cookie: sessionCookie(req, s.token, s.maxAgeSeconds) };
});

// دخول الديمو: POST بس، وبيشتغل في وضع الديمو فقط.
// GET على المسار ده بياخد 405 من جدول المسارات — مفيش رابط بيسجّل حد بالغلط.
const demoLogins = new Map();   // ip -> {count, since}
const DEMO_LOGINS_PER_HOUR = 30;
route('POST', '/api/auth/demo', ({ req }) => {
  if (!DEMO) throw new ApiError(404, 'not_found', 'مفيش وضع ديمو على النسخة دي.');
  const ip = (req.socket && req.socket.remoteAddress) || 'unknown';
  const now = Date.now();
  const rec = demoLogins.get(ip);
  if (!rec || now - rec.since > 3600000) demoLogins.set(ip, { count: 1, since: now });
  else if (++rec.count > DEMO_LOGINS_PER_HOUR) {
    throw new ApiError(429, 'too_many_demo_logins', 'دخلت الديمو كتير من الشبكة دي. جرّب بعد شوية.');
  }

  let u = get(db, "SELECT * FROM users WHERE username = 'demo'");
  if (!u) {
    // كلمة سر عشوائية مش معروفة لحد: الحساب ده بيتفتح من الباب ده بس
    const hash = hashPassword(randomUUID());
    run(db, `INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
             VALUES ('demo', ?, ?, 'manager', 1, ?)`, 'زائر (ديمو)', hash, nowIso());
    u = get(db, "SELECT * FROM users WHERE username = 'demo'");
  }
  const s = createSession(db, u.id);
  run(db, 'UPDATE users SET last_login_at = ? WHERE id = ?', nowIso(), u.id);
  const user = { id: u.id, username: u.username, display_name: u.display_name, role: u.role };
  audit(db, { user, action: 'demo_login', entity: 'user', entityId: u.id, ip });
  return { user, demo: true, note: DEMO_NOTE, expires_at: s.expiresAt, _cookie: sessionCookie(req, s.token, s.maxAgeSeconds) };
});

route('POST', '/api/auth/logout', ({ req }) => {
  const user = currentUser(req);
  destroySession(db, cookies(req)[COOKIE]);
  if (user) audit(db, { user, action: 'logout', entity: 'user', entityId: user.id, ip: req.socket && req.socket.remoteAddress });
  return { ok: true, _cookie: `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` };
});

route('GET', '/api/auth/me', ({ req }) => {
  const user = currentUser(req);
  return { user: user || null, auth_required: authEnforced(), demo: DEMO, demo_note: DEMO ? DEMO_NOTE : null };
});

// --- users (manager only) ---
route('GET', '/api/users', () => ({
  count: get(db, 'SELECT COUNT(*) AS n FROM users').n,
  users: all(db, 'SELECT id, username, display_name, role, is_active, created_at, last_login_at FROM users ORDER BY id'),
}));

route('POST', '/api/users', ({ body, req }) => {
  const username = String(body.username || '').trim().toLowerCase();
  if (!/^[a-z0-9._-]{3,40}$/.test(username)) throw bad('invalid_username', 'اسم المستخدم: حروف إنجليزي وأرقام ونقطة، من ٣ لـ٤٠.');
  const role = String(body.role || 'cashier');
  if (!ROLES.includes(role)) throw bad('invalid_role', 'الدور لازم يكون cashier أو manager.');
  let hash;
  try { hash = hashPassword(String(body.password || '')); }
  catch (e) { throw bad('invalid_password', 'كلمة السر لازم ٨ حروف على الأقل.'); }
  if (get(db, 'SELECT id FROM users WHERE username = ?', username)) throw new ApiError(409, 'duplicate_username', 'اسم المستخدم مستعمل.');
  const info = run(db, `INSERT INTO users (username, display_name, password_hash, role, is_active, created_at)
                        VALUES (?,?,?,?,1,?)`, username, String(body.display_name || '').slice(0, 80), hash, role, nowIso());
  const user = currentUser(req);
  audit(db, { user, action: 'user_created', entity: 'user', entityId: username, details: { role } });
  return { user: { id: Number(info.lastInsertRowid), username, role, display_name: body.display_name || '' } };
});

route('PUT', '/api/users/:id', ({ params, body, req }) => {
  const id = needInt(params.id, 'id', { min: 1 });
  const u = get(db, 'SELECT * FROM users WHERE id = ?', id);
  if (!u) throw new ApiError(404, 'not_found', 'المستخدم غير موجود.');
  if (body.role != null) {
    if (!ROLES.includes(String(body.role))) throw bad('invalid_role', 'دور غير معروف.');
    run(db, 'UPDATE users SET role = ? WHERE id = ?', String(body.role), id);
  }
  if (body.is_active != null) run(db, 'UPDATE users SET is_active = ? WHERE id = ?', body.is_active ? 1 : 0, id);
  if (body.display_name != null) run(db, 'UPDATE users SET display_name = ? WHERE id = ?', String(body.display_name).slice(0, 80), id);
  if (body.password) {
    let hash;
    try { hash = hashPassword(String(body.password)); } catch { throw bad('invalid_password', 'كلمة السر لازم ٨ حروف على الأقل.'); }
    run(db, 'UPDATE users SET password_hash = ? WHERE id = ?', hash, id);
    run(db, 'DELETE FROM sessions WHERE user_id = ?', id);   // كلمة سر جديدة = جلسات قديمة تموت
  }
  const me = currentUser(req);
  audit(db, { user: me, action: 'user_updated', entity: 'user', entityId: id, details: { role: body.role, is_active: body.is_active, password_reset: !!body.password } });
  return { user: get(db, 'SELECT id, username, display_name, role, is_active FROM users WHERE id = ?', id) };
});

route('GET', '/api/audit', ({ query }) => {
  const limit = Math.min(500, Math.max(1, Number(query.get('limit') || 100)));
  const rows = all(db, `SELECT * FROM audit_log ORDER BY id DESC LIMIT ?`, limit);
  return { count: rows.length, entries: rows.map((r) => ({ ...r, details: r.details ? JSON.parse(r.details) : null })) };
});

// --- which role may call which route (anything unlisted defaults to manage) ---
const PERM_BY_ROUTE = {
  'GET /api/state': 'read',
  'GET /api/products': 'read',
  'GET /api/products/barcode/:code': 'read',
  'GET /api/products/:id': 'read',
  'GET /api/products/:id/returnable': 'read',
  'POST /api/products': 'manage',
  'PUT /api/products/:id': 'manage',
  'DELETE /api/products/:id': 'manage',
  'POST /api/products/:id/adjust': 'manage',
  'POST /api/sales': 'sell',
  'GET /api/sales': 'read',
  'GET /api/sales/:id': 'read',
  'GET /api/invoices': 'read',
  'GET /api/invoices/:id': 'read',
  'POST /api/returns': 'sell',
  'GET /api/returns': 'read',
  'GET /api/returns/:id': 'read',
  'GET /api/customers': 'read',
  'POST /api/customers': 'sell',
  'GET /api/customers/:id': 'read',
  'POST /api/customers/:id/payments': 'sell',
  'GET /api/shifts/current': 'read',
  'GET /api/shifts': 'read',
  'POST /api/shifts/open': 'sell',
  'POST /api/shifts/close': 'sell',
  'GET /api/serials': 'read',
  'GET /api/settings': 'read',
  'PUT /api/settings': 'manage',
  'GET /api/price-history': 'manage',
  'GET /api/report/daily': 'manage',
  'GET /api/inventory-counts': 'inventory_count',
  'POST /api/inventory-counts': 'inventory_count',
  'GET /api/inventory-counts/:id': 'inventory_count',
  'PUT /api/inventory-counts/:id/lines/:product_id': 'inventory_count',
  'POST /api/inventory-counts/:id/count-by-barcode': 'inventory_count',
  'POST /api/inventory-counts/:id/uncounted-zero': 'inventory_count',
  'POST /api/inventory-counts/:id/approve': 'inventory_manage',
  'POST /api/inventory-counts/:id/cancel': 'inventory_manage',
  'GET /api/inventory-counts/:id/export': 'inventory_manage',
  'GET /api/admin/health': 'manage',
  'GET /api/admin/backups': 'manage',
  'POST /api/admin/demo-reset': 'manage',
  'POST /api/admin/backup': 'manage',
  'GET /api/admin/backup/:file': 'manage',
  'GET /api/users': 'manage',
  'POST /api/users': 'manage',
  'PUT /api/users/:id': 'manage',
  'GET /api/audit': 'manage',
  'GET /api/auth/me': 'read',
  'POST /api/auth/logout': 'read',
};
for (const r of routes) r.perm = PERM_BY_ROUTE[`${r.method} ${r.pattern}`] || 'manage';

// ---------------------------------------------------------------------------
// HTTP plumbing
// ---------------------------------------------------------------------------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
};

// رؤوس أمان على كل رد. الـCSP بيسمح بالـinline الموجود في index.html
// (سكربت الثيم + الـSVG sprite) وبيمنع أي أصل برّه السيرفر والتأطير والأوبجكت.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'content-security-policy': CSP,
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let tooBig = false;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      // فوق الحد: بنبطل نخزّن، بس بنفضل نسحب الباقي لحد الآخر. لو قطعنا
      // الاتصال العميل بيشوف ECONNRESET مش 413 (ده اللي كان بيحصل فوق ٨ ميجا).
      if (tooBig) return;
      if (size > BODY_LIMIT) { tooBig = true; chunks.length = 0; return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return reject(new ApiError(413, 'too_large', 'الطلب كبير جدًا.'));
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); } catch { reject(new ApiError(400, 'bad_json', 'صيغة الطلب غير صحيحة.')); }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

// ---------------------------------------------------------------------------
// CSRF: كل طلب بيغيّر حالة لازم يكون JSON، وميكونش جاي من أصل تاني
// ---------------------------------------------------------------------------
function hasBody(req) {
  if (req.headers['transfer-encoding'] != null) return true;
  return Number(req.headers['content-length'] || 0) > 0;
}

/** content-type لازم application/json — form post أو text/plain مرفوض 415 */
function assertJsonRequest(req) {
  if (!hasBody(req)) return;
  const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (ct === 'application/json' || ct.endsWith('+json')) return;
  throw new ApiError(415, 'unsupported_media_type',
    'الطلبات اللي بتغيّر بيانات لازم تكون content-type: application/json.');
}

/** الأصل لازم يطابق الـHost — أي Origin تاني (أو cross-site) يترفض 403 */
function assertSameOrigin(req) {
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site === 'cross-site') {
    throw new ApiError(403, 'cross_origin', 'الطلب جاي من موقع تاني — مرفوض.');
  }
  const origin = req.headers.origin;
  if (origin == null) return;                       // curl أو تطبيق مش متصفح
  const host = String(req.headers.host || '').toLowerCase();
  let originHost = '';
  try { originHost = new URL(String(origin)).host.toLowerCase(); } catch { originHost = ''; }
  if (!host || !originHost || originHost !== host) {
    throw new ApiError(403, 'cross_origin', 'الطلب جاي من أصل مختلف عن السيرفر — مرفوض.');
  }
}

// ---------------------------------------------------------------------------
// Basic auth + throttle (لكل IP ولكل بيانات اعتماد)
// ---------------------------------------------------------------------------
const authBuckets = new Map();   // key -> { count, firstAt, lockedUntil }

function clientIp(req) {
  const raw = String((req.socket && req.socket.remoteAddress) || '');
  return raw.replace(/^::ffff:/, '') || 'unknown';
}

function authDigest(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 32);
}

function lockRemaining(key, now) {
  const b = authBuckets.get(key);
  if (!b || !b.lockedUntil) return 0;
  return b.lockedUntil > now ? b.lockedUntil - now : 0;
}

function noteAuthFailure(key, now) {
  const b = authBuckets.get(key);
  if (!b || now - b.firstAt > AUTH_LOCKOUT_MS) {
    authBuckets.set(key, { count: 1, firstAt: now, lockedUntil: 0 });
  } else {
    b.count += 1;
    if (b.count >= AUTH_MAX_ATTEMPTS) b.lockedUntil = now + AUTH_LOCKOUT_MS;
  }
  if (authBuckets.size > 5000) {
    for (const [k, v] of authBuckets) {
      const stale = (v.lockedUntil ? v.lockedUntil : v.firstAt) + AUTH_LOCKOUT_MS < now;
      if (stale) authBuckets.delete(k);
    }
  }
}

function clearAuthBucket(key) {
  authBuckets.delete(key);
}

function tooManyAttempts(res, ms) {
  const seconds = Math.max(1, Math.ceil(ms / 1000));
  const body = JSON.stringify({ error: {
    code: 'too_many_attempts',
    message: `محاولات دخول كتير. جرّب تاني بعد ${seconds} ثانية.`,
    retry_after_seconds: seconds,
  } });
  res.writeHead(429, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'retry-after': String(seconds),
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end(body);
}

/** 401 + التحدي. من غير التحدي المتصفح مش بيعرف يبعت بيانات الاعتماد. */
function challenge(res) {
  res.writeHead(401, {
    'www-authenticate': 'Basic realm="POS"',
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...SECURITY_HEADERS,
  });
  res.end('مطلوب تسجيل الدخول');
}

function checkAuth(req, res) {
  if (!AUTH) return true;
  const header = req.headers.authorization || '';
  const now = Date.now();
  const ipKey = 'ip:' + clientIp(req);
  const credKey = 'cred:' + ipKey + ':' + authDigest(header);

  let presented = '';
  if (header.startsWith('Basic ')) presented = Buffer.from(header.slice(6), 'base64').toString('utf8');

  // كلمة سر صح بتعدي دايماً — حتى لو الـIP مقفول بمحاولات حد تاني
  if (presented !== '' && authDigest(presented) === authDigest(AUTH)) {
    clearAuthBucket(credKey);
    return true;
  }

  // طلب من غير بيانات اعتماد خالص (متصفح لسه بيفتح، manifest، favicon):
  // بنرد بالتحدي ومش بنحسبه محاولة فاشلة ومش بنرد 429. قبل كده كل فتح صفحة
  // كان بيتحسب محاولتين فاشلتين، وبعد كام فتحة الـIP بيتقفل والمتصفح الجديد
  // بياخد 429 بدل التحدي — يعني مفيش طريقة يسجّل دخول أصلاً.
  if (presented === '') { challenge(res); return false; }

  // من هنا: بيانات اعتماد متقدمة وغلط
  const credLock = lockRemaining(credKey, now);
  if (credLock) { tooManyAttempts(res, credLock); return false; }
  const ipLock = lockRemaining(ipKey, now);
  if (ipLock) { tooManyAttempts(res, ipLock); return false; }

  noteAuthFailure(ipKey, now);
  noteAuthFailure(credKey, now);
  challenge(res);
  return false;
}

function hasTraversalSegment(p) {
  return String(p).split(/[/\\]/).some((seg) => /^(\.|%2e){2}$/i.test(seg));
}

function serveStatic(req, res, pathname) {
  // decodeURIComponent بيرمي URIError على %-encoding بايظ — من غير الـcatch ده العملية كلها بتقع
  let rel;
  try { rel = decodeURIComponent(pathname); }
  catch {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
    res.end('مسار غير صالح');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  // null byte في المسار: fs.stat بيرمي ERR_INVALID_ARG_VALUE من غير try → العملية كلها كانت بتقع
  if (rel.includes('\0')) {
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
    res.end('مسار غير صالح');
    return;
  }
  // أي محاولة خروج من public/ بترجع 403 صريحة بدل ما تخدم index.html
  if (hasTraversalSegment(rel) || hasTraversalSegment(String(req.url || '').split('?')[0])) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
    res.end('forbidden');
    return;
  }
  const file = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403, SECURITY_HEADERS).end('forbidden'); return; }
  try {
    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) {
        // single-page app: unknown paths fall back to the shell
        if (!path.extname(rel)) return serveStatic(req, res, '/index.html');
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', ...SECURITY_HEADERS }).end('غير موجود');
        return;
      }
      const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache', 'content-length': st.size, ...SECURITY_HEADERS });
      fs.createReadStream(file).pipe(res);
    });
  } catch {
    // مسار مش صالح لـfs (مثلاً null byte) — 400 بدل ما العملية تقع
    res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...SECURITY_HEADERS });
    res.end('مسار غير صالح');
  }
}

// ---------------------------------------------------------------------------
// idempotency: نفس المفتاح (client_uuid أو Idempotency-Key) → نفس الرد، صف واحد
// ---------------------------------------------------------------------------
function idempotencyKey(req, body) {
  const fromBody = body && typeof body === 'object' && body.client_uuid != null
    ? String(body.client_uuid).trim().slice(0, 100) : '';
  const fromHeader = String(req.headers['idempotency-key'] || '').trim().slice(0, 100);
  return fromBody || fromHeader || null;
}

/**
 * الـhandler كله بيتنفّذ متزامن (node:sqlite sync)، فمفيش نقطة await بين
 * قراءة المفتاح وكتابته — طلبين متوازيين بيتنفّذوا واحد ورا التاني.
 */
function runIdempotent(req, method, pathname, body, handler) {
  const key = idempotencyKey(req, body);
  if (!key) return handler();
  const prior = get(db, 'SELECT method, path, response FROM idempotency_keys WHERE key = ?', key);
  if (prior) {
    if (prior.method !== method || prior.path !== pathname) {
      throw new ApiError(409, 'idempotency_key_reused', 'المفتاح ده اتستخدم قبل كده على مسار تاني.');
    }
    let stored = null;
    try { stored = JSON.parse(prior.response); } catch { stored = null; }
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
      // نفس شكل الرد الأصلي، بس متعلّم إنه إعادة (زي ما بيعمل البيع والمرتجع من جوّه)
      stored.deduplicated = true;
      for (const k of ['sale', 'return']) {
        if (stored[k] && typeof stored[k] === 'object') stored[k].deduplicated = true;
      }
    }
    return stored;
  }
  const out = handler();
  run(db, `INSERT OR IGNORE INTO idempotency_keys (key, method, path, status, response, created_at)
           VALUES (?,?,?,?,?,?)`, key, method, pathname, 200, JSON.stringify(out), nowIso());
  return out;
}

// آخر مرة فشلت فيها كتابة على القاعدة لسبب مش متوقع (قرص مليان، I/O error).
// /api/health بيقراها عشان المراقبة تحمرّ بدل ما تفضل خضراء والكاشير مش قادر يبيع.
let lastDbWriteErrorAt = 0;
const DB_WRITE_ERROR_WINDOW_MS = 60_000;

const server = http.createServer(async (req, res) => {
  let bodyRead = false;
  // أي body مش مقروء بيتسحب في الآخر — عشان العميل يشوف الرد بدل ECONNRESET
  const drain = () => { if (!bodyRead) req.resume(); };

  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    // Host هيدر بايظ كان بيوقّع العملية كلها هنا (TypeError: Invalid URL)
    drain();
    return sendJson(res, 400, { error: { code: 'bad_request_target', message: 'عنوان الطلب غير صالح.' } });
  }
  const pathname = url.pathname;

  if (!pathname.startsWith('/api/')) {
    // المتصفح بيجيب الـmanifest لوحده من غير بيانات اعتماد، فلو كان ورا auth
    // الـPWA مش بتتركب وكل فتح صفحة بيولّد 401 زيادة. الملف ده مفيهوش أي داتا.
    const isPublicFile = pathname === '/manifest.webmanifest';
    if (!isPublicFile && !checkAuth(req, res)) return drain();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      drain();
      res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8', allow: 'GET, HEAD', ...SECURITY_HEADERS }).end('الطريقة دي مش مدعومة');
      return;
    }
    return serveStatic(req, res, pathname);
  }
  if (pathname === '/api/health') {
    // عام بقصد: بيرجع ok والتاريخ بس، ومش بيكشف أي داتا.
    // مهم: لازم يقرا من القاعدة فعلاً — قبل كده كان بيرد 200 والسيرفر مش قادر
    // يكتب (قرص مليان/للقراءة فقط) وكل بيعة بتفشل والمراقبة خضراء.
    drain();
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return sendJson(res, 405, { error: { code: 'method_not_allowed', message: 'الطريقة دي مش مدعومة على المسار ده.' } });
    }
    try {
      const row = get(db, "SELECT value FROM meta WHERE key = 'db_id'");
      if (!row || !row.value) throw new Error('meta unreadable');
    } catch (err) {
      console.error('[health] قاعدة البيانات مش مقروءة:', err.message);
      return sendJson(res, 503, { ok: false, now: nowIso() });
    }
    if (Date.now() - lastDbWriteErrorAt < DB_WRITE_ERROR_WINDOW_MS) {
      return sendJson(res, 503, { ok: false, now: nowIso(), db_write_error: true });
    }
    return sendJson(res, 200, { ok: true, now: nowIso(), today: todayCairo(), commit: BUILD.commit, build: BUILD });
  }
  if (!checkAuth(req, res)) return drain();

  try {
    if (STATE_CHANGING.has(req.method)) {
      // CSRF: JSON بس، ومن نفس الأصل
      assertJsonRequest(req);
      assertSameOrigin(req);
    }
    let matched = null;
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = r.re.exec(pathname);
      if (m) { matched = { route: r, m }; break; }
    }
    if (!matched) {
      // distinguish "wrong method" from "no such route"
      const otherMethod = routes.some((r) => r.re.test(pathname));
      if (otherMethod) throw new ApiError(405, 'method_not_allowed', 'الطريقة دي مش مدعومة على المسار ده.');
      throw new ApiError(404, 'not_found', 'المسار غير موجود.');
    }
    const params = {};
    matched.route.keys.forEach((k, i) => {
      try { params[k] = toAsciiDigits(decodeURIComponent(matched.m[i + 1])); }
      catch { throw new ApiError(400, 'invalid_path', 'المسار فيه ترميز غير صالح.'); }
    });
    let body = {};
    if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
      bodyRead = true;
      body = await readBody(req);
    }
    const user = currentUser(req);
      const routeKey = `${req.method} ${matched.route.pattern}`;
      if (!PUBLIC_ROUTES.has(routeKey) && authEnforced()) {
        if (!user) throw new ApiError(401, 'not_authenticated', 'Login required.');
        if (DEMO && user.username === 'demo' && /^\/api\/(users|backups|audit)(\/|$)/.test(matched.route.pattern)) throw new ApiError(403, 'forbidden', 'Not available in demo.');
        if (matched.route.perm && !roleCan(user.role, matched.route.perm)) { audit(db, { user, action: 'forbidden', entity: 'route', entityId: routeKey, ip: req.socket && req.socket.remoteAddress }); throw new ApiError(403, 'forbidden', 'Insufficient role.'); }
      }
      const callHandler = () => matched.route.handler({ params, query: url.searchParams, body, req, user });
    const result = STATE_CHANGING.has(req.method)
      ? runIdempotent(req, req.method, pathname, body, callHandler)
      : await callHandler();
    if (result && result.file) {
      const data = fs.readFileSync(result.file);
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-disposition': `attachment; filename="${result.filename}"`,
        'content-length': data.length,
        'cache-control': 'no-store',
      });
      res.end(data);
      return;
    }
    const payload = await result;
      if (payload && typeof payload === 'object' && payload._cookie) {
        res.setHeader('set-cookie', payload._cookie);
        delete payload._cookie;
      }
      if (user && req.method !== 'GET' && !matched.route.pattern.startsWith('/api/auth/')) {
        const sale = payload && (payload.sale || payload.invoice || payload);
        audit(db, { user, action: `${req.method.toLowerCase()} ${matched.route.pattern}`, entity: matched.route.pattern.split('/')[2] || 'api', entityId: (payload && payload.id) || params.id || null, details: { shift_id: sale && sale.shift_id, total_piasters: sale && (sale.total_piasters ?? (sale.total != null ? Math.round(sale.total * 100) : undefined)) }, ip: req.socket && req.socket.remoteAddress });
      }
      sendJson(res, 200, payload);
  } catch (err) {
    const mapped = mapSqliteError(err);
    if (mapped instanceof ApiError) {
      sendJson(res, mapped.status, { error: { code: mapped.code, message: mapped.message } });
    } else {
      console.error('[api]', pathname, err);
      if (STATE_CHANGING.has(req.method)) lastDbWriteErrorAt = Date.now();
      sendJson(res, 500, { error: { code: 'internal', message: 'حصل خطأ في السيرفر.' } });
    }
  } finally {
    drain();
  }
});

function lanAddresses() {
  const out = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list || []) {
      if (ni.family === 'IPv4' && !ni.internal) out.push(ni.address);
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  🛒  نظام كاشير البقالة — شغال');
  console.log(`      على الجهاز:   http://localhost:${PORT}`);
  for (const ip of lanAddresses()) console.log(`      من الموبايل:  http://${ip}:${PORT}   (نفس شبكة الواي فاي)`);
  console.log(`      قاعدة البيانات: ${DB_FILE}`);
  if (seedResult.seeded) console.log(`      تم تجهيز محل تجريبي: ${seedResult.products} صنف، ${seedResult.customers} عملاء`);
  if (AUTH) console.log('      محمي بكلمة سر (Basic auth)');
  console.log('');
});
