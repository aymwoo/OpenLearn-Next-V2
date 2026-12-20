/**
 * OpenLearn Capability Framework - RBAC Capability Guard
 *
 * Implements fine-grained role-based and actor-based capability checking
 * for all platform operations, plugins, and worker isolation contexts.
 */

import { CAP } from '../catalog.js';

export class CapabilityGuard {
  private actorCapabilities = new Map<string, string[]>();

  constructor() {
    // Default grants
    this.actorCapabilities.set('user-demo', ['*:*:*']); // User is superadmin
    this.actorCapabilities.set('user-frontend', [
      'lesson:*',
      'whiteboard:*',
      'management:*',
      'quiz:*',
      'vfs:*',
      'process:*',
      'plugin:*',
    ]);
    this.actorCapabilities.set('anonymous', []); // Anonymous has no permissions
    this.actorCapabilities.set('agent-system-0', [
      CAP.LESSON_WRITE,
      CAP.LESSON_DELETE,
      CAP.WHITEBOARD_WRITE,
      'quiz:write',
      CAP.PLUGIN_READ,
      CAP.VFS_READ,
      CAP.VFS_WRITE,
      CAP.MANAGEMENT_WRITE,
      CAP.MANAGEMENT_READ,
      CAP.PROCESS_WRITE,
      CAP.PROCESS_READ,
    ]);
    this.actorCapabilities.set('teacher-demo', ['lesson:*', 'whiteboard:*', 'management:*', 'quiz:*', 'vfs:*']);
    this.actorCapabilities.set('student-demo', [CAP.STUDENT_WRITE, CAP.LESSON_READ, CAP.WHITEBOARD_READ]);
  }

  public grant(actorId: string, cap: string) {
    const caps = this.actorCapabilities.get(actorId) || [];
    if (!caps.includes(cap)) {
      caps.push(cap);
    }
    this.actorCapabilities.set(actorId, caps);
  }

  public revokeAll(actorId: string) {
    this.actorCapabilities.delete(actorId);
  }

  private static extractRole(actorId: string): string | null {
    if (!actorId || typeof actorId !== 'string') return null;
    // actorId 格式为 user:<userId>:<role>，role 必须为白名单之一，避免 userId 含 ':' 注入
    const lastColon = actorId.lastIndexOf(':');
    if (lastColon === -1) return null;
    const role = actorId.slice(lastColon + 1);
    if (['administrator', 'admin', 'teacher', 'student', 'anonymous'].includes(role)) return role;
    return null;
  }

  public check(actorId: string, requiredCap: string): boolean {
    // 角色回退仅对 **用户形态 actor**（`user:<id>:<role>`，唯一生产者是
    // getActorId）生效 —— v0.6.1 审计 C-3：此前 `plugin:@evil:admin` 经
    // lastIndexOf 提取出 role='admin' 即获得管理员全量能力，插件可借
    // manifest.id 自声明完成 actor 伪造。plugin:/agent: 等 actor 一律只看
    // 自身被授予的能力表。
    const isUserActor = typeof actorId === 'string' && actorId.startsWith('user:');
    const role = isUserActor ? CapabilityGuard.extractRole(actorId) : null;
    const isAdmin =
      actorId === 'role:administrator' ||
      actorId === 'admin' ||
      actorId === 'usr_admin' ||
      actorId === 'admin-demo' ||
      (isUserActor && (role === 'administrator' || role === 'admin'));
    if (isAdmin) return true;

    // Role-based capability fallback — 使用严格解析的 role，避免 actorId 字符串后缀被注入
    if (role === 'teacher') {
      // student:write 供教师预览互动课件（attempt.student_id = 'teacher_preview'）
      // 或代录学生成绩时使用；路由层仍按 attempt.student_id 校验所属权。
      // assignment:submit / assignment:review 让教师能代交、试评与终评。
      const teacherCaps = [
        'lesson:*',
        'whiteboard:*',
        'management:*',
        'quiz:*',
        'vfs:*',
        'process:*',
        'plugin:*',
        CAP.STUDENT_WRITE,
        CAP.ASSIGNMENT_READ,
        CAP.ASSIGNMENT_SUBMIT,
        CAP.ASSIGNMENT_REVIEW,
        CAP.ASSIGNMENT_MANAGE,
        // 教师预览 / 沙箱播放私有媒资（token 仍绑定教师本人）。
        CAP.MEDIA_READ,
      ];
      const [reqRes, reqAct] = requiredCap.split(':');
      if (
        teacherCaps.some((c) => {
          const [res, act] = c.split(':');
          return (res === reqRes || res === '*') && (act === reqAct || act === '*');
        })
      ) {
        return true;
      }
    }

    if (role === 'student') {
      // assignment:submit / assignment:review 是学生唯一能发起作业写入的入口，
      // 因此**不含** lesson:write（避免学生改课时内容）；命令处理器内部再按
      // actorId 与 payload.studentId 校验所属权，防止代交/代评。
      const studentCaps = [
        CAP.STUDENT_WRITE,
        CAP.LESSON_READ,
        CAP.WHITEBOARD_READ,
        CAP.ASSIGNMENT_READ,
        CAP.ASSIGNMENT_SUBMIT,
        CAP.ASSIGNMENT_REVIEW,
        // 视频等第三方活动上报本人进度：命令内部仍按会话派生 studentId，禁止代写他人。
        CAP.PROGRESS_WRITE,
        // 为自己换取私有媒资播放 token（token 内绑定查看者，不能代他人取）。
        CAP.MEDIA_READ,
      ];
      const [reqRes, reqAct] = requiredCap.split(':');
      if (
        studentCaps.some((c) => {
          const [res, act] = c.split(':');
          return (res === reqRes || res === '*') && (act === reqAct || act === '*');
        })
      ) {
        return true;
      }
    }

    const caps = this.actorCapabilities.get(actorId) || [];
    // Superadmin bypass
    if (caps.includes('*:*:*') || caps.includes('*')) return true;
    // Direct match
    if (caps.includes(requiredCap)) return true;

    // Partial wildcard: e.g. lesson:* matches lesson:write
    const [reqRes, reqAct] = requiredCap.split(':');
    return caps.some((c) => {
      const [res, act] = c.split(':');
      return (res === reqRes || res === '*') && (act === reqAct || act === '*');
    });
  }
}
