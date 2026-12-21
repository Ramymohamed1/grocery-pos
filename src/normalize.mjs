// ============================================================================
//  تطبيع النصوص العربية — موديول واحد بيستخدمه الـbackfill والكتابة والبحث.
//  أي تغيير في القواعد لازم يزوّد NORMALIZER_VERSION، وساعتها الـmigration
//  بيعيد بناء products.name_search بالكامل.
// ============================================================================

export const NORMALIZER_VERSION = 1;

/**
 * toAsciiDigits: الأرقام العربية-الهندية (٠-٩ U+0660..0669) والفارسية/الممتدة
 * (۰-۹ U+06F0..06F9) بتتحوّل لأرقام إنجليزي. نفس التحويل اللي في normalize_ar،
 * بس مستقل عشان الحدود بتاعة الـAPI تستخدمه على أي حقل رقمي جاي من العميل.
 */
export function toAsciiDigits(input) {
  if (input == null) return input;
  return String(input)
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06F0));
}

/**
 * toAsciiNumber: نفس التحويل + فاصلة العشرية العربية (٫ U+066B) وفاصل الآلاف
 * العربي (٬ U+066C) — عشان "١٢٣٤٫٥" توصل للسيرفر كـ"1234.5" مش كـ400.
 */
export function toAsciiNumber(input) {
  if (input == null) return input;
  return toAsciiDigits(input).replace(/\u066B/g, '.').replace(/\u066C/g, '');
}

const TASHKEEL = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED]/g;
const TATWEEL = /\u0640/g;
const ZERO_WIDTH = /[\u200B-\u200F\u202A-\u202E\uFEFF]/g;

/**
 * normalize_ar: نسخة البحث الموحّدة من أي نص عربي.
 * - تشيل التشكيل والتطويل والمحارف المخفية
 * - توحّد أ إ آ ٱ → ا ، ى → ي ، ة → ه
 * - تحوّل الأرقام العربية والفارسية لإنجليزي
 * - تصغّر اللاتيني وتوحّد المسافات
 */
export function normalize_ar(input) {
  if (input == null) return '';
  let s = String(input);
  s = s.replace(TASHKEEL, '').replace(TATWEEL, '').replace(ZERO_WIDTH, '');
  s = s.replace(/[\u0623\u0625\u0622\u0671]/g, '\u0627'); // أ إ آ ٱ -> ا
  s = s.replace(/\u0649/g, '\u064A');                     // ى -> ي
  s = s.replace(/\u0629/g, '\u0647');                     // ة -> ه
  s = toAsciiDigits(s);                                    // ٠-٩ و ۰-۹
  s = s.replace(/\u060C/g, ' ');                          // ،
  s = s.replace(/\s+/g, ' ').trim().toLowerCase();
  return s;
}

/** تقسيم البحث على المسافات — كل توكن لازم يتطابق. */
export function searchTokens(q) {
  return normalize_ar(q).split(' ').filter(Boolean);
}

// اسم قديم — موجود عشان أي كود قديم ميتكسرش
export const normalizeName = normalize_ar;
