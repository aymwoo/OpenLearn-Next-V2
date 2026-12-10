/**
 * 课堂词云的分词与去标识（Issue IL1C2T 阶段 2）。
 *
 * 不引入分词依赖：中文按「标点/空白切句 + 2~3 字滑窗」取候选，英文/数字按词，
 * 再用停用词与高频虚词过滤。目标不是语言学精度，而是给大屏一个匿名、可读的
 * 话题概览 —— 原文只留在业务表，绝不从这里回传。
 */

const CJK = /[\u4e00-\u9fa5]/;

/** 高频虚词/无信息词：单字与常见双字组合。 */
const STOP_WORDS = new Set([
  '的',
  '了',
  '是',
  '我',
  '你',
  '他',
  '她',
  '它',
  '们',
  '这',
  '那',
  '在',
  '有',
  '和',
  '与',
  '就',
  '也',
  '都',
  '很',
  '还',
  '要',
  '会',
  '说',
  '着',
  '过',
  '吧',
  '吗',
  '呢',
  '啊',
  '呀',
  '哦',
  '嗯',
  '一个',
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '这样',
  '那样',
  '因为',
  '所以',
  '但是',
  '如果',
  '可以',
  '没有',
  '什么',
  '怎么',
  '自己',
  '就是',
  '还是',
  '不是',
  '觉得',
  '认为',
  '比较',
  '非常',
  '真的',
  '应该',
  '可能',
  '一些',
  '有点',
  '然后',
  '而且',
  'the',
  'and',
  'for',
  'with',
  'that',
  'this',
  'you',
  'are',
  'was',
  'were',
  'have',
  'has',
  'but',
  'not',
  'can',
  'will',
  'from',
  'they',
  'very',
]);

export interface WordCount {
  text: string;
  count: number;
}

function pushCandidate(map: Map<string, number>, word: string): void {
  const trimmed = word.trim();
  if (!trimmed) return;
  if (trimmed.length < 2) return;
  if (STOP_WORDS.has(trimmed)) return;
  map.set(trimmed, (map.get(trimmed) ?? 0) + 1);
}

/**
 * 从若干条文本里抽词频。
 *
 * @param texts 参与统计的文本（调用方保证窗口内的去标识范围）
 * @param limit 返回的候选词条上限
 */
export function buildWordCloud(texts: string[], limit = 12): WordCount[] {
  const counts = new Map<string, number>();

  for (const raw of texts) {
    if (typeof raw !== 'string') continue;
    // 去掉链接与@，避免把 URL/账号带上大屏
    const cleaned = raw
      .replace(/https?:\/\/\S+/gi, ' ')
      .replace(/@[^\s，。！？；：,.!?;:]+/g, ' ')
      .replace(/[#*_>`~]/g, ' ');
    const segments = cleaned.split(/[^\p{L}\p{N}]+/u).filter(Boolean);

    for (const segment of segments) {
      if (!CJK.test(segment)) {
        if (segment.length >= 2 && segment.length <= 24) {
          pushCandidate(counts, segment.toLowerCase());
        }
        continue;
      }
      // 中文：整段（<=6 字）与 2-4 字滑窗都作为候选；短句更可读
      if (segment.length <= 6) pushCandidate(counts, segment);
      for (let size = 2; size <= Math.min(4, segment.length); size += 1) {
        for (let i = 0; i + size <= segment.length; i += 1) {
          pushCandidate(counts, segment.slice(i, i + size));
        }
      }
    }
  }

  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([text, count]) => ({ text, count }));
}

/** 去标识展示文本：折叠空白、截断长度，不保留任何作者线索。 */
export function sanitizeCuratedText(raw: string, maxLength = 160): string {
  const cleaned = String(raw ?? '')
    .replace(/https?:\/\/\S+/gi, '[链接]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLength ? `${cleaned.slice(0, maxLength)}…` : cleaned;
}
