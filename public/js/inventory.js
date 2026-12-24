// ============================================================================
//  جرد كامل للمحل — عدّ فعلي محفوظ على السيرفر، واعتماد مدير فقط.
// ============================================================================
import {
  $, money, egp, qtyLabel, qtyNumber, unitLabel, parseQty,
  escapeHtml, toast, confirmDialog, debounce, printHtml, fmtDateTime,
} from './util.js';
import { api, cache, OfflineError, SHOP } from './api.js';
import { state, refreshCatalogue } from './app.js';

const ui = {
  sessions: [],
  openId: null,
  session: null,
  lines: [],
  page: 1,
  pages: 1,
  total: 0,
  filter: 'all',
  q: '',
  loading: false,
};

const isManager = () => !state.user || state.user.role === 'manager';
const statusLabel = (s) => ({ open: 'مفتوحة', approved: 'معتمدة', cancelled: 'ملغية' }[s] || s);
const signedQty = (milli, unit) => milli == null ? '—'
  : `${milli > 0 ? '+' : milli < 0 ? '−' : ''}${qtyLabel(Math.abs(milli), unit)}`;
const signedMoney = (piasters) => piasters == null ? '—'
  : `${piasters > 0 ? '+' : piasters < 0 ? '−' : ''}${egp(Math.abs(piasters))}`;

export function initInventory() {
  $('#inventoryStartBtn')?.addEventListener('click', startInventory);
  $('#inventoryRefreshBtn')?.addEventListener('click', () => loadInventory({ keepSession: true }));
  $('#inventoryHistory')?.addEventListener('change', (e) => {
    const id = Number(e.target.value);
    if (id) loadInventorySession(id);
  });
  $('#inventorySearch')?.addEventListener('input', debounce(() => {
    ui.q = $('#inventorySearch').value.trim();
    ui.page = 1;
    if (ui.session) loadInventorySession(ui.session.id, { keepControls: true });
  }, 250));
  $('#inventoryFilters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inventory-filter]');
    if (!btn || !ui.session) return;
    ui.filter = btn.dataset.inventoryFilter;
    ui.page = 1;
    loadInventorySession(ui.session.id, { keepControls: true });
  });
  $('#inventoryScanBtn')?.addEventListener('click', scanBarcode);
  $('#inventoryBarcode')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); scanBarcode(); }
  });
  $('#inventoryLines')?.addEventListener('change', saveLineFromInput);
  $('#inventoryLines')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-counted-input]')) {
      e.preventDefault();
      e.target.blur();
    }
  });
  $('#inventoryLines')?.addEventListener('click', async (e) => {
    const clear = e.target.closest('[data-clear-count]');
    if (!clear || !ui.session) return;
    await saveCounted(Number(clear.dataset.clearCount), null);
  });
  $('#inventoryPager')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inventory-page]');
    if (!btn || !ui.session) return;
    const next = Number(btn.dataset.inventoryPage);
    if (!next || next === ui.page) return;
    ui.page = next;
    loadInventorySession(ui.session.id, { keepControls: true });
  });
  $('#inventoryBody')?.addEventListener('click', async (e) => {
    if (e.target.closest('#inventoryZeroBtn')) return markUncountedZero();
    if (e.target.closest('#inventoryApproveBtn')) return approveInventory();
    if (e.target.closest('#inventoryCancelBtn')) return cancelInventory();
    if (e.target.closest('#inventoryPrintBtn')) return printInventory();
    if (e.target.closest('#inventoryExportBtn')) return exportInventory();
  });
}

export async function loadInventory({ keepSession = false } = {}) {
  if (ui.loading) return;
  ui.loading = true;
  try {
    const res = await api('/api/inventory-counts?limit=50');
    ui.sessions = res.inventory_counts || [];
    ui.openId = res.open_count_id || null;
    paintHistory();
    const wanted = keepSession && ui.session ? ui.session.id : (ui.openId || ui.sessions[0]?.id || null);
    if (wanted) await loadInventorySession(wanted, { skipHistory: true });
    else {
      ui.session = null;
      ui.lines = [];
      paintInventory();
    }
  } catch (err) {
    $('#inventoryBody').innerHTML = `<div class="card"><div class="empty">
      <div class="empty-icon"><svg><use href="#i-box"/></svg></div>
      <p>الجرد محتاج اتصال بالسيرفر</p><small>${escapeHtml(err.message || '')}</small></div></div>`;
  } finally {
    ui.loading = false;
  }
}

