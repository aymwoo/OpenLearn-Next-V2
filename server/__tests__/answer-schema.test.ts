/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 迁移 101 · 统一答题通道表约束（阶段 1，纯加法）。
 *
 * 锁定四类结构性保证：
 * 1. 迁移可重复执行（空库连跑两次不报错、台账不重复）；
 * 2. `UNIQUE(source_type, source_id)`：一个旧通道对象只允许一条活动绑定；
 * 3. 外键与级联：activity → items / sessions → responses，删父行不留孤儿；
 * 4. 身份唯一索引与幂等主键：同身份同 attempt 只一条会话、同 (session, request) 只一条账本行。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMigrationsFromDirectory, runMigrations } from '../utils/migrate.js';
import { extractSchemaSnapshot, loadSchemaGolden } from '../../packages/core/db/schema-golden.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

const NOW = 1_700_000_000_000;

function insertActivity(db: Database.Database, id: string, sourceId: string, overrides: Record<string, unknown> = {}) {
  const row = {
    id,
    source_type: 'poll',
    source_id: sourceId,
    adapter: 'poll',
    mode: 'authoritative',
    title: '测试活动',
    status: 'open',
    identity_mode: 'named',
    grading_policy: 'none',
    submit_policy: 'replace',
    created_at: NOW,
    updated_at: NOW,
    ...overrides,
  } as Record<string, any>;
  db.prepare(
    `INSERT INTO answer_activities
       (id, source_type, source_id, adapter, mode, lesson_id, class_id, classroom_session_id, run_id,
        title, status, identity_mode, grading_policy, submit_policy, reveal_policy_json, config_json,
        plugin_id, created_by, created_at, updated_at)
     VALUES (@id, @source_type, @source_id, @adapter, @mode, NULL, NULL, NULL, NULL,
             @title, @status, @identity_mode, @grading_policy, @submit_policy, '{}', '{}',
             NULL, NULL, @created_at, @updated_at)`,
  ).run(row);
}

function insertSession(
  db: Database.Database,
  id: string,
  activityId: string,
  identity: { studentId?: string | null; anonKey?: string | null },
  attemptNo = 1,
) {
  db.prepare(
    `INSERT INTO answer_sessions
       (id, activity_id, student_id, anon_key, attempt_no, status, started_at, revision, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'in_progress', ?, 0, ?, ?)`,
  ).run(id, activityId, identity.studentId ?? null, identity.anonKey ?? null, attemptNo, NOW, NOW, NOW);
}

