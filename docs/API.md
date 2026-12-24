# مرجع الـAPI

كل المسارات تحت `/api/` وبترجع JSON. المرجع ده مبني على المسارات الفعلية في `src/server.mjs`، فأي مسار مش مذكور هنا مش موجود.

## القواعد العامة

- **التحميل:** الردود بتتبعت بـ`cache-control: no-store`.
- **الحماية:** لو `POS_AUTH` متظبط، كل المسارات بتحتاج Basic auth، ما عدا `GET /api/health`. الطلب من غير بيانات صحيحة بيرجع 401 مع `www-authenticate: Basic realm="POS"`.
- **جسم الطلب:** JSON بحد أقصى ٢ ميجابايت. فوق كده 413 بكود `too_large` على كل مسار بيقرا جسم، والاتصال مابيتقطعش. جسم JSON بايظ بيرجع 400 بكود `bad_json`.
- **نوع المحتوى (CSRF):** أي طلب بيغيّر بيانات (`POST`/`PUT`/`PATCH`) لازم `content-type: application/json`. أي نوع تاني (نص عادي، form-urlencoded، multipart) بيرجع 415 بكود `unsupported_media_type` قبل ما يوصل للمسار. الطلبات اللي ملهاش جسم (زي `DELETE`) مش محتاجة الهيدر. الواجهة كلها بتستخدم JSON، فمفيش form posts.
- **الأصل (CSRF):** لو الطلب جاي بـ`Origin` مش مطابق للـ`Host`، أو `Sec-Fetch-Site: cross-site`، بيرجع 403 بكود `cross_origin`. الطلبات من غير `Origin` (curl، تطبيق الموبايل، مزامنة الأوفلاين) مسموحة زي الأول.
- **الأرقام:** كل حقل رقمي بيتطبّع على حدود الـAPI: الأرقام العربية-الهندية `٠-٩` (U+0660–0669) والفارسية/الممتدة `۰-۹` (U+06F0–06F9) بتتحول لأرقام إنجليزي، والفاصلة العشرية العربية `٫` بتتحول لنقطة. يعني `"qty_milli": "٥٠٠"` = `500`. الحقول النصية (أسماء، ملاحظات) مابتتغيّرش.
- **idempotency:** أي طلب بيغيّر بيانات بيقبل مفتاح في `client_uuid` جوّه الجسم أو هيدر `Idempotency-Key`. نفس المفتاح على نفس المسار بيرجّع نفس الرد من غير ما يسجل صف تاني، ومعلّم بـ`deduplicated: true`. نفس المفتاح على مسار مختلف بيرجع 409 بكود `idempotency_key_reused`.
- **محاولات الدخول:** `POS_AUTH` بتتحمي بـthrottle لكل IP ولكل بيانات اعتماد. بعد `POS_AUTH_MAX_ATTEMPTS` محاولة غلط (٥ افتراضي) بترجع 429 بكود `too_many_attempts` ومعاها `retry-after` و`retry_after_seconds`، لمدة `POS_AUTH_LOCKOUT_SECONDS` (٩٠٠ افتراضي). كلمة السر الصح مابتتقفلش بسبب محاولات حد تاني على بيانات اعتماد تانية.
- **الأخطاء:**

```json
{ "error": { "code": "insufficient_stock", "message": "الكمية المطلوبة أكبر من المخزون المتاح." } }
```

- **مسارات غلط:** مسار مش موجود بيرجع 404 بكود `not_found`، ومسار موجود بميثود غلط بيرجع 405 بنفس الكود.
- **الفلوس:** كل الحقول اللي بتنتهي بـ`_piasters` أعداد صحيحة بالقروش (١ ج.م = 100 قرش).
- **الكميات:** كل الحقول اللي بتنتهي بـ`_milli` بالألف من الوحدة (١ قطعة = 1000، و250 جم = 250).
- **التوقيت:** التواريخ ISO-8601 بـUTC. حقول `*_local` نص جاهز للعرض بتوقيت القاهرة. حدود اليوم في التقارير والفواتير بتوقيت `Africa/Cairo`.
- **الاسم اللي بيتسجل:** أي طلب كتابة بياخد `actor` اختياري، وهو اسم الكاشير اللي بيتسجل على الفاتورة أو التسوية أو تغيير السعر. لو مش مبعوت، السيرفر بيستخدم `cashier_name` من الإعدادات.

## الحالة

