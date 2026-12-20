// Demo catalogue for an Egyptian grocery shop (بقالة + عطارة + أجهزة).
// Prices are realistic EGP amounts for 2026 and are stored in piasters.
// Barcodes are demo codes with a valid EAN-13 check digit (622 = Egypt),
// except loose produce which uses short in-store codes, as a scale label would.

/** 12 digits -> 13 with the EAN-13 check digit */
function ean13(base12) {
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(base12[i]) * (i % 2 === 0 ? 1 : 3);
  return base12 + String((10 - (sum % 10)) % 10);
}

// [name, barcode, unit, purchase, sale, stock, min, opts]
// unit 'piece' -> stock counts pieces; 'kilo' -> stock is in grams (milli of a kg)
// opts.tiers  -> [[minGrams, pricePerKg], …]  (العطارة: سعر أقل للكمية الأكبر)
// opts.serial -> قطعة بسيريال وضمان
const CATALOGUE = [
  // ---------------------------------------------------------- بقالة جافة ---
  ['أرز مصري فاخر 1 كجم',            '622100100001', 'piece', 4200, 4800, 42, 10],
  ['سكر ناعم 1 كجم',                 '622100100002', 'piece', 3800, 4200, 60, 15],
  ['زيت عافية دوار الشمس 1 لتر',      '622100100003', 'piece', 8800, 9500, 28, 8],
  ['زيت كريستال عباد الشمس 700 مل',   '622100100004', 'piece', 6200, 6900, 24, 8],
  ['شاي العروسة 100 فتلة',            '622100100005', 'piece', 6500, 7500, 18, 6],
  ['نسكافيه جولد 100 جم',             '622100100006', 'piece', 21000, 23500, 3, 4],
  ['دقيق فاخر 1 كجم',                 '622100100019', 'piece', 2500, 2900, 35, 10],
  ['مكرونة إيتاليانو 400 جم',          '622100100013', 'piece', 1400, 1800, 40, 12],
  ['صلصة طماطم هاينز 320 جم',         '622100100014', 'piece', 3200, 3800, 20, 8],
  ['تونة صن شاين 140 جم',             '622100100015', 'piece', 7800, 8900, 22, 8],
  ['فول مدمس معلب 400 جم',            '622100100016', 'piece', 1500, 1900, 30, 10],
  ['عدس أصفر',                        '200102',       'kilo',  5500, 6500, 9000, 3000],
  ['فول بلدي',                        '200103',       'kilo',  4800, 5800, 12000, 3000],
  ['طحينة الرشيدي 400 جم',            '622100100026', 'piece', 6500, 7400, 12, 5],

  // ------------------------------------------------------------- ألبان ---
  ['لبن جهينة كامل الدسم 1 لتر',       '622100100007', 'piece', 3400, 3900, 36, 12],
  ['زبادي جهينة 170 جم',              '622100100008', 'piece', 800, 1000, 48, 20],
  ['جبنة دومتي بيضاء 500 جم',         '622100100009', 'piece', 5200, 5900, 16, 6],
  ['جبنة رومي قديمة',                 '200101',       'kilo',  28000, 32000, 6500, 2000],
  ['جبنة فيتا بيتي 500 جم',           '622100100011', 'piece', 4600, 5200, 14, 6],
  ['جبنة كيري 8 قطع',                 '622100100050', 'piece', 6500, 7400, 11, 5],
  ['بيض بلدي - طبق 30 بيضة',          '622100100012', 'piece', 16500, 18000, 12, 4],

  // ------------------------------------------------------------ سناكس ---
  ['شيبسي بالملح 40 جم',              '622100100027', 'piece', 700, 1000, 60, 24],
  ['بسكويت شاي أولكر 100 جم',         '622100100028', 'piece', 900, 1200, 44, 15],
  ['شوكولاتة كادبوري ديري ميلك 40 جم', '622100100029', 'piece', 2000, 2500, 30, 10],
  ['بيبسي كولا 1 لتر',                '622100100030', 'piece', 1500, 2000, 6, 20],
  ['مياه نستله 600 مل',               '622100100031', 'piece', 350, 500, 96, 36],
  ['عصير جهينة مانجو 1 لتر',          '622100100032', 'piece', 2200, 2700, 18, 8],
  ['نيدو 400 جم',                     '622100100033', 'piece', 26000, 28500, 2, 4],

  // --------------------------------------------------------- منظفات ---
  ['سائل أطباق بريل 500 مل',          '622100100034', 'piece', 3800, 4500, 15, 6],
  ['مسحوق غسيل أريال 500 جم',         '622100100035', 'piece', 7800, 8800, 10, 6],
  ['مناديل فاين 200 منديل',           '622100100036', 'piece', 2200, 2800, 20, 8],
  ['معجون أسنان سيجنال 100 مل',       '622100100037', 'piece', 2400, 3000, 16, 6],
  ['شامبو هيد آند شولدرز 400 مل',     '622100100038', 'piece', 14500, 16500, 8, 4],
  ['صابون لوكس 120 جم',               '622100100039', 'piece', 700, 1000, 50, 20],

  // ------------------------------------------------------ خضار وفاكهة ---
  ['بطاطس',                           '200110',       'kilo',  1800, 2500, 15000, 5000],
  ['طماطم',                           '200111',       'kilo',  1500, 2200, 12000, 5000],
  ['بصل',                             '200112',       'kilo',  1200, 1800, 18000, 5000],
  ['خيار',                            '200113',       'kilo',  1600, 2400, 6000, 3000],
  ['ليمون',                           '200114',       'kilo',  2500, 3500, 4000, 1500],
  ['موز',                             '200115',       'kilo',  3000, 4000, 8000, 3000],
  ['تفاح أحمر',                       '200116',       'kilo',  6000, 7500, 5000, 2000],
  ['برتقال',                          '200117',       'kilo',  2000, 2800, 10000, 4000],

  // -------------------------------------------------------- عطارة ---
  // أسعار الكيلو، وفيه سعر أرخص للكميات الكبيرة (tiers)
  ['فلفل أسود مطحون',                 '300101', 'kilo', 19000, 24000, 4000, 1000, { spice: 1, tiers: [[1000, 22000], [3000, 20000]] }],
  ['كمون مطحون',                      '300102', 'kilo', 10000, 13000, 5000, 1000, { spice: 1, tiers: [[1000, 12000], [5000, 11000]] }],
  ['كسبرة مطحونة',                    '300103', 'kilo',  9000, 11000, 5000, 1000, { spice: 1, tiers: [[1000, 10000]] }],
  ['شطة (فلفل أحمر)',                 '300104', 'kilo', 11000, 14000, 4000, 1000, { spice: 1 }],
  ['كركم',                            '300105', 'kilo',  9500, 12000, 3500, 1000, { spice: 1 }],
  ['قرفة مطحونة',                     '300106', 'kilo', 14000, 18000, 3000, 800,  { spice: 1 }],
  ['حبهان (هيل)',                     '300107', 'kilo', 52000, 65000, 1200, 300,  { spice: 1, tiers: [[1000, 60000]] }],
  ['زنجبيل مطحون',                    '300108', 'kilo', 13000, 16000, 2500, 800,  { spice: 1 }],
  ['ينسون',                           '300109', 'kilo', 12000, 15000, 2500, 800,  { spice: 1 }],
  ['نعناع مجفف',                      '300110', 'kilo', 10000, 13000, 3000, 800,  { spice: 1 }],
  ['زعتر بلدي',                       '200108', 'kilo',  6000, 7500, 2000, 800,  { spice: 1 }],
  ['سمسم محمص',                       '300111', 'kilo', 11000, 14000, 3000, 1000, { spice: 1 }],
  ['حبة البركة',                      '300112', 'kilo', 13000, 16000, 2500, 800,  { spice: 1 }],
  ['بصل بودرة',                       '300113', 'kilo', 12000, 15000, 2000, 800,  { spice: 1 }],
  ['ملوخية ناشفة مطحونة',             '300114', 'kilo', 15000, 18000, 2500, 800,  { spice: 1 }],
  ['لوز مقشر',                        '300115', 'kilo', 27000, 32000, 3000, 1000, { spice: 1, tiers: [[1000, 30000]] }],
  ['بندق محمص',                       '300116', 'kilo', 33000, 38000, 2500, 800,  { spice: 1 }],
  ['فستق حلبي',                       '300117', 'kilo', 48000, 55000, 1500, 500,  { spice: 1, tiers: [[1000, 52000]] }],
  ['تمر مجدول',                       '200106', 'kilo', 14000, 17000, 3500, 1000, { spice: 1 }],
  ['حلاوة طحينية',                    '200104', 'kilo', 11000, 13500, 4000, 1500],
  ['عسل نحل طبيعي',                   '200105', 'kilo', 22000, 26000, 2500, 1000],
  ['لب سوري',                         '200107', 'kilo',  9000, 11500, 3000, 1000, { spice: 1 }],

  // ------------------------------------------- أجهزة كهربائية (سيريال) ---
  ['مروحة توشيبا 16 بوصة',            '622100200001', 'piece', 165000, 190000, 3, 1, { serial: 1, warranty: 12 }],
  ['مكواة بخار فيليبس',               '622100200002', 'piece', 128000, 145000, 2, 1, { serial: 1, warranty: 12 }],
  ['كيتشن ميكسر مولينكس 800 وات',      '622100200003', 'piece', 370000, 420000, 2, 1, { serial: 1, warranty: 24 }],
  ['تلفزيون شارب 32 بوصة',            '622100200004', 'piece', 780000, 890000, 2, 1, { serial: 1, warranty: 24 }],
  ['سخان مياه كهربائي 50 لتر',        '622100200005', 'piece', 280000, 320000, 1, 1, { serial: 1, warranty: 12 }],
  ['شفاط مطبخ 90 سم',                 '622100200006', 'piece', 225000, 260000, 2, 1, { serial: 1, warranty: 12 }],
];