describe('迁移 101 · answer_* 表', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    const migrations = loadMigrationsFromDirectory(MIGRATIONS_DIR);
    runMigrations(db, migrations);
  });

  afterEach(() => {
    db.close();
  });

  it('六张表齐全，迁移可重复执行（幂等）', () => {
    const tables = (
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'answer\\_%' ESCAPE '\\'")
        .all() as {
        name: string;
      }[]
    )
      .map((row) => row.name)
      .sort();
    expect(tables).toEqual([
      'answer_activities',
      'answer_events',
      'answer_idempotency',
      'answer_items',
      'answer_responses',
      'answer_sessions',
    ]);

    // 再跑一遍全链：不应报错，台账不重复
    runMigrations(db, loadMigrationsFromDirectory(MIGRATIONS_DIR));
    const ledger = db.prepare("SELECT COUNT(*) AS n FROM _migrations WHERE name = '101_answer_channel'").get() as {
      n: number;
    };
    expect(ledger.n).toBe(1);
  });

  it('answer_activities：UNIQUE(source_type, source_id) 拒绝重复绑定', () => {
    insertActivity(db, 'aa_1', 'poll-1');
    expect(() => insertActivity(db, 'aa_2', 'poll-1')).toThrow(/UNIQUE/);
    // 不同来源的相同 source_id 允许（不同通道可能撞 id 形态）
    expect(() => insertActivity(db, 'aa_3', 'poll-1', { source_type: 'buzzer', adapter: 'buzzer' })).not.toThrow();
  });

  it('answer_activities：CHECK 拒绝非法 mode / status / submit_policy', () => {
    expect(() => insertActivity(db, 'aa_bad_mode', 'p-1', { mode: 'mirror' })).toThrow(/CHECK/);
    expect(() => insertActivity(db, 'aa_bad_status', 'p-2', { status: 'running' })).toThrow(/CHECK/);
    expect(() => insertActivity(db, 'aa_bad_policy', 'p-3', { submit_policy: 'whatever' })).toThrow(/CHECK/);
  });

  it('answer_items：外键指向 activity，删除活动级联删除题目', () => {
    insertActivity(db, 'aa_items', 'poll-items');
    db.prepare(
      `INSERT INTO answer_items (id, activity_id, item_key, ordinal, type, payload_json, answer_key_json, max_score, created_at)
       VALUES ('ai_1', 'aa_items', 'A', 0, 'choice', '{"label":"A"}', '{"correct":"A"}', 1, ?)`,
    ).run(NOW);

    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_items (id, activity_id, item_key, ordinal, type, payload_json, max_score, created_at)
           VALUES ('ai_orphan', 'aa_missing', 'A', 0, 'choice', '{}', 1, ?)`,
        )
        .run(NOW),
    ).toThrow(/FOREIGN KEY/);

    // 同活动下 item_key 唯一
    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_items (id, activity_id, item_key, ordinal, type, payload_json, max_score, created_at)
           VALUES ('ai_dup', 'aa_items', 'A', 1, 'choice', '{}', 1, ?)`,
        )
        .run(NOW),
    ).toThrow(/UNIQUE/);

    db.prepare('DELETE FROM answer_activities WHERE id = ?').run('aa_items');
    expect((db.prepare('SELECT COUNT(*) AS n FROM answer_items WHERE activity_id = ?').get('aa_items') as any).n).toBe(
      0,
    );
  });

  it('answer_sessions：身份唯一索引（实名 / 匿名分别约束），attempt_no 可递增', () => {
    insertActivity(db, 'aa_sess', 'poll-sess');
    insertSession(db, 'ans_1', 'aa_sess', { studentId: 'stu-1' });

    // 同活动 + 同实名 + 同 attempt 再插一条 → 唯一索引拦截
    expect(() => insertSession(db, 'ans_2', 'aa_sess', { studentId: 'stu-1' })).toThrow(/UNIQUE/);
    // 换 attempt 允许（补考 / 重开）
    expect(() => insertSession(db, 'ans_3', 'aa_sess', { studentId: 'stu-1' }, 2)).not.toThrow();
    // 匿名键不同 → 视为不同身份
    expect(() => insertSession(db, 'ans_4', 'aa_sess', { anonKey: 'anon-a' })).not.toThrow();
    expect(() => insertSession(db, 'ans_5', 'aa_sess', { anonKey: 'anon-b' })).not.toThrow();
    // 匿名键相同 → 拦截
    expect(() => insertSession(db, 'ans_6', 'aa_sess', { anonKey: 'anon-a' })).toThrow(/UNIQUE/);
  });

  it('answer_sessions：外键指向 activity，CHECK 拒绝非法状态', () => {
    expect(() => insertSession(db, 'ans_orphan', 'aa_missing', { studentId: 'stu-x' })).toThrow(/FOREIGN KEY/);

    insertActivity(db, 'aa_sess_check', 'poll-sess-check');
    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_sessions (id, activity_id, student_id, attempt_no, status, started_at, created_at, updated_at)
           VALUES ('ans_bad', 'aa_sess_check', 'stu-1', 1, 'done', ?, ?, ?)`,
        )
        .run(NOW, NOW, NOW),
    ).toThrow(/CHECK/);
  });

  it('answer_responses：主键 (session_id, item_key) + 删除会话级联', () => {
    insertActivity(db, 'aa_resp', 'poll-resp');
    insertSession(db, 'ans_resp', 'aa_resp', { studentId: 'stu-1' });
    const insert = (itemKey: string) =>
      db
        .prepare(
          `INSERT INTO answer_responses (session_id, item_key, response_json, revision, updated_at)
           VALUES ('ans_resp', ?, '{"v":"A"}', 0, ?)`,
        )
        .run(itemKey, NOW);

    insert('Q1');
    expect(() => insert('Q1')).toThrow(/UNIQUE|PRIMARY/);
    insert('Q2');

    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_responses (session_id, item_key, response_json, revision, updated_at)
           VALUES ('ans_missing', 'Q1', '{}', 0, ?)`,
        )
        .run(NOW),
    ).toThrow(/FOREIGN KEY/);

    db.prepare('DELETE FROM answer_sessions WHERE id = ?').run('ans_resp');
    expect(
      (db.prepare('SELECT COUNT(*) AS n FROM answer_responses WHERE session_id = ?').get('ans_resp') as any).n,
    ).toBe(0);
  });

  it('answer_idempotency：主键 (session_id, client_request_id) 拒绝重复写入', () => {
    const insert = (requestId: string) =>
      db
        .prepare(
          `INSERT INTO answer_idempotency (session_id, client_request_id, request_hash, response_status, response_json, created_at)
           VALUES ('ans_idem', ?, 'hash', 200, '{}', ?)`,
        )
        .run(requestId, NOW);

    insert('req-1');
    expect(() => insert('req-1')).toThrow(/UNIQUE|PRIMARY/);
    expect(() => insert('req-2')).not.toThrow();
  });

  it('answer_events：actor_kind 受 CHECK 约束，seq 唯一索引拒绝同活动重复序号（迁移 103）', () => {
    insertActivity(db, 'aa_evt', 'poll-evt');
    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_events (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
           VALUES ('aev_bad', 'aa_evt', NULL, 1, 'submit', '{}', NULL, 'robot', ?)`,
        )
        .run(NOW),
    ).toThrow(/CHECK/);

    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_events (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
           VALUES ('aev_ok', 'aa_evt', NULL, 1, 'submit', '{}', NULL, 'user', ?)`,
        )
        .run(NOW),
    ).not.toThrow();

    // 同活动同 seq → 唯一索引拦截；不同活动同 seq 允许
    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_events (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
           VALUES ('aev_dup', 'aa_evt', NULL, 1, 'progress', '{}', NULL, 'user', ?)`,
        )
        .run(NOW),
    ).toThrow(/UNIQUE/);
    insertActivity(db, 'aa_evt_other', 'poll-evt-other');
    expect(() =>
      db
        .prepare(
          `INSERT INTO answer_events (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
           VALUES ('aev_other', 'aa_evt_other', NULL, 1, 'submit', '{}', NULL, 'user', ?)`,
        )
        .run(NOW),
    ).not.toThrow();

    const indexes = db.prepare('PRAGMA index_list(answer_events)').all() as { name: string; unique: number }[];
    expect(indexes.find((index) => index.name === 'idx_answer_events_activity_seq')?.unique).toBe(1);
  });

  it('迁移 103 增量演练：已存在的重复 seq 先去重，再建唯一索引', () => {
    const incremental = new Database(':memory:');
    incremental.pragma('foreign_keys = ON');
    try {
      const migrations = loadMigrationsFromDirectory(MIGRATIONS_DIR);
      const before103 = migrations.filter((migration) => !migration.name.startsWith('103_'));
      expect(before103.length).toBe(migrations.length - 1);
      runMigrations(incremental, before103);

      insertActivity(incremental, 'aa_evt_dup', 'poll-evt-dup');
      const insertEvent = (id: string, seq: number, createdAt: number) =>
        incremental
          .prepare(
            `INSERT INTO answer_events (id, activity_id, session_id, seq, event_type, payload_json, actor_id, actor_kind, created_at)
             VALUES (?, 'aa_evt_dup', NULL, ?, 'submit', '{}', NULL, 'user', ?)`,
          )
          .run(id, seq, createdAt);
      // 旧库可能因为单写者假设留下的重复序号（103 之前允许）
      insertEvent('aev_dup_1', 1, NOW);
      insertEvent('aev_dup_2', 1, NOW + 1);
      insertEvent('aev_dup_3', 2, NOW + 2);

      runMigrations(incremental, migrations);

      const rows = incremental
        .prepare('SELECT id, seq FROM answer_events WHERE activity_id = ? ORDER BY seq ASC')
        .all('aa_evt_dup') as { id: string; seq: number }[];
      // 保留 created_at 最早的那条，重复行被删除
      expect(rows).toEqual([
        { id: 'aev_dup_1', seq: 1 },
        { id: 'aev_dup_3', seq: 2 },
      ]);
      const indexes = incremental.prepare('PRAGMA index_list(answer_events)').all() as {
        name: string;
        unique: number;
      }[];
      expect(indexes.find((index) => index.name === 'idx_answer_events_activity_seq')?.unique).toBe(1);
    } finally {
      incremental.close();
    }
  });

  it('既有表结构不受影响（迁移是纯加法）', () => {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const names = tables.map((row) => row.name);
    // 旧答题通道的事实源表仍在，且没有新增列级别的破坏
    for (const legacy of [
      'classroom_quick_polls',
      'classroom_poll_votes',
      'classroom_buzzers',
      'classroom_exit_tickets',
      'lesson_quiz_submissions',
      'assessment_attempts',
      'courseware_attempt',
      'learning_surface_attempts',
    ]) {
      expect(names).toContain(legacy);
    }
  });

  it('增量库演练：先跑到 100 并落旧通道数据，再应用 101 后结构与金样一致、旧数据不丢', () => {
    const incremental = new Database(':memory:');
    incremental.pragma('foreign_keys = ON');
    try {
      const migrations = loadMigrationsFromDirectory(MIGRATIONS_DIR);
      // 101/102/103 都属于统一答题通道的增量，本用例只回退到 100 之前的状态
      const beforeAnswerChannel = migrations.filter((migration) => !/^(101|102|103)_/.test(migration.name));
      expect(beforeAnswerChannel.length).toBe(migrations.length - 3);
      runMigrations(incremental, beforeAnswerChannel);

      // 模拟线上存量：旧通道的历史行（lesson / student / courseware_attempt）
      incremental
        .prepare('INSERT INTO lessons (id, title, content, creator_id, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run('les-incremental', '存量课节', null, 'usr-old', NOW, NOW);
      incremental.prepare('INSERT INTO students (id, name, created_at) VALUES (?,?,?)').run('stu-old', '存量学生', NOW);
      incremental
        .prepare(
          'INSERT INTO courseware_attempt (id, courseware_id, student_id, started_at, status) VALUES (?,?,?,?,?)',
        )
        .run('att-old', 'cw-old', 'stu-old', NOW, 'completed');

      runMigrations(incremental, migrations);

      const newTables = (
        incremental
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'answer\\_%' ESCAPE '\\'")
          .all() as { name: string }[]
      ).map((row) => row.name);
      expect(newTables).toHaveLength(6);

      // 存量行原样保留
      expect((incremental.prepare('SELECT COUNT(*) AS n FROM lessons').get() as any).n).toBe(1);
      expect((incremental.prepare('SELECT COUNT(*) AS n FROM courseware_attempt').get() as any).n).toBe(1);
      expect((incremental.prepare('SELECT COUNT(*) AS n FROM answer_activities').get() as any).n).toBe(0);

      // 增量库结构与空库金样完全一致
      expect(extractSchemaSnapshot(incremental)).toEqual(loadSchemaGolden(MIGRATIONS_DIR).tables);
    } finally {
      incremental.close();
    }
  });
});
