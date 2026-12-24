// ============================================================================
//  اختصارات سلة البيع المعلنة في الشريط: + / − / Del
//  منطق نقي من غير DOM عشان يتختبر لوحده (test/verify-sale-shortcuts.mjs).
//  القاعدة: الاختصار يشتغل على شاشة البيع بس، وميتداخلش مع الكتابة
//  في أي input/textarea/select ولا مع مودال مفتوح.
// ============================================================================

/** المفتاح -> الفعل، أو null لو مش اختصار سلة.
 *  «=» و«_» هما نفس زراري + و− من غير Shift على أغلب الكيبوردات. */
export function cartShortcutAction(key) {
  if (key === '+' || key === '=') return 'inc';
  if (key === '-' || key === '−' || key === '_') return 'dec';
  if (key === 'Delete') return 'del';
  return null;
}

/**
 * يقرر الفعل من حدث كيبورد وسياقه، أو null لو لازم نسيب الحدث في حاله.
 * event: { key, ctrlKey, metaKey, altKey, repeat }
 * context: { view, modalOpen, target } — target هو العنصر اللي عليه التركيز.
 */
export function resolveCartShortcut(event, context) {
  const action = cartShortcutAction(event?.key);
  if (!action) return null;
  if (context?.view !== 'sale' || context?.modalOpen) return null;
  // Ctrl/Meta/Alt دي اختصارات نظام/متصفح، مش بتاعتنا. Shift مسموح: + بيحتاجه.
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  // الضغط المطوّل على Del ميمسحش السلة سطر ورا سطر بالغلط.
  if (action === 'del' && event.repeat) return null;
  const target = context?.target;
  const tag = target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return null;
  if (target?.isContentEditable) return null;
  return action;
}

/** السطر اللي الاختصار يشتغل عليه: المحدد، ولو مفيش تحديد صالح فأحدث سطر
 *  (الأصناف الجديدة بتتحط في أول السلة، فالأول هو الأخير منطقيًا). */
export function pickShortcutLine(cart, activeKey) {
  if (!cart?.length) return null;
  return cart.find((l) => l.key === activeKey) || cart[0];
}

/** خطوة الكمية بالملي، نفس خطوة زراري +/− في السطر نفسه. */
export function shortcutStep(line) {
  if (line?.product?.unit !== 'kilo') return 1000;
  return line.entry === 'gram' ? 50 : 250;
}
