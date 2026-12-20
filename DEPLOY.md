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

لو `sqlite3` مش موجود في الـShell، استخدم نسخة Node:

```bash
node -e "const{DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('/var/data/pos.db');d.exec(\"VACUUM INTO '/var/data/backups/pos-'||Date.now()||'.db'\");console.log('ok')"
```

## ٥) فحص الصحة بعد النشر

| فحص | الأمر | المتوقع |
| --- | --- | --- |
| السيرفر | `curl -s .../api/health` | `{"ok":true,...}` |
| الأصناف القديمة | `curl -s ".../api/products?limit=5"` | `{"count":5,"products":[...]}` |
| الأصناف الجديدة | `curl -s ".../api/products?page=1&per_page=5"` | فيه `page` و`pages` و`total_count` |
| snapshot | `curl -s ".../api/products?snapshot=1"` | فيه `server_time` و`full:true` |
| باركود | `curl -s .../api/products/barcode/6221001000019` | `{"product":{...}}` |
| الفواتير | `curl -s ".../api/invoices?range=today"` | فيه `invoices` و`total_count` |

## ٦) متغيرات البيئة المهمة

| المتغير | القيمة | الغرض |
| --- | --- | --- |
| `POS_DB` | `/var/data/pos.db` | ملف الداتابيز على القرص الدائم |
| `POS_AUTH` | `user:pass` | حماية الموقع بـBasic auth (مش في الريبو) |
| `TZ` | `Africa/Cairo` | توقيت الوردية والتقارير |
| `SNAPSHOT_MAX_ROWS` | `20000` (افتراضي) | سقف ردّ الـsnapshot؛ فوقه 413 وكود `snapshot_too_large` |
| `NODE_ENV` | `production` | بيقفل الزرع التلقائي وبيفشل بصوت عالي لو القاعدة فاضية |
| `POS_DATA_DIR` | `/var/data` (افتراضي) | مسار القرص الدائم اللي بيتقارن بيه `POS_DB` في اللوج |
| `SEED_ON_EMPTY` | مش متظبط | لازم `1` عشان يزرع المحل التجريبي، ومرفوض في الإنتاج |

## ٧) الزرع والقرص — مهم

- **الزرع مش تلقائي**: لو القاعدة فاضية في الإنتاج، السيرفر **مش بيشتغل** وبيطبع خطأ واضح.
  ده بقصد: قبل كده كان بيملا ٧٠ صنف بصمت، وده اللي خلّى فواتير حقيقية تختفي من غير ما حد ياخد باله.
- في التطوير: `npm run start:dev` (بيظبط `SEED_ON_EMPTY=1`).
- أول تشغيل حقيقي على السيرفر: ارفع نسخة القاعدة أو اعمل الأصناف يدويًا، متعتمدش على الزرع.
- اللوج بيقولك على طول الداتا فين:
  ```
  قاعدة البيانات: /var/data/pos.db
  القرص الدائم:   /var/data — المسار جوّاه ✅
  ```
  ولو المسار برّه القرص، بيطلع تحذير: `⚠️ الداتا مش على القرص الدائم …`. لو شفت التحذير ده في الإنتاج،
  معناها إن كل فاتورة بتتكتب في مكان بيتمسح مع أي إعادة نشر.