| الميثود | المسار | الوصف |
| --- | --- | --- |
| GET | `/api/health` | عام بدون auth. بيرجع `{ ok, now, today }` |
| GET | `/api/admin/health` | حالة النظام ورا auth |
| GET | `/api/state` | ملخص الشاشة الأولى |

`GET /api/admin/health` بيرجع:

- `ok`، `now`، `uptime_seconds`
- `db`: `path`، `size_bytes`، `wal_size_bytes`، `mtime`، `journal_mode`، `schema_version`، `db_id`، `first_boot_at`، `boot_count`، `last_write_at`، و`tables` بعدد صفوف كل جدول
- `mount`: `data_dir`، `db_dir`، `inside_data_dir`، `same_device_as_root`، `dir_exists`، `device`، `root_device`
- `env`: `production`، `allow_ephemeral`، `seed_on_empty`

`GET /api/state` بيرجع: `now`، `today`، `timezone`، `shift` (الوردية المفتوحة أو `null`)، `low_stock_count`، `today_sales_piasters`، `today_sales_count`، `pending_credit_piasters`، `cashier_name`، `shop_name`، `shop_phone`، `print_mode`.

## الأصناف

| الميثود | المسار | الوصف |
| --- | --- | --- |
| GET | `/api/products` | قراءة الكتالوج بثلاث طرق (تحت) |
| GET | `/api/products/barcode/:code` | صنف بالباركود بالظبط |
| GET | `/api/products/:id` | صنف مع الشرائح وسجل الأسعار والمرتجع المتاح |
| GET | `/api/products/:id/returnable` | المباع والمترجع والمتاح للصنف |
| POST | `/api/products` | إضافة صنف |
| PUT | `/api/products/:id` | تعديل صنف |
| DELETE | `/api/products/:id` | حذف نهائي لو مش مستخدم |
| POST | `/api/products/:id/adjust` | تسوية مخزون |

### قراءة الكتالوج

**1) snapshot:** `GET /api/products?snapshot=1`

بيرجع الكتالوج كامل أول مرة: `count`، `products`، `deleted_ids`، `deleted`، `server_time`، `full: true`، `normalizer_version`.

لو بعت `updated_since=<server_time السابق>` وبقى عمره أقل من 30 يوم، بيرجع دلتا بس: الأصناف اللي اتغيرت من الوقت ده (بطرح ٥ ثواني تداخل)، و`deleted_ids` من آثار الحذف، و`full: false`. لو عدد الصفوف زاد عن `SNAPSHOT_MAX_ROWS` بيرجع 413 بكود `snapshot_too_large`.

**2) صفحات:** `GET /api/products?page=1&per_page=50`

| البارامتر | الافتراضي | المعنى |
| --- | --- | --- |
| `page` | `1` | رقم الصفحة |
| `per_page` | `50` | من 1 لـ200 |
| `active` | `1` | `1` للمتاح، `0` للموقوف، `all` للكل |
| `sort` | `name` | `name` أو `stock` أو `updated` |
| `q` | فاضي | بحث في الاسم المطبّع أو بداية الباركود |
| `low` | فاضي | `1` للمخزون تحت الحد الأدنى |
| `spice` | فاضي | `1` لأصناف العطارة |

الرد: `page`، `per_page`، `pages`، `total_count`، `products`.

**3) الشكل القديم:** `GET /api/products?limit=500` (بدون `page` أو `per_page` أو `snapshot`)

بيرجع `count` و`products` بحد أقصى 2000، وبيسجل تحذير في اللوج إن الشكل ده قديم. متستخدمهوش في كود جديد.

### إضافة وتعديل صنف

`POST /api/products` و`PUT /api/products/:id` بياخدوا:

| الحقل | مطلوب | المعنى |
| --- | --- | --- |
| `name_ar` | أيوه | اسم الصنف بالعربي، بحد أقصى 120 حرف |
| `barcode` | لأ | فاضي أو فريد على مستوى الأصناف |
| `unit` | لأ | `piece` (افتراضي) أو `kilo` |
| `purchase_price_piasters` | أيوه | سعر الشراء |
| `sale_price_piasters` | أيوه | سعر البيع |
| `stock_milli` | لأ | المخزون الحالي |
| `min_stock_milli` | لأ | الحد الأدنى |
| `tracks_serial` | لأ | `1` لو الصنف بيتطلب سيريال |
| `warranty_months` | لأ | من 0 لـ120 |
| `is_spice` | لأ | `1` لتصنيف العطارة |
| `is_active` | لأ | `1` متاح للبيع |
| `tiers` | لأ | مصفوفة `{ min_qty_milli, unit_price_piasters }` لأسعار الوزن |

