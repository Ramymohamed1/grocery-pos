// ============================================================================
//  الهيكل: التابات، الحالة، الاتصال، المزامنة
// ============================================================================
import {
  $, $$, money, egp, escapeHtml, toast, openModal, isModalOpen, fmtTime,
} from './util.js';
import { api, cache, conn, outbox, syncOutbox, pendingCount, SHOP, OfflineError, ApiError } from './api.js';
import { initSale, renderCart, renderLastSales, clearCart, pay, applyCartShortcut } from './sale.js';
import { resolveCartShortcut } from './cart-keys.js';
import { initScreens, refreshView } from './screens.js';

const CASHIER_KEY = 'pos.cashier.v1';

export const state = {
  view: 'sale',
  products: [],
  customers: [],
  shift: null,
  cart: [],
  activeKey: null,
  results: [],
  resultCursor: -1,
  lastSales: [],
  today: null,
  // وضع الديمو بيتعرف من /api/auth/me قبل الدخول، وبيتأكد من /api/state بعده
  demo: false,
  demoNote: null,
  // حالة الوردية لسه مش معروفة لحد ما السيرفر يرد أو نلاقي نسخة محفوظة
  shiftKnown: false,
  cashier: (typeof localStorage !== 'undefined' && localStorage.getItem(CASHIER_KEY)) || 'الكاشير',
  // آخر server_time من snapshot الأصناف — بنبعت منه updated_since للدلتا
  catalogServerTime: null,
};

// ------------------------------------------------------------- login gate ---
/** مفيش بيانات من غير تسجيل دخول: بنسأل السيرفر مين أنا قبل أي حاجة */
async function requireLogin() {
  let me = null;
  try {
    me = await api('/api/auth/me');
  } catch (err) {
    // 401 معناها إن الحماية شغالة، فلازم نسأل عن الدخول بدل ما نسيب الشاشة فاضية.
    // أي حاجة تانية (سيرفر قديم من غير /api/auth/me، أو أوفلاين) معناها نكمل عادي.
    if (err instanceof ApiError && err.status === 401) me = { auth_required: true, user: null };
    else return;
  }
  if (me?.demo) { state.demo = true; state.demoNote = me.demo_note || null; }
  if (!me || !me.auth_required) return;
  if (me.user) { state.user = me.user; return; }

  await new Promise((resolve) => {
    openModal({
      title: 'تسجيل الدخول',
      body: `
        ${me.demo ? `<div style="background:#8a4b00;color:#fff;font-weight:700;font-size:13px;padding:8px 12px;border-radius:8px;margin-bottom:12px">${escapeHtml(me.demo_note || 'نسخة تجريبية: البيانات بتتصفّر ومش بيانات محل حقيقي.')}</div>` : ''}
        <label class="field"><span>اسم المستخدم</span>
          <input id="loginUser" class="input" autocomplete="username" autocapitalize="none"></label>
        <label class="field"><span>كلمة السر</span>
          <input id="loginPass" class="input" type="password" autocomplete="current-password"></label>
        <div id="loginErr" style="color:var(--danger);min-height:18px;font-size:13px"></div>`,
      footer: `${me.demo ? '<button class="btn" id="demoBtn" style="flex:1">دخول الديمو</button>' : ''}<button class="btn btn-primary" id="loginBtn" style="flex:1">دخول</button>`,
      dismissible: false,
      onMount(wrap) {
        const userEl = wrap.querySelector('#loginUser');
        const passEl = wrap.querySelector('#loginPass');
        const errEl = wrap.querySelector('#loginErr');
        const btn = wrap.querySelector('#loginBtn');
        const go = async () => {
          errEl.textContent = '';
          btn.disabled = true;
          try {
            const res = await api('/api/auth/login', { method: 'POST', body: { username: userEl.value.trim(), password: passEl.value } });
            state.user = res.user;
            wrap.remove();
            resolve();
          } catch (e) {
            btn.disabled = false;
            errEl.textContent = e.message || 'الدخول فشل';
            passEl.select();
          }
        };
        btn.addEventListener('click', go);
        // الديمو بيدخل بـPOST — مفيش رابط ولا GET بيسجّل حد
        const demoBtn = wrap.querySelector('#demoBtn');
        if (demoBtn) {
          demoBtn.addEventListener('click', async () => {
            demoBtn.disabled = true;
            errEl.textContent = '';
            try {
              const res = await api('/api/auth/demo', { method: 'POST', body: {} });
              state.user = res.user;
              state.demo = true;
              if (res.note) state.demoNote = res.note;
              wrap.remove();
              resolve();
            } catch (e) {
              demoBtn.disabled = false;
              errEl.textContent = e.message || 'دخول الديمو فشل';
            }
          });
        }
        wrap.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
        setTimeout(() => userEl.focus(), 60);
      },
    });
  });
}

