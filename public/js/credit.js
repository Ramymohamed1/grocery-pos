// ============================================================================
//  شاشة الآجل — العملاء وكشوف الحساب
// ============================================================================
import {
  $, money, egp, escapeHtml, toast, openModal, fmtDateTime, fmtDate, debounce, printHtml, parseMoney, uid,
} from './util.js';
import { api, cache, OfflineError, SHOP } from './api.js';
import { state } from './app.js';

let currentId = null;
let customers = [];

export function initCredit() {
  $('#customerSearch').addEventListener('input', debounce(() => paintList($('#customerSearch').value), 100));
  $('#addCustomerBtn').addEventListener('click', addCustomerModal);
  $('#customerList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-cid]');
    if (btn) openCustomer(Number(btn.dataset.cid));
  });
}

export async function loadCredit() {
  await loadCustomers();
  if (currentId) openCustomer(currentId, { silent: true });
}

async function loadCustomers() {
  try {
    const res = await api('/api/customers');
    customers = res.customers;
    state.customers = res.customers;
    cache.setCustomers(res.customers);
  } catch (err) {
    customers = cache.customers();
  }
  $('#creditTotalPill').textContent = egp(customers.reduce((a, c) => a + c.balance_piasters, 0));
  paintList($('#customerSearch').value);
}

function paintList(q = '') {
  const term = q.trim();
  const rows = customers.filter((c) => !term || c.name_ar.includes(term));
  $('#customerList').innerHTML = rows.length ? rows.map((c) => `
    <button class="customer-item ${c.id === currentId ? 'is-active' : ''}" data-cid="${c.id}">
      <span class="ci-name"><strong>${escapeHtml(c.name_ar)}</strong>
        <small class="muted" style="font-size:11.5px">${c.last_activity_at ? 'آخر حركة ' + fmtDate(c.last_activity_at) : 'مفيش حركة'}</small></span>
      <span class="bal ${c.balance_piasters ? '' : 'zero'}">${money(c.balance_piasters)}</span>
    </button>`).join('') : '<p class="muted" style="font-size:13px">مفيش عميل بالاسم ده</p>';
}

async function openCustomer(id, { silent = false } = {}) {
  currentId = id;
  paintList($('#customerSearch').value);
  try {
    const data = await api(`/api/customers/${id}`);
    renderCustomer(data);
  } catch (err) {
    if (!silent) toast(err instanceof OfflineError ? 'كشف الحساب محتاج اتصال' : err.message, 'err');
  }
}

function renderCustomer(data) {
  const { customer, balance_piasters, ledger, totals } = data;
  const panel = $('#customerPanel');
  const rows = ledger.slice().reverse().map((l) => {
    const isDebit = l.amount_piasters > 0;
    return `
      <tr>
        <td class="num" style="direction:rtl;text-align:right">${fmtDateTime(l.created_at)}</td>
        <td>${escapeHtml(l.note || kindLabel(l.kind))}</td>
        <td class="num pos">${isDebit ? money(l.amount_piasters) : '—'}</td>
        <td class="num neg">${!isDebit ? money(-l.amount_piasters) : '—'}</td>
        <td class="num">${money(l.balance_after_piasters)}</td>
      </tr>`;
  }).join('');

  panel.innerHTML = `
    <div class="customer-head">
      <div>
        <h3>${escapeHtml(customer.name_ar)}</h3>
        <p class="muted" style="font-size:13px">
          آجل من ${fmtDate(customer.created_at)} · ${ledger.length} حركة
        </p>
      </div>
      <div class="balance-box">
        <span>الرصيد المستحق</span>
        <strong>${money(balance_piasters)}</strong>
      </div>
    </div>

    <div class="row-actions" style="margin:0 0 14px">
      <button class="btn btn-primary" id="payCreditBtn">تسجيل دفعة</button>
      <button class="btn btn-ghost" id="printStatement">طباعة كشف حساب</button>
    </div>

    <div class="kpi-grid" style="margin-bottom:14px">
      <div class="kpi"><span>إجمالي الآجل</span><strong>${money(totals.credit_sales)}</strong><small>مبيعات آجلة</small></div>
      <div class="kpi"><span>المسدَّد</span><strong>${money(totals.payments)}</strong><small>دفعات نقدية</small></div>
      <div class="kpi"><span>مرتجعات على الحساب</span><strong>${money(totals.return_credits)}</strong><small>خصم من الرصيد</small></div>
    </div>

    <div style="overflow:auto">
      <table class="table">
        <thead><tr><th>التاريخ</th><th>البيان</th><th>مدين (عليه)</th><th>دائن (دفع)</th><th>الرصيد</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5" class="muted">مفيش حركات على الحساب</td></tr>'}</tbody>
      </table>
    </div>`;

  $('#payCreditBtn').addEventListener('click', () => paymentModal(customer, balance_piasters));
  $('#printStatement').addEventListener('click', () => printStatement(customer, balance_piasters, ledger, totals));
}

const kindLabel = (kind) => ({ credit_sale: 'بيع آجل', payment: 'دفعة', return_credit: 'مرتجع' }[kind] || kind);

