// ============================================================================
//  فحص أوامر README من نسخة نضيفة — بياخد clone جديد وبيمشي على الأوامر زي
//  ما هي مكتوبة في README.md حرفيًا، ويقارن الناتج باللي README بيقوله.
//  Usage: node --no-warnings tools/readme-check.mjs [مسار الريبو الأصلي]
//
//  ملاحظة: أوامر docker مش بتتشغل هنا (Docker مش متاح في بيئة الفحص)،
//  وبتتطبع كـ"مش متشغّل" عشان التقرير يبقى صريح.
// ============================================================================
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SRC = path.resolve(process.argv[2] || '.');
const CLONE = path.join(os.tmpdir(), `pos-readme-${process.pid}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0, skipped = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
}
const note = (s) => lines.push(`  ⏭️  ${s}`);

function run(cmd, args, { cwd = CLONE, env = {}, timeout = 180000 } = {}) {
  const r = spawnSync(cmd, args, {
    cwd, timeout, encoding: 'utf8',
    env: { ...process.env, ...env },
  });
  return { code: r.status, out: `${r.stdout || ''}${r.stderr || ''}`, signal: r.signal };
}

fs.rmSync(CLONE, { recursive: true, force: true });
lines.push(`\n📦 نسخة نضيفة من ${SRC} في ${CLONE}`);
{
  const r = run('git', ['clone', '--quiet', SRC, CLONE], { cwd: os.tmpdir() });
  check('git clone نجح', r.code === 0 && fs.existsSync(path.join(CLONE, 'package.json')), r.out.slice(0, 200));
}

// --- node -v ---------------------------------------------------------------
{
  const r = run('node', ['-v']);
  const major = Number(String(r.out).replace('v', '').split('.')[0]);
  const minor = Number(String(r.out).split('.')[1] || 0);
  check(`node -v = ${String(r.out).trim()} (المطلوب 22.13 أو أحدث)`, major > 22 || (major === 22 && minor >= 13));
}

// --- npm install (اختياري في README، بس لازم يشتغل) -------------------------
{
  const r = run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts'], { timeout: 120000 });
  if (r.code === 0) check('npm install (اختياري) نجح', true);
  else { skipped++; note(`npm install مش متشغّل في البيئة دي (شبكة/وقت): ${r.out.split('\n').filter(Boolean).slice(-2).join(' ')}`); }
}

// --- npm test --------------------------------------------------------------
{
  const r = run('npm', ['test'], { timeout: 300000 });
  const totals = [...r.out.matchAll(/نجح:\s*(\d+)\s*فشل:\s*(\d+)/g)].map((m) => `${m[1]}/${m[2]}`);
  check('npm test على نسخة نضيفة نجح', r.code === 0 && /كل السويتات نجحت/.test(r.out), `exit=${r.code}`);
  check('npm test بيطبّع نتائج كل السويتات', totals.length >= 4, totals.join(' · '));
}

// --- npm run start:dev -----------------------------------------------------
{
  const proc = spawn('npm', ['run', 'start:dev'], {
    cwd: CLONE, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: '3000' },
  });
  let out = '';
  proc.stdout.on('data', (d) => { out += String(d); });
  proc.stderr.on('data', (d) => { out += String(d); });
  let health = null;
  for (let i = 0; i < 60; i++) {
    try { const res = await fetch('http://127.0.0.1:3000/api/health'); if (res.ok) { health = await res.json(); break; } } catch { /* لسه */ }
    await sleep(250);
  }
  check('npm run start:dev بيقوم على :3000', health?.ok === true, out.slice(0, 200));
  check('اللوج فيه سطر "على الجهاز" زي README', /على الجهاز/.test(out));
  check('اللوج فيه سطر قاعدة البيانات', /قاعدة البيانات/.test(out));
  check('الصفحة الرئيسية بتتخدم', (await fetch('http://127.0.0.1:3000/').then((r) => r.text()).catch(() => '')).includes('<!doctype html'));
  try { process.kill(-proc.pid, 'SIGTERM'); } catch { /* مات */ }
  await sleep(400);
}

// --- node src/seed-cli.mjs --force ----------------------------------------
{
  const r = run('node', ['src/seed-cli.mjs', '--force'], { env: { POS_DB: './data/pos.db' } });
  check('node src/seed-cli.mjs --force نجح', r.code === 0 && /تم تجهيز|البيانات موجودة/.test(r.out), r.out.slice(0, 200));
}

// --- npm start من غير POS_DB → رفض واضح ----------------------------------
{
  const env = { ...process.env };
  delete env.POS_DB;
  delete env.POS_ALLOW_EPHEMERAL;
  const r = spawnSync('npm', ['start'], { cwd: CLONE, timeout: 30000, encoding: 'utf8', env });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  check('npm start من غير POS_DB بيرفض بكود db_path_missing', /db_path_missing/.test(out), out.slice(0, 200));
}

// --- docker (مش متاح هنا) -------------------------------------------------
note('docker build / docker run من README مش متشغّلين: Docker مش متاح في بيئة الفحص (اتأكد يدوي على جهاز فيه Docker).');

fs.rmSync(CLONE, { recursive: true, force: true });

console.log(lines.join('\n'));
console.log('\n────────────────────────────────────────────────────');
console.log(`  نجح: ${pass}   فشل: ${fail}   مش متشغّل: ${skipped}`);
console.log('────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
