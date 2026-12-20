/**
 * 文件上传安全工具：Magic bytes 校验、类型限制
 */
import path from 'path';

const MAGIC_BYTES: Record<string, number[][]> = {
  '.pdf': [[0x25, 0x50, 0x44, 0x46]],
  '.pptx': [[0x50, 0x4b, 0x03, 0x04]],
  // OOXML（docx/xlsx）与 pptx/zip 同属 ZIP 容器，签名一致 —— 只能验到"是个 PDF/ZIP 家族成员"，
  // 无法再细分；对课程包而言这个粒度足够（不进可执行面，渲染侧也不会当 pptx 解析）。
  '.docx': [[0x50, 0x4b, 0x03, 0x04]],
  '.xlsx': [[0x50, 0x4b, 0x03, 0x04]],
  '.zip': [[0x50, 0x4b, 0x03, 0x04]],
  '.jpg': [[0xff, 0xd8, 0xff]],
  '.jpeg': [[0xff, 0xd8, 0xff]],
  '.png': [[0x89, 0x50, 0x4e, 0x47]],
  '.gif': [[0x47, 0x49, 0x46, 0x38]],
  '.webp': [[0x52, 0x49, 0x46, 0x46]],
};

export const BLOCKED_EXTENSIONS = ['.exe', '.sh', '.bat', '.cmd', '.dll', '.so', '.dylib', '.scr', '.msi', '.ps1'];

/** 允许上传的视频扩展名 → 服务端强制 MIME（不信任客户端 Content-Type）。 */
export const VIDEO_UPLOAD_MIME: Readonly<Record<string, string>> = Object.freeze({
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
});

/**
 * 视频 magic bytes 校验（与 `validateMagicBytes` 的「从 0 开始比对」不同）：
 * - MP4：ISO BMFF，偏移 4 起是 `ftyp` box；
 * - WebM：EBML 头 `1A 45 DF A3`。
 *
 * 只接受对应扩展名，不因扩展名是 mp4 就放行 webm 内容（反之亦然）。
 */
export function validateVideoMagicBytes(header: Buffer, fileName: string): boolean {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.mp4') {
    return header.length >= 8 && header.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (ext === '.webm') {
    return header.length >= 4 && header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
  }
  return false;
}

export function validateMagicBytes(buffer: Buffer, fileName: string): boolean {
  const ext = path.extname(fileName || '').toLowerCase();
  const signatures = MAGIC_BYTES[ext];
  if (!signatures) return true;
  return signatures.some((sig) => sig.every((byte, i) => buffer[i] === byte));
}

export const SIZE_LIMITS: Record<string, number> = {
  courseware: 50 * 1024 * 1024,
  plugin: 10 * 1024 * 1024,
  assignment: 20 * 1024 * 1024,
  generic: 10 * 1024 * 1024,
};