الرد: `{ product, tiers }`. لو السعر اتغير في التعديل، الرد فيه `price_changed: true` وبيتسجل صف في `price_history` باسم اللي عدّل.

`DELETE /api/products/:id` بيرجع `{ deleted, product_id, removed_at }`. لو الصنف عليه فواتير أو مرتجعات بيرجع 409 بكود `product_in_use`، والبديل تعطيله بـ`is_active: 0`.

`POST /api/products/:id/adjust` بياخد `delta_milli` و`reason`، وبيرجع `{ product }`. لو التسوية هتخلي المخزون سالب بيرجع 400 بكود `negative_stock`.
لو بعت `expected_stock_milli` (المخزون اللي شافه العميل وقت ما فتح الشاشة) والمخزون اتغير في النص، بيرجع 409 بكود `stock_changed` بدل ما يطبّق فرق مبني على قراءة قديمة. الواجهة بتبعت الحقل ده في كل تسوية.


## الجرد الكامل

| الميثود | المسار | الوصف |
| --- | --- | --- |
| GET | `/api/inventory-counts?status=&limit=` | جلسات الجرد وسجلها، مع `open_count_id` |
| POST | `/api/inventory-counts` | بدء جلسة وsnapshot لكل صنف نشط |
| GET | `/api/inventory-counts/:id?q=&filter=&page=&per_page=` | جلسة وسطورها مع بحث وفلتر وصفحات |
| PUT | `/api/inventory-counts/:id/lines/:product_id` | حفظ عدّ فعلي أو `null` لمسحه |
| POST | `/api/inventory-counts/:id/count-by-barcode` | عدّ بالباركود؛ القطعة تزيد ١ من غير كمية |
| POST | `/api/inventory-counts/:id/uncounted-zero` | اعتبار غير المعدود صفر بتأكيد صريح |
| POST | `/api/inventory-counts/:id/approve` | اعتماد المدير وتطبيق التسويات ذريًا |
| POST | `/api/inventory-counts/:id/cancel` | إلغاء المدير من غير تغيير مخزون |
| GET | `/api/inventory-counts/:id/export` | CSV للمدير فيه الكميات وقيم الشراء |

- الكاشير والمدير يبدؤوا ويعدّوا ويحفظوا؛ المدير بس يعتمد أو يلغي أو يصدّر.
- سعر الشراء وقيم الفروق مخفية عن الكاشير في ردود الجرد.
- جلسة مفتوحة واحدة بس. العدّ ما بيغيرش المخزون قبل الاعتماد.
- `filter` يقبل `all` و`counted` و`uncounted` و`differences` و`conflicts`.
- الاعتماد مع أصناف غير معدودة لازم يبعت `uncounted_policy`: `keep` تفضل زي النظام، و`zero` تبقى صفر.
- لو مخزون أي صنف هيتطبق اتغير بعد snapshot، الاعتماد كله يرجع 409 بكود `inventory_stock_changed` `invalid_inventory_status` `invalid_inventory_filter` `missing_counted_qty_milli` `missing_confirm` `invalid_uncounted_policy` من غير تطبيق جزئي.
- الاعتماد بيسجل `stock_adjustments.inventory_count_id` وحدث تدقيق، والاعتماد أو الإلغاء المكرر يرجع 409 بكود `inventory_count_not_open`.

## البيع

| الميثود | المسار | الوصف |
| --- | --- | --- |
| POST | `/api/sales` | تسجيل فاتورة |
| GET | `/api/sales?date=YYYY-MM-DD` | فواتير يوم (حد أقصى 200) |
| GET | `/api/sales/:id` | فاتورة كاملة بسطورها |

جسم `POST /api/sales`:

| الحقل | مطلوب | المعنى |
| --- | --- | --- |
| `payment_method` | أيوه | `cash` أو `wallet` أو `credit` |
| `lines` | أيوه | من 1 لـ200 سطر، كل سطر `{ product_id, qty_milli, discount_piasters?, serials? }` |
| `customer_id` | مع `credit` | العميل المتاح اللي هيتسجل عليه الآجل |
| `tendered_piasters` | لأ | المبلغ المستلم في الدفع النقدي، ولازم يكون أكبر من أو يساوي الإجمالي |
| `client_uuid` | لأ | مفتاح منع التكرار للفواتير الأوفلاين |
| `offline` | لأ | `true` لو الفاتورة اتسجلت على الجهاز قبل ما تتزامن |
| `created_at` | لأ | وقت الفاتورة على الجهاز، بيُستخدم بس مع `offline` |
| `shift_id` | لأ | الوردية المطلوبة، والافتراضي الوردية المفتوحة |

