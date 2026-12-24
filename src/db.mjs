import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { normalize_ar, NORMALIZER_VERSION } from './normalize.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export function openDb(file) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(fs.readFileSync(path.join(here, 'schema.sql'), 'utf8'));
  migrate(db);
  return db;
}

/** إضافات على قواعد موجودة بالفعل — كل واحدة بتتخطى لو العمود موجود. */
function migrate(db) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols('returns').includes('sale_id')) {
    db.exec('ALTER TABLE returns ADD COLUMN sale_id INTEGER REFERENCES sales (id)');
    db.exec('CREATE INDEX IF NOT EXISTS returns_sale_idx ON returns (sale_id)');
  }

  // v3: قاعدة "مفيش بيع برّه وردية مفتوحة" بقت "مفيش بيع برّه وردية كانت مفتوحة وقت البيع".
  // لازم نعيد بناء الـtrigger على القواعد القديمة كمان، لأن CREATE TRIGGER IF NOT EXISTS
  // مش بيلمس trigger موجود.
  db.exec('DROP TRIGGER IF EXISTS sales_need_open_shift');
  db.exec(`CREATE TRIGGER sales_need_open_shift
             BEFORE INSERT ON sales
             WHEN NOT EXISTS (
               SELECT 1 FROM shifts s
                WHERE s.id = NEW.shift_id
                  AND (
                    (s.status = 'open'
                     AND (NEW.synced_offline = 0
                          OR julianday(NEW.created_at) >= julianday(s.opened_at) - (5.0 / 1440)))
                    OR (NEW.synced_offline = 1
                        AND s.closed_at IS NOT NULL
                        AND julianday(NEW.created_at) >= julianday(s.opened_at)
                        AND julianday(NEW.created_at) <= julianday(s.closed_at))
                  )
             )
             BEGIN SELECT RAISE(ABORT, 'shift_not_open'); END`);

  // v2: المرتجعات بقت idempotent — نفس client_uuid ميعملش مرتجعين
  if (!cols('returns').includes('client_uuid')) {
    db.exec('ALTER TABLE returns ADD COLUMN client_uuid TEXT');
  }
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS returns_client_uuid_idx
               ON returns (client_uuid) WHERE client_uuid IS NOT NULL`);
  } catch (err) {
    console.error('[migrate] فهرس client_uuid للمرتجع ما اتعملش (فيه تكرار؟):', err.message);
  }

  // --- v2: البحث العربي + الدلتا -------------------------------------------
  if (!cols('products').includes('name_search')) {
    db.exec('ALTER TABLE products ADD COLUMN name_search TEXT');
  }

  // updated_at: الباكفيل من created_at — بس للصفوف اللي تاريخها سليم
  const badDates = db.prepare(`SELECT COUNT(*) AS n FROM products
                                WHERE created_at IS NULL OR created_at = ''
                                   OR datetime(created_at) IS NULL`).get().n;
  if (badDates) console.warn(`[migrate] ${badDates} صنف تاريخه مش سليم — updated_at هياخد وقت الميجريشن`);
  db.exec(`UPDATE products SET updated_at = created_at
             WHERE (updated_at IS NULL OR updated_at = '')
               AND created_at IS NOT NULL AND created_at <> ''
               AND datetime(created_at) IS NOT NULL`);
  db.exec(`UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
             WHERE updated_at IS NULL OR updated_at = ''`);

  db.exec('CREATE INDEX IF NOT EXISTS products_active_name_idx ON products (is_active, name_ar)');
  db.exec('CREATE INDEX IF NOT EXISTS products_updated_idx ON products (updated_at)');
  db.exec(`CREATE TABLE IF NOT EXISTS product_tombstones (
             product_id INTEGER PRIMARY KEY,
             removed_at TEXT NOT NULL)`);
  db.exec('CREATE INDEX IF NOT EXISTS product_tombstones_removed_idx ON product_tombstones (removed_at)');

  // فهرس فريد جزئي على الباركود — لو فيه تكرار في قاعدة قديمة منكسرش الإقلاع
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS products_barcode_unique_idx
               ON products (barcode) WHERE barcode IS NOT NULL AND barcode <> ''`);
  } catch (err) {
    console.error('[migrate] فهرس الباركود الفريد ما اتعملش (فيه تكرار؟):', err.message);
  }

  // كل تعديل على المنتج من غير ما يحدّث updated_at بنفسه → السيرفر يختمه
  db.exec(`CREATE TRIGGER IF NOT EXISTS products_touch_self
             AFTER UPDATE ON products
             WHEN NEW.updated_at IS OLD.updated_at
             BEGIN
               UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                WHERE id = NEW.id;
             END`);
  // تعديل شرائح الوزن لازم يبان في الدلتا
  for (const ev of ['INSERT', 'UPDATE', 'DELETE']) {
    const ref = ev === 'DELETE' ? 'OLD' : 'NEW';
    db.exec(`CREATE TRIGGER IF NOT EXISTS product_tiers_touch_${ev.toLowerCase()}
               AFTER ${ev} ON product_tiers
               BEGIN
                 UPDATE products SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
                  WHERE id = ${ref}.product_id;
               END`);
  }

  // عدّاد ids: الحذف مينفعش يسمح بإعادة استخدام id (هيكسر الـtombstones)
  db.exec('CREATE TABLE IF NOT EXISTS product_id_seq (id INTEGER PRIMARY KEY CHECK (id = 1), next_id INTEGER NOT NULL)');
  db.exec('INSERT OR IGNORE INTO product_id_seq (id, next_id) SELECT 1, COALESCE(MAX(id), 0) + 1 FROM products');

  // v3: جرد كامل للمحل — الجداول نفسها بتتعمل من schema.sql، والعمود ده
  // لازم يتزود على قواعد قديمة جدول التسويات فيها موجود من قبل الجرد.
  if (!cols('stock_adjustments').includes('inventory_count_id')) {
    db.exec('ALTER TABLE stock_adjustments ADD COLUMN inventory_count_id INTEGER REFERENCES inventory_counts (id)');
  }
  db.exec('CREATE INDEX IF NOT EXISTS stock_adjustments_inventory_idx ON stock_adjustments (inventory_count_id, product_id)');

  purgeTombstones(db);
  purgeIdempotencyKeys(db);
  ensureNameSearch(db);
  initMeta(db);
}

