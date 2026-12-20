import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import {
  extensionOf,
  isInlineSafeContentType,
  resolveContentType,
} from '../../packages/core/assignment/file-preview-policy.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';
import { currentLessonViewer } from '../../packages/core/di/lesson-viewer.js';
import { canSeeLesson } from '../../packages/core/di/lesson-visibility.js';
import type { ServerContext } from '../context.js';
import { getCookieToken, getValidSession } from '../middleware/auth.js';
import { requireScopedAuth } from '../middleware/data-scope.js';
import { authorizeClass } from '../services/class-access.js';
import { canUserAccessAssignmentFile } from '../services/assignment-service.js';
import {
  BUILTIN_LAYOUT_SCHEMES,
  FileNotFoundError,
  FileStorageConfigError,
  LayoutValidationError,
  getFileStorageService,
  type FileAssetWithBlob,
  type FileLayoutScheme,
} from '../services/file-storage/index.js';
import { sendSafeError } from '../utils/error-handler.js';
import { BLOCKED_EXTENSIONS, VIDEO_UPLOAD_MIME, validateVideoMagicBytes } from '../utils/upload.js';
import { mintMediaToken, resolveMediaTokenTtlMs, verifyMediaTokenClaims } from '../utils/media-access.js';

const EXTRA_SAFE_MEDIA_TYPES: Readonly<Record<string, string>> = Object.freeze({
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
});

function resolveSafeServeContentType(originalName: string): { contentType: string; isMedia: boolean } {
  const mapped = resolveContentType(originalName);
  if (mapped !== 'application/octet-stream') {
    return { contentType: mapped, isMedia: false };
  }
  const ext = extensionOf(originalName);
  const media = EXTRA_SAFE_MEDIA_TYPES[ext];
  if (media) {
    return { contentType: media, isMedia: true };
  }
  return { contentType: 'application/octet-stream', isMedia: false };
}

function buildContentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const safeBase = path.basename(String(filename || 'download')).replace(/[\r\n"]/g, '_') || 'download';
  const asciiFallback = safeBase.replace(/[^\x20-\x7e]/g, '_') || 'download';
  const encoded = encodeURIComponent(safeBase);
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

interface ByteRange {
  start: number;
  end: number;
}

/**
 * 解析单段 `Range: bytes=...`。
 *
 * 只支持单段（视频播放器通用形态）：多段 / 语法不合法一律忽略，按完整响应返回，
 * 避免把「解析失败」误判成「范围不可满足」。`bytes=-N` 按 RFC 9110 解释为尾部 N 字节。
 */
function parseRangeHeader(header: string | undefined, size: number): { range?: ByteRange; unsatisfiable?: boolean } {
  if (!header) return {};
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim());
  if (!match) return {};
  const [, rawStart, rawEnd] = match;
  if (rawStart === '' && rawEnd === '') return {};
  if (size <= 0) return { unsatisfiable: true };

  let start: number;
  let end: number;
  if (rawStart === '') {
    const suffixLength = Number(rawEnd);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return { unsatisfiable: true };
    start = Math.max(0, size - suffixLength);
    end = size - 1;
  } else {
    start = Number(rawStart);
    if (!Number.isFinite(start) || start >= size) return { unsatisfiable: true };
    end = rawEnd === '' ? size - 1 : Math.min(Number(rawEnd), size - 1);
    if (!Number.isFinite(end) || end < start) return { unsatisfiable: true };
  }
  return { range: { start, end } };
}

function authorizeAssignmentAsset(
  asset: FileAssetWithBlob,
  session: NonNullable<ReturnType<typeof getValidSession>>,
): boolean {
  if (session.role === 'administrator') return true;
  const db = kernelContainer.db;
  const linked = db
    .prepare('SELECT id, assignment_id, student_id FROM plugin_assignment_files WHERE asset_id = ? LIMIT 1')
    .get(asset.id) as { id: string; assignment_id: string; student_id: string } | undefined;

  if (linked) {
    const assignment = db
      .prepare('SELECT id, class_id FROM plugin_assignments WHERE id = ?')
      .get(linked.assignment_id) as { id: string; class_id: string | null } | undefined;

    const isPrivileged =
      session.role === 'teacher' &&
      (!assignment?.class_id || authorizeClass(db, session, assignment.class_id, 'staff').ok);

    return canUserAccessAssignmentFile(
      db,
      linked.assignment_id,
      linked.id,
      linked.student_id,
      session.userId ?? null,
      isPrivileged,
    );
  }

  // Fallback for direct assignment-scoped assets not attached to plugin_assignment_files
  if (session.role === 'teacher') {
    const classId = typeof asset.metadata?.classId === 'string' ? asset.metadata.classId : null;
    return classId ? authorizeClass(db, session, classId, 'staff').ok : true;
  }
  return asset.authorId === session.userId;
}

/**
 * 题库私有图片（Issue IL01UJ）：图片本体按题主存 file_assets(access_scope='question')，
 * 谁能读由「题主 / 管理员 / school 题目教师 / 被布置试卷的学生」四类关系决定。
 */
function authorizeQuestionAsset(
  asset: FileAssetWithBlob,
  session: NonNullable<ReturnType<typeof getValidSession>>,
): boolean {
  if (session.role === 'administrator') return true;
  if (session.userId && asset.authorId === session.userId) return true;

  const db = kernelContainer.db;
  const links = db
    .prepare('SELECT bank_item_id, assessment_id FROM question_asset_links WHERE asset_id = ?')
    .all(asset.id) as Array<{ bank_item_id: string | null; assessment_id: string | null }>;

  for (const link of links) {
    if (link.bank_item_id) {
      const item = db
        .prepare('SELECT owner_id, visibility FROM question_bank_items WHERE id = ?')
        .get(link.bank_item_id) as { owner_id: string; visibility: string | null } | undefined;
      if (item?.owner_id === session.userId) return true;
      // 与 getBankItem 的共享口径一致：school 题目同实例教师可读。
      if (item?.visibility === 'school' && session.role === 'teacher') return true;
    }
    if (link.assessment_id) {
      const assessment = db.prepare('SELECT owner_id FROM assessments WHERE id = ?').get(link.assessment_id) as
        { owner_id: string } | undefined;
      if (assessment?.owner_id === session.userId) return true;
      const assignments = db
        .prepare('SELECT class_id FROM assessment_assignments WHERE assessment_id = ?')
        .all(link.assessment_id) as Array<{ class_id: string }>;
      for (const assignment of assignments) {
        if (authorizeClass(db, session, assignment.class_id, 'member').ok) return true;
      }
    }
  }
  return false;
}

function authorizeAssetForSession(
  asset: FileAssetWithBlob,
  session: NonNullable<ReturnType<typeof getValidSession>>,
): boolean {
  if (asset.accessScope === 'assignment') return authorizeAssignmentAsset(asset, session);
  if (asset.accessScope === 'question') return authorizeQuestionAsset(asset, session);
  return true;
}

function sessionFromRequest(req: Request): ReturnType<typeof getValidSession> {
  const token = getCookieToken(req);
  return token ? getValidSession(token) : null;
}

/** 视频上传上限（MB）：`OPENLEARN_VIDEO_MAX_MB`，默认 512MB，钳制 1–4096。 */
function resolveVideoMaxBytes(): number {
  const raw = Number(process.env.OPENLEARN_VIDEO_MAX_MB);
  const mb = Number.isFinite(raw) && raw > 0 ? Math.min(4096, Math.max(1, raw)) : 512;
  return mb * 1024 * 1024;
}

interface MediaAccessViewer {
  userId: string;
  studentId?: string;
  username?: string;
  role?: string;
}

function mediaError(status: number, code: string, message: string): Error & { status: number; code: string } {
  const err = new Error(message) as Error & { status: number; code: string };
  err.status = status;
  err.code = code;
  return err;
}

/**
 * 为「当前查看者」签发私有媒资播放凭证。
 *
 * HTTP 端与平台命令共用：查看者身份由调用方从会话 / LessonViewer 派生，
 * 请求参数里没有 userId，插件无法代他人取 token。
 */
export function issueMediaAccess(
  asset: FileAssetWithBlob,
  viewer: MediaAccessViewer,
  requestedLessonId?: string | null,
): {
  assetId: string;
  url: string;
  token: string | null;
  expiresAt: number | null;
  ttlSeconds: number | null;
  refreshCommand: string;
} {
  const viewerId = viewer.userId || viewer.studentId || '';
  if (!viewerId) throw mediaError(401, 'MEDIA_VIEWER_REQUIRED', 'Authentication required');

  const isVideo = asset.mime.toLowerCase().startsWith('video/');
  if (!isVideo) throw mediaError(400, 'MEDIA_NOT_VIDEO', 'Asset is not a video');

  if (asset.accessScope === 'public') {
    return {
      assetId: asset.id,
      url: `/api/files/${asset.id}`,
      token: null,
      expiresAt: null,
      ttlSeconds: null,
      refreshCommand: 'xuean.media_token.issue',
    };
  }
  if (asset.accessScope !== 'authenticated') {
    throw mediaError(403, 'MEDIA_SCOPE_UNSUPPORTED', 'Media token is only supported for private assets');
  }

  const lessonScope = asset.lessonId ?? (requestedLessonId || undefined);
  if (asset.lessonId && requestedLessonId && asset.lessonId !== requestedLessonId) {
    throw mediaError(403, 'MEDIA_LESSON_MISMATCH', 'Asset does not belong to the requested lesson');
  }
  if (lessonScope && !canSeeLesson(kernelContainer.db, viewer as Parameters<typeof canSeeLesson>[1], lessonScope)) {
    throw mediaError(403, 'MEDIA_LESSON_FORBIDDEN', 'Cannot access media outside your lessons');
  }

  const minted = mintMediaToken(asset.id, viewerId, {
    ttlMs: resolveMediaTokenTtlMs(),
    lessonId: lessonScope,
  });
  return {
    assetId: asset.id,
    url: `/api/files/${asset.id}?mt=${encodeURIComponent(minted.token)}`,
    token: minted.token,
    expiresAt: minted.expiresAt,
    ttlSeconds: minted.ttlSeconds,
    refreshCommand: 'xuean.media_token.issue',
  };
}

function discardVideoUpload(out: fs.WriteStream, tmpPath: string): Promise<void> {
  return new Promise((resolve) => {
    const remove = () => {
      fs.rmSync(tmpPath, { force: true });
      resolve();
    };
    if (out.closed) {
      remove();
      return;
    }
    out.once('close', remove);
    out.destroy();
  });
}

/**
 * 把原始请求体**流式落盘**（视频上传）。
 *
 * 不做 base64、不 `Buffer.concat`：任意时刻只有一个 chunk 在内存；
 * 同时增量计算 sha256，并保留前 64 字节给 magic bytes 校验。
 * 上限按实际收到的字节判定（不信任 Content-Length）。
 */
function streamVideoToTemp(
  req: Request,
  res: Response,
  maxBytes: number,
): Promise<{ filePath: string; sizeBytes: number; sha256: string; header: Buffer }> {
  return new Promise((resolve, reject) => {
    const filePath = path.join(os.tmpdir(), `openlearn-video-${crypto.randomUUID()}.tmp`);
    const out = fs.createWriteStream(filePath);
    const hash = crypto.createHash('sha256');
    let header = Buffer.alloc(0);
    let received = 0;
    let settled = false;

    const fail = (err: Error, after?: () => void) => {
      if (settled) return;
      settled = true;
      after?.();
      void discardVideoUpload(out, filePath).then(
        () => reject(err),
        () => reject(err),
      );
    };

    out.on('error', (err) => fail(err));

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      received += chunk.length;
      if (received > maxBytes) {
        fail(new Error('payload-too-large'), () => {
          res.status(413).json({
            success: false,
            error: `视频超过 ${Math.floor(maxBytes / 1024 / 1024)}MB 上限（OPENLEARN_VIDEO_MAX_MB 可配置）。`,
          });
        });
        return;
      }
      if (header.length < 64) {
        header = Buffer.concat([header, chunk.subarray(0, 64 - header.length)]);
      }
      hash.update(chunk);
      if (!out.write(chunk)) {
        req.pause();
        out.once('drain', () => req.resume());
      }
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      out.end(() => {
        if (received === 0) {
          void discardVideoUpload(out, filePath).then(
            () => reject(new Error('empty-body')),
            () => reject(new Error('empty-body')),
          );
          return;
        }
        resolve({ filePath, sizeBytes: received, sha256: hash.digest('hex'), header });
      });
    });

    req.on('aborted', () => fail(new Error('request-aborted')));
    req.on('error', (err) => fail(err));
  });
}