async function loadInventorySession(id, { keepControls = false, skipHistory = false } = {}) {
  const params = new URLSearchParams({
    page: String(ui.page), per_page: '100', filter: ui.filter,
  });
  if (ui.q) params.set('q', ui.q);
  const res = await api(`/api/inventory-counts/${id}?${params.toString()}`);
  ui.session = res.inventory_count;
  ui.lines = res.lines || [];
  ui.page = res.page;
  ui.pages = res.pages;
  ui.total = res.total_count;
  if (!skipHistory) {
    const list = await api('/api/inventory-counts?limit=50');
    ui.sessions = list.inventory_counts || [];
    ui.openId = list.open_count_id || null;
  }
  paintHistory();
  paintInventory({ keepControls });
}

function paintHistory() {
  const select = $('#inventoryHistory');
  if (!select) return;
  select.innerHTML = ui.sessions.length
    ? ui.sessions.map((s) => `<option value="${s.id}" ${ui.session?.id === s.id ? 'selected' : ''}>
        جرد #${s.id} — ${statusLabel(s.status)} — ${escapeHtml(s.created_at_local || '')}
      </option>`).join('')
    : '<option value="">مفيش جلسات جرد لسه</option>';
  const start = $('#inventoryStartBtn');
  if (start) {
    start.disabled = !!ui.openId;
    start.textContent = ui.openId ? `فيه جرد مفتوح #${ui.openId}` : 'بدء جرد كامل';
  }
}