- `serials` مطلوبة لعدد القطع في الأصناف اللي `tracks_serial = 1`، وكل عنصر `{ serial, warranty_months? }`.
- لو `client_uuid` موجود قبل كده، السيرفر بيرجع نفس الفاتورة مع `deduplicated: true` بدل ما يسجل واحدة جديدة.
- وقت الفاتورة الأوفلاين: لو في المستقبل أكتر من ٥ دقايق بيتجاهل، ولو أقدم من ٧ أيام بيتثبت على ٧ أيام.
- الفاتورة الأوفلاين اللي مخزونها اتغيّر بتتسجل، والسيرفر بيزوّد الرف بتسوية مخزون وبيعلّم `stock_conflict`.

الرد: `{ sale, deduplicated }`، والفاتورة فيها `id`، `number`، `created_at`، `created_at_local`، `shift_id`، `payment_method`، `cashier_name`، `customer`، `lines` (بكل سطر وبيانات السيريالات)، `subtotal_piasters`، `discount_piasters`، `total_piasters`، `tendered_piasters`، `change_piasters`، `item_count`، `synced_offline`، `stock_conflict`.

## الفواتير

| الميثود | المسار | الوصف |
| --- | --- | --- |
| GET | `/api/invoices?range=today` | قائمة الفواتير بفترة وصفحات |
| GET | `/api/invoices/:id` | فاتورة مع حالة المرتجع |

`range` بيتقبل `today` (افتراضي)، `yesterday`، `7d`، `month`. ومعاه `q` (رقم فاتورة أو جزء منه)، `page`، `per_page` (من 5 لـ100، افتراضي 20).

الرد: `range`، `label`، `from`، `to`، `page`، `per_page`، `pages`، `total_count`، `total_piasters`، `invoices` وكل فاتورة فيها `status`: `complete` أو `partial` أو `returned`، ومعاها `returned_piasters`.

`GET /api/invoices/:id` بيرجع `{ sale, returned_piasters, returned_count, status }`.

## المرتجعات

| الميثود | المسار | الوصف |
| --- | --- | --- |
| POST | `/api/returns` | تسجيل مرتجع |
| GET | `/api/returns?date=YYYY-MM-DD` | مرتجعات يوم (حد أقصى 200) |
| GET | `/api/returns/:id` | مرتجع بسطوره |

جسم `POST /api/returns`:

| الحقل | مطلوب | المعنى |
| --- | --- | --- |
| `lines` | أيوه | من 1 لـ50 سطر، كل سطر `{ product_id, qty_milli, reason? }` |
| `refund_method` | لأ | `cash` (افتراضي) أو `credit` |
| `customer_id` | مع `credit` | العميل اللي هيتخصم من رصيده |
| `reason` | لأ | سبب عام للمرتجع، بحد أقصى 200 حرف |
| `sale_id` | لأ | لو المرتجع على فاتورة معروفة |

- كل سطر لازم يكون ليه سبب، إما في السطر أو في `reason` العام.
- سعر المرتجع هو سعر بيع الصنف الحالي، مش سعر الفاتورة الأصلية.
- المرتجع بيتسجل بس لو إجمالي الكميات المرتجعة للصنف مش هيزيد عن إجمالي مبيعه، وإلا 409 بكود `return_exceeds_sold`.
- البضاعة بترجع للمخزون أوتوماتيك من trigger على `return_lines`.

الرد: `{ return }`، والمرتجع فيه `id`، `number`، `created_at`، `created_at_local`، `reason`، `refund_method`، `customer`، `lines`، `total_piasters`، `item_count`.

## الآجل

| الميثود | المسار | الوصف |
| --- | --- | --- |
| GET | `/api/customers?q=` | العملاء وأرصدتهم (حد أقصى 500) |
| POST | `/api/customers` | عميل جديد |
| GET | `/api/customers/:id` | عميل مع كشف الحساب |
| POST | `/api/customers/:id/payments` | تسجيل دفعة |

