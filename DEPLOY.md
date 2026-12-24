# النشر اليدوي — grocery-pos

**القاعدة:** مفيش ديبلوي تلقائي. `autoDeploy: false` في `render.yaml`، ولازم كمان يتقفل من لوحة Render
لأن الـblueprint مش بيعيد ضبط الإعداد لو الخدمة موجودة أصلاً.

## ١) إقفال النشر التلقائي (مرة واحدة، من لوحة Render)

1. افتح <https://dashboard.render.com> واختار الخدمة **grocery-pos**.
2. **Settings** → قسم **Build & Deploy**.
3. عند **Auto-Deploy** اختار **No** (أو اطفي المفتاح).
4. **Save Changes**.

بعد كده أي push على `main` مش هيعمل ديبلوي.

## ٢) النشر اليدوي

1. **VACUUM INTO** نسخة من الداتابيز الأول (شوف القسم ٤) — مفيش ميجريشن على الإنتاج قبل النسخة.
2. من لوحة Render: **grocery-pos** → **Manual Deploy** → **Deploy latest commit**
   (أو **Deploy a specific commit** واختار الكوميت اللي عايزه).
3. تابع اللوج لحد ما تشوف:
   - `[migrate] ...` لو فيه ميجريشن
   - `الخادم شغال على ...`
4. افحص الصحة:
   - `curl -s https://grocery-pos-73ce.onrender.com/api/health` → `{"ok":true,...}`
   - `curl -s "https://grocery-pos-73ce.onrender.com/api/products?limit=5"` → `count` و`products`
   - `curl -s -u user:pass https://grocery-pos-73ce.onrender.com/api/admin/health` → مسار القاعدة وحجمها
     و`journal_mode` ونسخة المخطط وعدد صفوف الجداول و`db_id` و`boot_count` وحالة الماونت
   - افتح `/` واتأكد إن شاشة البيع بتفتح.

## ٣) الرجوع (rollback)

1. **grocery-pos** → **Deploys**.
2. دوّر على آخر ديبلوي شغال (اللي قبله) → **⋮** → **Redeploy**.
3. استنى اللوج، وبعدين نفس فحوصات الصحة في القسم ٢.
4. لو الميجريشن هو المشكلة: الميجريشن في `src/db.mjs` **إضافي** (بيضيف عمود/جدول/فهرس) ومش بيمسح بيانات،
   فالكود القديم بيشتغل على القاعدة الجديدة عادي. الرجوع للكود القديم آمن من غير رجوع الداتابيز.

## ٤) النسخة الاحتياطية (VACUUM INTO) قبل أي ميجريشن

من **Render Shell** للخدمة:

```bash
mkdir -p /var/data/backups
sqlite3 /var/data/pos.db "VACUUM INTO '/var/data/backups/pos-$(date -u +%Y%m%dT%H%M%SZ).db'"
ls -lh /var/data/backups
```

بعدين نزّلها على جهازك (النسخة لازم تتنزل بره السيرفر وتتفتح محليًا قبل الميجريشن):

```bash
# على جهازك
scp <render-shell-connection>:/var/data/backups/pos-XXXX.db ./pos-backup.db
sqlite3 ./pos-backup.db "PRAGMA integrity_check; SELECT COUNT(*) FROM products;"
```

صورة الـDocker مبنية على `node:22-alpine` ومفيهاش `sqlite3`، فالـShell بتاع Render مش هيلاقيه.
استخدم نسخة Node دي (شغالة ومتجرّبة):

```bash
mkdir -p /var/data/backups
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/var/data/pos.db');d.prepare('VACUUM INTO ?').run('/var/data/backups/pos-'+Date.now()+'.db');console.log('ok')"
```

المسار لازم يتـbind كـparameter (`VACUUM INTO ?`). الصيغة القديمة اللي كانت هنا
(`VACUUM INTO '...' || Date.now() || '.db'`) بترمي `near "(": syntax error` لأن
SQLite مش بيقبل تعبير في `VACUUM INTO`.