function paintInventory({ keepControls = false } = {}) {
  const body = $('#inventoryBody');
  if (!body) return;
  const s = ui.session;
  if (!s) {
    body.innerHTML = `<div class="card"><div class="empty">
      <div class="empty-icon"><svg><use href="#i-box"/></svg></div>
      <p>مفيش جرد لسه</p>
      <small>ابدأ جلسة، والنظام هياخد snapshot لكل صنف نشط. العدّ بيتحفظ أول بأول وتقدر تكمل بعدين.</small>
    </div></div>`;
    $('#inventoryPager').hidden = true;
    return;
  }

  const open = s.status === 'open';
  const manager = isManager();
  const progress = s.total_lines ? Math.round((s.counted_lines / s.total_lines) * 100) : 100;
  const valueCards = manager ? `
    <div class="kpi"><span>قيمة عجز الشراء</span><strong>${money(s.shortage_value_piasters)}</strong><small>ج.م</small></div>
    <div class="kpi"><span>قيمة زيادة الشراء</span><strong>${money(s.surplus_value_piasters)}</strong><small>ج.م</small></div>
    <div class="kpi ${s.net_difference_piasters < 0 ? 'warn' : ''}"><span>صافي فرق الشراء</span><strong>${money(s.net_difference_piasters)}</strong><small>ج.م</small></div>` : '';

  body.innerHTML = `
    <div class="inventory-session card">
      <div class="inventory-session-head">
        <div>
          <h3>جرد #${s.id} — ${statusLabel(s.status)}</h3>
          <p class="muted">بدأ ${escapeHtml(s.created_at_local || '')} بواسطة ${escapeHtml(s.created_by_name || '—')}
          ${s.approved_at ? ` · اعتمده ${escapeHtml(s.approved_by_name || 'المدير')} ${escapeHtml(s.approved_at_local || '')}` : ''}
          ${s.cancelled_at ? ` · ألغاه ${escapeHtml(s.cancelled_by_name || 'المدير')} ${escapeHtml(s.cancelled_at_local || '')}` : ''}</p>
          ${s.note ? `<p class="muted">${escapeHtml(s.note)}</p>` : ''}
        </div>
        <span class="pill ${open ? 'inventory-open-pill' : ''}">${open ? 'العدّ شغال وبيتحفظ' : 'للمراجعة فقط'}</span>
      </div>
      <div class="inventory-progress" aria-label="تقدم الجرد ${progress}%">
        <span style="width:${progress}%"></span>
      </div>
      <div class="kpi-grid inventory-kpis">
        <div class="kpi hero"><span>اتعدّ</span><strong>${s.counted_lines}/${s.total_lines}</strong><small>${progress}% من الأصناف</small></div>
        <div class="kpi"><span>غير معدود</span><strong>${s.uncounted_lines}</strong><small>صنف</small></div>
        <div class="kpi"><span>فيه فرق</span><strong>${s.difference_lines}</strong><small>صنف معدود</small></div>
        <div class="kpi ${s.conflict_lines ? 'warn' : ''}"><span>مخزونه اتغير أثناء الجرد</span><strong>${s.conflict_lines}</strong><small>${s.conflict_lines ? 'الاعتماد هيقف لحد المراجعة' : 'مفيش تعارض'}</small></div>
        ${valueCards}
      </div>
      ${open && s.conflict_lines ? `<div class="inventory-alert">
        فيه أصناف مخزونها اتغير بعد بداية الجرد. البيع شغال عادي، لكن اعتماد الجرد هيترفض كله
        لحد ما تراجع الأصناف دي أو تلغي الجلسة وتبدأ snapshot جديد.
      </div>` : ''}
      ${open ? `
      <div class="inventory-tools">
        <label class="field">
          <span>باركود للعدّ السريع</span>
          <input id="inventoryBarcode" class="input input-lg" inputmode="numeric" autocomplete="off"
                 placeholder="امسح الباركود ثم Enter — القطعة بتزيد ١">
        </label>
        <label class="field">
          <span>الكمية الفعلية (اختياري)</span>
          <input id="inventoryScanQty" class="input input-lg" inputmode="decimal" autocomplete="off"
                 placeholder="للكيلو اكتب الوزن، وللقطعة سيبها فاضية للزيادة">
        </label>
        <button class="btn btn-primary inventory-scan-btn" id="inventoryScanBtn">تسجيل العدّ</button>
      </div>` : ''}
      <div class="inventory-list-tools">
        <label class="field inventory-search-field">
          <span>بحث بالاسم أو الباركود</span>
          <input id="inventorySearch" class="input" autocomplete="off" value="${escapeHtml(ui.q)}"
                 placeholder="اكتب اسم الصنف أو أول الباركود…">
        </label>
        <div class="inv-filters" id="inventoryFilters" role="group" aria-label="فلتر الجرد">
          ${[
            ['all', 'الكل'], ['uncounted', 'غير معدود'], ['counted', 'معدود'],
            ['differences', 'الفروق'], ['conflicts', 'التعارض'],
          ].map(([value, label]) => `<button class="filter-btn ${ui.filter === value ? 'is-active' : ''}"
            data-inventory-filter="${value}">${label}</button>`).join('')}
        </div>
      </div>
      <div id="inventoryLines" class="inventory-lines">
        ${ui.lines.length ? ui.lines.map((line) => inventoryLineHtml(line, open, manager)).join('')
          : '<div class="empty"><p>مفيش أصناف مطابقة</p><small>غيّر البحث أو الفلتر.</small></div>'}
      </div>
      <div class="inventory-actions">
        <div class="inventory-action-buttons">
          <button class="btn btn-ghost" id="inventoryPrintBtn">طباعة التقرير</button>
          ${manager ? '<button class="btn btn-ghost" id="inventoryExportBtn">تصدير CSV</button>' : ''}
        </div>
        ${open ? `
          <div class="inventory-review">
            ${s.uncounted_lines ? `
              <div class="inventory-uncounted-choice">
                <strong>غير المعدود (${s.uncounted_lines}) هيتعامل إزاي؟</strong>
                <label class="check"><input type="radio" name="inventoryUncounted" value="keep">
                  يفضل زي كمية النظام، من غير تسوية</label>
                <label class="check"><input type="radio" name="inventoryUncounted" value="zero">
                  يبقى صفر، ويتسجل عجز بكامل كميته</label>
                <button class="btn btn-ghost" id="inventoryZeroBtn">اعتبار غير المعدود صفر دلوقتي</button>
              </div>` : '<p class="muted">كل الأصناف اتعدّت.</p>'}
            ${manager ? `
              <div class="inventory-manager-actions">
                <button class="btn btn-danger" id="inventoryCancelBtn">إلغاء الجلسة</button>
                <button class="btn btn-primary" id="inventoryApproveBtn">اعتماد الجرد وتطبيق التسويات</button>
              </div>
              <small class="muted">الاعتماد ذري: يا كل التسويات تتطبق، يا ولا واحدة لو فيه تعارض.</small>`
              : '<p class="inventory-alert">العدّ بيتحفظ. الاعتماد أو الإلغاء من حساب المدير بس.</p>'}
          </div>` : ''}
      </div>
    </div>`;

  // إعادة ربط أدوات اترسمت من جديد
  initInventoryDynamic();
  paintPager();
  if (keepControls && document.activeElement?.id === 'inventorySearch') {
    const input = $('#inventorySearch');
    input?.focus();
    input?.setSelectionRange(input.value.length, input.value.length);
  }
}

