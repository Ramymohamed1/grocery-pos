// ============================================================================
//  استعادة نسخة احتياطية — node src/restore-cli.mjs <file> [--db path]
//  بيتحقق من النسخة الأول، وبياخد نسخة أمان من الحالية قبل ما يلمسها.
// ============================================================================
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const dbIdx = args.indexOf('--db');
const target = dbIdx >= 0 ? args[dbIdx + 1] : (process.env.POS_DB || '');
if (!file || !target) {
  console.error('الاستخدام: node src/restore-cli.mjs <backup.db> --db <pos.db>   (أو POS_DB في البيئة)');
  process.exit(64);
}
if (!fs.existsSync(file)) { console.error(`❌ النسخة مش موجودة: ${file}`); process.exit(66); }

// ١) النسخة نفسها سليمة؟
const snap = new DatabaseSync(file, { readOnly: true });
const integrity = snap.prepare('PRAGMA integrity_check').get().integrity_check;
const counts = {
  sales: snap.prepare('SELECT COUNT(*) n FROM sales').get().n,
  products: snap.prepare('SELECT COUNT(*) n FROM products').get().n,
  shifts: snap.prepare('SELECT COUNT(*) n FROM shifts').get().n,
};
const shop = snap.prepare("SELECT value FROM settings WHERE key='shop_name'").get();
snap.close();
console.log(`النسخة: ${file}`);
console.log(`  integrity_check = ${integrity}`);
console.log(`  المحل = ${shop ? shop.value : '(مش معروف)'}`);
console.log(`  فواتير ${counts.sales} · أصناف ${counts.products} · ورديات ${counts.shifts}`);
if (integrity !== 'ok') { console.error('❌ النسخة مش سليمة — مش هنستعيدها.'); process.exit(65); }

// ٢) نسخة أمان من الحالية قبل الاستبدال
if (fs.existsSync(target)) {
  const safety = `${target}.before-restore-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  fs.copyFileSync(target, safety);
  for (const ext of ['-wal', '-shm']) {
    if (fs.existsSync(target + ext)) fs.copyFileSync(target + ext, safety + ext);
  }
  console.log(`نسخة أمان من الحالية: ${safety}`);
}

// ٣) الاستبدال — السيرفر لازم يكون واقف
for (const ext of ['-wal', '-shm']) { try { fs.unlinkSync(target + ext); } catch { /* مفيش */ } }
fs.copyFileSync(file, target);
const after = new DatabaseSync(target, { readOnly: true });
const ok = after.prepare('PRAGMA integrity_check').get().integrity_check;
const sales = after.prepare('SELECT COUNT(*) n FROM sales').get().n;
after.close();
console.log(`تم الاستبدال: integrity_check = ${ok} · فواتير = ${sales}`);
if (ok !== 'ok' || sales !== counts.sales) { console.error('❌ الاستعادة مش مطابقة.'); process.exit(65); }
console.log('✅ الاستعادة نجحت. شغّل السيرفر تاني.');
