// ============================================================================
//  الوردية + التقرير اليومي + الأصناف
// ============================================================================
import {
  $, money, egp, qtyLabel, qtyNumber, unitLabel, parseMoney, parseQty,
  escapeHtml, toast, openModal, fmtDateTime, fmtDate, fmtTime, fmtDayKey, debounce, normalizeDigits,
  printHtml, cairoToday,
} from './util.js';
import { api, cache, OfflineError, SHOP } from './api.js';
import { state, refreshState } from './app.js';

// ------------------------------------------------------------------ shift ---
export function initShift() {
  $('#shiftPanel').addEventListener('submit', (e) => e.preventDefault());
  $('#shiftPanel').addEventListener('click', async (e) => {
    if (e.target.closest('#openShiftBtn')) return openShiftFromPanel();
    if (e.target.closest('#closeShiftBtn')) return closeShiftFromPanel();
  });
  $('#shiftPanel').addEventListener('input', (e) => {
    if (e.target.id === 'countedInput') updateDifference();
  });
}

export async function loadShift() {
  let cur = null;
  let history = [];
  try {
    const res = await api('/api/shifts/current');
    cur = res.shift;
    state.shift = cur;
    cache.setShift(cur);
    const h = await api('/api/shifts');
    history = h.shifts;
  } catch {
    cur = cache.shift();
  }
  renderShiftPanel(cur);
  renderShiftHistory(history);
}

function renderShiftPanel(shift) {
  const panel = $('#shiftPanel');
  if (!shift) {
    panel.innerHTML = `
      <div class="empty" style="padding:26px 12px">
        <div class="empty-icon"><svg><use href="#i-unlock"/></svg></div>
        <p>مفيش وردية مفتوحة</p>
        <small>افتح وردية بعُهدة بداية اليوم عشان تقدر تبيع</small>
      </div>
      <div class="grid-2" style="max-width:460px;margin:0 auto">
        <label class="field">
          <span>عُهدة بداية الوردية (ج.م)</span>
          <input id="openingCash" class="input input-lg" inputmode="decimal" value="0">
        </label>
        <div style="display:flex;align-items:flex-end">
          <button class="btn btn-primary btn-block" id="openShiftBtn" style="height:52px">فتح الوردية</button>
        </div>
      </div>`;
    return;
  }

  const t = shift.totals;
  const diffLive = shift.expected_cash_piasters;
  panel.innerHTML = `
    <div class="shift-hero">
      <div>
        <h3>الوردية #${shift.id} — مفتوحة</h3>
        <p class="muted" style="font-size:13px">اتفتحت ${fmtDateTime(shift.opened_at)}</p>
      </div>
      <span class="pill" style="background:var(--brand-soft);border-color:#bfe3d1;color:var(--brand-dark)">● شغالة</span>
    </div>

    <div class="grid-2" style="align-items:start">
      <div>
        <h4 style="font-size:13px;color:var(--muted);margin-bottom:6px">حركة الوردية</h4>
        <div class="money-rows">
          <div class="money-row"><span>عُهدة البداية</span><b>${egp(shift.opening_cash_piasters)}</b></div>
          <div class="money-row"><span>مبيعات نقدية (${t.sales_count} فاتورة)</span><b>${egp(t.cash_sales_piasters)}</b></div>
          <div class="money-row"><span>مبيعات محفظة</span><b>${egp(t.wallet_sales_piasters)}</b></div>
          <div class="money-row"><span>مبيعات آجل</span><b>${egp(t.credit_sales_piasters)}</b></div>
          <div class="money-row"><span>مرتجعات نقدية</span><b style="color:var(--danger)">− ${egp(t.cash_returns_piasters)}</b></div>
          <div class="money-row"><span>تحصيلات آجل نقدية</span><b>${egp(t.cash_payments_piasters)}</b></div>
          <div class="money-row total"><span>المتوقع في الدرج</span><b>${egp(shift.expected_cash_piasters)}</b></div>
        </div>
      </div>
      <div>
        <h4 style="font-size:13px;color:var(--muted);margin-bottom:6px">إقفال الوردية</h4>
        <label class="field">
          <span>العدّ الفعلي في الدرج (ج.م)</span>
          <input id="countedInput" class="input input-xl" inputmode="decimal" placeholder="${money(shift.expected_cash_piasters).replace(/,/g, '')}">
        </label>
        <div class="diff-box ok" id="diffBox">
          <span>الفرق</span>
          <strong id="diffValue">0.00</strong>
        </div>
        <button class="btn btn-primary btn-block" id="closeShiftBtn" style="margin-top:12px">اقفل الوردية</button>
        <p class="muted" style="font-size:12px;margin-top:8px">النظام بيقارن العدّ بالمبيعات النقدية + العُهدة − المرتجعات + التحصيلات.</p>
      </div>
    </div>`;

  const input = $('#countedInput');
  if (input) input.dataset.expected = String(shift.expected_cash_piasters);
}

