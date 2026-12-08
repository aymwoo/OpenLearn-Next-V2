import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import { setupPresence, type PresenceDeps } from '../presence.js';
import { lessonActiveSegments } from '../shared-state.js';
import { kernelContainer } from '../../packages/core/kernel/index.js';

type Emitted = {
  scope: 'global' | 'room' | 'socket' | 'socket-room';
  room?: string;
  event: string;
  payload: unknown;
};

type SocketHandler = (data: unknown, ack?: (result: unknown) => void) => void;

/** 最小 socket 替身：只提供 presence 处理器用到的接口。 */
interface MockSocket {
  id: string;
  data: { session: unknown };
  on: (event: string, cb: SocketHandler) => void;
  emit: (event: string, payload: unknown) => void;
  to: (room: string) => { emit: (event: string, payload: unknown) => void };
  join: (room: string) => void;
  leave: () => void;
  trigger: (event: string, data: unknown, ack?: (result: unknown) => void) => void;
  _emitted: Emitted[];
}

const teacherLessonId = `lesson-il153v-${Date.now()}`;
const otherLessonId = `${teacherLessonId}-other`;
const teacherSessionId = `sess-${teacherLessonId}`;
const activityPublishedId = 'act-published-quiz';
const activityDraftId = 'act-draft-quiz';
const activityForeignId = 'act-foreign-quiz';

function buildPresence() {
  const globalEmitted: Emitted[] = [];
  const connectionHandlers: ((socket: MockSocket) => void)[] = [];

  const io = {
    on: (event: string, cb: (socket: MockSocket) => void) => {
      if (event === 'connection') connectionHandlers.push(cb);
    },
    emit: (event: string, payload: unknown) => {
      globalEmitted.push({ scope: 'global', event, payload });
    },
    in: () => ({ socketsJoin: () => {} }),
    to: (rooms: string | string[]) => ({
      emit: (event: string, payload: unknown) => {
        for (const room of Array.isArray(rooms) ? rooms : [rooms]) {
          globalEmitted.push({ scope: 'room', room, event, payload });
        }
      },
    }),
  };

  const deps = {
    io,
    eventBus: { publish: async () => {}, subscribe: () => {} },
    lookupStudentClassIds: () => [],
    lookupLessonClassId: () => null,
    lookupTeacherClassIds: () => [],
    lookupTeacherLessonIds: () => [],
    lookupStudentActiveLessonIds: () => [],
  } as unknown as PresenceDeps;
  setupPresence(deps);

  function connect(session: unknown) {
    const socketEmitted: Emitted[] = [];
    const socketHandlers = new Map<string, SocketHandler>();
    const socket: MockSocket = {
      id: `sock-${Math.random().toString(16).slice(2)}`,
      data: { session },
      on: (event, cb) => socketHandlers.set(event, cb),
      emit: (event, payload) => socketEmitted.push({ scope: 'socket', event, payload }),
      to: () => ({ emit: () => {} }),
      join: () => {},
      leave: () => {},
      trigger: (event, data, ack) => {
        const handler = socketHandlers.get(event);
        if (!handler) throw new Error(`no socket handler for ${event}`);
        handler(data, ack);
      },
      _emitted: socketEmitted,
    };
    connectionHandlers[connectionHandlers.length - 1](socket);
    return socket;
  }

  return { globalEmitted, connect };
}

