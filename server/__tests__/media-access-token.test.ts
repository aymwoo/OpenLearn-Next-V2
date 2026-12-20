/**
 * @vitest-environment node
 *
 * 私有媒资 token 的纯单元契约：绑定 assetId / 查看者 / 过期，篡改即失效。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mintMediaToken, resolveMediaTokenTtlMs, verifyMediaTokenClaims } from '../utils/media-access.js';

describe('media-access token', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-20T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('绑定 assetId + 查看者并在有效期内通过', () => {
    const { token, expiresAt, ttlSeconds } = mintMediaToken('asset-1', 'student-1', {
      ttlMs: 5 * 60 * 1000,
      lessonId: 'lesson-1',
    });
    expect(ttlSeconds).toBe(300);
    expect(expiresAt).toBe(Date.now() + 5 * 60 * 1000);

    const claims = verifyMediaTokenClaims('asset-1', token);
    expect(claims).toEqual({
      assetId: 'asset-1',
      viewerId: 'student-1',
      lessonId: 'lesson-1',
      exp: expiresAt,
    });
  });

  it('过期后拒绝', () => {
    const { token } = mintMediaToken('asset-1', 'student-1', { ttlMs: 60 * 1000 });
    vi.setSystemTime(Date.now() + 60 * 1000 + 1);
    expect(verifyMediaTokenClaims('asset-1', token)).toBeNull();
  });

  it('篡改 payload 或签名后拒绝', () => {
    const { token } = mintMediaToken('asset-1', 'student-1');
    const [prefix, payload, signature] = token.split('.');
    const forgedPayload = Buffer.from(
      JSON.stringify({ a: 'asset-2', u: 'student-1', e: Date.now() + 999999 }),
    ).toString('base64url');
    expect(verifyMediaTokenClaims('asset-2', `${prefix}.${forgedPayload}.${signature}`)).toBeNull();
    const flipped = (signature[0] === 'A' ? 'B' : 'A') + signature.slice(1);
    expect(verifyMediaTokenClaims('asset-1', `${prefix}.${payload}.${flipped}`)).toBeNull();
  });

  it('跨资产复用拒绝', () => {
    const { token } = mintMediaToken('asset-1', 'student-1');
    expect(verifyMediaTokenClaims('asset-2', token)).toBeNull();
  });

  it('TTL 从环境变量读取并钳制在 60–3600 秒', () => {
    const prev = process.env.OPENLEARN_MEDIA_TOKEN_TTL_SEC;
    try {
      process.env.OPENLEARN_MEDIA_TOKEN_TTL_SEC = '10';
      expect(resolveMediaTokenTtlMs()).toBe(60_000);
      process.env.OPENLEARN_MEDIA_TOKEN_TTL_SEC = '9999';
      expect(resolveMediaTokenTtlMs()).toBe(3_600_000);
    } finally {
      if (prev === undefined) delete process.env.OPENLEARN_MEDIA_TOKEN_TTL_SEC;
      else process.env.OPENLEARN_MEDIA_TOKEN_TTL_SEC = prev;
    }
  });
});
