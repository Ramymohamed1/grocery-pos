-- ============================================================================
--  نظام كاشير البقالة — مخطط قاعدة البيانات
--  Grocery POS schema (SQLite)
--
--  Conventions enforced here:
--    * money is INTEGER piasters (1 EGP = 100 piasters) — never floats
--    * quantities are INTEGER thousandths of a unit ("milli")
--      (1 piece = 1000, 1.000 kg = 1000, 250 grams = 250)
--    * every timestamp is TEXT ISO-8601 in UTC (…Z)
--    * sale/return lines snapshot name, unit and price, so later price edits
--      never rewrite history
--    * every price change is logged with who made it and when
--    * the database itself refuses: negative stock, a return bigger than what
--      was sold, a serial sold twice, and any sale outside an open shift
-- ============================================================================

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
-- الـtriggers مش متداخلة: قفلها صريح عشان مفيش recursion حتى لو اتصدرت أونلاين
PRAGMA recursive_triggers = OFF;

-- ---------------------------------------------------------------------------
-- Meta: هوية القاعدة وعدّاد الإقلاع وآخر كتابة
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Settings (shop name, cashier on duty…)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- ---------------------------------------------------------------------------
-- Products
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
  id                      INTEGER PRIMARY KEY,
  name_ar                 TEXT    NOT NULL CHECK (length(trim(name_ar)) > 0),
  barcode                 TEXT    UNIQUE,
  unit                    TEXT    NOT NULL CHECK (unit IN ('piece', 'kilo')),
  purchase_price_piasters INTEGER NOT NULL CHECK (purchase_price_piasters >= 0),
  sale_price_piasters     INTEGER NOT NULL CHECK (sale_price_piasters >= 0),
  stock_milli             INTEGER NOT NULL DEFAULT 0 CHECK (stock_milli >= 0),
  min_stock_milli         INTEGER NOT NULL DEFAULT 0 CHECK (min_stock_milli >= 0),
  -- الأجهزة: سيريال وضمان
  tracks_serial           INTEGER NOT NULL DEFAULT 0 CHECK (tracks_serial IN (0, 1)),
  warranty_months         INTEGER NOT NULL DEFAULT 0 CHECK (warranty_months >= 0),
  -- عمود تاريخي للتوافق مع قواعد قديمة؛ المنتج الحالي لا يستخدمه ولا يعرضه
  is_spice                INTEGER NOT NULL DEFAULT 0 CHECK (is_spice IN (0, 1)),
  is_active               INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at              TEXT    NOT NULL,
  updated_at              TEXT    NOT NULL,
  -- نسخة مطبَّعة من الاسم للبحث العربي (تشكيل/ألف/يا/تاء/أرقام)
  name_search             TEXT,
  CHECK (barcode IS NULL OR length(trim(barcode)) > 0)
);

CREATE INDEX IF NOT EXISTS products_name_idx ON products (name_ar);
CREATE INDEX IF NOT EXISTS products_active_idx ON products (is_active);
CREATE INDEX IF NOT EXISTS products_active_name_idx ON products (is_active, name_ar);
CREATE INDEX IF NOT EXISTS products_updated_idx ON products (updated_at);