function inventoryLineHtml(line, open, manager) {
  const diff = line.difference_milli;
  const diffClass = diff == null ? '' : diff < 0 ? 'is-short' : diff > 0 ? 'is-surplus' : 'is-match';
  return `
    <div class="inventory-line ${line.counted_qty_milli == null ? 'is-uncounted' : ''} ${line.stock_changed ? 'is-conflict' : ''}">
      <div class="inventory-line-main">
        <strong>${escapeHtml(line.name_ar)}</strong>
        <small>${line.barcode ? `باركود ${escapeHtml(line.barcode)} · ` : ''}${unitLabel(line.unit)}
          ${line.counted_by_name ? ` · عدّه ${escapeHtml(line.counted_by_name)}` : ''}</small>
        ${line.stock_changed ? `<small class="inventory-conflict-note">المخزون الحالي ${qtyLabel(line.current_stock_milli ?? 0, line.unit)} واتغير عن بداية الجرد</small>` : ''}
      </div>
      <div class="inventory-line-qty">
        <span>النظام</span><b>${qtyLabel(line.system_qty_milli, line.unit)}</b>
      </div>
      <label class="field inventory-count-field">
        <span>العدّ الفعلي</span>
        <input class="input" inputmode="decimal" data-counted-input="${line.product_id}"
               value="${line.counted_qty_milli == null ? '' : qtyNumber(line.counted_qty_milli)}"
               placeholder="لسه ما اتعدّش" ${open ? '' : 'disabled'}
               aria-label="العد الفعلي ل${escapeHtml(line.name_ar)}">
      </label>
      <div class="inventory-line-diff ${diffClass}">
        <span>الفرق</span><b>${signedQty(diff, line.unit)}</b>
        ${manager && line.difference_value_piasters != null
          ? `<small>${signedMoney(line.difference_value_piasters)} شراء</small>` : ''}
      </div>
      ${open && line.counted_qty_milli != null
        ? `<button class="link inventory-clear" data-clear-count="${line.product_id}">مسح العدّ</button>` : ''}
    </div>`;
}

function paintPager() {
  const pager = $('#inventoryPager');
  if (!pager) return;
  pager.hidden = false;
  pager.innerHTML = `
    <button class="btn btn-ghost" data-inventory-page="${ui.page - 1}" ${ui.page <= 1 ? 'disabled' : ''}>السابق</button>
    <span class="muted">صفحة ${ui.page} من ${ui.pages} · ${ui.total} صنف</span>
    <button class="btn btn-ghost" data-inventory-page="${ui.page + 1}" ${ui.page >= ui.pages ? 'disabled' : ''}>التالي</button>`;
}

// العناصر الديناميكية بتتولد مع كل رسم، فبنربطها هنا بدل init الأول بس.
function initInventoryDynamic() {
  $('#inventorySearch')?.addEventListener('input', debounce(() => {
    ui.q = $('#inventorySearch').value.trim();
    ui.page = 1;
    if (ui.session) loadInventorySession(ui.session.id, { keepControls: true });
  }, 250));
  $('#inventoryFilters')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-inventory-filter]');
    if (!btn || !ui.session) return;
    ui.filter = btn.dataset.inventoryFilter;
    ui.page = 1;
    loadInventorySession(ui.session.id, { keepControls: true });
  });
  $('#inventoryScanBtn')?.addEventListener('click', scanBarcode);
  $('#inventoryBarcode')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); scanBarcode(); }
  });
  $('#inventoryLines')?.addEventListener('change', saveLineFromInput);
  $('#inventoryLines')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.matches('[data-counted-input]')) {
      e.preventDefault();
      e.target.blur();
    }
  });
  $('#inventoryLines')?.addEventListener('click', async (e) => {
    const clear = e.target.closest('[data-clear-count]');
    if (clear) await saveCounted(Number(clear.dataset.clearCount), null);
  });
}

async function startInventory() {
  try {
    const res = await api('/api/inventory-counts', { method: 'POST', body: {} });
    ui.page = 1; ui.filter = 'all'; ui.q = '';
    toast(`بدأ جرد #${res.inventory_count.id} — العدّ بيتحفظ أول بأول`, 'ok');
    await loadInventory();
    setTimeout(() => $('#inventoryBarcode')?.focus(), 60);
  } catch (err) {
    toast(err instanceof OfflineError ? 'بدء الجرد محتاج اتصال بالسيرفر' : err.message, 'err');
    if (err.code === 'inventory_count_already_open') loadInventory();
  }
}

