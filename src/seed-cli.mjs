// إعادة تجهيز المحل التجريبي:  node src/seed-cli.mjs --force
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { seedIfEmpty } from './seed.mjs';

const file = process.env.POS_DB || fileURLToPath(new URL('../data/pos.db', import.meta.url));
const db = openDb(file);
const result = seedIfEmpty(db, { force: process.argv.includes('--force') });
console.log(result.seeded
  ? `تم تجهيز ${result.products} صنف و ${result.customers} عميل`
  : 'البيانات موجودة بالفعل (استخدم --force لإعادة التجهيز)');
