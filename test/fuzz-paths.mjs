// ============================================================================
//  فَزّ المسارات — بيدق كل مسار بمدخلات بايظة ويطّلع تقرير بأي رد مش 2xx/4xx.
//  Usage: node --no-warnings test/fuzz-paths.mjs
//
//  بيغطي: ترميز % بايظ، طول مفرط، null bytes، محاولات خروج من public/،
//  أرقام عربية، بايتات UTF-8 مش صالحة، وطلبات خام على السلك (من غير
//  normalize بتاع الـfetch). أي 5xx أو قطع اتصال = فشل.
// ============================================================================
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DB_FILE = '/tmp/pos-fuzz.db';
const PORT = 3315;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const s of ['', '-wal', '-shm']) { try { fs.unlinkSync(DB_FILE + s); } catch { /* مفيش */ } }

const server = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, POS_DB: DB_FILE, PORT: String(PORT), POS_AUTH: '', SEED_ON_EMPTY: '1', POS_ALLOW_EPHEMERAL: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverErr = '';
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => { serverErr += String(d); });

let up = false;
for (let i = 0; i < 120; i++) {
  try { const r = await fetch(BASE + '/api/health'); if (r.ok) { up = true; break; } } catch { /* لسه */ }
  await sleep(150);
}
if (!up) { console.error('❌ السيرفر ماقامش'); server.kill('SIGKILL'); process.exit(2); }

// ---------------------------------------------------------------------------
//  قائمة المسارات الفعلية (نفس اللي في src/server.mjs)
// ---------------------------------------------------------------------------
const ROUTES = [
  ['GET', '/api/health'], ['GET', '/api/admin/health'], ['GET', '/api/state'],
  ['GET', '/api/products'], ['GET', '/api/products/barcode/:code'], ['GET', '/api/products/:id'],
  ['GET', '/api/products/:id/returnable'],
  ['POST', '/api/products'], ['PUT', '/api/products/:id'], ['DELETE', '/api/products/:id'],
  ['POST', '/api/products/:id/adjust'],
  ['GET', '/api/sales'], ['GET', '/api/sales/:id'], ['POST', '/api/sales'],
  ['GET', '/api/invoices'], ['GET', '/api/invoices/:id'],
  ['GET', '/api/returns'], ['GET', '/api/returns/:id'], ['POST', '/api/returns'],
  ['GET', '/api/customers'], ['GET', '/api/customers/:id'], ['POST', '/api/customers'],
  ['POST', '/api/customers/:id/payments'],
  ['GET', '/api/shifts/current'], ['GET', '/api/shifts'], ['POST', '/api/shifts/open'], ['POST', '/api/shifts/close'],
  ['GET', '/api/serials'], ['GET', '/api/settings'], ['PUT', '/api/settings'],
  ['GET', '/api/price-history'], ['GET', '/api/report/daily'],
];

/** قيم بايظة تحل مكان :id و :code */
const NASTY = [
  '%00', '..', '%2e%2e', '%2E%2E', '%E0%A4%A', '%C0%80', '%', '%zz', '%2f%2e%2e',
  'A'.repeat(4000), 'null', 'undefined', '-1', '0', '1e999', '0x10', ' ', '%20', '..%2f..%2f',
  '%F0%9F%92%A5', '%D9%A1', '999999999999999999999999', "1'%20OR%201=1--", '<script>',
];

/** كويري بايظ على مسارات القراءة */
const QUERY_FUZZ = [
  'page=%00', 'page=%zz', 'page=-1', 'page=1e999', 'page=%D9%A2', 'per_page=0', 'per_page=999999',
  'limit=abc', 'limit=999999999', 'date=%00', 'date=2026-13-45', 'date=%D9%A2%D9%A0%D9%A2%D9%A6-%D9%A1%D9%A2-%D9%A2%D9%A0',
  'updated_since=%00', 'updated_since=notadate', 'product_id=%00', 'product_id=abc',
  'q=%00', 'q=' + 'A'.repeat(2000), 'sort=%00', 'active=%00', 'snapshot=1&updated_since=%zz',
];

const results = { total: 0, ok2xx: 0, ok4xx: 0, bad: [], hist: {} };

