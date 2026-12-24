// ============================================================================
//  طبقة الاتصال: API + كاش محلي + طابور المزامنة (offline outbox)
// ============================================================================

import { uid } from './util.js';

export const SHOP = {
  name: 'بقالة النور',
  tagline: 'بقالة ومواد غذائية',
  address: 'شارع الجيش — المنصورة، الدقهلية',
  phone: '0100 000 0000',
};

const KEY = {
  products: 'pos.products.v1',
  customers: 'pos.customers.v1',
  shift: 'pos.shift.v1',
  outbox: 'pos.outbox.v1',
  shop: 'pos.shop.v1',
};

export class OfflineError extends Error {
  constructor(message = 'مفيش اتصال بالسيرفر') { super(message); this.name = 'OfflineError'; }
}
export class ApiError extends Error {
  constructor(message, code, status) { super(message); this.name = 'ApiError'; this.code = code; this.status = status; }
}

export const conn = {
  online: typeof navigator === 'undefined' ? true : navigator.onLine,
  serverOk: true,
  // لسه مفيش رد فعلي من السيرفر: الواجهة متدّعيش «متصل» قبل أول رد
  checked: false,
  listeners: new Set(),
  set(online, serverOk = true) {
    this.checked = true;
    const changed = this.online !== online || this.serverOk !== serverOk;
    this.online = online;
    this.serverOk = serverOk;
    if (changed) for (const fn of this.listeners) fn(this);
  },
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); },
};

/** طلب API. يرمي OfflineError لو مفيش اتصال، و ApiError لو السيرفر رفض. */
export async function api(path, { method = 'GET', body, timeout = 9000, headers = null } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    const res = await fetch(path, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(headers || {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      cache: 'no-store',
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) {
      const err = new ApiError(data?.error?.message || 'حصل خطأ غير متوقع', data?.error?.code || 'http_' + res.status, res.status);
      if (res.status >= 500) conn.set(true, false); else conn.set(true, true);
      throw err;
    }
    conn.set(true, true);
    return data;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    conn.set(false, false);
    throw new OfflineError();
  } finally {
    clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ cache ---
function read(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* quota */ }
}

export const cache = {
  products: () => read(KEY.products, []),
  setProducts: (list) => write(KEY.products, list),
  customers: () => read(KEY.customers, []),
  setCustomers: (list) => write(KEY.customers, list),
  shift: () => read(KEY.shift, null),
  setShift: (shift) => write(KEY.shift, shift),
  shop: () => read(KEY.shop, SHOP),
  setShop: (s) => write(KEY.shop, s),
};

/** نسخة محلية من المخزون بعد بيع أوفلاين، عشان البحث يفضل صح */
export function decrementCachedStock(lines) {
  const products = cache.products();
  if (!products.length) return;
  const byId = new Map(products.map((p) => [p.id, p]));
  for (const line of lines) {
    const p = byId.get(line.product_id);
    if (p) p.stock_milli = Math.max(0, p.stock_milli - line.qty_milli);
  }
  cache.setProducts(products);
}

// --------------------------------------------------------------- outbox ----
export function outbox() { return read(KEY.outbox, []); }
function saveOutbox(items) { write(KEY.outbox, items); }
export const pendingCount = () => outbox().length;

/**
 * يحفظ فاتورة اتعملت أوفلاين. المفتاح client_uuid بيخلي إعادة الإرسال آمنة.
 */
export function queueSale(payload) {
  const items = outbox();
  const item = {
    client_uuid: payload.client_uuid || uid(),
    created_at: new Date().toISOString(),
    shift_id: payload.shift_id ?? null,   // الوردية اللي البيع حصل فيها، مش اللي هتكون مفتوحة وقت المزامنة
    payment_method: payload.payment_method,
    customer_id: payload.customer_id ?? null,
    tendered_piasters: payload.tendered_piasters ?? null,
    lines: payload.lines,
    attempts: 0,
    error: null,
  };
  items.push(item);
  saveOutbox(items);
  decrementCachedStock(item.lines);
  return item;
}

let syncing = false;

/** يبعت اللي في الطابور للسيرفر بالترتيب */
export async function syncOutbox({ silent = true } = {}) {
  if (syncing) return { synced: 0, failed: 0 };
  const items = outbox();
  if (!items.length) return { synced: 0, failed: 0 };
  syncing = true;
  let synced = 0;
  let failed = 0;
  try {
    for (const item of [...items]) {
      try {
        const res = await api('/api/sales', {
          method: 'POST',
          body: {
            client_uuid: item.client_uuid,
            created_at: item.created_at,
            shift_id: item.shift_id ?? undefined,
            offline: true,
            payment_method: item.payment_method,
            customer_id: item.customer_id,
            tendered_piasters: item.tendered_piasters,
            lines: item.lines,
          },
        });
        const left = outbox().filter((x) => x.client_uuid !== item.client_uuid);
        saveOutbox(left);
        synced++;
        if (res?.sale?.stock_conflict) {
          failed++;
          console.warn('[sync] stock conflict on sale', res.sale.id);
        }
      } catch (err) {
        if (err instanceof OfflineError) break; // لسه مفيش نت — نكمل بعدين
        if (err instanceof ApiError && err.code === 'duplicate_sale') {
          saveOutbox(outbox().filter((x) => x.client_uuid !== item.client_uuid));
          synced++;
          continue;
        }
        const all = outbox().map((x) => x.client_uuid === item.client_uuid
          ? { ...x, attempts: x.attempts + 1, error: err.message } : x);
        saveOutbox(all);
        failed++;
      }
    }
  } finally {
    syncing = false;
  }
  if (synced && !silent) console.info(`[sync] ${synced} فاتورة اتزامنت`);
  return { synced, failed };
}

export function clearOutbox() { saveOutbox([]); }
export { KEY };
