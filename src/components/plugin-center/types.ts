import type { Language } from '../../i18n';
import type { PlatformCompat } from '../../types/platform-compat';
export type { Language };

export interface PluginType {
  id: string;
  name: string;
  status: string;
  created_at: number;
  manifest: string;
  execution_mode?: string;
  /** 实际沙箱：process / worker / inline。与 execution_mode（esm/legacy 加载器）不是同一字段。 */
  isolation_mode?: string;
  version?: string;
  has_frontend?: boolean;
  /** 平台版本适配结论（Issue IL0HAI）—— 服务端判定后下发。 */
  platformCompat?: PlatformCompat | null;
  /** Issue IL0WSX：全局状态（管理员唯一真相源）。 */
  globalStatus?: string;
  /** Issue IL0WSX：`null` = 无个人偏好行（继承全局）。 */
  userEnabled?: boolean | null;
  /** Issue IL0WSX：全局 active AND 个人未停用。 */
  effective?: boolean;
}

export interface ParsedManifest {
  id?: string;
  name?: string;
  version?: string;
  description?: string;
  author?: string;
  capabilitiesProposed?: string[];
  /** 插件声明的平台版本适配区间（manifest.engines.openlearn）。 */
  engines?: { openlearn?: string };
}

export interface ParsedAction {
  id: string;
  commandType: string;
  description?: string;
}

/** 卸载时的数据处理策略（Issue #141）。默认保留数据。 */
export type PluginDataPolicy = 'keep' | 'purge';

/** 卸载后保留在库中的「孤立插件数据」（GET /api/plugins/orphan-data）。 */
export interface OrphanDataItem {
  manifestId: string;
  pluginId: string;
  pluginName: string | null;
  pluginVersion: string | null;
  tableNames: string[];
  tableCount: number;
  rowCount: number;
  storageKeys: number;
  migrationVersion: number | null;
  lastExportPath: string | null;
  uninstalledAt: number;
  archiveDir?: string;
}

/** 插件中心内建子标签页。 */
export type BuiltinPluginStoreTab = 'store' | 'widgets' | 'dev' | 'logs' | 'community' | 'data' | 'my-scope';

/**
 * 插件中心子标签页。
 *
 * 除内建项外还允许 `plugin.center.tab` 贡献的自定义 tab id（Issue IKZWW7 · P2），
 * 故用 `BuiltinPluginStoreTab | (string & {})` —— 直接用 `string` 会丢掉内建项的
 * 字面量提示，用 `(string & {})` 既保留提示又允许任意贡献 id。
 */
export type PluginStoreTab = BuiltinPluginStoreTab | (string & {});

/** Issue IL0WSX：教师个人插件开关（服务端投影视图）。 */
export interface MyPluginScopeItem {
  id: string;
  manifestId: string;
  name: string;
  globalStatus: string;
  /** `null` = 缺行，继承全局。 */
  userEnabled: boolean | null;
  effective: boolean;
}

export interface PluginCenterProps {
  plugins: PluginType[];
  lang: Language;
  isAdmin?: boolean;
  storeTab: PluginStoreTab;
  setStoreTab: (tab: PluginStoreTab) => void;
  pluginCode: string;
  setPluginCode: (code: string) => void;
  installingPlugin: boolean;
  onInstall: () => void;
  onZipUpload: (
    file: File,
    executionMode: 'worker' | 'inline' | 'process',
    opts?: {
      mode?: 'install' | 'update';
      targetPluginId?: string;
      allowDowngrade?: boolean;
      approvePublicRoutes?: boolean;
    },
  ) => Promise<void>;
  onToggle: (id: string) => void;
  onDelete: (id: string, dataPolicy?: PluginDataPolicy) => void;
  /** Issue IL0WSX：教师「我的插件」个人开关数据。 */
  myScopes?: MyPluginScopeItem[];
  onSetMyScope?: (pluginId: string, enabled: boolean) => Promise<void> | void;
  onRefreshMyScopes?: () => Promise<void> | void;
  /** 课堂进行中时，切换个人开关需要二次确认。 */
  classroomInProgress?: boolean;
}

export const CAPABILITY_INFO: Record<
  string,
  {
    labelZh: string;
    labelEn: string;
    iconName: string;
    risk: 'low' | 'medium' | 'high';
    riskDescZh: string;
    riskDescEn: string;
  }
> = {
  'whiteboard:write': {
    labelZh: '写入交互白板内容',
    labelEn: 'Whiteboard Write Access',
    iconName: 'PenTool',
    risk: 'low',
    riskDescZh: '仅允许在当堂课白板上绘制线条和文本卡片',
    riskDescEn: 'Allows drawing lines and cards on active whiteboard',
  },
  'lesson:read': {
    labelZh: '读取课程教案与大纲',
    labelEn: 'Lesson Read Access',
    iconName: 'Eye',
    risk: 'low',
    riskDescZh: '仅读取当前已发布的课程章节结构与大纲内容',
    riskDescEn: 'Reads structural chapters of published lessons',
  },
  'student:read': {
    labelZh: '读取学生名单与考勤',
    labelEn: 'Student Roster Read Access',
    iconName: 'Users',
    risk: 'medium',
    riskDescZh: '获取班级学生基本学籍名录和出勤状态',
    riskDescEn: 'Accesses student roster and attendance records',
  },
  'database:custom_table': {
    labelZh: '创建插件自建独立数据表',
    labelEn: 'Custom DB Table Creation',
    iconName: 'Database',
    risk: 'medium',
    riskDescZh: '允许在 SQLite 数据库中动态建表存储该插件业务数据',
    riskDescEn: 'Allows dynamic table creation in SQLite DB',
  },
};