function updateDifference() {
  const input = $('#countedInput');
  const box = $('#diffBox');
  const val = $('#diffValue');
  const expected = Number(input.dataset.expected || 0);
  const counted = parseMoney(input.value);
  if (counted == null) {
    box.className = 'diff-box ok';
    val.textContent = '—';
    return;
  }
  const diff = counted - expected;
  box.className = 'diff-box ' + (diff === 0 ? 'ok' : 'bad');
  val.textContent = diff === 0 ? '0.00 مطابق' : `${money(diff)} ج.م`;
}

function renderShiftHistory(shifts) {
  const host = $('#shiftHistory');
  if (!shifts.length) { host.innerHTML = '<p class="muted" style="font-size:13px">مفيش ورديات مسجلة</p>'; return; }
  host.innerHTML = shifts.map((s) => {
    const closed = s.status === 'closed';
    const diff = s.difference_piasters;
    return `
      <div class="list-row">
        <span class="lr-main">
          <strong>وردية #${s.id} ${closed ? '— مقفولة' : '— مفتوحة'}</strong>
          <small>${fmtDateTime(s.opened_at)}${closed ? ' ← ' + fmtTime(s.closed_at) : ''}</small>
          ${closed ? `<small style="color:${diff === 0 ? 'var(--brand)' : 'var(--danger)'}">فرق: ${money(diff)} ج.م</small>` : ''}
        </span>
        <span class="lr-amount">${money(closed ? s.counted_cash_piasters : s.expected_cash_piasters)}</span>
      </div>`;
  }).join('');
}

async function openShiftFromPanel() {
  const opening = parseMoney($('#openingCash').value) ?? 0;
  await doOpenShift(opening);
}

export async function openShiftModal() {
  return new Promise((resolve) => {
    let opened = false;
    openModal({
      title: 'افتح وردية الأول',
      body: `
        <p style="font-size:14px;color:var(--ink-2)">مفيش وردية مفتوحة، والبيع محتاج وردية عشان الخزنة تتظبط.</p>
        <label class="field">
          <span>عُهدة بداية الوردية (ج.م)</span>
          <input id="modalOpening" class="input input-lg" inputmode="decimal" value="0" autofocus>
        </label>`,
      footer: `<button class="btn btn-primary" id="modalOpenShift" style="flex:1">فتح الوردية وكمّل البيع</button>`,
      onMount(wrap, close) {
        const go = async () => {
          const amount = parseMoney(wrap.querySelector('#modalOpening').value) ?? 0;
          const ok = await doOpenShift(amount);
          if (ok) { opened = true; close(); }
        };
        wrap.querySelector('#modalOpenShift').addEventListener('click', go);
        wrap.querySelector('#modalOpening').addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
      },
      onClose() { resolve(opened); },
    });
  });
}

async function doOpenShift(openingPiasters) {
  try {
    const res = await api('/api/shifts/open', { method: 'POST', body: { opening_cash_piasters: openingPiasters } });
    state.shift = res.shift;
    cache.setShift(res.shift);
    await refreshState();
    toast(`الوردية #${res.shift.id} اتفتحت بعُهدة ${egp(openingPiasters)}`, 'ok');
    loadShift();
    return true;
  } catch (err) {
    if (err instanceof OfflineError) toast('فتح الوردية محتاج اتصال بالسيرفر', 'err');
    else toast(err.message, 'err');
    return false;
  }
}

