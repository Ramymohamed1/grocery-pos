// ============================================================================
//  المصادقة والصلاحيات — مستخدمين حقيقيين بكلمات سر مشفّرة، وجلسات، وسجل تدقيق.
//  مفيش مكتبات خارجية: كل حاجة على node:crypto و node:sqlite.
// ============================================================================
import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

export const ROLES = ['cashier', 'manager'];

// scrypt: تكلفة معقولة لجهاز كاشير (ذاكرة 16 ميجا، ثانية تقريبًا على جهاز بطيء)
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
const SALT_BYTES = 16;

/** "scrypt$N$r$p$salt$hash" — التكلفة محفوظة مع الهاش عشان نقدر نزوّدها بعدين */
export function hashPassword(password) {
  const pw = String(password == null ? '' : password);
  if (pw.length < 8) throw new Error('password_too_short');
  if (pw.length > 200) throw new Error('password_too_long');
  const salt = randomBytes(SALT_BYTES);
  const hash = scryptSync(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

/** مقارنة بوقت ثابت — مش === على نص */
export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  let salt, expected;
  try {
    salt = Buffer.from(parts[4], 'base64');
    expected = Buffer.from(parts[5], 'base64');
  } catch { return false; }
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  let actual;
  try {
    actual = scryptSync(String(password == null ? '' : password), salt, expected.length, { N, r, p });
  } catch { return false; }
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

// ------------------------------------------------------------------ sessions --
const SESSION_TTL_MS = 12 * 3600 * 1000;      // وردية طويلة
const SESSION_MAX_AGE_S = Math.floor(SESSION_TTL_MS / 1000);

/** التوكن بيتحفظ في القاعدة كـhash — لو النسخة الاحتياطية اتسرّبت مش بيتعمل بيها دخول */
export function hashToken(token) {
  return createHash('sha256').update(String(token)).digest('hex');
}

export function newSessionToken() {
  return randomBytes(32).toString('base64url');
}

export function createSession(db, userId) {
  const token = newSessionToken();
  const now = Date.now();
  db.prepare(`INSERT INTO sessions (token_hash, user_id, created_at, last_seen_at, expires_at)
              VALUES (?,?,?,?,?)`).run(
    hashToken(token), userId, new Date(now).toISOString(), new Date(now).toISOString(),
    new Date(now + SESSION_TTL_MS).toISOString());
  return { token, maxAgeSeconds: SESSION_MAX_AGE_S, expiresAt: new Date(now + SESSION_TTL_MS).toISOString() };
}

export function sessionUser(db, token) {
  if (!token) return null;
  const row = db.prepare(`SELECT s.token_hash, s.expires_at, u.id, u.username, u.display_name, u.role, u.is_active
                            FROM sessions s JOIN users u ON u.id = s.user_id
                           WHERE s.token_hash = ?`).get(hashToken(token));
  if (!row) return null;
  if (!row.is_active) return null;
  if (Date.parse(row.expires_at) <= Date.now()) return null;
  db.prepare('UPDATE sessions SET last_seen_at = ? WHERE token_hash = ?')
    .run(new Date().toISOString(), row.token_hash);
  return { id: row.id, username: row.username, display_name: row.display_name, role: row.role };
}

export function destroySession(db, token) {
  if (!token) return;
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

export function purgeExpiredSessions(db) {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(new Date().toISOString());
}

// --------------------------------------------------------------- permissions --
/**
 * كل مسار بيعلن الصلاحية اللي محتاجها. الكاشير بيبيع ويرتجع ويسجل عملاء؛
 * المدير بس هو اللي بيلمس الأصناف والأسعار والإعدادات والتقارير وإقفال الوردية.
 */
export const PERMISSIONS = {
  read: ['cashier', 'manager'],
  sell: ['cashier', 'manager'],
  // الجرد: الكاشير يبدأ الجلسة ويعدّ ويحفظ، والمدير بس يعتمد أو يلغي
  // أو يصدّر تقرير فيه أسعار شراء.
  inventory_count: ['cashier', 'manager'],
  inventory_manage: ['manager'],
  manage: ['manager'],
  audit: ['manager'],
};

export function roleCan(role, permission) {
  const allowed = PERMISSIONS[permission];
  return Array.isArray(allowed) && allowed.includes(role);
}

// --------------------------------------------------------------- login guard --
const attempts = new Map();   // username -> { count, first_at, locked_until }
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_MS = 5 * 60 * 1000;

export function loginBlocked(username) {
  const key = String(username || '').toLowerCase();
  const rec = attempts.get(key);
  if (!rec) return 0;
  if (rec.locked_until && rec.locked_until > Date.now()) return Math.ceil((rec.locked_until - Date.now()) / 1000);
  if (rec.locked_until && rec.locked_until <= Date.now()) { attempts.delete(key); return 0; }
  if (Date.now() - rec.first_at > WINDOW_MS) { attempts.delete(key); return 0; }
  return 0;
}

export function noteLoginFailure(username) {
  const key = String(username || '').toLowerCase();
  const rec = attempts.get(key) || { count: 0, first_at: Date.now(), locked_until: 0 };
  if (Date.now() - rec.first_at > WINDOW_MS) { rec.count = 0; rec.first_at = Date.now(); }
  rec.count += 1;
  if (rec.count >= MAX_FAILS) rec.locked_until = Date.now() + LOCK_MS;
  attempts.set(key, rec);
  return rec.count;
}

export function clearLoginFailures(username) {
  attempts.delete(String(username || '').toLowerCase());
}

// -------------------------------------------------------------------- audit --
export function audit(db, { user, action, entity = null, entityId = null, details = null, ip = null }) {
  db.prepare(`INSERT INTO audit_log (at, user_id, username, role, action, entity, entity_id, details, ip)
              VALUES (?,?,?,?,?,?,?,?,?)`).run(
    new Date().toISOString(),
    user ? user.id : null,
    user ? user.username : null,
    user ? user.role : null,
    String(action).slice(0, 60),
    entity == null ? null : String(entity).slice(0, 40),
    entityId == null ? null : String(entityId).slice(0, 60),
    details == null ? null : JSON.stringify(details).slice(0, 2000),
    ip == null ? null : String(ip).slice(0, 60));
}