async function hit(method, p, body) {
  results.total += 1;
  const headers = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(BASE + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (err) {
    results.bad.push(`${method} ${p} => قطع اتصال (${err.cause?.code || err.message})`);
    return null;
  }
  const text = await res.text().catch(() => '');
  const bucket = `${Math.floor(res.status / 100)}xx`;
  results.hist[bucket] = (results.hist[bucket] || 0) + 1;
  if (res.status >= 500) results.bad.push(`${method} ${p} => ${res.status} ${text.slice(0, 80)}`);
  else if (res.status >= 400) results.ok4xx += 1;
  else results.ok2xx += 1;
  return res;
}

/** طلب خام على السلك — من غير أي normalize من جانب العميل */
function raw(target, { method = 'GET', headers = {} } = {}) {
  results.total += 1;
  return new Promise((resolve) => {
    const sock = net.connect(PORT, '127.0.0.1', () => {
      const lines = [`${method} ${target} HTTP/1.1`, 'Host: 127.0.0.1', 'Connection: close'];
      for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
      sock.write(lines.join('\r\n') + '\r\n\r\n');
    });
    let out = '';
    sock.on('data', (d) => { out += d.toString('latin1'); });
    sock.on('close', () => {
      const m = /^HTTP\/1\.1 (\d{3})/.exec(out);
      const status = m ? Number(m[1]) : 0;
      const bucket = status ? `${Math.floor(status / 100)}xx` : 'no-response';
      results.hist[bucket] = (results.hist[bucket] || 0) + 1;
      if (!status) results.bad.push(`RAW ${method} ${target.slice(0, 40)} => مفيش رد`);
      else if (status >= 500) results.bad.push(`RAW ${method} ${target.slice(0, 40)} => ${status}`);
      else if (status >= 400) results.ok4xx += 1;
      else results.ok2xx += 1;
      resolve(status);
    });
    sock.on('error', (e) => {
      results.bad.push(`RAW ${method} ${target.slice(0, 40)} => خطأ ${e.code || e.message}`);
      resolve(0);
    });
    setTimeout(() => { sock.destroy(); }, 5000);
  });
}

// ١) كل مسار × كل قيمة بايظة في مكان الـparam
for (const [method, pattern] of ROUTES) {
  const needsParam = pattern.includes(':');
  const values = needsParam ? NASTY : [null];
  for (const v of values) {
    const target = needsParam ? pattern.replace(/:[A-Za-z_]+/g, encodeURIComponent(v)) : pattern;
    const body = method === 'GET' || method === 'DELETE' ? undefined : {};
    await hit(method, target, body);
  }
}

// ٢) كويري بايظ على مسارات القراءة
for (const [method, pattern] of ROUTES) {
  if (method !== 'GET' || pattern.includes(':')) continue;
  for (const qs of QUERY_FUZZ) await hit('GET', `${pattern}?${qs}`);
}

// ٣) الطرق الغلط على كل مسار (لازم 405 مش 500)
for (const [, pattern] of ROUTES) {
  const target = pattern.replace(/:[A-Za-z_]+/g, '1');
  for (const m of ['PATCH', 'OPTIONS']) await hit(m, target);
}

// ٤) الملفات الساكنة
const STATIC = [
  '/', '/index.html', '/js/app.js', '/sw.js', '/manifest.webmanifest', '/nonexistent.txt',
  '/deep/nested/unknown/path', '/%00', '/%00.png', '/%E0%A4%A', '/%', '/%zz', '/%C0%80',
  '/js/../index.html', '/' + 'A'.repeat(6000), '/index.html%00', '/.env', '/package.json',
  '/../package.json', '/..%2fpackage.json', '/fonts/plex-arabic-400.woff2',
];
for (const s of STATIC) await hit('GET', s);

// ٥) طلبات خام على السلك: traversal و null bytes وأشكال URI غريبة
const RAW = [
  '/../src/server.mjs', '/%2e%2e/%2e%2e/etc/passwd', '/%252e%252e/etc/passwd',
  '/..%5c..%5csrc%5cserver.mjs', '/public/../src/server.mjs', '/./././index.html',
  '/%00', '/api/products/%00', '//etc/passwd', '/api/products/..%2f..%2fsrc',
  'http://evil.example/api/state', '/api/state?x=%00', '/' + 'B'.repeat(9000),
];
for (const t of RAW) await raw(t);
// Host بايظ كان بيوقّع السيرفر (new URL بترمي TypeError)
await raw('/api/health', { headers: { Host: 'a b' } });
await raw('/api/health', { headers: { Host: '' } });
await raw('/api/health', { headers: { Host: 'x'.repeat(4000) } });
await raw('/api/state', { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': '5' } });
// TRACE مرفوض من عميل fetch نفسه، فبيتبعت خام
await raw('/api/state', { method: 'TRACE' });

// ٦) السيرفر لازم يكون عايش بعد كل ده
const alive = server.exitCode === null && server.signalCode === null;
let healthOk = false;
try { const r = await fetch(BASE + '/api/health'); healthOk = r.ok; } catch { healthOk = false; }

server.kill('SIGTERM');
await sleep(200);

// ---------------------------------------------------------------------------
console.log('\n🔎 فَز المسارات');
console.log(`  إجمالي الطلبات: ${results.total}`);
console.log(`  2xx: ${results.ok2xx}   4xx: ${results.ok4xx}   5xx/قطع: ${results.bad.length}`);
console.log(`  التوزيع: ${Object.entries(results.hist).map(([k, v]) => `${k}=${v}`).join(' · ')}`);
if (results.bad.length) {
  console.log('\n  ❌ ردود مش نظيفة:');
  for (const b of results.bad.slice(0, 60)) console.log(`    - ${b}`);
  if (results.bad.length > 60) console.log(`    ... و${results.bad.length - 60} كمان`);
}
console.log(`\n  السيرفر عايش بعد الفز: ${alive ? 'أيوه ✅' : 'لأ ❌'}`);
console.log(`  /api/health بعد الفز: ${healthOk ? '200 ✅' : 'فشل ❌'}`);
if (serverErr.trim()) console.log(`  stderr من السيرفر:\n${serverErr.trim().split('\n').slice(0, 12).join('\n')}`);

const ok = results.bad.length === 0 && alive && healthOk;
console.log(ok ? '\n✅ كل الردود 2xx/4xx والسيرفر صامد\n' : '\n❌ فيه ردود مش نظيفة أو السيرفر وقع\n');
process.exit(ok ? 0 : 1);
