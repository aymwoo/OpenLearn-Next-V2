import { describe, it, expect, vi, afterEach } from 'vitest';
import { normalizeCoursewareMessage } from '../courseware-message';

/**
 * IL1EYK：交互课件成绩嗅探归一化。
 *
 * 背景（实测取证，见 issue 评论）：
 * - 平台自研出题器导出的 HTML 课件上报的是 `JSON.stringify({ name, value })`
 *   —— 一段**字符串**、没有 `type` 字段。
 * - 宿主两处监听器（CoursewareHost / lms-bridge）都在 `typeof data !== 'object'`
 *   这一步就 return，于是这类课件的成绩被**静默丢弃**：
 *   课件里显示 8/8，平台一条事件都没有。
 * - 对照实验：同样场景换成 `{ type: 'LMS_SUBMIT', payload }` 对象信封即可正常入库。
 *
 * 因此需要一个纯函数把「字符串 / 对象」「信封 / legacy 裸 {name,value}」统一成
 * 一个可判定的结构，且解析必须受长度上限约束，不能对任意跨窗口消息做 JSON.parse。
 */

afterEach(() => {
  vi.restoreAllMocks();
});

describe('normalizeCoursewareMessage - legacy {name, value} 归一化', () => {
  it('把 JSON 字符串形态的 {name, value} 归一化为 submit 事件', () => {
    const result = normalizeCoursewareMessage(JSON.stringify({ name: '中国人工智能发展', value: 8 }));

    expect(result.kind).toBe('submit');
    expect(result.origin).toBe('legacy-string');
    expect(result.score).toBe(8);
    expect(result.title).toBe('中国人工智能发展');
  });

  it('把对象形态的 {name, value} 归一化为 submit 事件', () => {
    const result = normalizeCoursewareMessage({ name: '二进制卡片', value: 100 });

    expect(result.kind).toBe('submit');
    expect(result.origin).toBe('legacy-object');
    expect(result.score).toBe(100);
  });

  it('接受字符串数字作为 value（出题器可能写成 "8"）', () => {
    const result = normalizeCoursewareMessage({ name: '练习', value: '8' });

    expect(result.kind).toBe('submit');
    expect(result.score).toBe(8);
  });

  it('value 非数值时判为 unknown/invalid-score，不猜分', () => {
    const result = normalizeCoursewareMessage({ name: '练习', value: '满分' });

    expect(result.kind).toBe('unknown');
    expect(result.reason).toBe('invalid-score');
  });

  it('只有 name 没有 value 时判为 unknown/missing-score', () => {
    const result = normalizeCoursewareMessage({ name: '练习' });

    expect(result.kind).toBe('unknown');
    expect(result.reason).toBe('missing-score');
  });
});

describe('normalizeCoursewareMessage - 既有 type 信封保持不变', () => {
  it('LMS_SUBMIT 透传 score / total / completion / attempt_id', () => {
    const result = normalizeCoursewareMessage({
      type: 'LMS_SUBMIT',
      attempt_id: 'att-1',
      payload: { score: 100, total: 100, completion: 1 },
    });

    expect(result.kind).toBe('submit');
    expect(result.origin).toBe('envelope');
    expect(result.score).toBe(100);
    expect(result.total).toBe(100);
    expect(result.completion).toBe(1);
    expect(result.attemptId).toBe('att-1');
  });

  it('courseware:score 归一化为 submit', () => {
    const result = normalizeCoursewareMessage({
      type: 'courseware:score',
      payload: { score: 6, total: 8 },
    });

    expect(result.kind).toBe('submit');
    expect(result.score).toBe(6);
    expect(result.total).toBe(8);
  });

  it('LMS_SAVE_PROGRESS 归一化为 progress', () => {
    const result = normalizeCoursewareMessage({
      type: 'LMS_SAVE_PROGRESS',
      payload: { completion: 0.5 },
    });

    expect(result.kind).toBe('progress');
    expect(result.completion).toBe(0.5);
  });

  it('LMS_FINISH 归一化为 finish', () => {
    const result = normalizeCoursewareMessage({
      type: 'LMS_FINISH',
      payload: { completion: 1 },
    });

    expect(result.kind).toBe('finish');
    expect(result.completion).toBe(1);
  });
});

describe('normalizeCoursewareMessage - 丢弃必须留痕（不能静默）', () => {
  it('未知 type 返回 unknown/unsupported-type 并保留原始 type', () => {
    const result = normalizeCoursewareMessage({ type: 'LMS_SOMETHING_NEW' });

    expect(result.kind).toBe('unknown');
    expect(result.reason).toBe('unsupported-type');
    expect(result.protocol).toBe('LMS_SOMETHING_NEW');
  });

  it('非 JSON 字符串判为 unknown/invalid-json', () => {
    const result = normalizeCoursewareMessage('hello');

    expect(result.kind).toBe('unknown');
    expect(result.reason).toBe('invalid-json');
  });

  it('非对象（null / 数字 / 布尔）判为 unknown/non-object', () => {
    expect(normalizeCoursewareMessage(null).reason).toBe('non-object');
    expect(normalizeCoursewareMessage(42).reason).toBe('non-object');
    expect(normalizeCoursewareMessage(true).reason).toBe('non-object');
  });

  it('数组判为 unknown/non-object', () => {
    expect(normalizeCoursewareMessage([1, 2, 3]).reason).toBe('non-object');
  });
});

describe('normalizeCoursewareMessage - 解析上限（性能约束）', () => {
  it('超长字符串不解析，直接判为 unknown/too-large', () => {
    const parseSpy = vi.spyOn(JSON, 'parse');
    const huge = JSON.stringify({ name: 'x'.repeat(200_000), value: 8 });

    const result = normalizeCoursewareMessage(huge);

    expect(result.kind).toBe('unknown');
    expect(result.reason).toBe('too-large');
    expect(parseSpy).not.toHaveBeenCalled();
  });

  it('长度上限可配置，边界内正常解析', () => {
    const payload = JSON.stringify({ name: '练习', value: 3 });

    expect(normalizeCoursewareMessage(payload, { maxParseLength: payload.length }).kind).toBe('submit');
    expect(normalizeCoursewareMessage(payload, { maxParseLength: payload.length - 1 }).reason).toBe('too-large');
  });
});