`POST /api/customers` بياخد `name_ar` و`note` اختياري. لو فيه عميل متاح بنفس الاسم، بيرجع 409 بكود `duplicate_customer` إلا لو بعت `allow_duplicate: true`.

`POST /api/customers/:id/payments` بياخد `amount_piasters` و`method` (`cash` أو `wallet`) و`shift_id` اختياري. دفعة أكبر من الرصيد بترجع 400 بكود `overpayment`.

الرد في الحالتين هو شكل العميل: `{ customer, balance_piasters, ledger, totals }`، والـ`ledger` كل حركة ومعاها `balance_after_piasters`.

## الوردية

| الميثود | المسار | الوصف |
| --- | --- | --- |
| GET | `/api/shifts/current` | الوردية المفتوحة أو `null` |
| GET | `/api/shifts` | آخر 20 وردية |
| POST | `/api/shifts/open` | فتح وردية |
| POST | `/api/shifts/close` | إقفال الوردية |

`POST /api/shifts/open` بياخد `opening_cash_piasters`. لو فيه وردية مفتوحة بيرجع 409 بكود `shift_already_open`.

`POST /api/shifts/close` بياخد `counted_cash_piasters`، وبيرجع الوردية وفيها `expected_cash_piasters` و`difference_piasters`. لو مفيش وردية مفتوحة بيرجع 409 بكود `no_open_shift`.

شكل الوردية: صف الوردية + `opened_at_local`، `closed_at_local`، `totals` (نقدي ومحفظة وآجل ومرتجعات وتحصيلات)، `expected_cash_piasters`، `total_sales_piasters`، `net_sales_piasters`.

## مسارات متنوعة

| الميثود | المسار | الوصف |
| --- | --- | --- |
| GET | `/api/serials?q=` | بحث بالسيريال |
| GET | `/api/settings` | كل الإعدادات |
| PUT | `/api/settings` | تعديل إعدادات مسموحة |
| GET | `/api/price-history?product_id=` | سجل تغييرات الأسعار |
| GET | `/api/report/daily?date=YYYY-MM-DD` | تقرير اليوم |

`GET /api/serials?q=` بيرجع `{ count, serials }`، وكل سيريال فيه `serial`، `warranty_months`، `warranty_until`، `sold_at`، `product_id`، `product_name`، `sale_id`، `total_piasters`، `payment_method`، `customer_name`، ومعاها `sold_at_local` و`warranty_until_local`. لو `q` فاضي بيرجع قائمة فاضية.

`PUT /api/settings` بيقبل خمس مفاتيح بس: `shop_name`، `shop_address`، `shop_phone`، `cashier_name`، `print_mode`. أي مفتاح تاني بيتجاهل.

`GET /api/price-history` بيرجع `{ count, changes }`، وكل تغيير فيه السعر القديم والجديد للشراء والبيع، و`changed_by`، و`changed_at`، و`changed_at_local`.

`GET /api/report/daily` بيرجع `day`، `range_utc`، `timezone`، `generated_at`، و:

- `sales`: العدد والإجمالي والخصومات والصافي، موزعة على نقدي ومحفظة وآجل، و`offline_synced`، و`stock_conflicts`
- `returns`: العدد والإجمالي، وكاش وآجل
- `net_revenue_piasters`، `credit_given_piasters`
- `payments_collected`: العدد والإجمالي، وكاش ومحفظة
- `cash_in_drawer_piasters`
- `top_products`: أعلى 10 أصناف بالإيراد
- `low_stock`: الأصناف تحت الحد الأدنى
- `shifts`: ورديات اليوم

## أكواد الأخطاء

