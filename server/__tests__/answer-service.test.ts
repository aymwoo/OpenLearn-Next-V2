/* eslint-disable @typescript-eslint/no-explicit-any -- 路由/测试层沿用仓库既有的动态 JSON 读取口径，字段校验由契约与用例保证 */
/**
 * 统一答题通道领域服务（阶段 1）：绑定登记、行 → DTO 适配、开卷/交卷状态机、
 * 事件流水、幂等账本与插件题型注册表。
 *
 * 全部使用内存库（跑完全部迁移），不依赖 HTTP，也不触碰任何旧通道表。
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMigrationsFromDirectory, runMigrations } from '../utils/migrate.js';
import {
  appendAnswerEvent,
  ensureAnswerActivityBinding,
  getAnswerActivity,
  getAnswerActivityBySource,
  getAnswerSession,
  listAnswerEvents,
  listAnswerItems,
  startAnswerSession,
  submitAnswerSession,
} from '../services/answer/answer-service.js';
import {
  ANSWER_IDEMPOTENCY_TTL_MS,
  beginAnswerRequest,
  cleanupAnswerIdempotency,
  completeAnswerRequest,
  hashAnswerRequest,
} from '../services/answer/answer-idempotency.js';
import {
  AnswerTypeRegistry,
  isCompilableJsonSchema,
  type AnswerTypeProvider,
} from '../services/answer/answer-type-registry.js';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

describe('answer-service · 绑定登记与 DTO 适配', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, loadMigrationsFromDirectory(MIGRATIONS_DIR));
  });

  afterEach(() => db.close());

  it('按来源推导 adapter 与默认值，并登记投影模式', () => {
    const result = ensureAnswerActivityBinding(db, {
      sourceType: 'courseware',
      sourceId: 'cw:lesson-1',
      title: '互动课件',
      mode: 'projection',
      lessonId: 'lesson-1',
      classId: 'class-1',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.id).toMatch(/^aa_/);
    expect(result.value.adapter).toBe('courseware');
    expect(result.value.mode).toBe('projection');
    expect(result.value.sourceType).toBe('courseware');
    expect(result.value.status).toBe('open');
    expect(result.value.identityMode).toBe('named');
    expect(result.value.submitPolicy).toBe('replace');
    expect(result.value.reveal).toEqual({ afterSubmit: 'none', analysis: false });
  });

  it('同一 (source_type, source_id) 重复登记返回同一行，且不覆盖既有字段', () => {
    const first = ensureAnswerActivityBinding(db, {
      sourceType: 'poll',
      sourceId: 'poll-1',
      title: '第一次登记',
      status: 'open',
      now: 1,
    });
    expect(first.ok).toBe(true);

    const second = ensureAnswerActivityBinding(db, {
      sourceType: 'poll',
      sourceId: 'poll-1',
      title: '改名会覆盖吗',
      status: 'closed',
      now: 2,
    });
    expect(second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(second.value.id).toBe(first.value.id);
    expect(second.value.title).toBe('第一次登记');
    expect(second.value.status).toBe('open');
    expect(second.value.createdAt).toBe(1);
    expect(second.value.updatedAt).toBe(1);
  });

  it('缺 sourceId / title 时拒绝登记', () => {
    expect(ensureAnswerActivityBinding(db, { sourceType: 'poll', sourceId: '  ', title: 'x' }).ok).toBe(false);
    expect(ensureAnswerActivityBinding(db, { sourceType: 'poll', sourceId: 'p-1', title: '   ' }).ok).toBe(false);
  });

  it('DTO 映射：reveal / config 解析失败退回默认；答案键与匿名键不出现在 DTO', () => {
    const created = ensureAnswerActivityBinding(db, {
      sourceType: 'whiteboard_quiz',
      sourceId: 'el-1',
      title: '随堂测',
      revealPolicy: { afterSubmit: 'answer_index' },
      config: { options: ['A', 'B'] },
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    db.prepare(
      `INSERT INTO answer_items (id, activity_id, item_key, ordinal, type, payload_json, answer_key_json, max_score, created_at)
       VALUES ('ai_1', ?, 'A', 0, 'choice', '{"label":"A"}', '{"correct":"A"}', 1, 1)`,
    ).run(created.value.id);
    // 坏 reveal 行：读取不抛错，退回默认
    db.prepare('UPDATE answer_activities SET reveal_policy_json = ? WHERE id = ?').run('{oops', created.value.id);

    const activity = getAnswerActivity(db, created.value.id);
    expect(activity?.reveal).toEqual({ afterSubmit: 'none', analysis: false });

    const items = listAnswerItems(db, created.value.id);
    expect(items).toHaveLength(1);
    expect(items[0]).not.toHaveProperty('answerKey');
    expect(JSON.stringify(items)).not.toContain('correct');
  });

  it('按来源查询绑定', () => {
    ensureAnswerActivityBinding(db, { sourceType: 'exit_ticket', sourceId: 'sess-1', title: '通票' });
    expect(getAnswerActivityBySource(db, 'exit_ticket', 'sess-1')?.sourceId).toBe('sess-1');
    expect(getAnswerActivityBySource(db, 'exit_ticket', 'sess-2')).toBeNull();
  });
});

describe('answer-service · 开卷 / 交卷', () => {
  let db: Database.Database;
  let activityId: string;

  function makeActivity(overrides: Record<string, unknown> = {}): string {
    const result = ensureAnswerActivityBinding(db, {
      sourceType: 'poll',
      sourceId: `poll-${Math.random().toString(36).slice(2, 8)}`,
      title: '课堂投票',
      ...overrides,
    });
    if (!result.ok) throw new Error('activity seed failed');
    return result.value.id;
  }

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db, loadMigrationsFromDirectory(MIGRATIONS_DIR));
    activityId = makeActivity();
  });

  afterEach(() => db.close());

  it('实名开卷：首次创建 attempt=1，再次开卷返回同一会话（续答）', () => {
    const first = startAnswerSession(db, { activityId, studentId: 'stu-1', now: 10 });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(first.value.created).toBe(true);
    expect(first.value.session.attemptNo).toBe(1);
    expect(first.value.session.status).toBe('in_progress');
    expect(first.value.session.id).toMatch(/^ans_/);

    const second = startAnswerSession(db, { activityId, studentId: 'stu-1', now: 20 });
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(second.value.created).toBe(false);
    expect(second.value.session.id).toBe(first.value.session.id);
  });

  it('匿名开卷：anon_key 落库但不进 DTO', () => {
    const started = startAnswerSession(db, { activityId, anonKey: 'hmac-1', now: 10 });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.session.studentId).toBeNull();
    expect(JSON.stringify(started.value.session)).not.toContain('anon');

    const row = db.prepare('SELECT anon_key FROM answer_sessions WHERE id = ?').get(started.value.session.id) as {
      anon_key: string;
    };
    expect(row.anon_key).toBe('hmac-1');
  });

  it('身份必须二选一：同时给或都不给都拒绝', () => {
    expect(startAnswerSession(db, { activityId }).ok).toBe(false);
    expect(startAnswerSession(db, { activityId, studentId: 'stu-1', anonKey: 'k' }).ok).toBe(false);
  });

  it('活动不存在 / 已关闭时开卷被拒', () => {
    expect(startAnswerSession(db, { activityId: 'aa_missing', studentId: 'stu-1' })).toMatchObject({
      ok: false,
      code: 'ANSWER_NOT_FOUND',
    });

    const closedId = makeActivity({ status: 'closed' });
    expect(startAnswerSession(db, { activityId: closedId, studentId: 'stu-1' })).toMatchObject({
      ok: false,
      code: 'ANSWER_SESSION_CLOSED',
    });
  });

  it('replace：首次提交进入 submitted，二次提交覆盖并追加第二条事件', () => {
    const started = startAnswerSession(db, { activityId, studentId: 'stu-1', now: 10 });
    if (!started.ok) throw new Error('start failed');
    const sessionId = started.value.session.id;

    const firstSubmit = submitAnswerSession(db, { sessionId, now: 20 });
    expect(firstSubmit.ok).toBe(true);
    if (!firstSubmit.ok) return;
    expect(firstSubmit.value.status).toBe('submitted');
    expect(firstSubmit.value.submittedAt).toBe(20);
    expect(firstSubmit.value.revision).toBe(1);

    const secondSubmit = submitAnswerSession(db, { sessionId, now: 30 });
    expect(secondSubmit.ok).toBe(true);
    if (!secondSubmit.ok) return;
    expect(secondSubmit.value.status).toBe('submitted');
    expect(secondSubmit.value.submittedAt).toBe(30);
    expect(secondSubmit.value.revision).toBe(2);

    const events = listAnswerEvents(db, activityId);
    expect(events.map((event) => event.type)).toEqual(['submit', 'submit']);
    expect(events.map((event) => event.seq)).toEqual([1, 2]);
  });

  it('first_wins：提交后拒绝覆盖', () => {
    const sessionId = (() => {
      const started = startAnswerSession(db, {
        activityId: makeActivity({ submitPolicy: 'first_wins' }),
        studentId: 'stu-1',
      });
      if (!started.ok) throw new Error('start failed');
      return started.value.session.id;
    })();
    expect(submitAnswerSession(db, { sessionId }).ok).toBe(true);
    expect(submitAnswerSession(db, { sessionId })).toMatchObject({ ok: false, code: 'ANSWER_SESSION_CLOSED' });
  });

  it('single_winner：并发语义下只接受一个赢家', () => {
    const raceActivity = makeActivity({ submitPolicy: 'single_winner' });
    const first = startAnswerSession(db, { activityId: raceActivity, studentId: 'stu-1' });
    const second = startAnswerSession(db, { activityId: raceActivity, studentId: 'stu-2' });
    if (!first.ok || !second.ok) throw new Error('start failed');

    expect(submitAnswerSession(db, { sessionId: first.value.session.id }).ok).toBe(true);
    expect(submitAnswerSession(db, { sessionId: second.value.session.id })).toMatchObject({
      ok: false,
      code: 'ANSWER_SESSION_CLOSED',
    });
    expect(getAnswerSession(db, second.value.session.id)?.status).toBe('in_progress');
  });

  it('活动关闭后交卷被拒（已存在会话也一样）', () => {
    const started = startAnswerSession(db, { activityId, studentId: 'stu-1' });
    if (!started.ok) throw new Error('start failed');
    db.prepare("UPDATE answer_activities SET status = 'closed' WHERE id = ?").run(activityId);
    expect(submitAnswerSession(db, { sessionId: started.value.session.id })).toMatchObject({
      ok: false,
      code: 'ANSWER_SESSION_CLOSED',
    });
  });

  it('事件 afterSeq 增量拉取', () => {
    appendAnswerEvent(db, { activityId, type: 'progress', payload: { revision: 1 }, now: 1 });
    appendAnswerEvent(db, { activityId, type: 'submit', payload: { revision: 2 }, now: 2 });
    expect(listAnswerEvents(db, activityId, { afterSeq: 1 }).map((event) => event.type)).toEqual(['submit']);
  });
});

describe('answer-idempotency · 请求账本', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db, loadMigrationsFromDirectory(MIGRATIONS_DIR));
  });

  afterEach(() => db.close());

  it('首次 → 重放 → 异 hash 冲突', () => {
    const hash = hashAnswerRequest({ items: [{ itemKey: 'A', response: 'A' }] });
    expect(beginAnswerRequest(db, 'ans_1', 'req-1', hash)).toEqual({ kind: 'new' });

    completeAnswerRequest(db, 'ans_1', 'req-1', hash, 200, '{"ok":true}');
    expect(beginAnswerRequest(db, 'ans_1', 'req-1', hash)).toMatchObject({ kind: 'replay', status: 200 });
    expect(beginAnswerRequest(db, 'ans_1', 'req-1', 'different-hash')).toMatchObject({ kind: 'conflict' });
  });

  it('hash 与对象键序无关', () => {
    expect(hashAnswerRequest({ a: 1, b: 2 })).toBe(hashAnswerRequest({ b: 2, a: 1 }));
    expect(hashAnswerRequest({ a: 1 })).not.toBe(hashAnswerRequest({ a: 2 }));
  });

  it('并发重试不覆盖先落库的响应', () => {
    completeAnswerRequest(db, 'ans_1', 'req-1', 'h', 200, 'first');
    completeAnswerRequest(db, 'ans_1', 'req-1', 'h', 200, 'second');
    const replay = beginAnswerRequest(db, 'ans_1', 'req-1', 'h');
    expect(replay).toMatchObject({ kind: 'replay', body: 'first' });
  });

  it('TTL 清理只删过期行', () => {
    completeAnswerRequest(db, 'ans_1', 'old', 'h', 200, '{}');
    completeAnswerRequest(db, 'ans_1', 'fresh', 'h', 200, '{}');
    const now = Date.now();
    db.prepare('UPDATE answer_idempotency SET created_at = ? WHERE client_request_id = ?').run(
      now - ANSWER_IDEMPOTENCY_TTL_MS - 1,
      'old',
    );
    expect(cleanupAnswerIdempotency(db, { now })).toBe(1);
    expect(beginAnswerRequest(db, 'ans_1', 'fresh', 'h')).toMatchObject({ kind: 'replay' });
  });
});

describe('answer-type-registry · 插件题型注册', () => {
  function makeProvider(overrides: Partial<AnswerTypeProvider> = {}): AnswerTypeProvider {
    return {
      type: 'plugin:demo-plugin:multi_choice',
      version: 1,
      capabilities: ['answer:type:register'],
      teacherConfigSchema: { type: 'object', properties: { options: { type: 'array' } } },
      validateConfig: () => ({ ok: true, config: {} }),
      buildItems: () => [],
      grade: () => ({ score: 0 }),
      aggregate: () => [],
      ...overrides,
    };
  }

  const manifest = { id: 'demo-plugin', capabilitiesProposed: ['answer:type:register'] };

  it('合法注册 / 重复注册拒绝 / 可卸载自己的题型', () => {
    const registry = new AnswerTypeRegistry();
    expect(registry.register(makeProvider(), manifest)).toEqual({ ok: true, type: 'plugin:demo-plugin:multi_choice' });
    expect(registry.register(makeProvider(), manifest)).toMatchObject({ ok: false, code: 'TYPE_EXISTS' });
    expect(registry.get('plugin:demo-plugin:multi_choice')).toBeDefined();

    expect(registry.unregister('plugin:demo-plugin:multi_choice', 'other-plugin')).toBe(false);
    expect(registry.unregister('plugin:demo-plugin:multi_choice', 'demo-plugin')).toBe(true);
    expect(registry.get('plugin:demo-plugin:multi_choice')).toBeUndefined();
  });

  it('type 前缀必须与 manifest 一致', () => {
    const registry = new AnswerTypeRegistry();
    expect(registry.register(makeProvider({ type: 'multi_choice' }), manifest)).toMatchObject({
      ok: false,
      code: 'INVALID_TYPE_PREFIX',
    });
    expect(registry.register(makeProvider({ type: 'plugin:other:multi_choice' }), manifest)).toMatchObject({
      ok: false,
      code: 'INVALID_TYPE_PREFIX',
    });
    expect(registry.register(makeProvider({ type: 'plugin:demo-plugin:' }), manifest)).toMatchObject({
      ok: false,
      code: 'INVALID_TYPE_PREFIX',
    });
  });

  it('能力必须是 manifest 声明的子集（不可自增）', () => {
    const registry = new AnswerTypeRegistry();
    expect(
      registry.register(makeProvider({ capabilities: ['answer:type:register', 'answer:answer_key:read'] }), manifest),
    ).toMatchObject({ ok: false, code: 'UNDECLARED_CAPABILITY' });
  });

  it('teacherConfigSchema 结构非法时拒绝', () => {
    const registry = new AnswerTypeRegistry();
    expect(
      registry.register(makeProvider({ teacherConfigSchema: { type: 'unknown-type' } as any }), manifest),
    ).toMatchObject({ ok: false, code: 'INVALID_SCHEMA' });
    expect(
      registry.register(makeProvider({ teacherConfigSchema: { properties: 'nope' } as any }), manifest),
    ).toMatchObject({ ok: false, code: 'INVALID_SCHEMA' });
  });

  it('JSON Schema 结构校验：接受合法嵌套，拒绝非法 items / 组合器', () => {
    expect(isCompilableJsonSchema({ type: 'object', properties: { a: { type: 'string' } } })).toBe(true);
    expect(isCompilableJsonSchema({ anyOf: [{ type: 'string' }, { type: 'number' }] })).toBe(true);
    expect(isCompilableJsonSchema({ type: 'array', items: { type: 'string' } })).toBe(true);
    expect(isCompilableJsonSchema({ type: 'array', items: 'nope' })).toBe(false);
    expect(isCompilableJsonSchema({ oneOf: [] })).toBe(false);
    expect(isCompilableJsonSchema(null)).toBe(false);
  });
});