function paymentModal(customer, balance) {
  if (balance <= 0) { toast('الرصيد مسدد بالفعل', 'warn'); return; }
  // مفتاح لكل فتحة نافذة: إعادة المحاولة بعد timeout مش بتسجّل الدفعة مرتين
  const payKey = uid();
  openModal({
    title: `دفعة من ${customer.name_ar}`,
    body: `
      <div class="pay-hero"><span>الرصيد الحالي</span><strong>${money(balance)} ج.م</strong></div>
      <label class="field">
        <span>المبلغ المدفوع</span>
        <input id="payAmount" class="input input-xl" inputmode="decimal" value="${money(balance).replace(/,/g, '')}" autofocus>
      </label>
      <div class="quick-amounts">
        <button data-amt="${balance}">كل الرصيد</button>
        <button data-amt="${Math.min(balance, 5000)}">${money(Math.min(balance, 5000))}</button>
        <button data-amt="${Math.min(balance, 10000)}">${money(Math.min(balance, 10000))}</button>
      </div>
      <label class="field">
        <span>طريقة الدفع</span>
        <select id="payMethod" class="input">
          <option value="cash">كاش (يدخل الدرج)</option>
          <option value="wallet">محفظة إلكترونية</option>
        </select>
      </label>`,
    footer: `<button class="btn btn-primary" id="confirmPayment" style="flex:1">تسجيل الدفعة</button>`,
    onMount(wrap, close) {
      const input = wrap.querySelector('#payAmount');
      wrap.querySelectorAll('[data-amt]').forEach((b) => b.addEventListener('click', () => {
        input.value = money(Number(b.dataset.amt)).replace(/,/g, '');
      }));
      const go = async () => {
        const amount = parseMoney(input.value);
        if (!amount || amount <= 0) { toast('اكتب مبلغ صحيح', 'warn'); return; }
        if (amount > balance) { toast('المبلغ أكبر من الرصيد', 'err'); return; }
        try {
          const res = await api(`/api/customers/${customer.id}/payments`, {
            method: 'POST',
            body: { amount_piasters: amount, method: wrap.querySelector('#payMethod').value },
            headers: { 'idempotency-key': payKey },
          });
          close();
          toast(`تم تسجيل دفعة ${egp(amount)}`, 'ok');
          renderCustomer(res);
          loadCustomers();
        } catch (err) {
          if (err instanceof OfflineError) toast('الدفعات محتاجة اتصال بالسيرفر', 'err');
          else toast(err.message, 'err');
        }
      };
      wrap.querySelector('#confirmPayment').addEventListener('click', go);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
    },
  });
}

function addCustomerModal() {
  openModal({
    title: 'عميل جديد',
    body: `
      <label class="field">
        <span>اسم العميل</span>
        <input id="newCustName" class="input input-lg" placeholder="مثال: عم صابر عبد الحميد" autofocus>
        <small class="muted">الاسم بس — مفيش تليفون، زي دفتر الآجل بتاع المحل.</small>
      </label>`,
    footer: `<button class="btn btn-primary" id="saveCustomer" style="flex:1">إضافة العميل</button>`,
    onMount(wrap, close) {
      const input = wrap.querySelector('#newCustName');
      const go = async (allowDuplicate = false) => {
        const name = input.value.trim();
        if (!name) { toast('اكتب اسم العميل', 'warn'); return; }
        try {
          const res = await api('/api/customers', { method: 'POST', body: { name_ar: name, allow_duplicate: allowDuplicate } });
          close();
          toast('تم إضافة العميل', 'ok');
          await loadCustomers();
          openCustomer(res.customer.id);
        } catch (err) {
          if (err.code === 'duplicate_customer') {
            toast(err.message, 'warn', 4000);
            if (window.confirm(`${err.message}\n\nتحب تضيف عميل تاني بنفس الاسم؟`)) go(true);
          } else if (err instanceof OfflineError) toast('إضافة عميل محتاجة اتصال', 'err');
          else toast(err.message, 'err');
        }
      };
      wrap.querySelector('#saveCustomer').addEventListener('click', () => go(false));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(false); } });
    },
  });
}

function printStatement(customer, balance, ledger, totals) {
  const shop = { ...SHOP, ...cache.shop() };
  const rows = ledger.map((l) => `
    <tr>
      <td>${fmtDateTime(l.created_at)}</td>
      <td>${escapeHtml(l.note || kindLabel(l.kind))}</td>
      <td class="num">${l.amount_piasters > 0 ? money(l.amount_piasters) : '—'}</td>
      <td class="num">${l.amount_piasters < 0 ? money(-l.amount_piasters) : '—'}</td>
      <td class="num">${money(l.balance_after_piasters)}</td>
    </tr>`).join('');

  printHtml(`
    <div class="statement">
      <h1>${escapeHtml(shop.name)}</h1>
      <div style="text-align:center;font-size:11px">${escapeHtml(shop.address)} — ت: ${escapeHtml(shop.phone)}</div>
      <div style="text-align:center;font-size:15px;font-weight:800;margin-top:10px">كشف حساب آجل</div>
      <div class="head-meta">
        <div><b>العميل:</b> ${escapeHtml(customer.name_ar)}</div>
        <div><b>تاريخ الطباعة:</b> ${fmtDateTime(new Date().toISOString())}</div>
      </div>
      <table>
        <thead><tr><th>التاريخ</th><th>البيان</th><th class="num">مدين</th><th class="num">دائن</th><th class="num">الرصيد</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="5">مفيش حركات</td></tr>'}</tbody>
      </table>
      <div class="sum"><span>إجمالي الآجل: ${money(totals.credit_sales)} ج.م — المسدد: ${money(totals.payments)} ج.م</span>
        <span>الرصيد المستحق: ${money(balance)} ج.م</span></div>
      <div style="margin-top:18px;font-size:11px">توقيع العميل: .......................................</div>
    </div>`);
}