| الكود | الحالة | معناه |
| --- | --- | --- |
| `shift_not_open` | 409 | مفيش وردية مفتوحة، أو الوردية المطلوبة مقفولة |
| `shift_already_open` | 409 | فيه وردية مفتوحة بالفعل |
| `no_open_shift` | 409 | محاولة إقفال من غير وردية مفتوحة |
| `insufficient_stock` | 409 | الكمية أكبر من المخزون |
| `return_exceeds_sold` | 409 | المرتجع أكبر من المباع |
| `credit_needs_customer` | 400 | بيع آجل من غير عميل |
| `duplicate_sale` | 409 | نفس `client_uuid` اتسجل قبل كده |
| `serial_already_sold` | 409 | السيريال مسجل على فاتورة تانية |
| `duplicate_barcode` | 409 | الباركود مستخدم لصنف تاني |
| `duplicate_customer` | 409 | فيه عميل بنفس الاسم |
| `product_in_use` | 409 | الصنف عليه فواتير أو مرتجعات |
| `negative_stock` | 400 | العملية هتخلي المخزون سالب |
| `overpayment` | 400 | الدفعة أكبر من رصيد العميل |
| `check_failed` | 400 | بيانات رفضتها قيود قاعدة البيانات |
| `snapshot_too_large` | 413 | الكتالوج أكبر من `SNAPSHOT_MAX_ROWS` |
| `too_large` | 413 | جسم الطلب أكبر من ٢ ميجابايت (كل مسار بيقرا جسم) |
| `unsupported_media_type` | 415 | طلب بيغيّر بيانات ونوع محتواه مش JSON |
| `cross_origin` | 403 | الطلب جاي من أصل مختلف عن الـHost، أو `Sec-Fetch-Site: cross-site` |
| `too_many_attempts` | 429 | محاولات Basic auth كتير — مع `retry-after` |
| `stock_requires_adjustment` | 409 | محاولة كتابة مخزون برقم مطلق من `PUT /api/products/:id` |
| `stock_changed` | 409 | `expected_stock_milli` في التسوية مش مطابق للمخزون الحالي |
| `idempotency_key_reused` | 409 | نفس مفتاح الـidempotency اتستخدم على مسار تاني |
| `duplicate_return` | 409 | نفس `client_uuid` للمرتجع اتسجل قبل كده |
| `duplicate_serial` | 400 | نفس السيريال مكرر في نفس الفاتورة |
| `serials_required` | 400 | صنف بسيريال وعدد السيريالات مش مطابق للكمية |
| `inactive_product` | 400 | الصنف موقوف |
| `unknown_product` | 400 | صنف مش موجود |
| `unknown_customer` | 400 | عميل مش موجود |
| `unknown_sale` | 400 | فاتورة مش موجودة (مرتجع مربوط بفاتورة) |
| `empty_cart` | 400 | فاتورة من غير سطور |
| `empty_return` | 400 | مرتجع من غير سطور |
| `too_many_lines` | 400 | عدد السطور أكبر من الحد (٢٠٠ بيع / ٥٠ مرتجع) |
| `invalid_payment_method` | 400 | طريقة دفع غير معروفة |
| `invalid_refund_method` | 400 | طريقة استرداد غير معروفة |
| `invalid_unit` | 400 | وحدة الصنف مش `piece` ولا `kilo` |
| `invalid_method` | 400 | طريقة تحصيل غير معروفة |
| `invalid_date` | 400 | تاريخ مش بالشكل `YYYY-MM-DD` أو مش موجود في التقويم |
| `invalid_path` | 400 | ترميز `%` بايظ في المسار |
| `bad_request_target` | 400 | `Host` أو عنوان الطلب غير صالح |
| `discount_too_big` | 400 | الخصم أكبر من قيمة السطر |
| `tendered_too_low` | 400 | المستلم أقل من الإجمالي |
| `validation` | 400 | قيمة كويري غير صحيحة (زي `page` مش رقم) |
| `db_busy` | 503 | قاعدة البيانات مشغولة — قابل لإعادة المحاولة |
| `method_not_allowed` | 405 | الميثود مش مدعومة على المسار ده |
| `not_found` | 404 أو 405 | مسار مش موجود، أو ميثود غلط |
| `internal` | 500 | خطأ غير متوقع في السيرفر |

وأي كود بيبدأ بـ`invalid_` أو `missing_` معناه حقل غلط أو ناقص، والحالة 400.

Error codes: shift_not_found, no_shift_for_time, backup_unverified, not_demo, invalid_credentials, too_many_demo_logins, duplicate_username, invalid_created_at, sale_in_future, sale_too_old, missing_credentials, invalid_username, invalid_role, invalid_password, not_authenticated, forbidden.

`shift_not_found` `no_shift_for_time` `backup_unverified` `not_demo` `invalid_credentials` `too_many_demo_logins` `duplicate_username` `invalid_created_at` `sale_in_future` `sale_too_old` `missing_credentials` `invalid_username` `invalid_role` `invalid_password` `not_authenticated` `forbidden` `inventory_count_not_found` `inventory_line_not_found` `inventory_count_already_open` `inventory_count_not_open` `inventory_uncounted_policy_required` `inventory_stock_changed` `invalid_inventory_status` `invalid_inventory_filter` `missing_counted_qty_milli` `missing_confirm` `invalid_uncounted_policy`