async function closeShiftFromPanel() {
  const input = $('#countedInput');
  const counted = parseMoney(input.value);
  if (counted == null) { toast('اكتب العدّ الفعلي في الدرج', 'warn'); input.focus(); return; }
  try {
    const res = await api('/api/shifts/close', { method: 'POST', body: { counted_cash_piasters: counted } });
    const s = res.shift;
    state.shift = null;
    cache.setShift(null);
    await refreshState();
    const diff = s.difference_piasters;
    openModal({
      title: `الوردية #${s.id} اتقفلت`,
      body: `
        <div class="money-rows">
          <div class="money-row"><span>عُهدة البداية</span><b>${egp(s.opening_cash_piasters)}</b></div>
          <div class="money-row"><span>مبيعات نقدية</span><b>${egp(s.totals.cash_sales_piasters)}</b></div>
          <div class="money-row"><span>مرتجعات نقدية</span><b>− ${egp(s.totals.cash_returns_piasters)}</b></div>
          <div class="money-row"><span>تحصيلات آجل</span><b>${egp(s.totals.cash_payments_piasters)}</b></div>
          <div class="money-row total"><span>المتوقع</span><b>${egp(s.expected_cash_piasters)}</b></div>
          <div class="money-row"><span>العدّ الفعلي</span><b>${egp(s.counted_cash_piasters)}</b></div>
        </div>
        <div class="diff-box ${diff === 0 ? 'ok' : 'bad'}">
          <span>${diff === 0 ? 'مطابق تمامًا' : diff > 0 ? 'زيادة في الدرج' : 'عجز في الدرج'}</span>
          <strong>${money(diff)}</strong>
        </div>`,
      footer: `<button class="btn btn-ghost" data-close style="flex:1">تمام</button>`,
    });
    loadShift();
  } catch (err) {
    if (err instanceof OfflineError) toast('إقفال الوردية محتاج اتصال بالسيرفر', 'err');
    else toast(err.message, 'err');
  }
}

// ----------------------------------------------------------------- report ---
export function initReport() {
  // تاريخ القاهرة مش UTC: بعد نص الليل كان بيفتح على تقرير امبارح
  $('#reportDate').value = cairoToday();
  $('#reportRefresh').addEventListener('click', () => loadReport($('#reportDate').value));
  $('#reportDate').addEventListener('change', () => loadReport($('#reportDate').value));
  $('#reportPrint').addEventListener('click', () => {
    if (lastReport) printReport(lastReport);
  });
}

let lastReport = null;

export async function loadReport(day) {
  const date = day || $('#reportDate').value || cairoToday();
  try {
    const r = await api(`/api/report/daily?date=${encodeURIComponent(date)}`);
    lastReport = r;
    renderReport(r);
  } catch (err) {
    $('#reportBody').innerHTML = `<div class="card"><div class="empty"><div class="empty-icon"><svg><use href="#i-wifi"/></svg></div><p>التقرير محتاج اتصال بالسيرفر</p><small>${err.message}</small></div></div>`;
  }
}

function renderReport(r) {
  $('#reportSub').textContent = `يوم ${fmtDayKey(r.day)} — عدد الفواتير ${r.sales.count} · آخر تحديث ${fmtTime(r.generated_at)}`;
  const s = r.sales;
  const totalPayments = r.payments_collected.total_piasters;
  const maxBar = Math.max(s.cash_piasters, s.wallet_piasters, s.credit_piasters, 1);

  const top = r.top_products.length ? r.top_products.map((p, i) => `
    <tr>
      <td>${i + 1}</td>
      <td>${escapeHtml(p.name_ar)}</td>
      <td class="num">${qtyLabel(p.qty_milli, p.unit)}${p.returned_qty_milli ? `<br><small class="muted">رجع ${qtyNumber(p.returned_qty_milli)}</small>` : ''}</td>
      <td class="num">${money(p.revenue_piasters)}</td>
    </tr>`).join('') : '<tr><td colspan="4" class="muted">مفيش مبيعات النهارده</td></tr>';

  const low = r.low_stock.length ? r.low_stock.slice(0, 8).map((p) => `
    <div class="list-row">
      <span class="lr-main"><strong>${escapeHtml(p.name_ar)}</strong>
        <small>المخزون ${qtyLabel(p.stock_milli, p.unit)} · الحد الأدنى ${qtyLabel(p.min_stock_milli, p.unit)}</small></span>
      <span class="lr-amount" style="color:var(--danger)">ناقص</span>
    </div>`).join('') : '<p class="muted" style="font-size:13px">كل الأصناف فوق الحد الأدنى</p>';

  $('#reportBody').innerHTML = `
    <div class="kpi-grid">
      <div class="kpi hero"><span>صافي المبيعات</span><strong>${money(s.net_piasters)}</strong><small>${s.count} فاتورة</small></div>
      <div class="kpi"><span>المرتجعات</span><strong>${money(r.returns.total_piasters)}</strong><small>${r.returns.count} مرتجع</small></div>
      <div class="kpi"><span>صافي الإيراد</span><strong>${money(r.net_revenue_piasters)}</strong><small>بعد خصم المرتجعات</small></div>
      <div class="kpi warn"><span>آجل اليوم</span><strong>${money(r.credit_given_piasters)}</strong><small>${s.credit_count} فاتورة آجل</small></div>
      <div class="kpi"><span>تحصيلات من العملاء</span><strong>${money(totalPayments)}</strong><small>${r.payments_collected.count} دفعة</small></div>
      <div class="kpi"><span>نقدية اليوم</span><strong>${money(r.cash_in_drawer_piasters)}</strong><small>كاش − مرتجعات + تحصيلات</small></div>
      <div class="kpi"><span>الخصومات</span><strong>${money(s.discounts_piasters)}</strong><small>على ${s.count} فاتورة</small></div>
      <div class="kpi"><span>متوسط الفاتورة</span><strong>${money(s.count ? Math.round(s.net_piasters / s.count) : 0)}</strong><small>ج.م / فاتورة</small></div>
    </div>

    ${s.offline_synced ? `<div class="chip is-warn" style="align-self:flex-start">${s.offline_synced} فاتورة اتزامنت بعد انقطاع النت${s.stock_conflicts ? ` · ${s.stock_conflicts} فيها تسوية مخزون` : ''}</div>` : ''}

    <div class="report-cols">
      <div class="card">
        <h3 class="card-title">الأكثر مبيعًا اليوم</h3>
        <table class="table">
          <thead><tr><th>#</th><th>الصنف</th><th>الكمية</th><th>الإيراد</th></tr></thead>
          <tbody>${top}</tbody>
        </table>
      </div>
      <div style="display:flex;flex-direction:column;gap:16px">
        <div class="card">
          <h3 class="card-title">توزيع طرق الدفع</h3>
          <div class="bar-row"><span class="bar-label">نقدي</span><span class="bar-track"><span class="bar-fill" style="width:${(s.cash_piasters / maxBar) * 100}%"></span></span><span class="bar-value">${money(s.cash_piasters)}</span></div>
          <div class="bar-row"><span class="bar-label">محفظة</span><span class="bar-track"><span class="bar-fill wallet" style="width:${(s.wallet_piasters / maxBar) * 100}%"></span></span><span class="bar-value">${money(s.wallet_piasters)}</span></div>
          <div class="bar-row"><span class="bar-label">آجل</span><span class="bar-track"><span class="bar-fill credit" style="width:${(s.credit_piasters / maxBar) * 100}%"></span></span><span class="bar-value">${money(s.credit_piasters)}</span></div>
        </div>
        <div class="card">
          <h3 class="card-title">مخزون تحت الحد الأدنى</h3>
          <div class="list-rows" style="max-height:none">${low}</div>
        </div>
      </div>
    </div>`;
}