async function saveLineFromInput(e) {
  const input = e.target.closest('[data-counted-input]');
  if (!input || !ui.session) return;
  const raw = input.value.trim();
  const qty = raw === '' ? null : parseQty(raw);
  if (raw !== '' && qty == null) { toast('اكتب كمية صحيحة', 'warn'); input.focus(); return; }
  await saveCounted(Number(input.dataset.countedInput), qty);
}

async function saveCounted(productId, qtyMilli) {
  if (!ui.session) return;
  try {
    await api(`/api/inventory-counts/${ui.session.id}/lines/${productId}`, {
      method: 'PUT', body: { counted_qty_milli: qtyMilli },
    });
    await loadInventorySession(ui.session.id, { keepControls: true });
  } catch (err) {
    toast(err instanceof OfflineError ? 'حفظ العدّ محتاج اتصال — الرقم ما اتحفظش' : err.message, 'err');
    await loadInventorySession(ui.session.id, { keepControls: true }).catch(() => {});
  }
}

async function scanBarcode() {
  if (!ui.session) return;
  const barcode = $('#inventoryBarcode')?.value.trim();
  const qtyRaw = $('#inventoryScanQty')?.value.trim();
  if (!barcode) { toast('امسح الباركود أو اكتبه', 'warn'); $('#inventoryBarcode')?.focus(); return; }
  const body = { barcode };
  if (qtyRaw) {
    const qty = parseQty(qtyRaw);
    if (qty == null) { toast('اكتب كمية صحيحة', 'warn'); return; }
    body.counted_qty_milli = qty;
  }
  try {
    const res = await api(`/api/inventory-counts/${ui.session.id}/count-by-barcode`, {
      method: 'POST', body,
    });
    toast(`${res.line.name_ar}: العدّ بقى ${qtyLabel(res.line.counted_qty_milli, res.line.unit)}`, 'ok');
    await loadInventorySession(ui.session.id, { keepControls: true });
    setTimeout(() => $('#inventoryBarcode')?.focus(), 60);
  } catch (err) {
    toast(err instanceof OfflineError ? 'تسجيل العدّ محتاج اتصال بالسيرفر' : err.message, 'err');
  }
}

