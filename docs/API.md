# مرجع الـAPI

كل المسارات تحت `/api/` وبترجع JSON. المرجع ده مبني على المسارات الفعلية في `src/server.mjs`، فأي مسار مش مذكور هنا مش موجود.

## القواعد العامة

- **التحميل:** الردود بتتبعت بـ`cache-control: no-store`.
- **الحماية:** لو `POS_AUTH` متظبط، كل المسارات بتحتاج Basic auth، ما عدا `GET /api/health`. الطلب من غير بيانات صحيحة بيرجع 401 مع `www-authenticate: Basic realm="POS"`.
- **جسم الطلب:** JSON بحد أقصى ٢ ميجابايت. فوق كده 413 بكود `too_large`. جسم مش JSON بيرجع 400 بكود `bad_json`.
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
| `too_large` | 413 | جسم الطلب أكبر من ٢ ميجابايت |
| `not_found` | 404 أو 405 | مسار مش موجود، أو ميثود غلط |
| `internal` | 500 | خطأ غير متوقع في السيرفر |

وأي كود بيبدأ بـ`invalid_` أو `missing_` معناه حقل غلط أو ناقص، والحالة 400.
