// ============================================================================
//  npm test — بيشغّل السويتات على قاعدة مؤقتة من غير أي إعداد يدوي.
//  ١) test/verify.mjs           (الشكل القديم — 61 فحص)
//  ٢) test/verify-v2.mjs        (v2 — snapshot/دلتا/بحث/صفحات/رفض الإقلاع)
//  ٣) test/verify-qa-fixes.mjs  (إصلاحات مراجعة QA الأولى)
//  ٤) test/verify-f3-offline-shift.mjs (البيع الأوفلاين على الوردية الصح + رفض التواريخ الغلط)
//  ٥) test/verify-auth.mjs (تسجيل الدخول، الصلاحيات، سجل التدقيق)
//  ٤) test/verify-hardening.mjs (تصلّيب: أرقام عربية، CSRF، throttle، 413، idempotency)
//  ٥) test/fuzz-paths.mjs       (فَز المسارات — لازم كل الردود 2xx/4xx)
//  ٦) test/check-docs.mjs       (تطابق التوثيق مع الكود — مفيش سيرفر)
// ============================================================================
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const DB_FILE = '/tmp/pos-test-suite.db';
const PORT = 3310;
process.env.POS_REQUIRE_AUTH = '0'; // legacy suites run without session auth; verify-auth overrides to '1'
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

try { fs.unlinkSync(DB_FILE); } catch { /* مفيش ملف قديم */ }

const server = spawn(process.execPath, ['--no-warnings', 'src/server.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env,
    POS_DB: DB_FILE,
    PORT: String(PORT),
    POS_AUTH: '',
    SEED_ON_EMPTY: '1',      // القاعدة جديدة كل مرة
    POS_ALLOW_EPHEMERAL: '1', POS_REQUIRE_AUTH: '0', // /tmp مش على قرص دائم — تطوير/اختبار بس
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
server.stdout.on('data', () => {});
server.stderr.on('data', (d) => process.stderr.write(d));

let up = false;
for (let i = 0; i < 100; i++) {
  try { const r = await fetch(`${BASE}/api/health`); if (r.ok) { up = true; break; } } catch { /* لسه */ }
  await sleep(150);
}
if (!up) {
  console.error('❌ السيرفر ماقامش للاختبار');
  server.kill('SIGTERM');
  process.exit(1);
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('exit', (code) => resolve({ code, out }));
  });
}

const legacy = await run(process.execPath, ['--no-warnings', 'test/verify.mjs', BASE]);
process.stdout.write(legacy.out);
const v2 = await run(process.execPath, ['--no-warnings', 'test/verify-v2.mjs']);
process.stdout.write(v2.out);
const qa = await run(process.execPath, ['--no-warnings', 'test/verify-qa-fixes.mjs']);
process.stdout.write(qa.out);
const hardening = await run(process.execPath, ['--no-warnings', 'test/verify-hardening.mjs']);
process.stdout.write(hardening.out);
const fuzz = await run(process.execPath, ['--no-warnings', 'test/fuzz-paths.mjs']);
process.stdout.write(fuzz.out);
const auth = await run(process.execPath, ['--no-warnings', 'test/verify-auth.mjs']);
process.stdout.write(auth.out);
const docs = await run(process.execPath, ['--no-warnings', 'test/check-docs.mjs']);
process.stdout.write(docs.out);
const shortcuts = await run(process.execPath, ['--no-warnings', 'test/verify-sale-shortcuts.mjs']);
process.stdout.write(shortcuts.out);
const inventory = await run(process.execPath, ['--no-warnings', 'test/verify-inventory.mjs']);
process.stdout.write(inventory.out);

server.kill('SIGTERM');
await sleep(200);

const ok = legacy.code === 0 && v2.code === 0 && qa.code === 0
  && hardening.code === 0 && auth.code === 0 && fuzz.code === 0 && docs.code === 0
  && shortcuts.code === 0 && inventory.code === 0;
console.log(ok ? '\n✅ كل السويتات نجحت\n' : '\n❌ فيه فحوصات فشلت\n');
process.exit(ok ? 0 : 1);