function printReport(r) {
  const shop = { ...SHOP, ...cache.shop() };
  const s = r.sales;
  const top = r.top_products.map((p, i) => `
    <tr><td>${i + 1}</td><td>${escapeHtml(p.name_ar)}</td>
    <td class="num">${qtyNumber(p.qty_milli)} ${p.unit === 'kilo' ? 'كجم' : 'قطعة'}</td>
    <td class="num">${money(p.revenue_piasters)}</td></tr>`).join('');

  printHtml(`
    <div class="report-sheet">
      <h1>${escapeHtml(shop.name)} — تقرير يوم</h1>
      <div class="sub">${fmtDayKey(r.day)} · طُبع ${fmtDateTime(new Date().toISOString())}</div>
      <table>
        <tr><th>البيان</th><th class="num">القيمة</th></tr>
        <tr><td>عدد الفواتير</td><td class="num">${s.count}</td></tr>
        <tr><td>إجمالي المبيعات قبل الخصم</td><td class="num">${money(s.gross_piasters)}</td></tr>
        <tr><td>الخصومات</td><td class="num">${money(s.discounts_piasters)}</td></tr>
        <tr><td>صافي المبيعات</td><td class="num">${money(s.net_piasters)}</td></tr>
        <tr><td>مبيعات نقدية</td><td class="num">${money(s.cash_piasters)}</td></tr>
        <tr><td>مبيعات محفظة</td><td class="num">${money(s.wallet_piasters)}</td></tr>
        <tr><td>مبيعات آجل</td><td class="num">${money(s.credit_piasters)}</td></tr>
        <tr><td>المرتجعات (${r.returns.count})</td><td class="num">${money(r.returns.total_piasters)}</td></tr>
        <tr><td>صافي الإيراد</td><td class="num">${money(r.net_revenue_piasters)}</td></tr>
        <tr><td>تحصيلات من العملاء</td><td class="num">${money(r.payments_collected.total_piasters)}</td></tr>
        <tr><td>نقدية اليوم (كاش − مرتجعات + تحصيلات)</td><td class="num">${money(r.cash_in_drawer_piasters)}</td></tr>
      </table>
      <h2>الأكثر مبيعًا</h2>
      <table>
        <tr><th>#</th><th>الصنف</th><th class="num">الكمية</th><th class="num">الإيراد</th></tr>
        ${top || '<tr><td colspan="4">مفيش مبيعات</td></tr>'}
      </table>
      <div style="margin-top:24px;font-size:11px">توقيع الكاشير: .............................. &nbsp;&nbsp;&nbsp; توقيع المسؤول: ..............................</div>
    </div>`);
}

