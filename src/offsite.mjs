// ============================================================================
//  نسخة برّه الجهاز — S3-compatible، من غير أي مكتبة خارجية.
//  بيشتغل مع أي مزوّد بيدعم S3 (Cloudflare R2, Backblaze B2, AWS, MinIO)
//  عن طريق أربع متغيرات بيئة، ومفيش أي كود بيتغير لما تختار مزوّد.
//
//    POS_S3_ENDPOINT   https://<account>.r2.cloudflarestorage.com  (أو B2/S3/MinIO)
//    POS_S3_BUCKET     اسم الجراب
//    POS_S3_KEY        Access Key ID
//    POS_S3_SECRET     Secret Access Key
//    POS_S3_REGION     اختياري (افتراضي auto — R2 بيقبلها)
//    POS_S3_PREFIX     اختياري (افتراضي backups/)
//    POS_S3_PATH_STYLE اختياري (افتراضي 1: /bucket/key؛ خليه 0 لو المزوّد عايز virtual-host)
//
//  لو المتغيرات مش موجودة، الرفع بيتحوّل لـ no-op مع تحذير واضح مرة واحدة —
//  النسخ المحلي بيفضل شغال عادي.
// ============================================================================
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const sha256hex = (b) => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

export function offsiteConfig(env = process.env) {
  const endpoint = (env.POS_S3_ENDPOINT || '').trim().replace(/\/+$/, '');
  const bucket = (env.POS_S3_BUCKET || '').trim();
  const key = (env.POS_S3_KEY || '').trim();
  const secret = (env.POS_S3_SECRET || '').trim();
  const missing = [
    ['POS_S3_ENDPOINT', endpoint], ['POS_S3_BUCKET', bucket],
    ['POS_S3_KEY', key], ['POS_S3_SECRET', secret],
  ].filter(([, v]) => !v).map(([k]) => k);
  return {
    configured: missing.length === 0,
    missing,
    endpoint, bucket, key, secret,
    region: (env.POS_S3_REGION || 'auto').trim(),
    prefix: (env.POS_S3_PREFIX != null ? env.POS_S3_PREFIX : 'backups/').trim(),
    pathStyle: (env.POS_S3_PATH_STYLE || '1') !== '0',
  };
}

/** توقيع AWS SigV4 لطلب PUT — نفس الخطوات لأي مزوّد متوافق */
export function signPut({ method = 'PUT', url, region, service = 's3', accessKey, secretKey, payloadHash, date = new Date() }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, ''); // YYYYMMDDTHHMMSSZ
  const day = amzDate.slice(0, 8);
  const canonicalUri = u.pathname.split('/').map((seg) => encodeURIComponent(decodeURIComponent(seg))).join('/') || '/';
  const canonicalQuery = [...u.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join('&');
  const canonicalHeaders = `host:${u.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signedHeaders = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = [method, canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256hex(Buffer.from(canonicalRequest, 'utf8'))].join('\n');
  let k = hmac('AWS4' + secretKey, day);
  k = hmac(k, region); k = hmac(k, service); k = hmac(k, 'aws4_request');
  const signature = crypto.createHmac('sha256', k).update(stringToSign).digest('hex');
  return {
    amzDate,
    headers: {
      host: u.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    },
    canonicalRequest,
    signature,
  };
}

function objectUrl(cfg, name) {
  const keyPath = (cfg.prefix ? cfg.prefix.replace(/^\/+/, '') : '') + name;
  const enc = keyPath.split('/').map(encodeURIComponent).join('/');
  return cfg.pathStyle ? `${cfg.endpoint}/${cfg.bucket}/${enc}` : `${cfg.endpoint.replace('://', `://${cfg.bucket}.`)}/${enc}`;
}

/**
 * يرفع ملف النسخة. بيرجع {ok, skipped, reason, bytes, key} — ومش بيرمي استثناء
 * عشان فشل الرفع ميكسرش النسخة المحلية اللي اتعملت خلاص.
 */
export async function uploadBackup(filePath, { env = process.env, timeoutMs = 20000 } = {}) {
  const cfg = offsiteConfig(env);
  if (!cfg.configured) {
    return { ok: false, skipped: true, reason: `مفيش إعداد: ${cfg.missing.join(', ')}` };
  }
  const body = fs.readFileSync(filePath);
  const payloadHash = sha256hex(body);
  const url = objectUrl(cfg, path.basename(filePath));
  const signed = signPut({ url, region: cfg.region, accessKey: cfg.key, secretKey: cfg.secret, payloadHash });
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'PUT',
      headers: { ...signed.headers, 'content-type': 'application/vnd.sqlite3', 'content-length': String(body.length) },
      body,
      signal: ctrl.signal,
    });
    const text = await res.text().catch(() => '');
    if (!res.ok) return { ok: false, reason: `HTTP ${res.status} ${text.slice(0, 200)}`, key: url };
    return { ok: true, bytes: body.length, key: url, sha256: payloadHash };
  } catch (err) {
    return { ok: false, reason: String(err && err.message).slice(0, 200), key: url };
  } finally {
    clearTimeout(timer);
  }
}