async function markUncountedZero() {
  if (!ui.session) return;
  const ok = await confirmDialog({
    title: 'غير المعدود يبقى صفر؟',
    message: `فيه ${ui.session.uncounted_lines} صنف لسه ما اتعدّش. لو وافقت، كلهم هيتسجلوا صفر دلوقتي وهيظهروا عجز عند الاعتماد.`,
    confirmLabel: 'أيوه، صفر',
    danger: true,
  });
  if (!ok) return;
  try {
    const res = await api(`/api/inventory-counts/${ui.session.id}/uncounted-zero`, {
      method: 'POST', body: { confirm: true },
    });
    toast(`اتسجل ${res.marked_zero} صنف صفر`, 'ok');
    await loadInventorySession(ui.session.id, { keepControls: true });
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function approveInventory() {
  if (!ui.session) return;
  let policy = null;
  if (ui.session.uncounted_lines > 0) {
    policy = document.querySelector('input[name="inventoryUncounted"]:checked')?.value || null;
    if (!policy) {
      toast('اختار الأول: غير المعدود يفضل زي النظام ولا يبقى صفر', 'warn');
      return;
    }
  }
  const ok = await confirmDialog({
    title: `اعتماد جرد #${ui.session.id}؟`,
    message: `هيتطبق ${ui.session.difference_lines} فرق على المخزون مرة واحدة ويتسجل في التسويات والتدقيق.`
      + (ui.session.uncounted_lines
        ? ` غير المعدود (${ui.session.uncounted_lines}) ${policy === 'zero' ? 'هيبقى صفر' : 'هيفضل زي النظام'}.` : ''),
    confirmLabel: 'اعتماد وتطبيق',
  });
  if (!ok) return;
  try {
    const res = await api(`/api/inventory-counts/${ui.session.id}/approve`, {
      method: 'POST', body: policy ? { uncounted_policy: policy } : {},
    });
    toast(`الجرد اتعتمد واتطبق ${res.adjustments} تسوية`, 'ok');
    ui.page = 1; ui.filter = 'all'; ui.q = '';
    await loadInventory({ keepSession: true });
    refreshCatalogue();
  } catch (err) {
    toast(err.message, 'err');
    await loadInventorySession(ui.session.id, { keepControls: true }).catch(() => {});
  }
}

async function cancelInventory() {
  if (!ui.session) return;
  const ok = await confirmDialog({
    title: `إلغاء جرد #${ui.session.id}؟`,
    message: 'الجلسة هتتقفل من غير أي تغيير في المخزون، وهتفضل في السجل للمراجعة.',
    confirmLabel: 'إلغاء الجلسة',
    danger: true,
  });
  if (!ok) return;
  try {
    await api(`/api/inventory-counts/${ui.session.id}/cancel`, { method: 'POST', body: {} });
    toast('جلسة الجرد اتلغت من غير تغيير مخزون', 'ok');
    await loadInventory({ keepSession: true });
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function fetchAllLines() {
  const lines = [];
  let page = 1;
  let pages = 1;
  do {
    const res = await api(`/api/inventory-counts/${ui.session.id}?page=${page}&per_page=200&filter=all`);
    lines.push(...(res.lines || []));
    pages = res.pages;
    page += 1;
  } while (page <= pages);
  return lines;
}

async function printInventory() {
  if (!ui.session) return;
  try {
    const lines = await fetchAllLines();
    const s = ui.session;
    const shop = { ...SHOP, ...cache.shop() };
    const rows = lines.map((line) => `
      <tr>
        <td>${escapeHtml(line.name_ar)}</td>
        <td>${escapeHtml(line.barcode || '—')}</td>
        <td class="num">${qtyNumber(line.system_qty_milli)}</td>
        <td class="num">${line.counted_qty_milli == null ? 'غير معدود' : qtyNumber(line.counted_qty_milli)}</td>
        <td class="num">${line.difference_milli == null ? '—' : qtyNumber(line.difference_milli)}</td>
        ${isManager() ? `<td class="num">${line.difference_value_piasters == null ? '—' : money(line.difference_value_piasters)}</td>` : ''}
      </tr>`).join('');
    printHtml(`
      <div class="report-sheet">
        <h1>${escapeHtml(shop.name)} — تقرير جرد #${s.id}</h1>
        <div class="sub">${statusLabel(s.status)} · بدأ ${escapeHtml(s.created_at_local || '')}
          · اتعدّ ${s.counted_lines}/${s.total_lines} · فروق ${s.difference_lines}
          · طُبع ${fmtDateTime(new Date().toISOString())}</div>
        ${isManager() ? `<table>
          <tr><th>البيان</th><th class="num">القيمة بالجنيه</th></tr>
          <tr><td>قيمة مخزون النظام بسعر الشراء</td><td class="num">${money(s.system_value_piasters)}</td></tr>
          <tr><td>قيمة المعدود بسعر الشراء</td><td class="num">${money(s.counted_value_piasters)}</td></tr>
          <tr><td>عجز الشراء</td><td class="num">${money(s.shortage_value_piasters)}</td></tr>
          <tr><td>زيادة الشراء</td><td class="num">${money(s.surplus_value_piasters)}</td></tr>
          <tr><td>صافي الفرق</td><td class="num">${money(s.net_difference_piasters)}</td></tr>
        </table>` : ''}
        <h2>سطور الجرد</h2>
        <table>
          <tr><th>الصنف</th><th>الباركود</th><th class="num">النظام</th>
          <th class="num">الفعلي</th><th class="num">الفرق</th>
          ${isManager() ? '<th class="num">فرق الشراء ج.م</th>' : ''}</tr>
          ${rows}
        </table>
        <div style="margin-top:24px;font-size:11px">توقيع اللي عدّ: .............................. &nbsp;&nbsp;&nbsp; توقيع المدير: ..............................</div>
      </div>`, 'a4');
  } catch (err) {
    toast(err.message, 'err');
  }
}

async function exportInventory() {
  if (!ui.session) return;
  try {
    const res = await api(`/api/inventory-counts/${ui.session.id}/export`);
    const blob = new Blob([res.csv], { type: res.content_type || 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = res.filename || `inventory-count-${ui.session.id}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('ملف الجرد اتصدّر CSV', 'ok');
  } catch (err) {
    toast(err.message, 'err');
  }
}
