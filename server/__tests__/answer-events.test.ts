/**
 * 统一答题通道 · 事件层（阶段 3）：seq 唯一冲突重试 + answer.* 发布闸门。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMigrationsFromDirectory, runMigrations } from '../utils/migrate.js';
import {
  appendAnswerEvent,
  ensureAnswerActivityBinding,
  isAnswerEventSeqConflict,
  runAnswerEventSeqRetry,
} from '../services/answer/answer-service.js';
import { ANSWER_EVENTS, ensureAnswerActivityForEvent, publishAnswerEvent } from '../services/answer/answer-events.js';
import { resolveAnswerChannelPolicy, setRuntimePolicies } from '../services/runtime-policies.js';
import { resetAnswerChannelMetricsForTests, snapshotAnswerChannelMetrics } from '../services/answer/answer-metrics.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
const NOW = 1_700_000_000_000;

function makeDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db, loadMigrationsFromDirectory(MIGRATIONS_DIR));
  return db;
}

describe('answer-events · seq 唯一约束与冲突重试', () => {
  let db: Database.Database;
  let activityId: string;

  beforeEach(() => {
    db = makeDb();
    const binding = ensureAnswerActivityBinding(db, {
      sourceType: 'poll',
      sourceId: 'poll-events-1',
      title: '事件投票',
      now: NOW,
    });
    if (!binding.ok) throw new Error('binding failed');
    activityId = binding.value.id;
  });

  afterEach(() => db.close());

  it('另一写者抢先占用 seq 时按重试处理（注入冲突）', () => {
    // better-sqlite3 是同步 API，单测无法制造真正的交错写入；这里注入
    // 「第一次 seq 冲突、第二次成功」的 attempt，锁定重试与重新取号语义。
    const seen: number[] = [];
    const seq = runAnswerEventSeqRetry(
      () => seen.length + 1,
      (candidate) => {
        seen.push(candidate);
        if (candidate === 1) {
          const conflict = Object.assign(
            new Error('UNIQUE constraint failed: answer_events.activity_id, answer_events.seq'),
            { code: 'SQLITE_CONSTRAINT_UNIQUE' },
          );
          throw conflict;
        }
        return candidate;
      },
    );
    expect(seq).toBe(2);
    expect(seen).toEqual([1, 2]);
  });

  it('真实唯一约束：同活动重复 seq 的错误被识别为可重试冲突', () => {
    appendAnswerEvent(db, { activityId, type: 'progress', now: NOW });
    let captured: unknown;
    try {
      db.prepare(
        `INSERT INTO answer_events
           (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
         VALUES ('aev_dup', ?, NULL, 1, 'submit', '{}', NULL, 'user', ?)`,
      ).run(activityId, NOW);
    } catch (error) {
      captured = error;
    }
    expect(isAnswerEventSeqConflict(captured)).toBe(true);
    // 其它约束错误（如 actor_kind CHECK）不会被误判为可重试
    let other: unknown;
    try {
      db.prepare(
        `INSERT INTO answer_events
           (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
         VALUES ('aev_bad_actor', ?, NULL, 9, 'submit', '{}', NULL, 'robot', ?)`,
      ).run(activityId, NOW);
    } catch (error) {
      other = error;
    }
    expect(isAnswerEventSeqConflict(other)).toBe(false);
  });

  it('连续追加序号严格递增且不重复', () => {
    const events = Array.from({ length: 20 }, (_, index) =>
      appendAnswerEvent(db, { activityId, type: 'progress', payload: { index }, now: NOW + index }),
    );
    expect(events.map((event) => event.seq)).toEqual(Array.from({ length: 20 }, (_, index) => index + 1));
    expect(new Set(events.map((event) => event.seq)).size).toBe(20);
  });
});

describe('answer-events · 发布闸门与载荷脱敏', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = makeDb();
    resetAnswerChannelMetricsForTests();
  });

  afterEach(() => db.close());

  it('默认 events=legacy：不登记绑定、不写事件', () => {
    expect(resolveAnswerChannelPolicy(db).events).toBe('legacy');
    const activity = ensureAnswerActivityForEvent(db, {
      sourceType: 'poll',
      sourceId: 'poll-legacy',
      title: '默认关闭',
    });
    expect(activity).toBeNull();
    expect((db.prepare('SELECT COUNT(*) AS n FROM answer_activities').get() as { n: number }).n).toBe(0);
    expect((db.prepare('SELECT COUNT(*) AS n FROM answer_events').get() as { n: number }).n).toBe(0);
  });

  it('events=dual：六类事件全部落表，载荷只带定位', () => {
    setRuntimePolicies(db, { answerChannel: { mode: 'shadow', events: 'dual' } });

    const activity = ensureAnswerActivityForEvent(db, {
      sourceType: 'exit_ticket',
      sourceId: 'cs-events-1',
      title: '通票事件',
      lessonId: 'les-events-1',
      classId: 'cls-events-1',
      classroomSessionId: 'cs-events-1',
    });
    expect(activity).not.toBeNull();
    if (!activity) return;

    const published = [
      publishAnswerEvent(db, { activity, type: ANSWER_EVENTS.ACTIVITY_OPENED, status: 'open' }),
      publishAnswerEvent(db, {
        activity,
        type: ANSWER_EVENTS.PROGRESS_UPDATED,
        studentId: 'stu-1',
        status: 'submitted',
      }),
      publishAnswerEvent(db, { activity, type: ANSWER_EVENTS.SUBMITTED, studentId: 'stu-1', status: 'submitted' }),
      publishAnswerEvent(db, { activity, type: ANSWER_EVENTS.GRADED, studentId: 'stu-1', status: 'graded' }),
      publishAnswerEvent(db, { activity, type: ANSWER_EVENTS.AGGREGATE_CHANGED, status: 'open' }),
      publishAnswerEvent(db, { activity, type: ANSWER_EVENTS.ACTIVITY_CLOSED, status: 'closed' }),
    ];
    expect(published.every(Boolean)).toBe(true);

    const rows = db
      .prepare('SELECT seq, event_type, payload_json FROM answer_events WHERE activity_id = ? ORDER BY seq ASC')
      .all(activity.id) as { seq: number; event_type: string; payload_json: string }[];
    expect(rows.map((row) => row.event_type)).toEqual([
      'answer.activity_opened',
      'answer.progress_updated',
      'answer.submitted',
      'answer.graded',
      'answer.aggregate_changed',
      'answer.activity_closed',
    ]);
    expect(rows.map((row) => row.seq)).toEqual([1, 2, 3, 4, 5, 6]);

    for (const row of rows) {
      expect(row.payload_json).not.toContain('correctIndex');
      expect(row.payload_json).not.toContain('correctAnswer');
      expect(row.payload_json).not.toContain('"answer"');
      expect(JSON.parse(row.payload_json)).toMatchObject({ activityId: activity.id });
    }

    const metrics = snapshotAnswerChannelMetrics();
    expect(metrics.eventPublishTotal['answer.submitted']).toBe(1);
    expect(metrics.eventPublishTotal['answer.activity_opened']).toBe(1);
  });
});
