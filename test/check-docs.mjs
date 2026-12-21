// ============================================================================
//  فحص التوثيق ضد الكود — الاتجاهين:
//   (أ) كل متغير بيئة بيقراه الكود لازم يكون في جدول README (وفي DEPLOY و.env.example)
//   (ب) كل متغير في جدول README لازم يكون الكود بيقراه، أو مكتوب صريح إنه مش مقروء
//   (ج) الافتراضيات المكتوبة في الجدول لازم تطابق اللي في الكود
//   (د) كل كود خطأ حرفي في السيرفر لازم يكون في جدول docs/API.md
//   (هـ) كل ملف اختبار لازم يكون مذكور في قسم الاختبار في README
//  Usage: node --no-warnings test/check-docs.mjs
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

let pass = 0, fail = 0;
const lines = [];
function check(name, ok, detail = '') {
  if (ok) { pass++; lines.push(`  ✅ ${name}`); }
  else { fail++; lines.push(`  ❌ ${name}${detail ? ' — ' + detail : ''}`); }
  return ok;
}

const readme = read('README.md');
const deploy = read('DEPLOY.md');
const envExample = read('.env.example');
const apiDoc = read('docs/API.md');

/** المتغيرات اللي الكود بيقراها فعلاً + الافتراضي اللي جنبها */
function codeEnvVars() {
  const files = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.mjs'));
  const found = new Map();
  for (const f of files) {
    const src = fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
    for (const m of src.matchAll(/process\.env\.([A-Z0-9_]+)/g)) {
      if (!found.has(m[1])) found.set(m[1], { file: f, defaults: new Set() });
    }
    for (const m of src.matchAll(/process\.env\.([A-Z0-9_]+)\s*\|\|\s*('([^']*)'|([0-9]+))/g)) {
      const val = m[3] !== undefined ? m[3] : m[4];
      if (found.has(m[1])) found.get(m[1]).defaults.add(val);
    }
  }
  return found;
}

/** صفوف جدول الإعدادات في README: | `VAR` | إجباري | الافتراضي | الغرض | */
function readmeTable() {
  const start = readme.indexOf('## جدول الإعدادات');
  if (start < 0) return new Map();
  const rest = readme.slice(start);
  const end = rest.indexOf('\n## ', 1);
  const block = end < 0 ? rest : rest.slice(0, end);
  const rows = new Map();
  for (const line of block.split('\n')) {
    const m = /^\|\s*`([A-Z0-9_]+)`\s*\|([^|]*)\|([^|]*)\|([^|]*)\|/.exec(line);
    if (m) rows.set(m[1], { required: m[2].trim(), def: m[3].trim(), purpose: m[4].trim() });
  }
  return rows;
}

const code = codeEnvVars();
const table = readmeTable();

lines.push('\n(أ) كل متغير في الكود موجود في جدول README');
{
  const missing = [...code.keys()].filter((k) => !table.has(k));
  check(`متغيرات الكود (${code.size}) كلها في الجدول`, missing.length === 0, missing.join(', '));
}

lines.push('\n(ب) كل متغير في الجدول إما مقروء أو مكتوب إنه مش مقروء');
{
  const strays = [...table.keys()].filter((k) => !code.has(k) && !/مش بيقراه الكود/.test(table.get(k).purpose));
  check('مفيش متغير في الجدول مش موجود في الكود من غير توضيح', strays.length === 0, strays.join(', '));
  const unread = [...table.keys()].filter((k) => !code.has(k));
  check('المتغيرات غير المقروءة معلّمة صريح (TZ)', unread.every((k) => /مش بيقراه الكود/.test(table.get(k).purpose)), unread.join(', '));
}