-- أثر الحذف النهائي — الدلتا بترجّع deleted_ids منه
CREATE TABLE IF NOT EXISTS product_tombstones (
  product_id  INTEGER PRIMARY KEY,
  removed_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS product_tombstones_removed_idx ON product_tombstones (removed_at);

-- مفاتيح الـidempotency: نفس المفتاح على نفس المسار يرجّع نفس الرد، مرة واحدة بس.
-- المفتاح هو client_uuid في الجسم أو هيدر Idempotency-Key.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key         TEXT PRIMARY KEY,
  method      TEXT NOT NULL,
  path        TEXT NOT NULL,
  status      INTEGER NOT NULL,
  response    TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idempotency_keys_created_idx ON idempotency_keys (created_at);

-- جدول تاريخي للتوافق مع قواعد قديمة؛ البيع الحالي بسعر كيلو واحد ولا يقرأه
CREATE TABLE IF NOT EXISTS product_tiers (
  id                  INTEGER PRIMARY KEY,
  product_id          INTEGER NOT NULL REFERENCES products (id) ON DELETE CASCADE,
  min_qty_milli       INTEGER NOT NULL CHECK (min_qty_milli > 0),
  unit_price_piasters INTEGER NOT NULL CHECK (unit_price_piasters >= 0),
  UNIQUE (product_id, min_qty_milli)
);

-- سجل تغييرات الأسعار: كل تغيير بمين وامتى
CREATE TABLE IF NOT EXISTS price_history (
  id                     INTEGER PRIMARY KEY,
  product_id             INTEGER NOT NULL REFERENCES products (id),
  changed_at             TEXT    NOT NULL,
  changed_by             TEXT    NOT NULL,
  old_purchase_piasters  INTEGER,
  new_purchase_piasters  INTEGER,
  old_sale_piasters      INTEGER,
  new_sale_piasters      INTEGER,
  note                   TEXT
);

CREATE INDEX IF NOT EXISTS price_history_product_idx ON price_history (product_id, changed_at);

-- ---------------------------------------------------------------------------
-- Customers (name only — Egyptian grocery credit book)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customers (
  id         INTEGER PRIMARY KEY,
  name_ar    TEXT    NOT NULL CHECK (length(trim(name_ar)) > 0),
  note       TEXT,
  is_active  INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS customers_name_idx ON customers (name_ar);

-- ---------------------------------------------------------------------------
-- Shifts (خزنة الوردية)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS shifts (
  id                     INTEGER PRIMARY KEY,
  opened_at              TEXT    NOT NULL,
  opening_cash_piasters  INTEGER NOT NULL CHECK (opening_cash_piasters >= 0),
  cashier_name           TEXT    NOT NULL DEFAULT 'الكاشير',
  closed_at              TEXT,
  counted_cash_piasters  INTEGER CHECK (counted_cash_piasters IS NULL OR counted_cash_piasters >= 0),
  expected_cash_piasters INTEGER,
  difference_piasters    INTEGER,
  status                 TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  CHECK (status <> 'closed' OR (closed_at IS NOT NULL AND counted_cash_piasters IS NOT NULL))
);

CREATE UNIQUE INDEX IF NOT EXISTS shifts_one_open_idx ON shifts (status) WHERE status = 'open';

-- ---------------------------------------------------------------------------
-- Sales (فواتير البيع)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sales (
  id                INTEGER PRIMARY KEY,
  shift_id          INTEGER NOT NULL REFERENCES shifts (id),
  created_at        TEXT    NOT NULL,
  client_uuid       TEXT    UNIQUE,          -- offline-safe idempotency key
  synced_offline    INTEGER NOT NULL DEFAULT 0 CHECK (synced_offline IN (0, 1)),
  stock_conflict    INTEGER NOT NULL DEFAULT 0 CHECK (stock_conflict IN (0, 1)),
  payment_method    TEXT    NOT NULL CHECK (payment_method IN ('cash', 'wallet', 'credit')),
  customer_id       INTEGER REFERENCES customers (id),
  subtotal_piasters INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_piasters >= 0),
  discount_piasters INTEGER NOT NULL DEFAULT 0 CHECK (discount_piasters >= 0),
  total_piasters    INTEGER NOT NULL DEFAULT 0 CHECK (total_piasters >= 0),
  tendered_piasters INTEGER CHECK (tendered_piasters IS NULL OR tendered_piasters >= 0),
  cashier_name      TEXT    NOT NULL DEFAULT 'الكاشير',
  CHECK (payment_method <> 'credit' OR customer_id IS NOT NULL),
  CHECK (total_piasters = subtotal_piasters - discount_piasters)
);

CREATE INDEX IF NOT EXISTS sales_created_idx ON sales (created_at);
CREATE INDEX IF NOT EXISTS sales_shift_idx ON sales (shift_id);
CREATE INDEX IF NOT EXISTS sales_customer_idx ON sales (customer_id);

-- سطور الفاتورة: كل سطر صنف واحد
CREATE TABLE IF NOT EXISTS sale_lines (
  id                      INTEGER PRIMARY KEY,
  sale_id                 INTEGER NOT NULL REFERENCES sales (id) ON DELETE CASCADE,
  product_id              INTEGER NOT NULL REFERENCES products (id),
  name_snapshot           TEXT    NOT NULL,
  barcode_snapshot        TEXT,
  unit_snapshot           TEXT    NOT NULL CHECK (unit_snapshot IN ('piece', 'kilo')),
  unit_price_piasters     INTEGER NOT NULL CHECK (unit_price_piasters >= 0),
  purchase_price_piasters INTEGER NOT NULL DEFAULT 0 CHECK (purchase_price_piasters >= 0),
  qty_milli               INTEGER NOT NULL CHECK (qty_milli > 0),
  discount_piasters       INTEGER NOT NULL DEFAULT 0 CHECK (discount_piasters >= 0),
  gross_piasters          INTEGER NOT NULL CHECK (gross_piasters >= 0),
  total_piasters          INTEGER NOT NULL CHECK (total_piasters >= 0),
  CHECK (discount_piasters <= gross_piasters),
  CHECK (total_piasters = gross_piasters - discount_piasters)
);

CREATE INDEX IF NOT EXISTS sale_lines_sale_idx ON sale_lines (sale_id);
CREATE INDEX IF NOT EXISTS sale_lines_product_idx ON sale_lines (product_id);

-- سيريال وضمان (الأجهزة الكهربائية)
CREATE TABLE IF NOT EXISTS sale_line_serials (
  id              INTEGER PRIMARY KEY,
  sale_line_id    INTEGER NOT NULL REFERENCES sale_lines (id) ON DELETE CASCADE,
  product_id      INTEGER NOT NULL REFERENCES products (id),
  serial          TEXT    NOT NULL UNIQUE CHECK (length(trim(serial)) > 0),
  warranty_months INTEGER NOT NULL DEFAULT 0 CHECK (warranty_months >= 0),
  warranty_until  TEXT,
  created_at      TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS serials_product_idx ON sale_line_serials (product_id);

-- ---------------------------------------------------------------------------
-- Returns without a receipt (مرتجعات بدون فاتورة)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS returns (
  id                INTEGER PRIMARY KEY,
  shift_id          INTEGER NOT NULL REFERENCES shifts (id),
  -- الفاتورة اللي المرتجع اتعمل عليها (اختياري: المرتجع ممكن يكون بدون فاتورة)
  sale_id           INTEGER REFERENCES sales (id),
  created_at        TEXT    NOT NULL,
  reason            TEXT    NOT NULL CHECK (length(trim(reason)) > 0),
  refund_method     TEXT    NOT NULL CHECK (refund_method IN ('cash', 'credit')),
  customer_id       INTEGER REFERENCES customers (id),
  cashier_name      TEXT    NOT NULL DEFAULT 'الكاشير',
  total_piasters    INTEGER NOT NULL DEFAULT 0 CHECK (total_piasters >= 0),
  CHECK (refund_method <> 'credit' OR customer_id IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS returns_created_idx ON returns (created_at);
CREATE INDEX IF NOT EXISTS returns_sale_idx ON returns (sale_id);
CREATE INDEX IF NOT EXISTS returns_shift_idx ON returns (shift_id);

CREATE TABLE IF NOT EXISTS return_lines (
  id                  INTEGER PRIMARY KEY,
  return_id           INTEGER NOT NULL REFERENCES returns (id) ON DELETE CASCADE,
  product_id          INTEGER NOT NULL REFERENCES products (id),
  name_snapshot       TEXT    NOT NULL,
  unit_snapshot       TEXT    NOT NULL CHECK (unit_snapshot IN ('piece', 'kilo')),
  unit_price_piasters INTEGER NOT NULL CHECK (unit_price_piasters >= 0),
  qty_milli           INTEGER NOT NULL CHECK (qty_milli > 0),
  reason              TEXT    NOT NULL CHECK (length(trim(reason)) > 0),
  total_piasters      INTEGER NOT NULL CHECK (total_piasters >= 0)
);

CREATE INDEX IF NOT EXISTS return_lines_return_idx ON return_lines (return_id);
CREATE INDEX IF NOT EXISTS return_lines_product_idx ON return_lines (product_id);

-- ---------------------------------------------------------------------------
-- Credit ledger (دفتر الآجل)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS customer_payments (
  id              INTEGER PRIMARY KEY,
  customer_id     INTEGER NOT NULL REFERENCES customers (id),
  shift_id        INTEGER NOT NULL REFERENCES shifts (id),
  created_at      TEXT    NOT NULL,
  amount_piasters INTEGER NOT NULL CHECK (amount_piasters > 0),
  method          TEXT    NOT NULL CHECK (method IN ('cash', 'wallet'))
);

CREATE INDEX IF NOT EXISTS customer_payments_customer_idx ON customer_payments (customer_id, created_at);

CREATE TABLE IF NOT EXISTS credit_ledger (
  id              INTEGER PRIMARY KEY,
  customer_id     INTEGER NOT NULL REFERENCES customers (id),
  kind            TEXT    NOT NULL CHECK (kind IN ('credit_sale', 'return_credit', 'payment')),
  amount_piasters INTEGER NOT NULL,
  sale_id         INTEGER REFERENCES sales (id),
  return_id       INTEGER REFERENCES returns (id),
  payment_id      INTEGER REFERENCES customer_payments (id),
  note            TEXT,
  created_at      TEXT    NOT NULL
);

CREATE INDEX IF NOT EXISTS credit_ledger_customer_idx ON credit_ledger (customer_id, created_at);

-- ---------------------------------------------------------------------------
-- Full-store inventory counts (جرد كامل للمحل)
-- جلسة واحدة مفتوحة، وكل سطر snapshot لكمية النظام وسعر الشراء وقت البدء.
-- العدّ الفعلي بيتسجل من غير ما يلمس المخزون؛ الاعتماد بس هو اللي بيطبّق.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS inventory_counts (
  id                         INTEGER PRIMARY KEY,
  status                     TEXT    NOT NULL DEFAULT 'open'
                                     CHECK (status IN ('open', 'approved', 'cancelled')),
  note                       TEXT,
  created_at                 TEXT    NOT NULL,
  created_by_user_id         INTEGER,
  created_by_name            TEXT    NOT NULL DEFAULT '',
  approved_at                TEXT,
  approved_by_user_id        INTEGER,
  approved_by_name           TEXT,
  cancelled_at               TEXT,
  cancelled_by_user_id       INTEGER,
  cancelled_by_name          TEXT,
  uncounted_policy           TEXT    CHECK (uncounted_policy IS NULL OR uncounted_policy IN ('keep', 'zero')),
  total_lines                INTEGER NOT NULL DEFAULT 0 CHECK (total_lines >= 0),
  counted_lines              INTEGER NOT NULL DEFAULT 0 CHECK (counted_lines >= 0),
  difference_lines           INTEGER NOT NULL DEFAULT 0 CHECK (difference_lines >= 0),
  system_value_piasters      INTEGER NOT NULL DEFAULT 0,
  counted_value_piasters     INTEGER NOT NULL DEFAULT 0,
  shortage_value_piasters    INTEGER NOT NULL DEFAULT 0,
  surplus_value_piasters     INTEGER NOT NULL DEFAULT 0,
  net_difference_piasters    INTEGER NOT NULL DEFAULT 0,
  updated_at                 TEXT    NOT NULL,
  CHECK (status <> 'approved' OR approved_at IS NOT NULL),
  CHECK (status <> 'cancelled' OR cancelled_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_counts_one_open_idx
  ON inventory_counts (status) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS inventory_counts_created_idx
  ON inventory_counts (created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS inventory_count_lines (
  id                       INTEGER PRIMARY KEY,
  inventory_count_id       INTEGER NOT NULL REFERENCES inventory_counts (id) ON DELETE CASCADE,
  product_id               INTEGER REFERENCES products (id) ON DELETE SET NULL,
  product_name_snapshot    TEXT    NOT NULL,
  name_search_snapshot     TEXT,
  barcode_snapshot         TEXT,
  unit_snapshot            TEXT    NOT NULL CHECK (unit_snapshot IN ('piece', 'kilo')),
  system_qty_milli         INTEGER NOT NULL CHECK (system_qty_milli >= 0),
  purchase_price_piasters  INTEGER NOT NULL CHECK (purchase_price_piasters >= 0),
  counted_qty_milli        INTEGER CHECK (counted_qty_milli IS NULL OR counted_qty_milli >= 0),
  counted_by_user_id       INTEGER,
  counted_by_name          TEXT,
  counted_at               TEXT,
  adjustment_id            INTEGER,
  UNIQUE (inventory_count_id, product_id)
);
CREATE INDEX IF NOT EXISTS inventory_count_lines_session_idx
  ON inventory_count_lines (inventory_count_id, counted_qty_milli, product_name_snapshot);
CREATE INDEX IF NOT EXISTS inventory_count_lines_barcode_idx
  ON inventory_count_lines (inventory_count_id, barcode_snapshot);

-- ---------------------------------------------------------------------------
-- Stock adjustments (تسويات المخزون)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_adjustments (
  id                 INTEGER PRIMARY KEY,
  product_id         INTEGER NOT NULL REFERENCES products (id),
  created_at         TEXT    NOT NULL,
  delta_milli        INTEGER NOT NULL,
  reason             TEXT    NOT NULL CHECK (length(trim(reason)) > 0),
  sale_id            INTEGER REFERENCES sales (id),
  inventory_count_id INTEGER REFERENCES inventory_counts (id),
  actor              TEXT
);
CREATE INDEX IF NOT EXISTS stock_adjustments_inventory_idx
  ON stock_adjustments (inventory_count_id, product_id);

CREATE VIEW IF NOT EXISTS customer_balances AS
SELECT c.id AS customer_id, c.name_ar,
       COALESCE(SUM(l.amount_piasters), 0) AS balance_piasters,
       MAX(l.created_at) AS last_activity_at
FROM customers c
LEFT JOIN credit_ledger l ON l.customer_id = c.id
GROUP BY c.id;

-- ===========================================================================
--  ENFORCEMENT TRIGGERS
-- ===========================================================================

-- --- no sale / return / payment outside an open shift ----------------------
-- البيع لازم يكون جوّه وردية كانت مفتوحة وقت البيع نفسه. البيع الأوفلاين اللي
-- بيتزامن بعد ما الوردية اتقفلت مسموح لو وقته جوّه نافذة ورديته، عشان درج الوردية
-- الجديدة مايتحمّلش بفلوس وردية تانية.
CREATE TRIGGER IF NOT EXISTS sales_need_open_shift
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
BEGIN SELECT RAISE(ABORT, 'shift_not_open'); END;

CREATE TRIGGER IF NOT EXISTS returns_need_open_shift
BEFORE INSERT ON returns
WHEN (SELECT status FROM shifts WHERE id = NEW.shift_id) IS NOT 'open'
BEGIN SELECT RAISE(ABORT, 'shift_not_open'); END;

CREATE TRIGGER IF NOT EXISTS payments_need_open_shift
BEFORE INSERT ON customer_payments
WHEN (SELECT status FROM shifts WHERE id = NEW.shift_id) IS NOT 'open'
BEGIN SELECT RAISE(ABORT, 'shift_not_open'); END;

-- --- stock: cannot sell what you do not have ------------------------------
CREATE TRIGGER IF NOT EXISTS sale_line_stock_guard
BEFORE INSERT ON sale_lines
WHEN (SELECT stock_milli FROM products WHERE id = NEW.product_id) < NEW.qty_milli
BEGIN SELECT RAISE(ABORT, 'insufficient_stock'); END;

CREATE TRIGGER IF NOT EXISTS sale_line_stock_apply
AFTER INSERT ON sale_lines
BEGIN
  UPDATE products
     SET stock_milli = stock_milli - NEW.qty_milli,
         updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE id = NEW.product_id;
END;

CREATE TRIGGER IF NOT EXISTS sale_line_stock_restore
AFTER DELETE ON sale_lines
BEGIN
  UPDATE products SET stock_milli = stock_milli + OLD.qty_milli WHERE id = OLD.product_id;
END;

-- --- returns: never more than was sold -----------------------------------
-- Counts what was actually sold of that product. Raises and rolls back
-- the whole return.
CREATE TRIGGER IF NOT EXISTS return_line_cannot_exceed_sold
BEFORE INSERT ON return_lines
WHEN NEW.qty_milli
     + (SELECT COALESCE(SUM(qty_milli), 0) FROM return_lines WHERE product_id = NEW.product_id)
     > (SELECT COALESCE(SUM(qty_milli), 0) FROM sale_lines WHERE product_id = NEW.product_id)
BEGIN SELECT RAISE(ABORT, 'return_exceeds_sold'); END;

CREATE TRIGGER IF NOT EXISTS return_line_stock_apply
AFTER INSERT ON return_lines
BEGIN
  UPDATE products
     SET stock_milli = stock_milli + NEW.qty_milli,
         updated_at  = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
   WHERE id = NEW.product_id;
END;

CREATE TRIGGER IF NOT EXISTS return_line_stock_revert
AFTER DELETE ON return_lines
BEGIN
  UPDATE products SET stock_milli = stock_milli - OLD.qty_milli WHERE id = OLD.product_id;
END;

-- --- header totals always follow their lines ------------------------------
CREATE TRIGGER IF NOT EXISTS sale_line_totals
AFTER INSERT ON sale_lines
BEGIN
  UPDATE sales
     SET subtotal_piasters = subtotal_piasters + NEW.gross_piasters,
         discount_piasters = discount_piasters + NEW.discount_piasters,
         total_piasters    = total_piasters + NEW.total_piasters
   WHERE id = NEW.sale_id;
END;

CREATE TRIGGER IF NOT EXISTS return_line_totals
AFTER INSERT ON return_lines
BEGIN
  UPDATE returns SET total_piasters = total_piasters + NEW.total_piasters WHERE id = NEW.return_id;
END;

-- --- credit sale must belong to a live customer ---------------------------
CREATE TRIGGER IF NOT EXISTS credit_sale_needs_customer
BEFORE INSERT ON sales
WHEN NEW.payment_method = 'credit'
     AND (SELECT 1 FROM customers WHERE id = NEW.customer_id AND is_active = 1) IS NULL
BEGIN SELECT RAISE(ABORT, 'credit_needs_customer'); END;

-- --- a product cannot sit at a negative shelf count -----------------------
CREATE TRIGGER IF NOT EXISTS product_stock_non_negative
BEFORE UPDATE OF stock_milli ON products
WHEN NEW.stock_milli < 0
BEGIN SELECT RAISE(ABORT, 'negative_stock'); END;

-- ---------------------------------------------------------------------------
-- meta: آخر كتابة (لازم بعد ما كل الجداول تتعمل)
-- ---------------------------------------------------------------------------
CREATE TRIGGER IF NOT EXISTS meta_touch_sales
AFTER INSERT ON sales
BEGIN UPDATE meta SET value = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'last_write_at'; END;

CREATE TRIGGER IF NOT EXISTS meta_touch_returns
AFTER INSERT ON returns
BEGIN UPDATE meta SET value = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'last_write_at'; END;

CREATE TRIGGER IF NOT EXISTS meta_touch_products_ins
AFTER INSERT ON products
BEGIN UPDATE meta SET value = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'last_write_at'; END;

CREATE TRIGGER IF NOT EXISTS meta_touch_products_upd
AFTER UPDATE ON products
BEGIN UPDATE meta SET value = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE key = 'last_write_at'; END;

-- ===========================================================================
--  USERS / SESSIONS / AUDIT  (F1)
-- ===========================================================================
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT    NOT NULL UNIQUE CHECK (length(trim(username)) >= 3),
  display_name  TEXT    NOT NULL DEFAULT '',
  password_hash TEXT    NOT NULL CHECK (password_hash LIKE 'scrypt$%'),
  role          TEXT    NOT NULL CHECK (role IN ('cashier', 'manager')),
  is_active     INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at    TEXT    NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash   TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at   TEXT    NOT NULL,
  last_seen_at TEXT    NOT NULL,
  expires_at   TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expiry_idx ON sessions (expires_at);

CREATE TABLE IF NOT EXISTS audit_log (
  id        INTEGER PRIMARY KEY,
  at        TEXT NOT NULL,
  user_id   INTEGER,
  username  TEXT,
  role      TEXT,
  action    TEXT NOT NULL,
  entity    TEXT,
  entity_id TEXT,
  details   TEXT,
  ip        TEXT
);
CREATE INDEX IF NOT EXISTS audit_at_idx ON audit_log (at);
CREATE INDEX IF NOT EXISTS audit_user_idx ON audit_log (user_id);
CREATE INDEX IF NOT EXISTS audit_action_idx ON audit_log (action);