const CUSTOMERS = ['عم صابر عبد الحميد', 'أم محمد السيد', 'حسن الطيب'];

import { normalize_ar } from './normalize.mjs';
import { nextProductId } from './db.mjs';

export function seedIfEmpty(db, { force = false } = {}) {
  const count = db.prepare('SELECT COUNT(*) AS n FROM products').get().n;
  if (count > 0 && !force) return { seeded: false, products: count };

  const now = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO products (id, name_ar, barcode, unit, purchase_price_piasters, sale_price_piasters,
                           stock_milli, min_stock_milli, tracks_serial, warranty_months, is_spice,
                           created_at, updated_at, name_search)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const insertTier = db.prepare(
    'INSERT INTO product_tiers (product_id, min_qty_milli, unit_price_piasters) VALUES (?, ?, ?)'
  );

  db.exec('BEGIN');
  try {
    if (force) {
      db.exec(`
        DELETE FROM sale_line_serials; DELETE FROM return_lines;
        DELETE FROM returns; DELETE FROM sale_lines; DELETE FROM sales; DELETE FROM credit_ledger;
        DELETE FROM customer_payments; DELETE FROM stock_adjustments; DELETE FROM price_history;
        DELETE FROM product_tiers; DELETE FROM products; DELETE FROM customers; DELETE FROM shifts;
        DELETE FROM settings;
      `);
    }
    for (const [name, code, unit, buy, sell, stock, min, opts = {}] of CATALOGUE) {
      const barcode = /^\d{12}$/.test(code) ? ean13(code) : code;
      // 'kilo' rows are already in grams; 'piece' rows count pieces
      const stockMilli = unit === 'piece' ? stock * 1000 : stock;
      const minMilli = unit === 'piece' ? min * 1000 : min;
      const info = insert.run(
        nextProductId(db), name, barcode, unit, buy, sell, stockMilli, minMilli,
        opts.serial ? 1 : 0, opts.warranty || 0, opts.spice ? 1 : 0, now, now, normalize_ar(name)
      );
      for (const [minQty, price] of opts.tiers || []) {
        insertTier.run(Number(info.lastInsertRowid), minQty, price);
      }
    }
    const insertCustomer = db.prepare('INSERT INTO customers (name_ar, created_at) VALUES (?, ?)');
    for (const name of CUSTOMERS) insertCustomer.run(name, now);

    const setSetting = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    setSetting.run('shop_name', 'بقالة النور');
    setSetting.run('shop_address', 'شارع الجيش — المنصورة، الدقهلية');
    setSetting.run('shop_phone', '0100 000 0000');
    setSetting.run('cashier_name', 'محمد الكاشير');

    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
  return { seeded: true, products: CATALOGUE.length, customers: CUSTOMERS.length };
}

export { CATALOGUE };