// --------------------------------------------------------------- products ---
// البحث والترقيم على السيرفر — مش بنحمّل ٢٠٠٠ صنف ونفلتر في المتصفح.
let productsCache = [];
const prodUi = { q: '', page: 1, perPage: 50, pages: 1, total: 0 };

export function initProducts() {
  $('#productSearch').addEventListener('input', debounce(() => {
    prodUi.q = $('#productSearch').value || '';
    prodUi.page = 1;
    loadProducts();
  }, 250));
  $('#lowOnly').addEventListener('change', () => { prodUi.page = 1; loadProducts(); });
  $('#spiceOnly').addEventListener('change', () => { prodUi.page = 1; loadProducts(); });
  $('#addProductBtn').addEventListener('click', () => productModal(null));
  $('#priceLogBtn').addEventListener('click', () => priceLogModal(null));
  $('#serialSearch').addEventListener('input', debounce(serialSearch, 220));

  $('#prodPager')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-page]');
    if (!btn) return;
    const next = Number(btn.dataset.page);
    if (!next || next === prodUi.page) return;
    prodUi.page = next;
    loadProducts({ keepScroll: true });
  });

  $('#productsBody').addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit]');
    const adj = e.target.closest('[data-adjust]');
    const hist = e.target.closest('[data-hist]');
    if (edit) {
      const p = productsCache.find((x) => x.id === Number(edit.dataset.edit));
      if (p) productModal(p);
    } else if (adj) {
      const p = productsCache.find((x) => x.id === Number(adj.dataset.adjust));
      if (p) adjustModal(p);
    } else if (hist) {
      priceLogModal(Number(hist.dataset.hist));
    }
  });
}

function productsQuery() {
  const params = new URLSearchParams({
    page: String(prodUi.page),
    per_page: String(prodUi.perPage),
    active: 'all',
    sort: 'name',
  });
  const q = normalizeDigits(prodUi.q).trim();
  if (q) params.set('q', q);
  if ($('#lowOnly').checked) params.set('low', '1');
  if ($('#spiceOnly').checked) params.set('spice', '1');
  return params;
}

export async function loadProducts({ keepScroll = false } = {}) {
  const body = $('#productsBody');
  if (body && !productsCache.length) {
    body.innerHTML = '<tr><td colspan="8" class="muted" style="text-align:center;padding:24px">بيحمّل…</td></tr>';
  }
  try {
    const res = await api(`/api/products?${productsQuery().toString()}`);
    productsCache = res.products;
    prodUi.page = res.page;
    prodUi.pages = res.pages;
    prodUi.total = res.total_count;
    paintProducts();
    paintProductsPager();
    if (!keepScroll) body?.closest('.card-table')?.scrollTo?.({ top: 0 });
  } catch (err) {
    if (err instanceof OfflineError) {
      productsCache = cache.products();
      paintProducts('مفيش اتصال — دي نسخة محفوظة من آخر تحميل، والبحث بالسيرفر مش شغال.');
      paintProductsPager();
    } else {
      toast(err.message, 'err');
    }
  }
}

function paintProductsPager() {
  const pager = $('#prodPager');
  if (!pager) return;
  if (prodUi.pages > 1) {
    pager.hidden = false;
    pager.innerHTML = `
      <button class="btn btn-ghost" data-page="${prodUi.page - 1}" ${prodUi.page <= 1 ? 'disabled' : ''}>السابق</button>
      <span class="muted">صفحة ${prodUi.page} من ${prodUi.pages} · ${prodUi.total} صنف</span>
      <button class="btn btn-ghost" data-page="${prodUi.page + 1}" ${prodUi.page >= prodUi.pages ? 'disabled' : ''}>التالي</button>`;
  } else {
    pager.hidden = false;
    pager.innerHTML = `<span class="muted">${prodUi.total} صنف</span>`;
  }
}