/**
 * شريط المستخدم: إظهار زر الخروج، وإخفاء تابات المدير عن الكاشير.
 * ده تجميل للواجهة بس — السيرفر هو اللي بيرفض فعلًا (403 + سطر في سجل التدقيق).
 */
function wireUserChrome() {
  const role = state.user && state.user.role;
  for (const view of ['products', 'report']) {
    const tab = $(`.tab[data-view="${view}"]`);
    if (tab && role && role !== 'manager') tab.hidden = true;
  }
  const out = $('#logoutBtn');
  if (!out) return;
  out.hidden = !state.user;
  out.addEventListener('click', async () => {
    out.disabled = true;
    try { await api('/api/auth/logout', { method: 'POST', body: {} }); } catch { /* بنخرج محليًا على أي حال */ }
    state.user = null;
    location.reload();
  });
}

// ------------------------------------------------------------------- boot ---
async function boot() {
  await requireLogin();
  state.products = cache.products();
  state.customers = cache.customers();
  state.shift = cache.shift();
  state.shiftKnown = !!state.shift;
  state.cashier = cache.shop().cashier_name || state.cashier;

  $('#shopName').textContent = cache.shop().name || SHOP.name;
  if (state.user) {
    state.cashier = state.user.display_name || state.user.username;
    localStorage.setItem(CASHIER_KEY, state.cashier);
  }
  $('#cashierName').textContent = state.cashier;
  wireUserChrome();
  applyDemoChrome();

  // وضع الطباعة: افتراضي «بدون» — المحل اللي معندوش طابعة ميتعبش
  const pm = $('#printMode');
  if (pm) {
    pm.value = cache.shop().print_mode || 'none';
    pm.addEventListener('change', async () => {
      cache.setShop({ ...cache.shop(), print_mode: pm.value });
      try {
        await api('/api/settings', { method: 'PUT', body: { print_mode: pm.value } });
        toast('وضع الطباعة اتحدّث', 'ok');
      } catch { toast('اتحفظ على الجهاز — هيتزامن لما النت يرجع', 'warn'); }
    });
  }

  wireShell();
  initSale();
  initScreens();
  renderCart();
  renderLastSales();
  updateNetChip();
  updateShiftChip();
  tickClock();
  setInterval(tickClock, 20000);

  await refreshState();
  if (!state.products.length) await refreshCatalogue();
  else refreshCatalogue(); // تحديث صامت في الخلفية

  const trySync = async () => {
    if (!outbox().length) return;
    const { synced } = await syncOutbox();
    updateNetChip();
    if (synced) {
      toast(`${synced} فاتورة أوفلاين اتزامنت`, 'ok');
      await refreshState();
      await refreshCatalogue();
      renderLastSales();
    }
  };
  window.addEventListener('online', () => { updateNetChip(); trySync(); });
  window.addEventListener('offline', updateNetChip);
  setInterval(trySync, 20000);
  trySync();
  updateNetChip();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }
}

function tickClock() {
  const t = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date());
  const el = $('#clock');
  if (el) el.textContent = t;
}

// ------------------------------------------------------------------ shell ---
function wireShell() {
  $('#tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab');
    if (btn) setView(btn.dataset.view);
  });
  $('#shiftChip').addEventListener('click', () => setView('shift'));
  $('#cashierChip').addEventListener('click', cashierModal);

  document.addEventListener('keydown', (e) => {
    if (isModalOpen()) return;
    const tag = document.activeElement?.tagName;
    const typing = tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA';

    if (e.key === 'F1') { e.preventDefault(); setView('sale'); $('#barcodeInput')?.focus(); }
    else if (e.key === 'F2') { e.preventDefault(); setView('sale'); $('#searchInput')?.focus(); }
    else if (e.key === 'F3') { e.preventDefault(); setView('sale'); pay('cash'); }
    else if (e.key === 'F4') { e.preventDefault(); setView('sale'); pay('wallet'); }
    else if (e.key === 'F5') { e.preventDefault(); setView('sale'); pay('credit'); }
    else if (e.key === 'F9') { e.preventDefault(); setView('returns'); }
    else if (e.key === 'F10') { e.preventDefault(); setView('report'); }
    else if (e.key === 'Escape' && !typing) { clearCart(true); }
    else {
      // +/−/Del المعلنة في شاشة البيع — resolveCartShortcut بيمنع التداخل
      // مع الكتابة في الحقول والمودالات وأي شاشة غير البيع.
      const action = resolveCartShortcut(e, {
        view: state.view, modalOpen: isModalOpen(), target: document.activeElement,
      });
      if (action && applyCartShortcut(action)) e.preventDefault();
    }
  });
}

