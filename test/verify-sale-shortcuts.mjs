// ============================================================================
//  اختصارات سلة البيع (+/−/Del) + فحوصات ثابتة لإصلاحات unslop في أول شاشة.
//  من غير سيرفر: المنطق النقي في public/js/cart-keys.js، والباقي قراءة ملفات.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  cartShortcutAction, resolveCartShortcut, pickShortcutLine, shortcutStep,
} from '../public/js/cart-keys.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let pass = 0;
let fail = 0;
function check(name, ok, detail = '') {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`); }
}

console.log('\nاختصارات السلة: المفاتيح المعلنة');
check('+ بيزيد', cartShortcutAction('+') === 'inc');
check('= (نفس الزرار من غير Shift) بيزيد', cartShortcutAction('=') === 'inc');
check('− بينقص', cartShortcutAction('−') === 'dec');
check('- بينقص', cartShortcutAction('-') === 'dec');
check('Del بيحذف', cartShortcutAction('Delete') === 'del');
check('Backspace مش حذف سطر', cartShortcutAction('Backspace') === null);
check('حرف عادي مش اختصار', cartShortcutAction('a') === null);

const saleCtx = { view: 'sale', modalOpen: false, target: { tagName: 'BODY' } };
console.log('\nاختصارات السلة: السياق الآمن');
check('على شاشة البيع من غير تركيز على حقل: يشتغل',
  resolveCartShortcut({ key: '+' }, saleCtx) === 'inc');
check('التركيز على زرار في السلة: يشتغل',
  resolveCartShortcut({ key: 'Delete' }, { ...saleCtx, target: { tagName: 'BUTTON' } }) === 'del');
for (const tag of ['INPUT', 'TEXTAREA', 'SELECT']) {
  check(`التركيز في ${tag}: مبيتداخلش مع الكتابة`,
    resolveCartShortcut({ key: '+' }, { ...saleCtx, target: { tagName: tag } }) === null
    && resolveCartShortcut({ key: 'Delete' }, { ...saleCtx, target: { tagName: tag } }) === null);
}
check('contentEditable: مبيتداخلش',
  resolveCartShortcut({ key: '-' }, { ...saleCtx, target: { tagName: 'DIV', isContentEditable: true } }) === null);
check('مودال مفتوح: مبيشتغلش',
  resolveCartShortcut({ key: '+' }, { ...saleCtx, modalOpen: true }) === null);
check('شاشة غير البيع: مبيشتغلش',
  resolveCartShortcut({ key: '+' }, { ...saleCtx, view: 'credit' }) === null);
for (const mod of ['ctrlKey', 'metaKey', 'altKey']) {
  check(`${mod} مع المفتاح: اختصار نظام، مبيشتغلش`,
    resolveCartShortcut({ key: '+', [mod]: true }, saleCtx) === null);
}
check('Shift مع + مسموح (هو اللي بيطلّع + أصلًا)',
  resolveCartShortcut({ key: '+', shiftKey: true }, saleCtx) === 'inc');
check('ضغط مطوّل على Del ميمسحش سطور ورا بعض',
  resolveCartShortcut({ key: 'Delete', repeat: true }, saleCtx) === null);
check('ضغط مطوّل على + يفضل يزوّد',
  resolveCartShortcut({ key: '+', repeat: true }, saleCtx) === 'inc');

console.log('\nاختصارات السلة: اختيار السطر والخطوة');
const cart = [
  { key: 'new', product: { unit: 'piece' }, entry: 'piece' },
  { key: 'old', product: { unit: 'kilo' }, entry: 'kilo' },
];
check('السطر المحدد هو اللي يتعدل', pickShortcutLine(cart, 'old')?.key === 'old');
check('من غير تحديد: أحدث سطر (أول السلة)', pickShortcutLine(cart, null)?.key === 'new');
check('تحديد قديم مش في السلة: يرجع لأحدث سطر', pickShortcutLine(cart, 'gone')?.key === 'new');
check('سلة فاضية: مفيش سطر', pickShortcutLine([], null) === null);
check('خطوة القطعة قطعة كاملة', shortcutStep(cart[0]) === 1000);
check('خطوة الكيلو ربع كيلو', shortcutStep(cart[1]) === 250);
check('خطوة الجرام ٥٠ جرام',
  shortcutStep({ product: { unit: 'kilo' }, entry: 'gram' }) === 50);

console.log('\nإصلاحات unslop الثابتة');
const css = fs.readFileSync(path.join(ROOT, 'public/styles.css'), 'utf8');
const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
const saleJs = fs.readFileSync(path.join(ROOT, 'public/js/sale.js'), 'utf8');
const appJs = fs.readFileSync(path.join(ROOT, 'public/js/app.js'), 'utf8');
check('مفيش letter-spacing خالص (العربي وصلاته سليمة)', !css.includes('letter-spacing'));
check('focus-visible عام موجود', /:focus-visible\s*\{[^}]*outline:/.test(css));
check('خانة الكمية عندها بديل باين للـ outline',
  /\.stepper input:focus\s*\{[^}]*box-shadow: inset/.test(css));
check('أيقونة البراند مش بلون خلفيتها',
  css.includes('.brand-mark svg { width: 24px; height: 24px; color: var(--accent-ink); }'));
check('مفيش glow أخضر قديم', !css.includes('53, 199, 141') && !css.includes('63, 214, 155'));
check('prefers-reduced-motion محترم', css.includes('prefers-reduced-motion: reduce'));
check('شريط الديمو بيقول صراحة إنها مش بيانات محل حقيقي',
  html.includes('id="demoBanner"') && html.includes('مش بيانات محل حقيقي'));
check('أول رسم مبيقولش «مقفولة» ولا «متصل» قبل التحقق',
  html.includes('الوردية: بنتحقق…') && html.includes('الاتصال: بنتحقق…'));
check('بحث السيريال له label', html.includes('id="serialSearch"') && html.includes('aria-label="بحث بالسيريال"'));
check('أزرار وحقول السلة بأسماء فيها اسم الصنف',
  saleJs.includes('aria-label="زيادة كمية ${escapeHtml(p.name_ar)}"')
  && saleJs.includes('aria-label="حذف ${escapeHtml(p.name_ar)} من السلة"')
  && saleJs.includes('aria-label="خصم سطر ${escapeHtml(p.name_ar)}"'));
check('الاختصار متوصل في معالج الكيبورد العام',
  appJs.includes('resolveCartShortcut(e,') && appJs.includes('applyCartShortcut(action)'));

console.log(`\n────────────────────────────────────────────────────\n  نجح: ${pass}   فشل: ${fail}`);
process.exit(fail === 0 ? 0 : 1);