**متعملش `cp /var/data/pos.db backup.db` والسيرفر شغال:** القاعدة في وضع WAL، وكل الكتابات
الجديدة بتبقى في `pos.db-wal`. النسخة اللي هتاخدها بالـ`cp` هتطلع ناقصة أو فاضية (اتجرّب:
الملف طلع 4 كيلوبايت والقاعدة الأصلية فيها كل الفواتير). استخدم `VACUUM INTO` أو وقّف السيرفر الأول.

## ٥) فحص الصحة بعد النشر

| فحص | الأمر | المتوقع |
| --- | --- | --- |
| السيرفر | `curl -s .../api/health` | `{"ok":true,...}` |
| الأصناف القديمة | `curl -s ".../api/products?limit=5"` | `{"count":5,"products":[...]}` |
| الأصناف الجديدة | `curl -s ".../api/products?page=1&per_page=5"` | فيه `page` و`pages` و`total_count` |
| snapshot | `curl -s ".../api/products?snapshot=1"` | فيه `server_time` و`full:true` |
| باركود | `curl -s .../api/products/barcode/6221001000019` | `{"product":{...}}` |
| الفواتير | `curl -s ".../api/invoices?range=today"` | فيه `invoices` و`total_count` |
| حالة النظام (ورا auth) | `curl -s -u user:pass .../api/admin/health` | فيه `db` و`mount` و`boot_count` و`uptime_seconds` |

## ٦) متغيرات البيئة المهمة

| المتغير | القيمة | الغرض |
| --- | --- | --- |
| `POS_DB` | `/var/data/pos.db` | ملف الداتابيز على القرص الدائم |
| `POS_AUTH` | `user:pass` | حماية الموقع بـBasic auth (مش في الريبو) |
| `POS_AUTH_MAX_ATTEMPTS` | `5` (افتراضي) | محاولات Basic auth الغلط المسموحة لكل IP ولكل بيانات اعتماد قبل القفل |
| `POS_AUTH_LOCKOUT_SECONDS` | `900` (افتراضي) | مدة القفل بالثواني — الرد 429 مع `retry-after`، وكلمة السر الصح لسه بتعدي |
| `TZ` | `Africa/Cairo` | **مش بيقراه الكود.** حدود اليوم والوردية والتقارير مثبتة على `Africa/Cairo` في `src/time.mjs`؛ لو محتاج توقيت تاني غيّره من هناك |
| `SNAPSHOT_MAX_ROWS` | `20000` (افتراضي) | سقف ردّ الـsnapshot؛ فوقه 413 وكود `snapshot_too_large` |
| `NODE_ENV` | `production` | بيقفل الزرع العادي وبيفشل بصوت عالي لو القاعدة فاضية، إلا زرع الديمو مع `POS_DEMO=1` |
| `POS_DATA_DIR` | `/var/data` (افتراضي) | مسار القرص الدائم اللي بيتقارن بيه `POS_DB` في اللوج |
| `POS_ALLOW_EPHEMERAL` | مش متظبط | لو `1` بيسمح بالتشغيل على مساحة مؤقتة (نفس جهاز الجذر في `st_dev`)، للتطوير والاختبار بس، وممنوع في الإنتاج |
| `SEED_ON_EMPTY` | مش متظبط | لازم `1` عشان يزرع المحل التجريبي، ومرفوض في الإنتاج |

## ٧) الزرع والقرص — مهم

- **الزرع العادي مش تلقائي**: لو القاعدة فاضية في الإنتاج ومن غير `POS_DEMO=1`، السيرفر **مش بيشتغل** وبيطبع خطأ واضح
  (`db_empty_seed_not_allowed`). ده بقصد: قبل كده كان بيملا ٧٠ صنف بصمت، وده اللي خلّى فواتير حقيقية
  تختفي من غير ما حد ياخد باله. الاستثناء الوحيد `POS_DEMO=1`: بيزرع كتالوج الديمو لو مفيش منتجات، ولا يعيد الزرع أو يمسح بيانات لو المنتجات موجودة.
- **`SEED_ON_EMPTY` لأول إقلاع واحد بس، وبعدين يتشال:**
  1. ظبط `SEED_ON_EMPTY=1` واعمل ديبلوي.
  2. اتأكد إن اللوج قال `تم تجهيز محل تجريبي: 70 صنف` و`المسار جوّاه ✅`.
  3. **شيل المتغير** من إعدادات الخدمة واعمل ديبلوي تاني.
  لو سيبته، أي قرص يتمسح مستقبلاً هيعيد الزرع في صمت — وده بالظبط العطل الأصلي. وطالما هو متظبط على
  قاعدة فيها داتا، اللوج بيحذّر في كل إقلاع.
