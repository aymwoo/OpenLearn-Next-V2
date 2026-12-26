/**
 * 统一答题通道契约（阶段 1）：状态机、提交策略、错误码、ID 规则、DTO 解析。
 * 纯函数测试，不触碰数据库。
 */
import { describe, it, expect } from 'vitest';
import {
  ANSWER_ADAPTERS,
  ANSWER_ERROR_CODES,
  ANSWER_ERROR_STATUS,
  ANSWER_SESSION_TRANSITIONS,
  ANSWER_SOURCE_ADAPTER,
  ANSWER_SOURCE_TYPES,
  DEFAULT_ANSWER_REVEAL_POLICY,
  canTransitionSession,
  decideSubmit,
  isAnswerActivityId,
  makeAnswerActivityId,
  makeAnswerSessionId,
  makeProjectedSessionId,
  parseAnswerRevealPolicy,
  parseAnswerSessionId,
  type AnswerSubmitContext,
} from '../../packages/core/answer-contract/index.js';

describe('answer-contract · 状态机', () => {
  it('in_progress 只能进入 submitted', () => {
    expect(canTransitionSession('in_progress', 'submitted')).toBe(true);
    expect(canTransitionSession('in_progress', 'graded')).toBe(false);
    expect(canTransitionSession('in_progress', 'released')).toBe(false);
    expect(canTransitionSession('in_progress', 'in_progress')).toBe(false);
  });

  it('graded 允许 regrade（回到 submitted）与 release', () => {
    expect(canTransitionSession('graded', 'released')).toBe(true);
    expect(canTransitionSession('graded', 'submitted')).toBe(true);
  });

  it('released 是终态', () => {
    expect(ANSWER_SESSION_TRANSITIONS.released).toEqual([]);
    expect(canTransitionSession('released', 'graded')).toBe(false);
  });
});

describe('answer-contract · 提交策略', () => {
  const base: AnswerSubmitContext = {
    submitPolicy: 'replace',
    activityStatus: 'open',
    sessionStatus: 'in_progress',
    hasWinner: false,
  };

  it('活动不在 open 时一律拒绝（closed / archived / draft）', () => {
    for (const status of ['draft', 'closed', 'archived'] as const) {
      expect(decideSubmit({ ...base, activityStatus: status })).toBe('reject_closed');
    }
  });

  it('replace：首次接受，已提交后可覆盖', () => {
    expect(decideSubmit(base)).toBe('accept');
    expect(decideSubmit({ ...base, sessionStatus: 'submitted' })).toBe('replace');
  });

  it('first_wins：已提交后拒绝覆盖', () => {
    expect(decideSubmit({ ...base, submitPolicy: 'first_wins' })).toBe('accept');
    expect(decideSubmit({ ...base, submitPolicy: 'first_wins', sessionStatus: 'submitted' })).toBe('reject_first_wins');
  });

  it('single_winner：已有赢家时拒绝第二个会话，赢家自己再次提交也拒绝', () => {
    expect(decideSubmit({ ...base, submitPolicy: 'single_winner' })).toBe('accept');
    expect(decideSubmit({ ...base, submitPolicy: 'single_winner', hasWinner: true })).toBe('reject_single_winner');
    expect(decideSubmit({ ...base, submitPolicy: 'single_winner', sessionStatus: 'submitted' })).toBe(
      'reject_single_winner',
    );
  });
});

describe('answer-contract · 错误码', () => {
  it('错误码与 HTTP 状态一一对应（§5.3）', () => {
    expect(ANSWER_ERROR_STATUS[ANSWER_ERROR_CODES.INVALID_RESPONSE]).toBe(400);
    expect(ANSWER_ERROR_STATUS[ANSWER_ERROR_CODES.FORBIDDEN]).toBe(403);
    expect(ANSWER_ERROR_STATUS[ANSWER_ERROR_CODES.NOT_FOUND]).toBe(404);
    expect(ANSWER_ERROR_STATUS[ANSWER_ERROR_CODES.SESSION_CLOSED]).toBe(409);
    expect(ANSWER_ERROR_STATUS[ANSWER_ERROR_CODES.IDEMPOTENCY_CONFLICT]).toBe(409);
    expect(ANSWER_ERROR_STATUS[ANSWER_ERROR_CODES.SOURCE_RETIRED]).toBe(410);
  });
});

describe('answer-contract · ID 规则', () => {
  it('活动 / 会话 id 带稳定前缀且可识别', () => {
    expect(makeAnswerActivityId('01HX')).toBe('aa_01HX');
    expect(makeAnswerSessionId('01HY')).toBe('ans_01HY');
    expect(isAnswerActivityId('aa_01HX')).toBe(true);
    expect(isAnswerActivityId('ans_01HY')).toBe(false);
    expect(() => makeAnswerActivityId('  ')).toThrow();
  });

  it('解析 native 会话 id', () => {
    expect(parseAnswerSessionId('ans_01HY')).toEqual({ kind: 'native', uuid: '01HY' });
    expect(parseAnswerSessionId('ans_')).toBeNull();
    expect(parseAnswerSessionId('random')).toBeNull();
  });

  it('解析投影会话 id（proj:<sourceType>:<nativeId>，nativeId 可含冒号）', () => {
    const projected = makeProjectedSessionId('assessment', 'att_1:extra');
    expect(projected).toBe('proj:assessment:att_1:extra');
    expect(parseAnswerSessionId(projected)).toEqual({
      kind: 'projected',
      sourceType: 'assessment',
      nativeId: 'att_1:extra',
    });
  });

  it('未知来源的投影 id 判为非法', () => {
    expect(parseAnswerSessionId('proj:nope:1')).toBeNull();
    expect(parseAnswerSessionId('proj:assessment:')).toBeNull();
    expect(() => makeProjectedSessionId('assessment', ' ')).toThrow();
  });
});

describe('answer-contract · 来源与可见性', () => {
  it('每个来源都有适配器映射', () => {
    for (const source of ANSWER_SOURCE_TYPES) {
      expect(ANSWER_ADAPTERS).toContain(ANSWER_SOURCE_ADAPTER[source]);
    }
  });

  it('reveal_policy_json 宽容解析：非法 / 缺省退回默认', () => {
    expect(parseAnswerRevealPolicy(null)).toEqual(DEFAULT_ANSWER_REVEAL_POLICY);
    expect(parseAnswerRevealPolicy('{bad json')).toEqual(DEFAULT_ANSWER_REVEAL_POLICY);
    expect(parseAnswerRevealPolicy('"string"')).toEqual(DEFAULT_ANSWER_REVEAL_POLICY);
    expect(parseAnswerRevealPolicy('{"afterSubmit":"score","analysis":true}')).toEqual({
      afterSubmit: 'score',
      analysis: true,
    });
    // 未知的 afterSubmit 值降级为 none，不透传
    expect(parseAnswerRevealPolicy('{"afterSubmit":"everything"}')).toEqual(DEFAULT_ANSWER_REVEAL_POLICY);
  });
});