lines.push('\n(ج) الافتراضيات في الجدول تطابق الكود');
{
  const wrong = [];
  for (const [name, info] of code) {
    const row = table.get(name);
    if (!row) continue;
    for (const def of info.defaults) {
      if (def === '') {
        // افتراضي فاضي = الحماية/الميزة مقفولة — لازم الجدول يقول كده
        if (!/مش متظبط|مفيش/.test(row.def)) wrong.push(`${name}: الكود '' والجدول "${row.def}"`);
      } else if (!row.def.includes(def)) {
        wrong.push(`${name}: الكود ${def} والجدول "${row.def}"`);
      }
    }
  }
  check('كل افتراضي في الكود مذكور صح في الجدول', wrong.length === 0, wrong.join(' | '));
  check('جدول README فيه المتغيرات الجديدة للتصلّيب',
    table.has('POS_AUTH_MAX_ATTEMPTS') && table.has('POS_AUTH_LOCKOUT_SECONDS'));
}

lines.push('\n(د) DEPLOY.md و.env.example متوافقين مع نفس الأسماء');
{
  const deployVars = new Set([...deploy.matchAll(/^\|\s*`([A-Z0-9_]+)`/gm)].map((m) => m[1]));
  const missingDeploy = [...code.keys()].filter((k) => !deployVars.has(k) && !['PORT', 'HOST', 'POS_AUTH_MAX_ATTEMPTS', 'POS_AUTH_LOCKOUT_SECONDS'].includes(k));
  // PORT وHOST مش "مهمين" لنشر Render، بس اللي بيتظبط أمنياً لازم يبقى موجود
  check('DEPLOY.md فيه المتغيرات الأمنية الجديدة',
    deployVars.has('POS_AUTH_MAX_ATTEMPTS') && deployVars.has('POS_AUTH_LOCKOUT_SECONDS'));
  check('DEPLOY.md مذكور فيه كل متغير مهم (غير PORT/HOST)', missingDeploy.length === 0, missingDeploy.join(', '));
  const exampleVars = new Set([...envExample.matchAll(/^([A-Z0-9_]+)=/gm)].map((m) => m[1]));
  const notInExample = [...code.keys()].filter((k) => !exampleVars.has(k));
  check('.env.example فيه كل متغيرات الكود', notInExample.length === 0, notInExample.join(', '));
  const exampleStray = [...exampleVars].filter((k) => !code.has(k) && k !== 'TZ');
  check('.env.example مفيهوش متغيرات وهمية', exampleStray.length === 0, exampleStray.join(', '));
}

lines.push('\n(هـ) أكواد الخطأ الحرفية موثّقة في docs/API.md');
{
  const src = fs.readFileSync(path.join(ROOT, 'src/server.mjs'), 'utf8');
  const codes = new Set();
  for (const m of src.matchAll(/new ApiError\(\s*\d+\s*,\s*'([a-z_]+)'/g)) codes.add(m[1]);
  for (const m of src.matchAll(/\bbad\('([a-z_]+)'/g)) codes.add(m[1]);
  const missing = [...codes].filter((c) => !apiDoc.includes('`' + c + '`'));
  check(`كل أكواد الخطأ (${codes.size}) موجودة في المرجع`, missing.length === 0, missing.join(', '));
  const statuses = [['415', 'unsupported_media_type'], ['403', 'cross_origin'], ['429', 'too_many_attempts'], ['409', 'stock_changed']];
  const badStatus = statuses.filter(([, c]) => !apiDoc.includes('`' + c + '`'));
  check('الحالات الجديدة (415/403/429) موثّقة بالكود', badStatus.length === 0, badStatus.map((x) => x[1]).join(', '));
}

lines.push('\n(و) كل ملف اختبار مذكور في قسم الاختبار');
{
  const suites = fs.readdirSync(path.join(ROOT, 'test')).filter((f) => f.endsWith('.mjs') && f !== 'run-all.mjs');
  const missing = suites.filter((f) => !readme.includes(f));
  check(`كل السويتات (${suites.length}) مذكورة في README`, missing.length === 0, missing.join(', '));
}

console.log(lines.join('\n'));
console.log('\n────────────────────────────────────────────────────');
console.log(`  نجح: ${pass}   فشل: ${fail}`);
console.log('────────────────────────────────────────────────────');
process.exit(fail === 0 ? 0 : 1);
