// ============================================================================
//  اختبارات F3 — البيع الأوفلاين بيتسجل على الوردية الصح، والفاتورة بتاريخ غلط بتترفض
//  Usage: node --no-warnings test/verify-f3-offline-shift.mjs
//  بيقوم لوحده بسيرفر على قاعدة مؤقتة (مش بيلمس قاعدة التطوير).
// ============================================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DB_FILE = '/tmp/pos-f3-test.db';
const PORT = 3313;
const BASE = `http://127.0.0.1:${PORT}`;

let pass = 0, fail = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  return ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function call(method, p, body) {
  const res = await fetch(BASE + p, {
    method, headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}
const get = (p) => call('GET', p);
const post = (p, b) => call('POST', p, b);

for (const f of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-shm']) { try { fs.unlinkSync(f); } catch { /* */ } }
const server = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
  cwd: ROOT,
  env: { ...process.env, POS_DB: DB_FILE, PORT: String(PORT), POS_AUTH: '', SEED_ON_EMPTY: '1', POS_ALLOW_EPHEMERAL: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => process.stderr.write(d));
let up = false;
for (let i = 0; i < 100; i++) { try { const r = await fetch(`${BASE}/api/health`); if (r.ok) { up = true; break; } } catch { /* */ } await sleep(150); }
if (!up) { console.error('❌ السيرفر ماقامش'); server.kill('SIGTERM'); process.exit(1); }

lines.push('\n١) وردية أولى، بيع فيها، وبعدين تتقفل');
const shA = (await post('/api/shifts/open', { opening_cash_piasters: 10000 })).data.shift;
check('وردية A اتفتحت', shA && shA.id > 0);
const saleA = await post('/api/sales', { client_uuid: 'f3-live-a', payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }] });
check('بيع مباشر في A', saleA.status === 200 && saleA.data.sale.shift_id === shA.id);
// نخلي الوردية مفتوحة شوية: الفاتورة الأوفلاين لازم يكون وقتها جوّه النافذة دي
await sleep(1500);
const closeA = await post('/api/shifts/close', { counted_cash_piasters: 0 });
check('A اتقفلت', closeA.status === 200, `status=${closeA.status}`);

lines.push('\n٢) وردية تانية B مفتوحة دلوقتي');
const shB = (await post('/api/shifts/open', { opening_cash_piasters: 20000 })).data.shift;
check('وردية B اتفتحت', shB && shB.id !== shA.id);
const aAfterClose = (await get('/api/shifts')).data.shifts.find((s) => s.id === shA.id);
const aCashBefore = aAfterClose.totals.cash_sales_piasters;

lines.push('\n٣) فاتورة أوفلاين حصلت وقت A ومزامنة دلوقتي — المفروض تروح على A');
const insideA = new Date(new Date(shA.opened_at).getTime() + 500).toISOString();
const off1 = await post('/api/sales', {
  client_uuid: 'f3-offline-in-a', offline: true, created_at: insideA,
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('الاتنين قبلت الفاتورة', off1.status === 200, `status=${off1.status} body=${JSON.stringify(off1.data).slice(0, 300)}`);
if (off1.status !== 200) { console.log(lines.join('\n')); console.log('DEBUG stop: offline sale rejected'); server.kill('SIGTERM'); process.exit(1); }
check('اتسجلت على A مش على B المفتوحة', off1.data?.sale?.shift_id === shA.id,
  `recorded on shift ${off1.data?.sale?.shift_id}, A=${shA.id} B=${shB.id}`);
const aAfter = (await get('/api/shifts')).data.shifts.find((s) => s.id === shA.id);
const bNow = (await get('/api/shifts')).data.shifts.find((s) => s.id === shB.id);
check('كاش A زاد بقيمة الفاتورة', aAfter.totals.cash_sales_piasters === aCashBefore + off1.data.sale.total_piasters,
  `A cash ${aCashBefore} -> ${aAfter.totals.cash_sales_piasters}, sale ${off1.data.sale.total_piasters}`);
check('كاش B ماتأثرش', bNow.totals.cash_sales_piasters === 0, `B cash=${bNow.totals.cash_sales_piasters}`);

lines.push('\n٤) نفس الحالة بس بـshift_id صريح من العميل');
const off2 = await post('/api/sales', {
  client_uuid: 'f3-offline-explicit', offline: true, created_at: insideA, shift_id: shA.id,
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('shift_id صريح لوردية مقفولة + وقت جوّاها => مقبول', off2.status === 200 && off2.data?.sale?.shift_id === shA.id,
  `status=${off2.status} shift=${off2.data?.sale?.shift_id}`);

lines.push('\n٥) الرفض: وقت الفاتورة مش جوّه الوردية اللي بيقول عليها');
const off3 = await post('/api/sales', {
  client_uuid: 'f3-offline-wrong-window', offline: true, created_at: new Date().toISOString(), shift_id: shA.id,
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('وقت برّه نافذة A => 409 shift_not_open', off3.status === 409 && off3.data?.error?.code === 'shift_not_open',
  `status=${off3.status} code=${off3.data?.error?.code}`);

lines.push('\n٦) الرفض: فاتورة بتاريخ مستقبلي');
const future = await post('/api/sales', {
  client_uuid: 'f3-future', offline: true, created_at: new Date(Date.now() + 3600_000).toISOString(),
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('مستقبل => 400 sale_in_future', future.status === 400 && future.data?.error?.code === 'sale_in_future',
  `status=${future.status} code=${future.data?.error?.code}`);

lines.push('\n٧) الرفض: فاتورة أقدم من ٧ أيام');
const old = await post('/api/sales', {
  client_uuid: 'f3-old', offline: true, created_at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(),
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('أقدم من ٧ أيام => 400 sale_too_old', old.status === 400 && old.data?.error?.code === 'sale_too_old',
  `status=${old.status} code=${old.data?.error?.code}`);

lines.push('\n٨) الرفض: وقت مش تاريخ');
const junk = await post('/api/sales', {
  client_uuid: 'f3-junk', offline: true, created_at: 'not-a-date',
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('وقت غير صحيح => 400 invalid_created_at', junk.status === 400 && junk.data?.error?.code === 'invalid_created_at',
  `status=${junk.status} code=${junk.data?.error?.code}`);

lines.push('\n٩) الرفض: فاتورة أوفلاين وقتها قبل أي وردية');
const beforeAny = await post('/api/sales', {
  client_uuid: 'f3-before-shifts', offline: true, created_at: new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString(),
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('مفيش وردية وقتها => 409 no_shift_for_time', beforeAny.status === 409 && beforeAny.data?.error?.code === 'no_shift_for_time',
  `status=${beforeAny.status} code=${beforeAny.data?.error?.code}`);

lines.push('\n١٠) البيع المباشر لسه محتاج وردية مفتوحة، ووقت العميل بيتجاهل');
await post('/api/shifts/close', { counted_cash_piasters: 0 });
const liveNoShift = await post('/api/sales', { client_uuid: 'f3-live-noshift', payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }] });
check('بيع مباشر من غير وردية => 409 shift_not_open', liveNoShift.status === 409 && liveNoShift.data?.error?.code === 'shift_not_open');
await post('/api/shifts/open', { opening_cash_piasters: 5000 });
const liveWithPast = await post('/api/sales', {
  client_uuid: 'f3-live-past', created_at: '2026-01-01T00:00:00Z',
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
const liveAt = liveWithPast.data?.sale?.created_at;
check('بيع مباشر بيتسجل بوقت السيرفر مش بوقت العميل',
  liveWithPast.status === 200 && liveAt && Math.abs(Date.now() - new Date(liveAt).getTime()) < 60_000,
  `recorded ${liveAt}`);

lines.push('\n١١) إعادة إرسال نفس الفاتورة الأوفلاين ما بتعملش نسخة تانية');
const replay = await post('/api/sales', {
  client_uuid: 'f3-offline-in-a', offline: true, created_at: insideA,
  payment_method: 'cash', lines: [{ product_id: 1, qty_milli: 1000 }],
});
check('إعادة الإرسال رجّعت نفس الفاتورة', replay.status === 200 && replay.data?.sale?.id === off1.data.sale.id && replay.data?.deduplicated === true,
  `id=${replay.data?.sale?.id} dedup=${replay.data?.deduplicated}`);

server.kill('SIGTERM');
await sleep(200);
console.log(lines.join('\n'));
console.log('\n────────────────────────────────────────────────────');
console.log(`  نجح: ${pass}   فشل: ${fail}`);
console.log('────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