export function setView(view) {
  state.view = view;
  $$('.tab').forEach((t) => t.classList.toggle('is-active', t.dataset.view === view));
  $$('.view').forEach((v) => v.classList.toggle('is-active', v.dataset.view === view));
  if (view === 'sale') setTimeout(() => $('#barcodeInput')?.focus(), 60);
  refreshView(view);
  window.scrollTo(0, 0);
}

// --------------------------------------------------------------- status ---
export function updateNetChip() {
  const chip = $('#netChip');
  const text = $('#netText');
  if (!chip) return;
  const p = outbox().length;
  const online = navigator.onLine && conn.serverOk;
  chip.classList.remove('is-ok', 'is-warn', 'is-bad');
  if (navigator.onLine && !conn.checked) {
    // لسه مفيش رد من السيرفر: منقولش «متصل» ولا «أوفلاين» على الفاضي
    text.textContent = 'الاتصال: بنتحقق…';
    chip.title = 'لسه بنتحقق من الاتصال بالسيرفر';
  } else if (!online) {
    // للزائر في الديمو دي مش حالة طوارئ محل: تنبيه هادي وبصياغة تجريبية
    chip.classList.add(state.demo ? 'is-warn' : 'is-bad');
    text.textContent = state.demo
      ? (p ? `أوفلاين (ديمو) · ${p} معلّقة` : 'أوفلاين (ديمو)')
      : (p ? `أوفلاين · ${p} معلّقة` : 'أوفلاين');
    chip.title = state.demo
      ? 'الاتصال مقطوع عن نسخة الديمو. البيع التجريبي بيتحفظ على الجهاز وهيتزامن لما يرجع، ومفيش بيع حقيقي بيضيع.'
      : 'مفيش اتصال بالسيرفر. البيع شغال محليًا وهيتزامن لما يرجع.';
  } else if (p) {
    chip.classList.add('is-warn');
    text.textContent = state.demo ? `${p} معلّقة (ديمو)` : `${p} معلّقة`;
    chip.title = 'فيه فواتير أوفلاين مستنية المزامنة';
  } else {
    chip.classList.add('is-ok');
    text.textContent = state.demo ? 'متصل (ديمو)' : 'متصل';
    chip.title = state.demo ? 'متصل بنسخة الديمو التجريبية' : 'متصل بالسيرفر';
  }
}

export function updateShiftChip() {
  const chip = $('#shiftChip');
  if (!chip) return;
  chip.classList.remove('is-ok', 'is-warn', 'is-bad');
  const label = state.demo ? 'الوردية (ديمو)' : 'الوردية';
  if (!state.shift && !state.shiftKnown) {
    // لسه منعرفش: منعلنش «مقفولة» بالأحمر قبل ما السيرفر يرد
    chip.innerHTML = `<span class="chip-label">${label}</span> بنتحقق…`;
    chip.title = 'لسه بنعرف حالة الوردية من السيرفر';
  } else if (!state.shift) {
    // في الديمو الوردية المقفولة خطوة تجربة عادية، مش إنذار محل حقيقي
    chip.classList.add(state.demo ? 'is-warn' : 'is-bad');
    chip.innerHTML = `<span class="chip-label">${label}</span> مقفولة`;
    chip.title = state.demo
      ? 'نسخة تجريبية: افتح وردية تجريبية من تبويب الوردية عشان تجرّب البيع. دي مش وردية محل حقيقي.'
      : 'مفيش وردية مفتوحة — افتح وردية من تبويب الوردية';
  } else {
    chip.classList.add('is-ok');
    chip.innerHTML = `<span class="chip-label">${label}</span> #${state.shift.id} مفتوحة`;
    chip.title = state.demo ? 'وردية تجريبية مفتوحة في نسخة الديمو' : 'وردية مفتوحة';
  }
}

/** شريط الديمو: يبان من أول لحظة نعرف فيها إن دي نسخة تجريبية، ويفضل باين. */
function applyDemoChrome() {
  const banner = $('#demoBanner');
  if (!banner) return;
  banner.hidden = !state.demo;
  if (state.demo && state.demoNote) banner.textContent = state.demoNote;
}