function paintProducts(note = '') {
  const rows = productsCache;
  const banner = note
    ? `<tr><td colspan="8" class="muted" style="text-align:center;padding:10px">${escapeHtml(note)}</td></tr>`
    : '';
  $('#productsBody').innerHTML = banner + (rows.length ? rows.map((p) => {
    const low = p.stock_milli <= p.min_stock_milli;
    const badges = [
      p.is_spice ? '<span class="tag tag-spice">عطارة</span>' : '',
      p.tracks_serial ? '<span class="tag tag-serial">سيريال</span>' : '',
      p.is_active ? '' : '<span class="tag">موقوف</span>',
    ].join(' ');
    return `
      <tr>
        <td><strong>${escapeHtml(p.name_ar)}</strong> ${badges}</td>
        <td class="num" style="direction:ltr;text-align:right">${p.barcode ? escapeHtml(p.barcode) : '—'}</td>
        <td>${unitLabel(p.unit)}</td>
        <td class="num">${money(p.purchase_price_piasters)}</td>
        <td class="num">${money(p.sale_price_piasters)}${p.tiers && p.tiers.length ? `<br><small class="muted">شرائح وزن</small>` : ''}</td>
        <td class="num" style="color:${low ? 'var(--danger)' : 'inherit'};font-weight:${low ? 700 : 400}">${qtyNumber(p.stock_milli)}</td>
        <td class="num">${qtyNumber(p.min_stock_milli)}</td>
        <td style="white-space:nowrap">
          <button class="link" data-edit="${p.id}">تعديل</button>
          <button class="link" data-adjust="${p.id}">تسوية</button>
          <button class="link" data-hist="${p.id}">السجل</button>
        </td>
      </tr>`;
  }).join('') : '<tr><td colspan="8" class="muted" style="text-align:center;padding:24px">مفيش أصناف مطابقة</td></tr>');
}

function tierRowsHtml(tiers) {
  return tiers.map((t) => `
    <div class="tier-row">
      <input class="input tier-qty" inputmode="numeric" aria-label="شريحة الوزن: من كام جرام" value="${qtyNumber(t.min_qty_milli)}" placeholder="من كام جرام">
      <span class="muted">جم فأكتر ←</span>
      <input class="input tier-price" inputmode="decimal" aria-label="شريحة الوزن: سعر الكيلو" value="${money(t.unit_price_piasters).replace(/,/g, '')}" placeholder="سعر الكيلو">
      <span class="muted">ج.م/كجم</span>
      <button class="ci-del" data-tier-del aria-label="حذف شريحة الوزن">✕</button>
    </div>`).join('');
}

