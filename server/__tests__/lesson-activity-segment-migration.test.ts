import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { loadMigrationsFromDirectory, runMigrations } from '../utils/migrate.js';

/**
 * 迁移 095：学案活动按教学环节归类（Issue IL14JX）。
 *
 * 先跑到 094（与线上库一致），插入历史活动，再执行迁移，验证：
 *   - `lesson_activities.segment_id` 列存在且历史行为 NULL（不回填、不丢失）；
 *   - `(lesson_id, segment_id)` 索引存在。
 */
const MIGRATIONS_DIR = path.resolve(process.cwd(), 'migrations');

describe('迁移 095：lesson_activities.segment_id', () => {
  it('加列与索引，历史活动归属保持 NULL', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-segment-095-'));
    const db = new Database(path.join(dir, 'migrate.db'));
    try {
      const migrations = loadMigrationsFromDirectory(MIGRATIONS_DIR);
      const before = migrations.filter((m) => !m.name.startsWith('095_'));
      runMigrations(db, before);

      const now = 1_700_000_000_000;
      db.prepare(
        'INSERT INTO lessons (id, title, content, creator_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('lesson-095', '迁移测试课时', 'content', 'teacher-095', now, now);
      db.prepare(
        `INSERT INTO lesson_activities
           (id, lesson_id, order_index, type, title, required, visible, group_mode, created_at, updated_at)
         VALUES ('act-095', 'lesson-095', 0, 'reading', '历史活动', 1, 1, 'none', ?, ?)`,
      ).run(now, now);

      runMigrations(db, migrations);

      const columns = db.prepare('PRAGMA table_info(lesson_activities)').all() as { name: string }[];
      expect(columns.some((column) => column.name === 'segment_id')).toBe(true);

      const row = db.prepare("SELECT segment_id FROM lesson_activities WHERE id = 'act-095'").get() as
        { segment_id: string | null } | undefined;
      expect(row?.segment_id).toBeNull();

      const indexes = db.prepare('PRAGMA index_list(lesson_activities)').all() as { name: string }[];
      expect(indexes.some((index) => index.name === 'idx_lesson_activities_segment')).toBe(true);
    } finally {
      db.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