export async function serveFileAsset(req: Request, res: Response, asset: FileAssetWithBlob): Promise<void> {
  const mediaTokenParam = typeof req.query.mt === 'string' ? req.query.mt : undefined;
  let mediaClaims: ReturnType<typeof verifyMediaTokenClaims> = null;

  if (mediaTokenParam) {
    mediaClaims = verifyMediaTokenClaims(asset.id, mediaTokenParam);
    if (!mediaClaims) {
      res.status(401).json({ error: 'Invalid or expired media token' });
      return;
    }
    // 短时 token 只替代「private 媒体」的登录态，不绕过 assignment / question 的归属判定。
    if (asset.accessScope !== 'authenticated') {
      res.status(403).json({ error: 'Media token not applicable to this asset' });
      return;
    }
    if (asset.lessonId && mediaClaims.lessonId && asset.lessonId !== mediaClaims.lessonId) {
      res.status(403).json({ error: 'Media token lesson mismatch' });
      return;
    }
    // 已登录用户拿别人的 token 串号读取：拒绝。
    const cookieSession = sessionFromRequest(req);
    if (cookieSession && (cookieSession.userId || cookieSession.studentId) !== mediaClaims.viewerId) {
      res.status(403).json({ error: 'Media token does not belong to the current user' });
      return;
    }
  }

  if (!mediaClaims && asset.accessScope !== 'public') {
    const session = sessionFromRequest(req);
    if (!session) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    if (!authorizeAssetForSession(asset, session)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
  }

  const fileStorage = getFileStorageService();
  const etag = `"sha256-${asset.sha256}"`;
  if (asset.accessScope !== 'assignment' && req.headers['if-none-match'] === etag) {
    res.status(304).end();
    return;
  }

  // 媒体播放（视频/音频）依赖字节范围请求：如实返回 Accept-Ranges，并按 Range 走 206。
  const rangeResult = parseRangeHeader(req.headers.range, asset.sizeBytes);
  res.setHeader('Accept-Ranges', 'bytes');
  if (rangeResult.unsatisfiable) {
    res.setHeader('Content-Range', `bytes */${asset.sizeBytes}`);
    res.status(416).end();
    return;
  }
  const range = rangeResult.range;

  let opened: Awaited<ReturnType<typeof fileStorage.openReadStream>>;
  try {
    opened = await fileStorage.openReadStream(asset, range);
  } catch (err) {
    if (err instanceof FileNotFoundError) {
      res.status(404).json({ error: 'File not found' });
      return;
    }
    throw err;
  }

  const extraHeaders = await fileStorage.runBeforeServe(asset);
  const { contentType, isMedia } = resolveSafeServeContentType(asset.originalName);
  const forceDownload = req.query.download === '1' || req.query.download === 'true';
  const allowInline =
    !forceDownload && (isInlineSafeContentType(contentType) || (isMedia && asset.accessScope !== 'assignment'));

  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }

  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', String(range ? range.end - range.start + 1 : asset.sizeBytes));
  if (range) {
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${asset.sizeBytes}`);
    res.status(206);
  }
  res.setHeader(
    'Content-Disposition',
    buildContentDisposition(allowInline ? 'inline' : 'attachment', asset.originalName),
  );

  if (asset.accessScope === 'assignment') {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Security-Policy', 'sandbox');
  } else if (asset.accessScope === 'public') {
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('ETag', etag);
    if (!isMedia) {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
  } else {
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('ETag', etag);
    if (!isMedia) {
      res.setHeader('Content-Security-Policy', 'sandbox');
    }
  }

  opened.stream.on('error', (streamErr) => {
    if (!res.headersSent) {
      res.status(404).json({ error: 'File stream error' });
    } else {
      res.destroy(streamErr);
    }
  });
  opened.stream.pipe(res);
}

export function registerFilesRoutes(ctx: Pick<ServerContext, 'app'>): void {
  const { app } = ctx;

  // Read gateway for unified file assets; enforces scope-based authorization & strict security headers.
  app.get('/api/files/:assetId', async (req: Request, res: Response) => {
    try {
      const assetId = String(req.params.assetId || '').trim();
      if (!assetId || assetId.length > 128) {
        return res.status(404).json({ error: 'File not found' });
      }
      const asset = getFileStorageService().getAsset(assetId);
      if (!asset) {
        return res.status(404).json({ error: 'File not found' });
      }
      await serveFileAsset(req, res, asset);
    } catch (e) {
      sendSafeError(res, e);
    }
  });

  // 视频上传（教师 / 管理员）：mp4 / webm，扩展名 + magic bytes 双校验，流式落盘。
  // 不动既有 `/api/upload`（pdf/pptx base64）语义。
  app.post('/api/uploads/video', requireScopedAuth('class-staff'), async (req: Request, res: Response) => {
    let tempPath: string | null = null;
    try {
      const rawName = typeof req.query.filename === 'string' ? req.query.filename.trim() : '';
      if (!rawName) {
        return res.status(400).json({ success: false, error: 'filename query parameter is required' });
      }
      const originalName = path.basename(rawName);
      const ext = path.extname(originalName).toLowerCase();
      if (BLOCKED_EXTENSIONS.includes(ext) || !VIDEO_UPLOAD_MIME[ext]) {
        return res.status(400).json({ success: false, error: 'Only .mp4 and .webm videos are supported' });
      }
      const mime = VIDEO_UPLOAD_MIME[ext];
      const maxBytes = resolveVideoMaxBytes();

      const streamed = await streamVideoToTemp(req, res, maxBytes);
      tempPath = streamed.filePath;
      if (res.headersSent) return;
      if (!validateVideoMagicBytes(streamed.header, originalName)) {
        return res.status(400).json({ success: false, error: 'File content does not match the declared video type' });
      }

      const session = sessionFromRequest(req);
      const lessonId =
        typeof req.query.lessonId === 'string' && req.query.lessonId.trim() ? req.query.lessonId.trim() : null;
      if (lessonId) {
        const lesson = kernelContainer.db.prepare('SELECT id FROM lessons WHERE id = ?').get(lessonId);
        if (!lesson) return res.status(400).json({ success: false, error: 'Lesson not found' });
      }
      const courseId =
        typeof req.query.courseId === 'string' && req.query.courseId.trim() ? req.query.courseId.trim() : null;

      const stored = await getFileStorageService().storeFromFile({
        filePath: streamed.filePath,
        sizeBytes: streamed.sizeBytes,
        sha256: streamed.sha256,
        originalName,
        mime,
        context: {
          purpose: 'video',
          accessScope: 'authenticated',
          authorId: session?.userId ?? null,
          courseId,
          lessonId,
        },
        metadata: { source: 'video-upload' },
      });
      res.json({
        success: true,
        assetId: stored.assetId,
        fileUrl: stored.fileUrl,
        fileName: stored.originalName,
        mime: stored.mime,
        sizeBytes: stored.sizeBytes,
        sha256: stored.sha256,
        deduplicated: stored.deduplicated,
        createdAt: new Date().toISOString(),
      });
    } catch (e: unknown) {
      if (e instanceof Error && e.message === 'payload-too-large') {
        return; // 413 已在流式循环里写出
      }
      if (e instanceof Error && e.message === 'empty-body') {
        return res.status(400).json({ success: false, error: 'Empty request body' });
      }
      if (e instanceof Error && e.message === 'request-aborted') {
        return;
      }
      sendSafeError(res, e);
    } finally {
      if (tempPath) fs.rmSync(tempPath, { force: true });
    }
  });

  // 私有媒资短时播放凭证：已登录父页面 / 平台命令为「当前查看者」铸造。
  app.post('/api/files/:assetId/media-token', requireScopedAuth('authenticated'), (req: Request, res: Response) => {
    try {
      const asset = getFileStorageService().getAsset(String(req.params.assetId || ''));
      if (!asset) return res.status(404).json({ success: false, error: 'File not found' });
      const session = sessionFromRequest(req);
      if (!session) return res.status(401).json({ success: false, error: 'Authentication required' });
      const requestedLessonId =
        typeof req.body?.lessonId === 'string' && req.body.lessonId.trim() ? req.body.lessonId.trim() : undefined;
      const payload = issueMediaAccess(
        asset,
        { userId: session.userId ?? session.studentId ?? '', studentId: session.studentId, role: session.role },
        requestedLessonId,
      );
      res.json({ success: true, ...payload });
    } catch (e: unknown) {
      const err = e as Error & { status?: number; code?: string };
      if (err?.status) return res.status(err.status).json({ success: false, code: err.code, error: err.message });
      sendSafeError(res, e);
    }
  });

  // ── 平台命令：插件经桥接为自己换播放地址（不直连 Cookie 鉴权路由）────────────
  const MEDIA_TOKEN_COMMAND = 'xuean.media_token.issue';
  try {
    kernelContainer.actionRegistry.register({
      id: 'core-xuean-media-token-issue',
      commandType: MEDIA_TOKEN_COMMAND,
      description:
        '为当前登录查看者签发私有视频的短时播放 URL（token 绑定 assetId / 查看者 / 可选 lessonId，默认 10 分钟）。' +
        '过期后再次调用本命令即可刷新。',
      // 字面量：audit-tools/agent_facts.py 按 capabilityRequired 后的字面量抽取事实表。
      capabilityRequired: 'media:read',
      exposeToAgent: false,
      inputSchema: {
        type: 'OBJECT',
        properties: {
          assetId: { type: 'STRING', description: '视频文件资产 ID' },
          lessonId: { type: 'STRING', description: '可选：课节 ID，token 将绑定到该课节' },
        },
        required: ['assetId'],
      },
    });
  } catch {
    /* already registered */
  }

  try {
    kernelContainer.commandBus.registerHandler(MEDIA_TOKEN_COMMAND, {
      execute: async (cmd: { payload?: unknown }) => {
        const payload = (
          cmd.payload && typeof cmd.payload === 'object' && !Array.isArray(cmd.payload) ? cmd.payload : {}
        ) as Record<string, unknown>;
        const assetId = typeof payload.assetId === 'string' ? payload.assetId.trim() : '';
        if (!assetId) throw mediaError(400, 'MEDIA_ASSET_REQUIRED', 'assetId is required');
        const viewer = currentLessonViewer();
        if (!viewer) throw mediaError(403, 'MEDIA_FORBIDDEN', 'Media token requires a signed-in viewer');
        const asset = getFileStorageService().getAsset(assetId);
        if (!asset) throw mediaError(404, 'MEDIA_ASSET_NOT_FOUND', 'Asset not found');
        const lessonId =
          typeof payload.lessonId === 'string' && payload.lessonId.trim() ? payload.lessonId.trim() : undefined;
        return issueMediaAccess(asset, viewer as MediaAccessViewer, lessonId);
      },
    });
  } catch {
    /* already registered */
  }

  // Admin-only file storage configuration (never exposed via public /api/site-settings).
  app.get('/api/admin/file-storage/config', requireScopedAuth('admin'), (_req: Request, res: Response) => {
    try {
      const fileStorage = getFileStorageService();
      res.json({
        success: true,
        config: fileStorage.getConfig(),
        backends: fileStorage.listBackendDescriptors(),
        builtInSchemes: BUILTIN_LAYOUT_SCHEMES,
      });
    } catch (e) {
      sendSafeError(res, e);
    }
  });

  app.put('/api/admin/file-storage/config', requireScopedAuth('admin'), (req: Request, res: Response) => {
    try {
      const fileStorage = getFileStorageService();
      const updated = fileStorage.updateConfig(req.body);
      res.json({ success: true, config: updated });
    } catch (e) {
      if (e instanceof FileStorageConfigError || e instanceof LayoutValidationError) {
        return res.status(400).json({ error: e.message, code: e.code });
      }
      sendSafeError(res, e);
    }
  });

  app.post('/api/admin/file-storage/preview', requireScopedAuth('admin'), (req: Request, res: Response) => {
    try {
      const scheme = (req.body?.scheme || 'by-date') as FileLayoutScheme;
      const template = typeof req.body?.template === 'string' ? req.body.template : undefined;
      const context = req.body?.context && typeof req.body.context === 'object' ? req.body.context : undefined;
      const previewKey = getFileStorageService().previewKey({ scheme, template, context });
      res.json({ success: true, previewKey });
    } catch (e) {
      if (e instanceof LayoutValidationError || e instanceof FileStorageConfigError) {
        return res.status(400).json({ error: e.message, code: e.code });
      }
      sendSafeError(res, e);
    }
  });

  app.get('/api/admin/file-storage/stats', requireScopedAuth('admin'), (_req: Request, res: Response) => {
    try {
      const db = kernelContainer.db;
      const assets = db
        .prepare(
          'SELECT COUNT(*) as total, SUM(CASE WHEN deleted_at IS NULL THEN 1 ELSE 0 END) as active FROM file_assets',
        )
        .get() as { total: number; active: number | null };
      const blobs = db
        .prepare('SELECT COUNT(*) as count, COALESCE(SUM(size_bytes), 0) as totalBytes FROM file_blobs')
        .get() as { count: number; totalBytes: number };
      const logical = db
        .prepare(
          `SELECT COALESCE(SUM(b.size_bytes), 0) as logicalBytes
           FROM file_assets a JOIN file_blobs b ON a.blob_id = b.id
           WHERE a.deleted_at IS NULL`,
        )
        .get() as { logicalBytes: number };
      const aliases = db.prepare('SELECT COUNT(*) as count FROM file_aliases').get() as { count: number };

      res.json({
        success: true,
        stats: {
          activeAssets: assets.active ?? 0,
          totalAssets: assets.total ?? 0,
          uniqueBlobs: blobs.count ?? 0,
          physicalBytes: blobs.totalBytes ?? 0,
          logicalBytes: logical.logicalBytes ?? 0,
          savedBytes: Math.max(0, (logical.logicalBytes ?? 0) - (blobs.totalBytes ?? 0)),
          legacyAliases: aliases.count ?? 0,
        },
      });
    } catch (e) {
      sendSafeError(res, e);
    }
  });
}