function productModal(product) {
  const isNew = !product;
  const p = product || {
    name_ar: '', barcode: '', unit: 'piece', purchase_price_piasters: 0,
    sale_price_piasters: 0, stock_milli: 0, min_stock_milli: 0, is_active: 1,
    is_spice: 0, tracks_serial: 0, warranty_months: 0, tiers: [],
  };
  const tiers = (p.tiers || []).map((t) => ({ min_qty_milli: t.min_qty_milli, unit_price_piasters: t.unit_price_piasters }));

  openModal({
    title: isNew ? 'صنف جديد' : 'تعديل صنف',
    wide: true,
    body: `
      <label class="field">
        <span>اسم الصنف (بالعربي)</span>
        <input id="fName" class="input" value="${escapeHtml(p.name_ar)}" autofocus>
      </label>
      <div class="grid-2">
        <label class="field">
          <span>الباركود</span>
          <input id="fBarcode" class="input" inputmode="numeric" value="${escapeHtml(p.barcode || '')}" placeholder="امسح الباركود هنا">
        </label>
        <label class="field">
          <span>الوحدة</span>
          <select id="fUnit" class="input">
            <option value="piece" ${p.unit === 'piece' ? 'selected' : ''}>قطعة</option>
            <option value="kilo" ${p.unit === 'kilo' ? 'selected' : ''}>كيلو / جرام</option>
          </select>
        </label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>سعر الشراء (ج.م)</span>
          <input id="fPurchase" class="input" inputmode="decimal" value="${money(p.purchase_price_piasters).replace(/,/g, '')}">
        </label>
        <label class="field">
          <span>سعر البيع (ج.م)</span>
          <input id="fSale" class="input" inputmode="decimal" value="${money(p.sale_price_piasters).replace(/,/g, '')}">
        </label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>المخزون الحالي</span>
          <input id="fStock" class="input" inputmode="decimal" value="${qtyNumber(p.stock_milli)}">
          <small class="muted">${p.unit === 'kilo' ? 'بالكيلو (مثال 6.5)' : 'بالقطع'}</small>
        </label>
        <label class="field">
          <span>الحد الأدنى للمخزون</span>
          <input id="fMin" class="input" inputmode="decimal" value="${qtyNumber(p.min_stock_milli)}">
        </label>
      </div>

      <fieldset class="fieldset">
        <legend>شرائح سعر الوزن (العطارة)</legend>
        <p class="muted" style="font-size:12px;margin:0 0 8px">لو العميل خد وزن أكبر، السعر ينزل. سيبها فاضية لو مفيش شرائح.</p>
        <div id="tierRows">${tierRowsHtml(tiers)}</div>
        <button class="btn btn-ghost" id="addTier" type="button" style="margin-top:8px">+ شريحة وزن</button>
      </fieldset>

      <div class="grid-2">
        <label class="check"><input type="checkbox" id="fSpice" ${p.is_spice ? 'checked' : ''}> صنف عطارة</label>
        <label class="check"><input type="checkbox" id="fSerial" ${p.tracks_serial ? 'checked' : ''}> يحتاج سيريال وضمان</label>
      </div>
      <div class="grid-2">
        <label class="field">
          <span>مدة الضمان (شهور)</span>
          <input id="fWarranty" class="input" inputmode="numeric" value="${p.warranty_months || 0}">
        </label>
        ${isNew ? '' : `<label class="check" style="align-self:end"><input type="checkbox" id="fActive" ${p.is_active ? 'checked' : ''}> الصنف متاح للبيع</label>`}
      </div>`,
    footer: `<button class="btn btn-primary" id="saveProduct" style="flex:1">${isNew ? 'إضافة الصنف' : 'حفظ التعديلات'}</button>`,
    onMount(wrap, close) {
      const tierBox = wrap.querySelector('#tierRows');
      wrap.querySelector('#addTier').addEventListener('click', () => {
        tierBox.insertAdjacentHTML('beforeend', tierRowsHtml([{ min_qty_milli: 1000, unit_price_piasters: 0 }]));
      });
      tierBox.addEventListener('click', (e) => {
        if (e.target.closest('[data-tier-del]')) e.target.closest('.tier-row').remove();
      });

      const val = (sel) => wrap.querySelector(sel).value;
      wrap.querySelector('#saveProduct').addEventListener('click', async () => {
        const name = val('#fName').trim();
        if (!name) { toast('اكتب اسم الصنف', 'warn'); return; }
        const purchase = parseMoney(val('#fPurchase'));
        const sale = parseMoney(val('#fSale'));
        const stock = parseQty(val('#fStock'));
        const min = parseQty(val('#fMin'));
        if (purchase == null || sale == null) { toast('أسعار غير صحيحة', 'warn'); return; }
        if (sale < purchase && !window.confirm('سعر البيع أقل من سعر الشراء. تحب تكمل؟')) return;

        const tiersOut = [...wrap.querySelectorAll('.tier-row')].map((row) => ({
          min_qty_milli: parseQty(row.querySelector('.tier-qty').value),
          unit_price_piasters: parseMoney(row.querySelector('.tier-price').value),
        })).filter((t) => t.min_qty_milli > 0 && t.unit_price_piasters > 0);

        const body = {
          name_ar: name,
          barcode: val('#fBarcode').trim(),
          unit: val('#fUnit'),
          purchase_price_piasters: purchase,
          sale_price_piasters: sale,
          min_stock_milli: min ?? 0,
          is_spice: wrap.querySelector('#fSpice').checked ? 1 : 0,
          tracks_serial: wrap.querySelector('#fSerial').checked ? 1 : 0,
          warranty_months: Number(normalizeDigits(val('#fWarranty'))) || 0,
          tiers: tiersOut,
          actor: state.cashier,
        };
        try {
          if (isNew) {
            body.stock_milli = stock ?? 0;
            await api('/api/products', { method: 'POST', body });
          } else {
            body.is_active = wrap.querySelector('#fActive')?.checked ? 1 : 0;
            await api(`/api/products/${p.id}`, { method: 'PUT', body });
            const delta = (stock ?? 0) - p.stock_milli;
            if (delta !== 0) {
              await api(`/api/products/${p.id}/adjust`, {
                method: 'POST',
                body: { delta_milli: delta, reason: 'تعديل يدوي من شاشة الأصناف', actor: state.cashier, expected_stock_milli: p.stock_milli },
              });
            }
          }
          close();
          toast(isNew ? 'تم إضافة الصنف' : 'تم حفظ التعديلات', 'ok');
          await loadProducts();
          const { refreshCatalogue } = await import('./app.js');
          refreshCatalogue();
        } catch (err) {
          if (err instanceof OfflineError) toast('تعديل الأصناف محتاج اتصال', 'err');
          else toast(err.message, 'err');
        }
      });
    },
  });
}