export async function refreshState() {
  try {
    const st = await api('/api/state');
    state.today = st.today;
    state.shift = st.shift;
    cache.setShift(st.shift);
    if (st.print_mode || st.shop_phone || st.shop_name) {
      cache.setShop({
        ...cache.shop(),
        name: st.shop_name || cache.shop().name,
        phone: st.shop_phone || cache.shop().phone,
        print_mode: st.print_mode || cache.shop().print_mode || 'none',
      });
    }
    if (st.cashier_name) {
      // المستخدم المسجّل بيغلب اسم الإعداد، وإلا الترويسة بتورّي اسم قديم
      state.cashier = (state.user && (state.user.display_name || state.user.username)) || st.cashier_name;
      localStorage.setItem(CASHIER_KEY, st.cashier_name);
      $('#cashierName').textContent = st.cashier_name;
    }
    const pmEl = $('#printMode');
    if (pmEl) pmEl.value = cache.shop().print_mode || 'none';
    state.demo = !!st.demo;
    if (st.demo && st.demo_note) state.demoNote = st.demo_note;
    state.shiftKnown = true;
    applyDemoChrome();
    updateShiftChip();
    updateNetChip();
  } catch (err) {
    if (err instanceof OfflineError) { updateNetChip(); return; }
    throw err;
  }
}

export async function refreshCatalogue() {
  try {
    // snapshot كامل أول مرة، وبعده دلتا بـupdated_since (السيرفر بيطرح ٥ ثواني overlap)
    const since = state.catalogServerTime;
    const path = since
      ? `/api/products?snapshot=1&updated_since=${encodeURIComponent(since)}`
      : '/api/products?snapshot=1';
    let res;
    try {
      res = await api(path);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'snapshot_too_large') {
        res = await loadCatalogueByPages();
      } else throw err;
    }
    if (res.full || !state.products.length) {
      state.products = res.products;
    } else {
      const byId = new Map(state.products.map((p) => [p.id, p]));
      for (const p of res.products) byId.set(p.id, p);
      // الحذف بيتطبق بس لو removed_at أحدث من النسخة اللي عند العميل
      const tombstones = res.deleted || (res.deleted_ids || []).map((id) => ({ product_id: id, removed_at: res.server_time }));
      for (const t of tombstones) {
        const local = byId.get(t.product_id);
        if (!local || !local.updated_at || String(t.removed_at) >= String(local.updated_at)) byId.delete(t.product_id);
      }
      state.products = [...byId.values()]
        .filter((p) => p.is_active)
        .sort((a, b) => a.name_ar.localeCompare(b.name_ar, 'ar'));
    }
    state.catalogServerTime = res.server_time;
    cache.setProducts(state.products);
    const cs = await api('/api/customers');
    state.customers = cs.customers;
    cache.setCustomers(cs.customers);
    updateNetChip();
  } catch { /* offline: نكمل بالكاش */ }
}

/** لو الكتالوج أكبر من سقف الـsnapshot: نحمّل بالصفحات بدل ما نقع */
export async function loadCatalogueByPages(perPage = 200, maxRows = 20000) {
  const first = await api(`/api/products?page=1&per_page=${perPage}`);
  const all = [...first.products];
  const pages = Math.min(first.pages, Math.ceil(maxRows / perPage));
  for (let pg = 2; pg <= pages; pg++) {
    const r = await api(`/api/products?page=${pg}&per_page=${perPage}`);
    all.push(...r.products);
  }
  return { products: all, count: all.length, full: true, deleted_ids: [], deleted: [], server_time: new Date().toISOString() };
}

// ---------------------------------------------------------------- cashier ---
function cashierModal() {
  openModal({
    title: 'الكاشير اللي على الوردية',
    body: `
      <label class="field">
        <span>اسم الكاشير</span>
        <input id="cashierInput" class="input input-lg" value="${escapeHtml(state.cashier)}" autofocus>
        <small class="muted">الاسم بيتسجل على الفواتير وتغييرات الأسعار.</small>
      </label>`,
    footer: `<button class="btn btn-primary" id="saveCashier" style="flex:1">حفظ</button>`,
    onMount(wrap, close) {
      const save = async () => {
        const name = wrap.querySelector('#cashierInput').value.trim();
        if (!name) { toast('اكتب الاسم', 'warn'); return; }
        state.cashier = name;
        localStorage.setItem(CASHIER_KEY, name);
        $('#cashierName').textContent = name;
        try { await api('/api/settings', { method: 'PUT', body: { cashier_name: name } }); } catch { /* offline */ }
        close();
        toast('تم', 'ok');
      };
      wrap.querySelector('#saveCashier').addEventListener('click', save);
      wrap.querySelector('#cashierInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
    },
  });
}

// ------------------------------------------------------------------ start ---
boot();
