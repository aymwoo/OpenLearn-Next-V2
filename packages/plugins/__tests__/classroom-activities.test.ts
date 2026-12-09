import { describe, it, expect } from 'vitest';
import type { PluginContext } from '@openlearn/plugin-sdk';
import { ClassroomActivitiesPlugin } from '../classroom-activities.js';

interface Call {
  sql: string;
  args: unknown[];
}

/**
 * 伪 DB：只记录 SQL 与参数，并按 SQL 特征返回预设行。
 * 本机 better-sqlite3 与 Node ABI 不匹配（基线环境问题），无法起真实内存库；
 * 这里验证的是「handler 分支 + 写哪张表 + 参数是否正确」，不验证 SQL 语法。
 */
function createFakeDb() {
  const calls: Call[] = [];
  function prepare(sql: string) {
    return {
      run: (...args: unknown[]) => {
        calls.push({ sql, args });
        return { changes: 1 };
      },
      get: (...args: unknown[]) => {
        calls.push({ sql, args });
        if (/FROM classroom_sessions/.test(sql)) return undefined; // 无既有 session → 新建
        if (/FROM schedules/.test(sql)) return { class_id: 'class-1' };
        if (/COALESCE\(MAX\(order_index\)/.test(sql)) return { max_order: 2 };
        if (/FROM assessments/.test(sql)) return { id: 'asg-existing' };
        if (/FROM classroom_collab_whiteboards/.test(sql)) return undefined;
        return undefined;
      },
      all: (...args: unknown[]) => {
        calls.push({ sql, args });
        if (/FROM class_students/.test(sql)) {
          return [{ student_id: 's1' }, { student_id: 's2' }, { student_id: 's3' }];
        }
        return [];
      },
    };
  }
  return { db: { prepare }, calls };
}

interface RegisteredHandler {
  execute: (command: { payload?: unknown; actorId?: string }) => Promise<unknown>;
}

async function setup() {
  const handlers = new Map<string, RegisteredHandler>();
  const { db, calls } = createFakeDb();
  const ctx = {
    services: {
      commandBus: {
        registerHandler: (type: string, handler: RegisteredHandler) => {
          handlers.set(type, handler);
        },
        unregisterHandler: (type: string) => {
          handlers.delete(type);
        },
      },
    },
    resolve: async () => db,
  } as unknown as PluginContext;

  await ClassroomActivitiesPlugin.activate(ctx);
  return { handlers, calls };
}

function sqlCall(calls: Call[], pattern: RegExp): Call | undefined {
  return calls.find((call) => pattern.test(call.sql));
}

const TEACHER = 'user:t1:teacher';
const STUDENT = 'user:s1:student';

describe('classroom-activities plugin', () => {
  it('注册全部 6 个命令', async () => {
    const { handlers } = await setup();
    for (const type of [
      'quiz.create',
      'vote.create',
      'poll.create',
      'discussion.create',
      'grouping.create',
      'competition.create',
    ]) {
      expect(handlers.has(type)).toBe(true);
    }
  });

  it('vote.create 新建 session 并写入 classroom_quick_polls', async () => {
    const { handlers, calls } = await setup();
    const result = (await handlers.get('vote.create')!.execute({
      payload: { lessonId: 'lesson-1' },
      actorId: TEACHER,
    })) as { pollId: string };

    expect(result.pollId).toBeTruthy();
    const sessionInsert = sqlCall(calls, /INSERT INTO classroom_sessions/);
    expect(sessionInsert).toBeDefined();
    expect(sessionInsert!.args[1]).toBe('lesson-1');

    const pollInsert = sqlCall(calls, /INSERT INTO classroom_quick_polls/);
    expect(pollInsert).toBeDefined();
    expect(pollInsert!.args[2]).toBe('lesson-1');
    expect(JSON.parse(String(pollInsert!.args[5]))).toEqual(['A', 'B', 'C', 'D']);
  });

  it('poll.create 要求至少两个选项', async () => {
    const { handlers } = await setup();
    await expect(
      handlers.get('poll.create')!.execute({ payload: { lessonId: 'lesson-1' }, actorId: TEACHER }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('poll.create 写入自定义选项', async () => {
    const { handlers, calls } = await setup();
    await handlers.get('poll.create')!.execute({
      payload: { lessonId: 'lesson-1', options: ['甲', '乙', '丙'] },
      actorId: TEACHER,
    });
    const pollInsert = sqlCall(calls, /INSERT INTO classroom_quick_polls/);
    expect(JSON.parse(String(pollInsert!.args[5]))).toEqual(['甲', '乙', '丙']);
  });

  it('discussion.create 写入 lesson_activities 并生成种子帖', async () => {
    const { handlers, calls } = await setup();
    const result = (await handlers.get('discussion.create')!.execute({
      payload: { lessonId: 'lesson-1', title: '议一议', initialPost: '开场问题' },
      actorId: TEACHER,
    })) as { activityId: string; seedPostId: string };

    expect(result.activityId).toBeTruthy();
    const activityInsert = sqlCall(calls, /INSERT INTO lesson_activities/);
    expect(activityInsert).toBeDefined();
    expect(activityInsert!.sql).toContain("'discussion'");
    expect(activityInsert!.args[1]).toBe('lesson-1');
    expect(sqlCall(calls, /INSERT INTO lesson_discussions/)).toBeDefined();
    expect(result.seedPostId).toBeTruthy();
  });

  it('quiz.create 引用已有试卷时只建 assignment', async () => {
    const { handlers, calls } = await setup();
    const result = (await handlers.get('quiz.create')!.execute({
      payload: { lessonId: 'lesson-1', assessmentId: 'asg-existing', classId: 'class-1' },
      actorId: TEACHER,
    })) as { assessmentId: string; assignmentId: string };

    expect(result.assessmentId).toBe('asg-existing');
    expect(result.assignmentId).toBeTruthy();
    expect(sqlCall(calls, /INSERT INTO assessment_assignments/)).toBeDefined();
    expect(sqlCall(calls, /INSERT INTO assessments/)).toBeUndefined();
  });

  it('quiz.create 无试卷时创建 draft 壳', async () => {
    const { handlers, calls } = await setup();
    const result = (await handlers.get('quiz.create')!.execute({
      payload: { lessonId: 'lesson-1', title: '随堂测' },
      actorId: TEACHER,
    })) as { assessmentId: string };

    expect(result.assessmentId).toBeTruthy();
    const insert = sqlCall(calls, /INSERT INTO assessments/);
    expect(insert).toBeDefined();
    expect(insert!.sql).toContain("'quiz'");
    expect(insert!.args[1]).toBe('随堂测');
  });

  it('grouping.create 按班级名单生成并 upsert 白板分组', async () => {
    const { handlers, calls } = await setup();
    const result = (await handlers.get('grouping.create')!.execute({
      payload: { lessonId: 'lesson-1', classId: 'class-1' },
      actorId: TEACHER,
    })) as { groupCount: number };

    expect(result.groupCount).toBe(1); // 3 人 / 每组 4 人
    expect(sqlCall(calls, /INSERT INTO classroom_collab_whiteboards/)).toBeDefined();
  });

  it('competition.create 写运行实例 activity_runs', async () => {
    const { handlers, calls } = await setup();
    const result = (await handlers.get('competition.create')!.execute({
      payload: { lessonId: 'lesson-1', title: '速算赛' },
      actorId: TEACHER,
    })) as { runId: string };

    expect(result.runId).toBeTruthy();
    const insert = sqlCall(calls, /INSERT INTO activity_runs/);
    expect(insert).toBeDefined();
    expect(insert!.sql).toContain('provider:official_competition');
    expect(insert!.args[1]).toBe('lesson-1');
  });

  it('学生身份被拒绝（403）', async () => {
    const { handlers } = await setup();
    await expect(
      handlers.get('vote.create')!.execute({ payload: { lessonId: 'lesson-1' }, actorId: STUDENT }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('缺少 lessonId 被拒绝（400）', async () => {
    const { handlers } = await setup();
    await expect(
      handlers.get('discussion.create')!.execute({ payload: { title: 'x' }, actorId: TEACHER }),
    ).rejects.toMatchObject({ status: 400 });
  });
});