function adjustModal(p) {
  openModal({
    title: `تسوية مخزون — ${p.name_ar}`,
    body: `
      <p class="muted" style="font-size:13px">المخزون المسجل: <b>${qtyLabel(p.stock_milli, p.unit)}</b></p>
      <div class="grid-2">
        <label class="field">
          <span>الكمية الجديدة (عدّ فعلي)</span>
          <input id="adjQty" class="input input-lg" inputmode="decimal" value="${qtyNumber(p.stock_milli)}" autofocus>
        </label>
        <label class="field">
          <span>السبب</span>
          <input id="adjReason" class="input input-lg" value="جرد فعلي">
        </label>
      </div>`,
    footer: `<button class="btn btn-primary" id="saveAdjust" style="flex:1">حفظ التسوية</button>`,
    onMount(wrap, close) {
      wrap.querySelector('#saveAdjust').addEventListener('click', async () => {
        const newQty = parseQty(wrap.querySelector('#adjQty').value);
        const reason = wrap.querySelector('#adjReason').value.trim() || 'تسوية';
        if (newQty == null) { toast('كمية غير صحيحة', 'warn'); return; }
        try {
          await api(`/api/products/${p.id}/adjust`, {
            method: 'POST',
            body: { delta_milli: newQty - p.stock_milli, reason, expected_stock_milli: p.stock_milli },
          });
          close();
          toast('تم حفظ التسوية', 'ok');
          loadProducts();
        } catch (err) {
          toast(err instanceof OfflineError ? 'التسوية محتاجة اتصال' : err.message, 'err');
        }
      });
    },
  });
}

async function priceLogModal(productId) {
  let rows = [];
  try {
    const res = await api(`/api/price-history${productId ? '?product_id=' + productId : ''}`);
    rows = res.changes;
  } catch {
    toast('سجل الأسعار محتاج اتصال بالسيرفر', 'err');
    return;
  }
  const title = productId
    ? `سجل سعر — ${productsCache.find((p) => p.id === productId)?.name_ar || ''}`
    : 'سجل تغييرات الأسعار';

  openModal({
    title,
    wide: true,
    body: `
      <p class="muted" style="font-size:13px">كل تغيير سعر مسجل بمين عمله وامتى — والفواتير القديمة محفوظة بسعرها.</p>
      <div style="overflow:auto;max-height:60vh">
        <table class="table">
          <thead><tr><th>التاريخ</th><th>الصنف</th><th>سعر البيع</th><th>سعر الشراء</th><th>مين</th></tr></thead>
          <tbody>
            ${rows.length ? rows.map((h) => `
              <tr>
                <td style="white-space:nowrap">${h.changed_at_local}</td>
                <td>${escapeHtml(h.name_ar)}</td>
                <td class="num">${h.old_sale_piasters == null ? '—' : money(h.old_sale_piasters)}
                  ${h.old_sale_piasters !== h.new_sale_piasters ? ' ← ' + money(h.new_sale_piasters) : ''}</td>
                <td class="num">${h.old_purchase_piasters == null ? '—' : money(h.old_purchase_piasters)}
                  ${h.old_purchase_piasters !== h.new_purchase_piasters ? ' ← ' + money(h.new_purchase_piasters) : ''}</td>
                <td>${escapeHtml(h.changed_by)}</td>
              </tr>`).join('') : '<tr><td colspan="5" class="muted">مفيش تغييرات أسعار لسه</td></tr>'}
          </tbody>
        </table>
      </div>`,
    footer: `<button class="btn btn-ghost" data-close style="flex:1">تمام</button>`,
  });
}

async function serialSearch() {
  const q = $('#serialSearch').value.trim();
  const box = $('#serialResults');
  if (!q) { box.innerHTML = ''; return; }
  try {
    const res = await api(`/api/serials?q=${encodeURIComponent(q)}`);
    box.innerHTML = res.serials.length ? `
      <table class="table">
        <thead><tr><th>السيريال</th><th>الصنف</th><th>فاتورة</th><th>تاريخ البيع</th><th>الضمان</th></tr></thead>
        <tbody>${res.serials.map((s) => `
          <tr>
            <td style="direction:ltr;text-align:right"><b>${escapeHtml(s.serial)}</b></td>
            <td>${escapeHtml(s.product_name)}</td>
            <td class="num">#${s.sale_id}</td>
            <td>${s.sold_at_local}</td>
            <td>${s.warranty_months ? `${s.warranty_months} شهر — حتى ${s.warranty_until_local}` : 'بدون ضمان'}</td>
          </tr>`).join('')}</tbody>
      </table>` : '<p class="muted" style="font-size:13px">مفيش جهاز بالسيريال ده</p>';
  } catch {
    box.innerHTML = '<p class="muted" style="font-size:13px">البحث بالسيريال محتاج اتصال بالسيرفر</p>';
  }
}
