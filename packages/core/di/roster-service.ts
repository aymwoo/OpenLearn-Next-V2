/**
 * 受管名册读取服务（Issue #366）。
 *
 * 只读、字段最小化：`classes` / `students` / `class_students` 是 sql-guard 的禁读表，
 * 插件需要班级与成员信息时走这里，而不是 SQL。返回体刻意不含 email / private_notes /
 * password / 班级口令 —— 受管通道的价值就在于「能拿到该拿的，拿不到不该拿的」。
 */
import type { Database } from 'better-sqlite3';
import type { IClassRosterService, RosterClassSummary, RosterStudentRef } from './interfaces.js';

export class ClassRosterService implements IClassRosterService {
  constructor(private readonly db: Database) {}

  async listClasses(): Promise<RosterClassSummary[]> {
    const rows = this.db
      .prepare(
        `SELECT c.id AS id, c.name AS name, COUNT(cs.student_id) AS student_count
           FROM classes c
           LEFT JOIN class_students cs ON cs.class_id = c.id
          GROUP BY c.id, c.name
          ORDER BY c.created_at DESC, c.name ASC`,
      )
      .all() as { id: string; name: string; student_count: number }[];
    return rows.map((row) => ({ id: row.id, name: row.name, studentCount: Number(row.student_count) }));
  }

  /**
   * 某个学生已加入的班级（最小字段）。
   *
   * 与 `listClasses()`（全站）不同，这里按 `class_students` 收紧到该生自己的班级，
   * 供学生侧插件（如商城）解析「余额/兑换属于哪个班」而无需猜或遍历全站班级。
   * 仍不含班级口令、教师、成员名单等敏感字段。
   */
  async listStudentClasses(studentId: string): Promise<RosterClassSummary[]> {
    const rows = this.db
      .prepare(
        `SELECT c.id AS id, c.name AS name, COUNT(all_cs.student_id) AS student_count
           FROM class_students mine
           JOIN classes c ON c.id = mine.class_id
           LEFT JOIN class_students all_cs ON all_cs.class_id = c.id
          WHERE mine.student_id = ?
          GROUP BY c.id, c.name
          ORDER BY c.created_at DESC, c.name ASC`,
      )
      .all(studentId) as { id: string; name: string; student_count: number }[];
    return rows.map((row) => ({ id: row.id, name: row.name, studentCount: Number(row.student_count) }));
  }

  async listClassStudents(classId: string): Promise<RosterStudentRef[]> {
    const rows = this.db
      .prepare(
        `SELECT s.id AS id, s.name AS name, s.student_number AS student_number
           FROM class_students cs
           JOIN students s ON s.id = cs.student_id
          WHERE cs.class_id = ?
          ORDER BY s.name ASC`,
      )
      .all(classId) as { id: string; name: string; student_number: string | null }[];
    return rows.map(toStudentRef);
  }

  async getStudent(studentId: string): Promise<RosterStudentRef | null> {
    const row = this.db.prepare('SELECT id, name, student_number FROM students WHERE id = ?').get(studentId) as
      { id: string; name: string; student_number: string | null } | undefined;
    return row ? toStudentRef(row) : null;
  }
}

function toStudentRef(row: { id: string; name: string; student_number: string | null }): RosterStudentRef {
  return { id: row.id, name: row.name, studentNumber: row.student_number ?? null };
}
