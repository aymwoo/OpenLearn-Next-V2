import crypto from 'node:crypto';

/**
 * 私有媒资（视频 / 音频）短时播放令牌。
 *
 * 背景：沙箱 iframe 是 opaque origin、`credentialless`，向 `<video src>` 发起的请求
 * 不携带会话 Cookie，不能走 `requireAuth`。与课件 token 同思路（HMAC 签名、短 TTL），
 * 但**独立密钥与独立格式**，不改变既有 `?ct=` 课件 token 语义：
 *
 *   `m1.<base64url(JSON claims)>.<hmac-sha256("m1.<payload>")>`
 *
 * claims 只放短键：`a`(assetId) / `u`(viewerId) / `l`(lessonId?) / `e`(exp)。
 * token 是 bearer 凭证：拿到即可在有效期内播放；若请求同时带 Cookie，服务端还会
 * 校验 Cookie 身份与 `u` 一致，防止已登录用户拿别人的 token 串号读取。
 */

const SECRET = crypto.randomBytes(32);
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_TTL_MS = 60 * 60 * 1000;
const MIN_TTL_MS = 60 * 1000;
const TOKEN_PREFIX = 'm1';

export interface MediaTokenClaims {
  assetId: string;
  /** 令牌签发对象（会话 userId / studentId）。 */
  viewerId: string;
  lessonId?: string;
  exp: number;
}

export interface MintMediaTokenOptions {
  ttlMs?: number;
  lessonId?: string;
}

function sign(payload: string): string {
  return crypto.createHmac('sha256', SECRET).update(`${TOKEN_PREFIX}.${payload}`).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function mintMediaToken(
  assetId: string,
  viewerId: string,
  options: MintMediaTokenOptions = {},
): { token: string; expiresAt: number; ttlSeconds: number } {
  if (!assetId || !viewerId) {
    throw new Error('mintMediaToken requires assetId and viewerId');
  }
  const requested = typeof options.ttlMs === 'number' ? options.ttlMs : DEFAULT_TTL_MS;
  const ttlMs = Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, requested));
  const exp = Date.now() + ttlMs;
  const compact: Record<string, unknown> = { a: assetId, u: viewerId, e: exp };
  if (options.lessonId) compact.l = options.lessonId;
  const payload = Buffer.from(JSON.stringify(compact), 'utf8').toString('base64url');
  return { token: `${TOKEN_PREFIX}.${payload}.${sign(payload)}`, expiresAt: exp, ttlSeconds: Math.round(ttlMs / 1000) };
}

/** 验签 + 校验 assetId 绑定 + 有效期；任何不一致返回 null。 */
export function verifyMediaTokenClaims(assetId: string, token: string | undefined | null): MediaTokenClaims | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX) return null;
  const [, payload, signature] = parts;
  if (!safeEqual(signature, sign(payload))) return null;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const boundAssetId = typeof parsed.a === 'string' ? parsed.a : '';
  const viewerId = typeof parsed.u === 'string' ? parsed.u : '';
  const exp = typeof parsed.e === 'number' ? parsed.e : Number.NaN;
  if (!boundAssetId || !viewerId || !Number.isFinite(exp)) return null;
  if (boundAssetId !== assetId) return null;
  if (exp < Date.now()) return null;
  return {
    assetId: boundAssetId,
    viewerId,
    lessonId: typeof parsed.l === 'string' && parsed.l ? parsed.l : undefined,
    exp,
  };
}

/** 从 `OPENLEARN_MEDIA_TOKEN_TTL_SEC` 读取 TTL（秒），默认 600s，钳制在 60–3600s。 */
export function resolveMediaTokenTtlMs(): number {
  const raw = Number(process.env.OPENLEARN_MEDIA_TOKEN_TTL_SEC);
  if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_TTL_MS;
  return Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, raw * 1000));
}
