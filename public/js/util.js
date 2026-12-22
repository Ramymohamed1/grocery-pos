// ============================================================================
//  أدوات مساعدة: تنسيق الأرقام، تحليل المدخلات، النوافذ، التنبيهات
// ============================================================================

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** يحوّل الأرقام العربية إلى إنجليزية */
export function normalizeDigits(input) {
  return String(input ?? '')
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)))
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
}

/** 1250 -> "12.50" */
export function money(piasters) {
  const v = Number(piasters || 0) / 100;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 1250 -> "12.50 ج.م" */
export function egp(piasters) {
  return `${money(piasters)} ج.م`;
}

/** 1250 -> "12.5" بدون لاحقة (للمدخلات) */
export function moneyPlain(piasters) {
  const v = Number(piasters || 0) / 100;
  return Number.isInteger(v) ? String(v) : String(v);
}

/** 750 -> "0.75" ، 2000 -> "2" */
export function qtyNumber(milli) {
  const v = Number(milli || 0) / 1000;
  return Number.isInteger(v) ? String(v) : v.toFixed(3).replace(/0+$/, '').replace(/\.$/, '');
}

/** 750,"kilo" -> "0.75 كجم" ، 2000,"piece" -> "2 قطعة" */
export function qtyLabel(milli, unit) {
  const n = qtyNumber(milli);
  return unit === 'kilo' ? `${n} كجم` : `${n} قطعة`;
}

export const unitLabel = (unit) => (unit === 'kilo' ? 'كيلو' : 'قطعة');

/** "12.5" أو "١٢٫٥" -> 1250 قرش (تقريب لأسفل عند الزيادة) */
export function parseMoney(input) {
  const s = normalizeDigits(input).replace(/[^\d.,]/g, '').replace(',', '.');
  if (!s) return null;
  const [intPart = '0', frac = ''] = s.split('.');
  const piasters = Number(intPart || 0) * 100 + Number((frac + '00').slice(0, 2));
  return Number.isFinite(piasters) ? piasters : null;
}

/** "0.75" -> 750 (من الألف) */
export function parseQty(input) {
  const s = normalizeDigits(input).replace(/[^\d.,]/g, '').replace(',', '.');
  if (!s) return null;
  const [intPart = '0', frac = ''] = s.split('.');
  const milli = Number(intPart || 0) * 1000 + Number((frac + '000').slice(0, 3));
  return Number.isFinite(milli) ? milli : null;
}

export function stepFor(unit) {
  return unit === 'kilo' ? 250 : 1000;
}

export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function debounce(fn, ms = 200) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'u-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// --------------------------------------------------------------- toasts ----
export function toast(message, kind = 'ok', ms = 2600) {
  const host = $('#toasts');
  if (!host) return;
  const node = document.createElement('div');
  node.className = `toast ${kind}`;
  node.textContent = message;
  host.appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity .2s, transform .2s';
    node.style.opacity = '0';
    node.style.transform = 'translateY(8px)';
    setTimeout(() => node.remove(), 220);
  }, ms);
}

// ---------------------------------------------------------------- modal ----
let modalCloser = null;

export function openModal({ title, body, footer, wide = false, dismissible = true, onMount, onClose }) {
  closeModal();
  const root = $('#modalRoot');
  const wrap = document.createElement('div');
  wrap.className = 'modal-backdrop';
  wrap.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title)}">
      <div class="modal-head">
        <h3>${escapeHtml(title)}</h3>
        ${dismissible ? '<button class="modal-close" data-close aria-label="إغلاق">✕</button>' : ''}
      </div>
      <div class="modal-body">${body || ''}</div>
      ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
    </div>`;
  root.appendChild(wrap);

  const close = () => {
    wrap.remove();
    modalCloser = null;
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  };
  function onKey(e) {
    if (e.key === 'Escape') { e.stopPropagation(); if (dismissible) close(); }
  }
  wrap.addEventListener('click', (e) => {
    if (!dismissible) return;
    if (e.target === wrap) close();
    if (e.target.closest('[data-close]')) close();
  });
  document.addEventListener('keydown', onKey);
  modalCloser = close;

  const first = wrap.querySelector('[autofocus], input, select, textarea, button.btn');
  setTimeout(() => first && first.focus(), 40);
  if (onMount) onMount(wrap, close);
  return close;
}

export function closeModal() {
  if (modalCloser) modalCloser();
  const root = $('#modalRoot');
  if (root) root.innerHTML = '';
}

export const isModalOpen = () => !!modalCloser;

/** يفتح نافذة تأكيد بسيطة */
export function confirmDialog({ title, message, confirmLabel = 'تأكيد', danger = false }) {
  return new Promise((resolve) => {
    let answered = false;
    openModal({
      title,
      body: `<p style="font-size:15px;color:var(--ink-2)">${message}</p>`,
      footer: `
        <button class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-yes>${escapeHtml(confirmLabel)}</button>
        <button class="btn btn-ghost" data-close>إلغاء</button>`,
      onMount(wrap, close) {
        wrap.querySelector('[data-yes]').addEventListener('click', () => { answered = true; close(); resolve(true); });
      },
      onClose() { if (!answered) resolve(false); },
    });
  });
}

// ------------------------------------------------------------- date/time ---
const TZ = 'Africa/Cairo';

/** تاريخ النهاردة بتوقيت القاهرة بالشكل YYYY-MM-DD (مش UTC) */
export function cairoToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
}

const dtfDate = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric' });
const dtfTime = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false });

/** ISO -> "20/12/2026" */
export const fmtDate = (iso) => (iso ? dtfDate.format(new Date(iso)) : '');
/** ISO -> "13:24" */
export const fmtTime = (iso) => (iso ? dtfTime.format(new Date(iso)) : '');
/** ISO -> "20/12/2026 - 13:24" */
export const fmtDateTime = (iso) => (iso ? `${fmtDate(iso)} - ${fmtTime(iso)}` : '');
/** "2026-12-20" -> "20/12/2026" */
export const fmtDayKey = (day) => (day ? day.split('-').reverse().join('/') : '');

// ----------------------------------------------------------------- print ---
/** يطبع جزء معيّن من الصفحة (فاتورة / كشف حساب / تقرير) */
export function printHtml(html, mode = 'thermal') {
  const area = document.getElementById('printArea');
  if (!area) return;
  const thermal = document.getElementById('printThermal');
  const a4 = document.getElementById('printA4');
  if (thermal && a4) {
    thermal.media = mode === 'a4' ? 'not all' : 'print';
    a4.media = mode === 'a4' ? 'print' : 'not all';
  }
  area.dataset.mode = mode;
  area.innerHTML = html;
  const done = () => { area.innerHTML = ''; window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  window.print();
  setTimeout(done, 5000);
}
