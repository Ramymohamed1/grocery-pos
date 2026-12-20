// ============================================================================
//  شاشة الفواتير: كل الفواتير، بحث بالتاريخ والرقم، ترقيم صفحات، وإيصال كامل
// ============================================================================
import {
  $, money, egp, escapeHtml, toast, fmtTime, debounce,
} from './util.js';
import { api } from './api.js';
import { showReceipt } from './sale.js';
import { startReturnFromSale } from './returns.js';

const PER_PAGE = 20;

const ui = {
  range: 'today',
  q: '',
  page: 1,
  loading: false,
  data: null,
};

const STATUS = {
  complete: { label: 'مكتملة', cls: 'st-complete' },
  partial: { label: 'مرتجعة جزئياً', cls: 'st-partial' },
  returned: { label: 'مرتجعة', cls: 'st-returned' },
};

const METHOD = { cash: 'نقدي', wallet: 'محفظة', credit: 'آجل' };

let wired = false;

export function initInvoices() {
  if (wired) return;
  wired = true;

  $('#invFilters').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-range]');
    if (!btn) return;
    ui.range = btn.dataset.range;
    ui.page = 1;
    syncRangeButtons();
    loadInvoices();
  });

  $('#invSearch').addEventListener('input', debounce((e) => {
    ui.q = e.target.value.trim();
    ui.page = 1;
    loadInvoices();
  }, 220));

  const openFrom = (e) => {
    const hit = e.target.closest('[data-id]');
    if (hit) openInvoice(Number(hit.dataset.id));
  };
  $('#invBody').addEventListener('click', openFrom);
  $('#invCards').addEventListener('click', openFrom);

  $('#invPager').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-page]');
    if (!btn) return;
    const next = Number(btn.dataset.page);
    if (!next || next === ui.page) return;
    ui.page = next;
    loadInvoices({ keepScroll: true });
  });
}

export function loadInvoices({ keepScroll = false } = {}) {
  if (!ui.data && !keepScroll) renderSkeleton();
  return fetchInvoices().then(render);
}

async function fetchInvoices() {
  ui.loading = true;
  const params = new URLSearchParams({ range: ui.range, page: String(ui.page), per_page: String(PER_PAGE) });
  if (ui.q) params.set('q', ui.q);
  try {
    const res = await api(`/api/invoices?${params.toString()}`);
    ui.data = res;
    // لو الصفحة الحالية بقت فاضية بعد فلترة، ارجع لآخر صفحة موجودة
    if (!res.invoices.length && res.total_count && ui.page > res.pages) {
      ui.page = res.pages;
      return fetchInvoices();
    }
    return res;
  } catch (err) {
    toast('مش قادر أجيب الفواتير — اتأكد من الاتصال', 'err');
    return null;
  } finally {
    ui.loading = false;
  }
}

function renderSkeleton() {
  const body = $('#invBody');
  if (!body) return;
  body.innerHTML = '<tr><td colspan="7" class="inv-empty">بجيب الفواتير…</td></tr>';
}

function syncRangeButtons() {
  document.querySelectorAll('#invFilters [data-range]').forEach((b) => {
    b.classList.toggle('is-active', b.dataset.range === ui.range);
  });
}

function render(res) {
  if (!res) return;
  const sub = $('#invSub');
  if (sub) sub.textContent = `${res.label} · من ${res.from} إلى ${res.to}`;

  $('#invSummary').innerHTML = `
    <div class="kpi hero"><span>إجمالي الفترة</span><strong>${money(res.total_piasters)}</strong><small>${res.label}</small></div>
    <div class="kpi"><span>عدد الفواتير</span><strong>${res.total_count}</strong><small>${res.pages > 1 ? `صفحة ${res.page} من ${res.pages}` : 'كل الفواتير ظاهرة'}</small></div>`;

  const body = $('#invBody');
  const cards = $('#invCards');
  const emptyMsg = ui.q ? 'مفيش فاتورة بالرقم ده في الفترة دي' : 'مفيش فواتير في الفترة دي';
  if (!res.invoices.length) {
    body.innerHTML = `<tr><td colspan="7" class="inv-empty">${emptyMsg}</td></tr>`;
    cards.innerHTML = `<p class="inv-empty">${emptyMsg}</p>`;
  } else {
    cards.innerHTML = res.invoices.map((inv) => {
      const st = STATUS[inv.status] || STATUS.complete;
      return `
      <button class="inv-card" data-id="${inv.id}" type="button">
        <span class="inv-card-top">
          <span class="inv-card-num">#${inv.id}</span>
          <span class="chip ${st.cls}">${st.label}</span>
        </span>
        <span class="inv-card-meta">
          <span>${fmtTime(inv.created_at)}</span>
          <span>·</span>
          <span>${inv.item_count} صنف</span>
          <span>·</span>
          <span>${METHOD[inv.payment_method] || inv.payment_method}</span>
        </span>
        <span class="inv-card-bottom">
          <span class="inv-card-total">${money(inv.total_piasters)} <small class="muted">ج.م</small></span>
          <span class="inv-card-open">عرض ‹</span>
        </span>
      </button>`;
    }).join('');
    body.innerHTML = res.invoices.map((inv) => {
      const st = STATUS[inv.status] || STATUS.complete;
      return `
      <tr data-id="${inv.id}" tabindex="0">
        <td class="inv-num">#${inv.id}</td>
        <td class="inv-time">${fmtTime(inv.created_at)}</td>
        <td>${escapeHtml(inv.cashier_name || 'الكاشير')}</td>
        <td class="num">${inv.item_count}</td>
        <td class="num strong">${money(inv.total_piasters)}</td>
        <td>${METHOD[inv.payment_method] || inv.payment_method}</td>
        <td><span class="chip ${st.cls}">${st.label}</span></td>
        <td class="inv-open">عرض</td>
      </tr>`;
    }).join('');
  }

  const pager = $('#invPager');
  if (res.pages > 1) {
    pager.hidden = false;
    pager.innerHTML = `
      <button class="btn btn-ghost" data-page="${res.page - 1}" ${res.page <= 1 ? 'disabled' : ''}>السابق</button>
      <span class="muted">صفحة ${res.page} من ${res.pages}</span>
      <button class="btn btn-ghost" data-page="${res.page + 1}" ${res.page >= res.pages ? 'disabled' : ''}>التالي</button>`;
  } else {
    pager.hidden = true;
    pager.innerHTML = '';
  }
}

async function openInvoice(id) {
  try {
    const res = await api(`/api/invoices/${id}`);
    const { sale, returned_piasters: returned, status } = res;
    const st = STATUS[status] || STATUS.complete;
    showReceipt(sale, {
      reprint: true,
      extraNote: returned
        ? `<div class="diff-box ${status === 'returned' ? 'bad' : 'warn'}" style="margin:0">
             <span>${st.label} — ${money(returned)} ج.م اترجعوا من الفاتورة دي</span>
             <strong style="font-size:14px">${sale.item_count} صنف</strong>
           </div>`
        : '',
      extraAction: status === 'returned' ? '' : `<button class="btn btn-ghost" id="retFromInvoice">مرتجع من الفاتورة</button>`,
      onMountExtra(wrap, close) {
        wrap.querySelector('#retFromInvoice')?.addEventListener('click', () => {
          close();
          startReturnFromSale(sale);
        });
      },
    });
  } catch {
    toast('مش قادر أفتح الفاتورة', 'err');
  }
}