/** مفاتيح idempotency أقدم من ٧ أيام مالهاش لازمة — العميل بيعيد المحاولة في دقايق */
export function purgeIdempotencyKeys(db, days = 7) {
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
  db.prepare('DELETE FROM idempotency_keys WHERE created_at < ?').run(cutoff);
}

export const SCHEMA_VERSION = 3;

/** meta: هوية القاعدة، أول إقلاع، عدد الإقلاعات، آخر كتابة، نسخة المخطط */
export function initMeta(db) {
  const now = new Date().toISOString();
  const setIfMissing = (k, v) => db.prepare('INSERT OR IGNORE INTO meta (key, value) VALUES (?,?)').run(k, v);
  setIfMissing('db_id', randomUUID());
  setIfMissing('first_boot_at', now);
  setIfMissing('boot_count', '0');
  setIfMissing('last_write_at', now);
  db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?,?)').run('schema_version', String(SCHEMA_VERSION));
}

/** بينادى مرة عند الإقلاع: بيزوّد العدّاد ويرجّع الحالة */
export function registerBoot(db) {
  initMeta(db);
  db.prepare("UPDATE meta SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT) WHERE key = 'boot_count'").run();
  return metaState(db);
}

export function metaState(db) {
  const rows = db.prepare('SELECT key, value FROM meta').all();
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    db_id: m.db_id || null,
    first_boot_at: m.first_boot_at || null,
    boot_count: Number(m.boot_count || 0),
    last_write_at: m.last_write_at || null,
    schema_version: Number(m.schema_version || 0),
  };
}

/** يحذف آثار الحذف الأقدم من ٦٠ يوم — بعد كده العميل بيعمل refresh كامل */
export function purgeTombstones(db, days = 60) {
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString();
  const info = db.prepare('DELETE FROM product_tombstones WHERE removed_at < ?').run(cutoff);
  if (info.changes) console.log(`[migrate] اتمسح ${info.changes} tombstone أقدم من ${days} يوم`);
}

/** يعيد بناء name_search لو نسخة الـnormalizer اتغيّرت أو العمود فاضي */
export function ensureNameSearch(db) {
  db.exec('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)');
  const stored = db.prepare("SELECT value FROM settings WHERE key = 'name_search_version'").get();
  const storedVersion = stored ? Number(stored.value) : 0;
  const rows = db.prepare('SELECT id, name_ar, name_search FROM products').all();
  const stale = rows.filter((r) => r.name_search !== normalize_ar(r.name_ar));
  if (storedVersion === NORMALIZER_VERSION && !stale.length) return;

  const upd = db.prepare('UPDATE products SET name_search = ? WHERE id = ?');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const r of rows) upd.run(normalize_ar(r.name_ar), r.id);
    db.prepare("INSERT INTO settings (key, value) VALUES ('name_search_version', ?)\n                ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(String(NORMALIZER_VERSION));
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
  console.log(`[migrate] name_search اتعمله rebuild لـ${rows.length} صنف (نسخة ${storedVersion} → ${NORMALIZER_VERSION})`);
}

/** يحجز id جديد للمنتج — الحذف مينفعش يخلي id يتعاد استخدامه */
export function nextProductId(db) {
  const row = db.prepare('SELECT next_id FROM product_id_seq WHERE id = 1').get();
  const fromSeq = row ? row.next_id : 1;
  const fromMax = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS n FROM products').get().n;
  // الـids المحذوفة فوق الـmax (بعد استرجاع نسخة احتياطية مثلاً) لازم تتحسب
  const fromTomb = db.prepare('SELECT COALESCE(MAX(product_id), 0) + 1 AS n FROM product_tombstones').get().n;
  const id = Math.max(fromSeq, fromMax, fromTomb);
  db.prepare('UPDATE product_id_seq SET next_id = MAX(next_id, ?) WHERE id = 1').run(id + 1);
  return id;
}

/** بعد حذف منتج: العدّاد لازم يعدّي الـid المحذوف */
export function reserveDeletedProductId(db, id) {
  db.prepare('UPDATE product_id_seq SET next_id = MAX(next_id, ?) WHERE id = 1').run(id + 1);
}

/** Run fn inside one write transaction; roll everything back on error. */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
    throw err;
  }
}

export function all(db, sql, ...params) {
  return db.prepare(sql).all(...params);
}

export function get(db, sql, ...params) {
  return db.prepare(sql).get(...params);
}

export function run(db, sql, ...params) {
  return db.prepare(sql).run(...params);
}