- فحص `st_dev` (رفض المسار غير الدائم) هو **خط الدفاع التاني**، مش الأول: بيمنع التشغيل على مساحة مؤقتة،
  لكنه مبيقدرش يعرف إن قرص دائم اتمسح واتعمل جديد.
- في التطوير: `npm run start:dev` (بيظبط المتغيرات كلها لوحده). و`npm test` بيشغّل السويتين على قاعدة
  مؤقتة من غير أي إعداد يدوي.
- أول تشغيل حقيقي على السيرفر: ارفع نسخة القاعدة أو اعمل الأصناف يدويًا، متعتمدش على الزرع.
- اللوج بيقولك على طول الداتا فين:
  ```
  قاعدة البيانات: /var/data/pos.db
  القرص الدائم:   /var/data — المسار جوّاه ✅
  ```
  ولو المسار برّه القرص، بيطلع تحذير: `⚠️ الداتا مش على القرص الدائم …`. لو شفت التحذير ده في الإنتاج،
  معناها إن كل فاتورة بتتكتب في مكان بيتمسح مع أي إعادة نشر.

## ٨) لو الداتا ضاعت على السيرفر — نقطة الاسترجاع

لو حصل ومسح/إعادة إنشاء للقرص، **الداتا اللي كانت على السيرفر ضاعت خلاص** ومفيش طريقة ترجعها من الريبو.
اللي ينفع يتعمل وقتها، بالترتيب:

1. **ممنوع** أي حد يمسح بيانات المتصفح أو يعمل «Clear site data» أو يعيد تثبيت الكاشير على الأجهزة.
   الأجهزة اللي فيها فواتير لسه ما اتزامنتش (outbox) هي المصدر الوحيد الباقي — مسح الكاش معناه ضياع نهائي.
2. قبل أي تشغيل جديد، خد نسخة من `localStorage` على كل جهاز كاشير
   (المفاتيح `pos.outbox.v1` و`pos.products.v1`) — من DevTools → Application → Local Storage،
   أو `copy(JSON.stringify(localStorage))` في الكونسول، واحفظها في ملف.
3. بعد ما القرص يتظبط، أعد تشغيل الخدمة وشوف اللوج: لازم يقول `المسار جوّاه ✅` وعدد الصفوف.
4. الفواتير اللي في الـoutbox اترفعها بالتشغيل العادي (بتتزامن لوحدها لما النت يرجع).

**تحذير محاسبي:** أرقام الفواتير بتبدأ من ١ تاني بعد التصفير، يعني الفاتورة رقم 5 بعد الضياع مش هي
نفس الفاتورة رقم 5 اللي كانت قبله. ومنع التكرار بالـ`client_uuid` اللي كان على السيرفر اتمسح برضه،
فأي فاتورة قديمة تتحاول تتزامن تاني هتتسجل كفاتورة جديدة. راجع الوردية والتقرير قبل ما تعتمد أي أرقام.

- `POS_DEMO`
- `POS_DEMO_RESET_HOURS`
- `POS_COMMIT`
- `RENDER_GIT_COMMIT`
- `POS_BUILD_AT`
- `POS_BACKUP_DIR`
- `POS_BACKUP_KEEP`
- `POS_ADMIN_USER`
- `POS_ADMIN_PASSWORD`
- `POS_REQUIRE_AUTH`



| Variable | Notes |
| --- | --- |
| `POS_DEMO` | demo mode; `1` seeds the demo catalogue only when there are no products |
| `POS_DEMO_RESET_HOURS` | demo reset interval |
| `POS_COMMIT` | deployed commit |
| `RENDER_GIT_COMMIT` | Render commit |
| `POS_BUILD_AT` | build time |
| `POS_BACKUP_DIR` | backup directory |
| `POS_BACKUP_KEEP` | backups to keep |
| `POS_ADMIN_USER` | admin user |
| `POS_ADMIN_PASSWORD` | admin password |
| `POS_REQUIRE_AUTH` | require auth |
