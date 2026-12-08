import { IPointsDimensionRegistry, PointsDimensionSpec } from './interfaces.js';

export class PointsDimensionRegistry implements IPointsDimensionRegistry {
  private dimensions: Map<string, PointsDimensionSpec> = new Map();

  constructor() {
    this.registerDefaults();
  }

  private registerDefaults() {
    const defaults: PointsDimensionSpec[] = [
      {
        id: 'attendance',
        name: '考勤出勤分',
        category: 'builtin',
        defaultWeight: 0.15,
        maxScore: 100,
        description: '出勤、迟到、请假与缺勤折算得分',
      },
      {
        id: 'progress',
        name: '学习进度分',
        category: 'builtin',
        defaultWeight: 0.25,
        maxScore: 100,
        description: '课时学习进度与完成度折算得分',
      },
      {
        id: 'assignment',
        name: '平时作业分',
        category: 'builtin',
        defaultWeight: 0.35,
        maxScore: 100,
        description: '平时作业提交与教师批改得分',
      },
      {
        id: 'exam',
        name: '期末/大考得分',
        category: 'builtin',
        defaultWeight: 0.25,
        maxScore: 100,
        description: '期末考试与阶段性测验卷面得分',
      },
      // ── 积分商城 M1（G11 / R2）────────────────────────────────────────
      // 商城货币维度：兑换服务与余额接口的默认维度。此前只在代码常量里
      // 出现、未进注册表，导致「维度管理」UI 看不到它，也无法被治理。
      // 教师发分时须显式选择本维度，学生商城余额才会 > 0。
      {
        id: 'reward_credit',
        name: '商城积分',
        category: 'builtin',
        defaultWeight: 0,
        description: '积分商城专用货币，可由教师发分时显式选取',
      },
      // 教师端实际在用、但此前从未注册的绩效维度。注册表是维度治理的
      // 唯一真相，缺注册会让雷达档案与维度下拉都看不到真实在用的分。
      {
        id: 'logic_clarity',
        name: '逻辑清晰',
        category: 'builtin',
        defaultWeight: 0,
        description: '课堂抽问：算法流程叙述规范',
      },
      {
        id: 'creative_bonus',
        name: '创意满分',
        category: 'builtin',
        defaultWeight: 0,
        description: '课堂抽问/小组加分：方案构思新颖独特',
      },
      {
        id: 'brave_speech',
        name: '勇于发言',
        category: 'builtin',
        defaultWeight: 0,
        description: '课堂抽问：积极参与大胆质疑',
      },
      {
        id: 'peer_help',
        name: '互助示范',
        category: 'builtin',
        defaultWeight: 0,
        description: '课堂抽问：协助同伴答疑排错',
      },
      {
        id: 'diligence',
        name: '勤奋分',
        category: 'builtin',
        defaultWeight: 0,
        description: '演示数据与学习习惯激励',
      },
      {
        id: 'micro_adjust',
        name: '课堂微调',
        category: 'builtin',
        defaultWeight: 0,
        description: '教师课堂即时 ±1/±2 微调',
      },
      {
        id: 'attribution',
        name: '课堂表现',
        category: 'builtin',
        defaultWeight: 0,
        description: '成长档案弹窗发起的课堂表现加分',
      },
      {
        id: 'xuean_activity',
        name: '学案活动',
        category: 'builtin',
        defaultWeight: 0,
        description: '学案活动批阅得分',
      },
    ];

    defaults.forEach((dim) => this.registerDimension(dim));
  }

  registerDimension(spec: PointsDimensionSpec): void {
    if (!spec || !spec.id) {
      throw new Error('Points dimension specification must include a valid id');
    }
    this.dimensions.set(spec.id, spec);
  }

  /**
   * 注销维度（审计 D-1）。
   *
   * 拒绝注销 `category === 'builtin'` 的内置维度 —— 平台的三个基础维度
   * （progress / assignment / exam）是所有评分的分母，插件无权移除。
   *
   * @returns 是否真的移除了（内置维度或不存在时返回 false）
   */
  unregisterDimension(id: string): boolean {
    const existing = this.dimensions.get(id);
    if (!existing) return false;
    if (existing.category === 'builtin') {
      console.warn(`[PointsDimensionRegistry] 拒绝注销内置维度 "${id}"`);
      return false;
    }
    return this.dimensions.delete(id);
  }

  getDimension(id: string): PointsDimensionSpec | undefined {
    return this.dimensions.get(id);
  }

  listDimensions(): PointsDimensionSpec[] {
    return Array.from(this.dimensions.values());
  }
}
