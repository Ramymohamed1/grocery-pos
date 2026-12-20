// ============================================================================
//  تحقق شامل من النظام — بيمشي على السيناريو الحقيقي ويأكد كل قاعدة
//  Usage: node test/verify.mjs [baseUrl]
// ============================================================================
const BASE = process.argv[2] || 'http://localhost:3000';

let pass = 0;
let fail = 0;
const results = [];

function check(name, ok, detail = '') {
  if (ok) { pass++; results.push(`  ✅ ${name}`); }
  else { fail++; results.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  return ok;
}

function section(title) {
  results.push(`\n${title}`);
}

async function call(method, path, body) {
  const res = await fetch(BASE + path, {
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

const egp = (p) => (p / 100).toFixed(2) + ' ج.م';

async function main() {
  console.log(`\n🔎 تحقق من ${BASE}\n`);

  // ---------------------------------------------------------------- health ---
  section('١) السيرفر والبيانات التجريبية');
  const health = await get('/api/health');
  check('السيرفر شغال', health.status === 200 && health.data.ok);
  const state0 = await get('/api/state');
  check('مفيش وردية مفتوحة في البداية', state0.data.shift === null, JSON.stringify(state0.data.shift));

  const prods = await get('/api/products?limit=2000');
  const products = prods.data.products;
  check(`المحل التجريبي فيه أصناف (${products.length})`, products.length >= 50);

  const byName = (n) => products.find((p) => p.name_ar.includes(n));
  const rice = byName('أرز مصري');
  const milk = byName('لبن جهينة');
  const cumin = byName('كمون');
  const pepper = byName('فلفل أسود');
  const chili = byName('شطة');
  const fan = byName('مروحة توشيبا');
  check('أصناف العطارة موجودة', !!(cumin && pepper && chili));
  check('أصناف الأجهزة موجودة', !!fan);
  check('المروحة بتطلب سيريال', fan?.tracks_serial === 1 && fan?.warranty_months === 12);

  // -------------------------------------------------- sale needs a shift ---
  section('٢) البيع مرفوض قبل فتح الوردية');
  const noShift = await post('/api/sales', {
    payment_method: 'cash',
    lines: [{ product_id: rice.id, qty_milli: 1000 }],
  });
  check('الفاتورة اترفضت لأن مفيش وردية', noShift.status === 409 && noShift.data.error.code === 'shift_not_open',
    JSON.stringify(noShift.data));

  // ------------------------------------------------------------ open shift ---
  section('٣) فتح الوردية');
  const open = await post('/api/shifts/open', { opening_cash_piasters: 50000 });
  check('الوردية اتفتحت بعُهدة 500 ج.م', open.status === 200 && open.data.shift.opening_cash_piasters === 50000);
  const shiftId = open.data.shift.id;
  check('اسم الكاشير متسجل على الوردية', !!open.data.shift.cashier_name);

  // --------------------------------------------------------- sale by scan ---
  section('٤) فاتورة بيع نقدي (أرز + لبن + جبنة رومي بالكيلو)');
  const romi = byName('جبنة رومي');
  const riceStockBefore = rice.stock_milli;
  const romiStockBefore = romi.stock_milli;

  const sale1 = await post('/api/sales', {
    payment_method: 'cash',
    tendered_piasters: 50000,
    lines: [
      { product_id: rice.id, qty_milli: 2000 },                          // 2 كيس أرز
      { product_id: milk.id, qty_milli: 2000 },                          // 2 لبن
      { product_id: romi.id, qty_milli: 750, discount_piasters: 500 },    // 3/4 كيلو جبنة + خصم
    ],
  });
  check('الفاتورة اتسجلت', sale1.status === 200 && sale1.data.sale.id > 0, JSON.stringify(sale1.data));
  const s1 = sale1.data.sale;

  const expectedSubtotal = rice.sale_price_piasters * 2 + milk.sale_price_piasters * 2 + Math.round(romi.sale_price_piasters * 0.75);
  check('الإجمالي قبل الخصم صح', s1.subtotal_piasters === expectedSubtotal,
    `${s1.subtotal_piasters} vs ${expectedSubtotal}`);
  check('الخصم اتطبق على السطر', s1.discount_piasters === 500);
  check('الإجمالي = الإجمالي قبل الخصم − الخصم', s1.total_piasters === s1.subtotal_piasters - 500);
  check('الباقي محسوب', s1.change_piasters === 50000 - s1.total_piasters, String(s1.change_piasters));
  check('سطر الجبنة بالكيلو محفوظ بالجرام', s1.lines.find((l) => l.product_id === romi.id).qty_milli === 750);

  const riceAfter = (await get(`/api/products/${rice.id}`)).data.product;
  const romiAfter = (await get(`/api/products/${romi.id}`)).data.product;
  check('مخزون الأرز نقص 2', riceAfter.stock_milli === riceStockBefore - 2000,
    `${riceAfter.stock_milli} vs ${riceStockBefore - 2000}`);
  check('مخزون الجبنة نقص 750 جرام', romiAfter.stock_milli === romiStockBefore - 750);

  // --------------------------------------------------------- price change ---
  section('٥) تغيير السعر في نص اليوم');
  const oldPrice = rice.sale_price_piasters;
  const newPrice = oldPrice + 700; // +7 ج.م
  const priceChange = await put(`/api/products/${rice.id}`, {
    name_ar: rice.name_ar, barcode: rice.barcode, unit: rice.unit,
    purchase_price_piasters: rice.purchase_price_piasters + 500,
    sale_price_piasters: newPrice,
    min_stock_milli: rice.min_stock_milli,
    note: 'غلاء من المورد',
    actor: 'محمد الكاشير',
  });
  check('السعر اتغير', priceChange.status === 200 && priceChange.data.price_changed === true);

  const sale2 = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 20000,
    lines: [{ product_id: rice.id, qty_milli: 1000 }],
  });
  check('البيع الجديد خد السعر الجديد', sale2.data.sale.lines[0].unit_price_piasters === newPrice,
    `${sale2.data.sale.lines[0].unit_price_piasters} vs ${newPrice}`);

  const oldReceipt = await get(`/api/sales/${s1.id}`);
  check('الفاتورة القديمة فضلت بسعرها القديم',
    oldReceipt.data.sale.lines.find((l) => l.product_id === rice.id).unit_price_piasters === oldPrice);

  const hist = await get(`/api/price-history?product_id=${rice.id}`);
  const h = hist.data.changes[0];
  check('سجل تغيير السعر فيه مين وامتى',
    h && h.changed_by === 'محمد الكاشير' && h.old_sale_piasters === oldPrice && h.new_sale_piasters === newPrice,
    JSON.stringify(h));

  // ------------------------------------------------------ tiers (بالوزن) ---
  section('٦) العطارة: سعر مختلف حسب الوزن');
  const cuminInfo = await get(`/api/products/${cumin.id}`);
  const tiers = cuminInfo.data.tiers;
  check('الكمون له شرائح سعر بالوزن', tiers.length >= 2, JSON.stringify(tiers));

  const smallQty = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 5000,
    lines: [{ product_id: cumin.id, qty_milli: 100 }],   // 100 جرام
  });
  const bigQty = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 50000,
    lines: [{ product_id: cumin.id, qty_milli: 2000 }],  // 2 كيلو
  });
  const smallUnit = smallQty.data.sale.lines[0].unit_price_piasters;
  if (!bigQty.data?.sale || !smallQty.data?.sale) {
    check('بيع العطارة بالوزن', false, JSON.stringify({ small: smallQty.data, big: bigQty.data }));
    console.log(results.join('\n')); process.exit(1);
  }
  const bigUnit = bigQty.data.sale.lines[0].unit_price_piasters;
  check('100 جرام بسعر الكيلو الأساسي', smallUnit === cumin.sale_price_piasters, `${smallUnit}`);
  check('2 كيلو بسعر الشريحة الأرخص', bigUnit < smallUnit, `${bigUnit} < ${smallUnit}`);
  check('إجمالي 100 جرام = عشر سعر الكيلو', smallQty.data.sale.lines[0].total_piasters === Math.round(smallUnit / 10));

  // ------------------------------------------------------------- mix ------
  section('٧) خلطة عطارة من أكتر من صنف بسعر واحد');
  const pepperBefore = (await get(`/api/products/${pepper.id}`)).data.product.stock_milli;
  const chiliBefore = (await get(`/api/products/${chili.id}`)).data.product.stock_milli;
  const cuminBefore = (await get(`/api/products/${cumin.id}`)).data.product.stock_milli;

  const mix = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 10000,
    lines: [{
      line_kind: 'mix',
      name_ar: 'خلطة شوربة عدس',
      unit_price_piasters: 7500,   // 75 ج.م للخلطة
      components: [
        { product_id: pepper.id, qty_milli: 50 },
        { product_id: cumin.id, qty_milli: 100 },
        { product_id: chili.id, qty_milli: 50 },
      ],
    }],
  });
  if (!mix.data || !mix.data.sale) {
    check('الخلطة اتباعت كسطر واحد', false, JSON.stringify(mix.data));
    console.log(results.join('\n')); process.exit(1);
  }
  check('الخلطة اتباعت كسطر واحد', mix.data.sale.lines.length === 1, JSON.stringify(mix.data));
  const mixLine = mix.data.sale.lines[0];
  check('اسم الخلطة على الفاتورة', mixLine.name_ar === 'خلطة شوربة عدس');
  check('الخلطة بسعر واحد (75 ج.م)', mixLine.total_piasters === 7500);
  check('الخلطة فيها 3 مكونات', mixLine.components.length === 3);

  const pepperAfter = (await get(`/api/products/${pepper.id}`)).data.product.stock_milli;
  const chiliAfter = (await get(`/api/products/${chili.id}`)).data.product.stock_milli;
  const cuminAfter = (await get(`/api/products/${cumin.id}`)).data.product.stock_milli;
  check('الفلفل نقص 50 جرام من المخزون', pepperAfter === pepperBefore - 50, `${pepperAfter}`);
  check('الشطة نقصت 50 جرام', chiliAfter === chiliBefore - 50, `${chiliAfter}`);
  check('الكمون نقص 100 جرام (بيع + خلطة)', cuminAfter === cuminBefore - 100, `${cuminAfter}`);

  // ---------------------------------------------------------- serial ------
  section('٨) جهاز كهربائي بسيريال وضمان');
  const serialNo = 'TOSH-16-' + Date.now().toString().slice(-6);
  const fanSale = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 200000,
    lines: [{ product_id: fan.id, qty_milli: 1000, serials: [{ serial: serialNo, warranty_months: 12 }] }],
  });
  check('جهاز بسيريال اتباع', fanSale.status === 200, JSON.stringify(fanSale.data));
  const fanLine = fanSale.data.sale.lines[0];
  check('السيريال على الفاتورة', fanLine.serials[0]?.serial === serialNo);
  const wUntil = fanLine.serials[0]?.warranty_until;
  const monthsDiff = wUntil
    ? (new Date(wUntil).getUTCFullYear() - new Date(fanLine.serials[0].warranty_until).getUTCFullYear()) : 0;
  check('الضمان 12 شهر متسجل', fanLine.serials[0]?.warranty_months === 12 && !!wUntil);

  const search = await get(`/api/serials?q=${encodeURIComponent(serialNo)}`);
  check('بنقدر ندور بالسيريال', search.data.count === 1 && search.data.serials[0].sale_id === fanSale.data.sale.id,
    JSON.stringify(search.data.serials));

  const dupSerial = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 200000,
    lines: [{ product_id: fan.id, qty_milli: 1000, serials: [{ serial: serialNo }] }],
  });
  check('نفس السيريال مرفوض في فاتورة تانية', dupSerial.status === 409 && dupSerial.data.error.code === 'serial_already_sold',
    JSON.stringify(dupSerial.data));

  const noSerial = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 200000,
    lines: [{ product_id: fan.id, qty_milli: 1000 }],
  });
  check('جهاز بدون سيريال مرفوض', noSerial.status === 400 && noSerial.data.error.code === 'serials_required');

  // ---------------------------------------------------------- returns -----
  section('٩) مرتجع بدون فاتورة');
  const milkNow = (await get(`/api/products/${milk.id}`)).data.product;
  const ret = await post('/api/returns', {
    refund_method: 'cash',
    lines: [{ product_id: milk.id, qty_milli: 1000, reason: 'تاريخ الانتهاء' }],
  });
  check('المرتجع اتسجل', ret.status === 200 && ret.data.return.total_piasters === milk.sale_price_piasters,
    JSON.stringify(ret.data));
  const milkAfterReturn = (await get(`/api/products/${milk.id}`)).data.product;
  check('البضاعة رجعت للمخزون', milkAfterReturn.stock_milli === milkNow.stock_milli + 1000);

  const over = await post('/api/returns', {
    refund_method: 'cash',
    lines: [{ product_id: chili.id, qty_milli: 999000, reason: 'تالف' }],
  });
  check('مرتجع أكبر من المباع مرفوض', over.status === 409 && over.data.error.code === 'return_exceeds_sold',
    JSON.stringify(over.data));

  // ----------------------------------------------------------- credit -----
  section('١٠) الآجل والتحصيل');
  const custs = await get('/api/customers');
  const cust = custs.data.customers.find((c) => c.name_ar.includes('صابر'));
  const creditSale = await post('/api/sales', {
    payment_method: 'credit', customer_id: cust.id,
    lines: [{ product_id: milk.id, qty_milli: 3000 }, { product_id: rice.id, qty_milli: 1000 }],
  });
  check('فاتورة آجل اتسجلت باسم العميل', creditSale.status === 200 && creditSale.data.sale.customer.id === cust.id);
  const custAfter = await get(`/api/customers/${cust.id}`);
  check('الرصيد زاد بقيمة الفاتورة', custAfter.data.balance_piasters === creditSale.data.sale.total_piasters,
    `${custAfter.data.balance_piasters}`);

  const pay = await post(`/api/customers/${cust.id}/payments`, { amount_piasters: 5000, method: 'cash' });
  check('الدفعة اتسجلت', pay.status === 200);
  check('الرصيد نقص بعد الدفعة', pay.data.balance_piasters === creditSale.data.sale.total_piasters - 5000);
  check('كشف الحساب فيه حركات بالرصيد الجاري', pay.data.ledger.length >= 2 && pay.data.ledger.at(-1).balance_after_piasters === pay.data.balance_piasters);

  const overPay = await post(`/api/customers/${cust.id}/payments`, { amount_piasters: 9999999, method: 'cash' });
  check('دفعة أكبر من الرصيد مرفوضة', overPay.status === 400 && overPay.data.error.code === 'overpayment');

  // ------------------------------------------------------- close shift ----
  section('١١) إقفال الوردية ومطابقة الدرج');
  const cur = await get('/api/shifts/current');
  const expected = cur.data.shift.expected_cash_piasters;
  const counted = expected + 500; // زيادة 5 ج.م بالعمد
  const closed = await post('/api/shifts/close', { counted_cash_piasters: counted });
  check('الوردية اتقفلت', closed.status === 200 && closed.data.shift.status === 'closed');
  check('المتوقع في الدرج محسوب', closed.data.shift.expected_cash_piasters === expected, `${expected}`);
  check('الفرق بين العدّ والمتوقع = 5 ج.م', closed.data.shift.difference_piasters === 500,
    String(closed.data.shift.difference_piasters));

  const saleAfterClose = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 5000,
    lines: [{ product_id: rice.id, qty_milli: 1000 }],
  });
  check('مفيش بيع بعد إقفال الوردية', saleAfterClose.status === 409 && saleAfterClose.data.error.code === 'shift_not_open');

  // ------------------------------------------------------------ report ----
  section('١٢) تقرير اليوم');
  const report = await get('/api/report/daily');
  const r = report.data;
  check('التقرير رجع', report.status === 200 && r.day);
  check('عدد الفواتير صح', r.sales.count >= 6, String(r.sales.count));
  check('صافي المبيعات > 0', r.sales.net_piasters > 0, egp(r.sales.net_piasters));
  check('المرتجعات مسجلة', r.returns.count === 1 && r.returns.total_piasters === milk.sale_price_piasters);
  check('صافي الإيراد = المبيعات − المرتجعات',
    r.net_revenue_piasters === r.sales.net_piasters - r.returns.total_piasters);
  check('الآجل متسجل', r.credit_given_piasters === creditSale.data.sale.total_piasters);
  check('التحصيلات متسجلة', r.payments_collected.total_piasters === 5000);
  check('نقدية اليوم = كاش − مرتجعات نقدية + تحصيلات',
    r.cash_in_drawer_piasters === r.sales.cash_piasters - r.returns.cash_piasters + r.payments_collected.cash_piasters,
    `${r.cash_in_drawer_piasters}`);
  check('الأكثر مبيعًا موجود', r.top_products.length > 0);
  check('الخلطة محسوبة في التقرير', r.mixes.count === 1, JSON.stringify(r.mixes));
  check('مخزون تحت الحد الأدنى متعرض', Array.isArray(r.low_stock));

  // ------------------------------------------------------ offline sync ----
  section('١٣) فاتورة أوفلاين بتتزامن (idempotency)');
  await post('/api/shifts/open', { opening_cash_piasters: 0 });
  const uuid = 'test-' + Date.now();
  const off1 = await post('/api/sales', {
    client_uuid: uuid, offline: true, created_at: new Date(Date.now() - 60000).toISOString(),
    payment_method: 'cash', tendered_piasters: 10000,
    lines: [{ product_id: rice.id, qty_milli: 1000 }],
  });
  check('فاتورة أوفلاين اتزامنت', off1.status === 200 && off1.data.sale.synced_offline === 1);
  const off2 = await post('/api/sales', {
    client_uuid: uuid, offline: true,
    payment_method: 'cash', tendered_piasters: 10000,
    lines: [{ product_id: rice.id, qty_milli: 1000 }],
  });
  check('إعادة إرسال نفس الفاتورة مش بتعمل نسخة تانية',
    off2.status === 200 && off2.data.deduplicated === true && off2.data.sale.id === off1.data.sale.id);

  // ------------------------------------------------------------- stock ----
  section('١٤) المخزون مبيقلبش سالب');
  const tiny = await post('/api/sales', {
    payment_method: 'cash', tendered_piasters: 100000000,
    lines: [{ product_id: rice.id, qty_milli: 50000000 }],
  });
  check('بيع أكبر من المخزون مرفوض', tiny.status === 409 && tiny.data.error.code === 'insufficient_stock');

  await post('/api/shifts/close', { counted_cash_piasters: 0 });

  // ------------------------------------------------------------- output ---
  console.log(results.join('\n'));
  console.log(`\n${'─'.repeat(52)}`);
  console.log(`  نجح: ${pass}   فشل: ${fail}`);
  console.log(`${'─'.repeat(52)}\n`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('التحقق اتوقف:', err);
  process.exit(2);
});