function seed() {
  const db = kernelContainer.db;
  const now = Date.now();
  const timeline = JSON.stringify([
    { id: 'seg-reading', type: 'xuean:read', title: '预习' },
    { id: 'seg-quiz', type: 'xuean:drill', title: '练习' },
  ]);

  db.prepare(
    `INSERT INTO lessons (id, title, content, timeline, progress_mode, creator_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(teacherLessonId, 'IL153V 活动广播课', null, timeline, 'manual', 'teacher-il153v', now, now);
  db.prepare(
    `INSERT INTO lessons (id, title, content, timeline, progress_mode, creator_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(otherLessonId, 'IL153V 其它课', null, timeline, 'manual', 'teacher-il153v', now, now);

  const insertActivity = db.prepare(
    `INSERT INTO lesson_activities
       (id, lesson_id, order_index, type, title, config_json, required, visible, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, 1, ?, ?, ?)`,
  );
  insertActivity.run(activityPublishedId, teacherLessonId, 1, 'quiz', '当堂小测', 1, now, now);
  insertActivity.run(activityDraftId, teacherLessonId, 2, 'quiz', '未发布测验', 0, now, now);
  insertActivity.run(activityForeignId, otherLessonId, 1, 'quiz', '别课测验', 1, now, now);

  db.prepare(
    `INSERT INTO classroom_sessions (id, lesson_id, teacher_id, stage, current_segment_id, settings_json, created_at)
     VALUES (?, ?, ?, 'IN_CLASS_TEACHING', 'seg-reading', ?, ?)`,
  ).run(teacherSessionId, teacherLessonId, 'teacher-il153v', JSON.stringify({ viewState: { currentPage: 3 } }), now);
}

function readSession() {
  return kernelContainer.db
    .prepare('SELECT current_segment_id AS segmentId, settings_json AS settings FROM classroom_sessions WHERE id = ?')
    .get(teacherSessionId) as { segmentId: string | null; settings: string | null };
}

afterAll(() => {
  const db = kernelContainer.db;
  db.prepare('DELETE FROM classroom_sessions WHERE lesson_id IN (?, ?)').run(teacherLessonId, otherLessonId);
  db.prepare('DELETE FROM lesson_activities WHERE lesson_id IN (?, ?)').run(teacherLessonId, otherLessonId);
  db.prepare('DELETE FROM lessons WHERE id IN (?, ?)').run(teacherLessonId, otherLessonId);
});

describe('teacher-broadcast-activity（IL153V 活动级教学光标）', () => {
  beforeEach(() => {
    lessonActiveSegments.clear();
    kernelContainer.db
      .prepare('DELETE FROM classroom_sessions WHERE lesson_id IN (?, ?)')
      .run(teacherLessonId, otherLessonId);
    kernelContainer.db
      .prepare('DELETE FROM lesson_activities WHERE lesson_id IN (?, ?)')
      .run(teacherLessonId, otherLessonId);
    kernelContainer.db.prepare('DELETE FROM lessons WHERE id IN (?, ?)').run(teacherLessonId, otherLessonId);
    seed();
  });

  it('教师广播已发布活动：推导承载环节、落库活动指针并广播全班', () => {
    const m = buildPresence();
    const socket = m.connect({ userId: 'teacher-il153v', role: 'teacher' });
    socket.trigger('teacher-broadcast-activity', { lessonId: teacherLessonId, activityId: activityPublishedId });

    const broadcast = m.globalEmitted.find((e) => e.event === 'student-active-activity-changed');
    expect(broadcast).toMatchObject({
      scope: 'room',
      room: teacherLessonId,
      payload: { lessonId: teacherLessonId, activeActivityId: activityPublishedId, activeSegmentId: 'seg-quiz' },
    });

    const session = readSession();
    expect(session.segmentId).toBe('seg-quiz');
    expect(JSON.parse(session.settings || '{}').viewState).toEqual({
      currentPage: 3,
      activeActivityId: activityPublishedId,
    });
  });

  it('未发布活动拒绝广播，并回执 ACTIVITY_NOT_PUBLISHED（IL15Q3 ack）', () => {
    const m = buildPresence();
    const socket = m.connect({ userId: 'teacher-il153v', role: 'teacher' });
    const ack = vi.fn();
    socket.trigger('teacher-broadcast-activity', { lessonId: teacherLessonId, activityId: activityDraftId }, ack);

    expect(m.globalEmitted.some((e) => e.event === 'student-active-activity-changed')).toBe(false);
    expect(socket._emitted).toContainEqual({
      scope: 'socket',
      event: 'error',
      payload: expect.objectContaining({ code: 'ACTIVITY_NOT_PUBLISHED' }),
    });
    expect(ack).toHaveBeenCalledWith({ ok: false, code: 'ACTIVITY_NOT_PUBLISHED' });
    expect(readSession().segmentId).toBe('seg-reading');
  });

  it('广播成功时回执 ok，教师端据此推进本地游标（IL15Q3 ack）', () => {
    const m = buildPresence();
    const socket = m.connect({ userId: 'teacher-il153v', role: 'teacher' });
    const ack = vi.fn();
    socket.trigger(
      'teacher-broadcast-activity',
      { lessonId: teacherLessonId, activityId: activityPublishedId, activeSegmentId: 'seg-reading' },
      ack,
    );

    expect(ack).toHaveBeenCalledWith({ ok: true });
    // 显式携带的环节 id 优先（与左栏归类同口径），不按活动类型反推。
    expect(readSession().segmentId).toBe('seg-reading');
  });

  it('学生不能广播活动', () => {
    const m = buildPresence();
    const socket = m.connect({ userId: 'student-1', role: 'student' });
    socket.trigger('teacher-broadcast-activity', { lessonId: teacherLessonId, activityId: activityPublishedId });

    expect(m.globalEmitted.some((e) => e.event === 'student-active-activity-changed')).toBe(false);
    expect(socket._emitted).toContainEqual({
      scope: 'socket',
      event: 'error',
      payload: expect.objectContaining({ code: 'FORBIDDEN' }),
    });
  });

  it('别的课节的活动视为不存在', () => {
    const m = buildPresence();
    const socket = m.connect({ userId: 'teacher-il153v', role: 'teacher' });
    socket.trigger('teacher-broadcast-activity', { lessonId: teacherLessonId, activityId: activityForeignId });

    expect(m.globalEmitted.some((e) => e.event === 'student-active-activity-changed')).toBe(false);
    expect(socket._emitted).toContainEqual({
      scope: 'socket',
      event: 'error',
      payload: expect.objectContaining({ code: 'ACTIVITY_NOT_FOUND' }),
    });
  });

  it('迟到 / 重连学生 enter-lesson 时补发当前活动指针', () => {
    const m = buildPresence();
    const teacher = m.connect({ userId: 'teacher-il153v', role: 'teacher' });
    teacher.trigger('teacher-broadcast-activity', { lessonId: teacherLessonId, activityId: activityPublishedId });
    // 广播写入内存后清掉，模拟「学生重连是在广播之后」的场景：只剩会话落库可读。
    lessonActiveSegments.clear();

    const student = m.connect({ userId: 'student-1', role: 'student' });
    student.trigger('enter-lesson', { studentId: 'student-1', lessonId: teacherLessonId });

    expect(student._emitted).toContainEqual({
      scope: 'socket',
      event: 'student-active-activity-changed',
      payload: {
        lessonId: teacherLessonId,
        activeActivityId: activityPublishedId,
        activeSegmentId: 'seg-quiz',
      },
    });
  });
});
