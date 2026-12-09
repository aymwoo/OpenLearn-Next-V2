import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { listFromEnvelope } from '../../utils/listEnvelope.js';
import { useAppStore } from '../../store/appStore';
import { getSocketInstance } from '../../services/socket-service';
import { CoursewareAnswerDetailsPanel } from './CoursewareAnswerDetailsPanel';

/** 与 `GET /api/courseware/scores/view` 的 UnifiedCoursewareScoreRow 对齐。 */
export interface CoursewareScoreRow {
  coursewareUuid: string;
  coursewareName: string;
  studentId: string;
  studentName: string;
  lessonId: string | null;
  /** 该行成绩对应的 `courseware_attempt.id`；无关联时为空，也就读不到逐题明细。 */
  attemptId?: string | null;
  score: number | null;
  completion: number | null;
  maxScore: number | null;
  status: string;
  source: 'learning-surface' | 'courseware-attempt';
  hasSurfaceAttempt: boolean;
  updatedAt: number;
}

const PLACEHOLDER_STUDENT_IDS = new Set(['guest', 'teacher', 'teacher_preview']);
const SUBMITTED_STATUSES = new Set(['completed', 'submitted', 'finished', 'graded']);
const REFRESH_INTERVAL_MS = 5000;
/** 浮层一次渲染的榜单行数：名次仍按全量数据算，只分批展示以控住 DOM 规模。 */
const PAGE_ROWS = 50;

/** 名次：按分数降序，同分并列（88/88/70 → 1/1/3）；未评分不参与排名。 */
export function computeAttemptRanks(rows: CoursewareScoreRow[]): Map<string, number> {
  const scored = rows
    .filter((row) => typeof row.score === 'number')
    .slice()
    .sort((a, b) => (b.score as number) - (a.score as number));
  const ranks = new Map<string, number>();
  let rank = 0;
  let prevScore: number | null = null;
  scored.forEach((row, index) => {
    const score = row.score as number;
    if (prevScore === null || score < prevScore) {
      rank = index + 1;
      prevScore = score;
    }
    ranks.set(row.studentId, rank);
  });
  return ranks;
}

export function sortAttemptsByRank(rows: CoursewareScoreRow[], ranks: Map<string, number>): CoursewareScoreRow[] {
  return rows.slice().sort((a, b) => {
    const ra = ranks.get(a.studentId) ?? Number.MAX_SAFE_INTEGER;
    const rb = ranks.get(b.studentId) ?? Number.MAX_SAFE_INTEGER;
    if (ra !== rb) return ra - rb;
    return (a.studentName || a.studentId).localeCompare(b.studentName || b.studentId, 'zh-Hans-CN');
  });
}

/** 统一成绩视图的请求地址：课节 / 班级只在有值时才带，保持旧调用方 URL 不变。 */
export function buildScoreViewUrl(input: {
  coursewareUuid: string;
  lessonId?: string | null;
  classId?: string | null;
}): string {
  const params = new URLSearchParams({ coursewareUuid: input.coursewareUuid, pageSize: 'all' });
  if (input.lessonId) params.set('lessonId', input.lessonId);
  if (input.classId) params.set('classId', input.classId);
  return `/api/courseware/scores/view?${params.toString()}`;
}

/**
 * 白板课件 / 学习面的实时成绩浮层。
 *
 * 从已删除的 `HtmlAppletFrame` 迁出：只负责拉取某个课件的成绩并展示榜单，
 * 沙箱与内容渲染由 `CoursewareHost` / `LearningSurfaceHost` 承担。
 *
 * 数据源是 courseware_attempt + learning_surface_attempts 的**统一只读视图**：
 * Surface 有分时以 Surface 为准，旧链路成绩作为回退。Surface attempt 尚无独立
 * socket 事件，故面板展开时额外做低频轮询兜底。
 *
 * 三个口径（Issue IL1BKS）：
 * 1. **课节 + 班级**：`lessonId` / `classId` 由挂载点透传。服务端对教师要求 `classId`
 *    （按班授权），`lessonId` 只统计当前课节的提交；不传就会变成「全班历史一次看」。
 * 2. **学生只看自己**：服务端对学生强制注入 `studentId`，返回的行恒为本人，
 *    因此学生端不展示名次，也不写「全班第 X/N 名」——那只是 1/1 的假象。
 * 3. **行尾百分比是完成度**：来自 `completion`，答对答错都是 100%，与正确率无关。
 * 展开某个学生后按 `attemptId` 读逐题明细，查看他实际选了哪个选项、判对判错。
 */
export function CoursewareScoresOverlay({
  coursewareUuid,
  lessonId,
  classId,
  myStudentId: myStudentIdProp,
}: {
  coursewareUuid: string;
  /** 当前课节：只统计这一节课的提交（旧链路按 085 关联归属课节）。 */
  lessonId?: string | null;
  /** 当前班级：普通教师必填，否则服务端 400（管理员可跨班查询）。 */
  classId?: string | null;
  /** 覆盖当前学生 id（测试与嵌入方显式传入；不传时从会话读取）。 */
  myStudentId?: string | null;
}) {
  const session = useAppStore((s) => s.session);
  const [rows, setRows] = useState<CoursewareScoreRow[]>([]);
  const [showScores, setShowScores] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_ROWS);
  /** 展开的作答明细：一次只展开一个学生，避免长榜单把 DOM 撑爆。 */
  const [expandedStudentId, setExpandedStudentId] = useState<string | null>(null);

  useEffect(() => {
    if (!coursewareUuid) return;
    let cancelled = false;
    const url = buildScoreViewUrl({ coursewareUuid, lessonId, classId });
    const fetchScores = () => {
      fetch(url)
        .then((r) => (r.ok ? r.json() : { data: [] }))
        .then((body: unknown) => {
          if (cancelled) return;
          setRows(listFromEnvelope<CoursewareScoreRow>(body));
          setVisibleCount(PAGE_ROWS);
        })
        .catch(() => {});
    };

    fetchScores();

    let socket: ReturnType<typeof getSocketInstance> | null = null;
    try {
      socket = getSocketInstance();
      socket?.on('courseware-attempt-updated', fetchScores);
    } catch {
      // socket 不可用时由轮询兜底
    }
    const timer = showScores ? setInterval(fetchScores, REFRESH_INTERVAL_MS) : null;

    return () => {
      cancelled = true;
      if (socket) socket.off('courseware-attempt-updated', fetchScores);
      if (timer) clearInterval(timer);
    };
  }, [coursewareUuid, lessonId, classId, showScores]);

  const submittedRows = rows.filter((row) => SUBMITTED_STATUSES.has(row.status));
  const scoredRows = submittedRows.filter((row) => typeof row.score === 'number');
  const avgScore =
    scoredRows.length > 0 ? scoredRows.reduce((sum, row) => sum + (row.score || 0), 0) / scoredRows.length : null;
  const passScore = 60;

  const myStudentId =
    myStudentIdProp !== undefined
      ? myStudentIdProp
      : session?.role === 'student'
        ? session.studentId || session.userId || null
        : null;
  /** 只有教师 / 管理员能看到全班行（管理员同样是 `role: 'teacher'` + `subRole`），名次才有意义 */
  const staffView = session?.role === 'teacher';
  const ranks = computeAttemptRanks(rows);
  const leaderboardRows = submittedRows.filter(
    (row) => !PLACEHOLDER_STUDENT_IDS.has(row.studentId) || row.studentId === myStudentId,
  );
  const orderedRows = sortAttemptsByRank(leaderboardRows, ranks);
  const myAttempt = myStudentId ? (leaderboardRows.find((row) => row.studentId === myStudentId) ?? null) : null;
  const myRank = myStudentId ? (ranks.get(myStudentId) ?? null) : null;
  const rankedCount = ranks.size;

  if (rows.length === 0) return null;

  return (
    <>
      <button
        type="button"
        onClick={() => setShowScores((v) => !v)}
        data-testid="courseware-scores-toggle"
        className="absolute top-2 right-2 z-[60] px-3 py-1.5 bg-white/95 backdrop-blur-sm rounded-lg shadow-lg border border-gray-200 text-xs font-medium text-gray-700 hover:bg-white transition-colors"
      >
        {showScores ? '隐藏成绩' : `查看成绩 (${orderedRows.length})`}
      </button>

      {showScores && (
        <div
          data-testid="courseware-scores-panel"
          className={`absolute top-12 right-2 z-[60] max-h-[70vh] overflow-auto bg-white/95 backdrop-blur-sm rounded-xl shadow-lg border border-gray-200 p-3 ${
            expandedStudentId ? 'w-[26rem]' : 'w-72'
          }`}
        >
          <div className="text-xs text-gray-400 mb-2 flex items-center justify-between">
            <span>
              {orderedRows.length} 人已提交
              {avgScore !== null && ` · 均分 ${avgScore.toFixed(1)}`}
            </span>
            {lessonId && <span className="text-[10px] text-gray-400">当前课节</span>}
          </div>

          {myStudentId && (
            <div
              data-testid="courseware-my-score"
              className="text-xs text-blue-700 bg-blue-50 border border-blue-100 rounded-lg px-2 py-1.5 mb-2"
            >
              {myAttempt
                ? `我的成绩 ${typeof myAttempt.score === 'number' ? myAttempt.score : '—'} 分${
                    typeof myAttempt.completion === 'number'
                      ? ` · 完成度 ${Math.round(myAttempt.completion * 100)}%`
                      : ''
                  }${
                    // 学生只读到自己那一行，「第 1/1 名」没有任何信息量，宁可不写。
                    staffView && myRank !== null ? ` · 全班第 ${myRank}/${rankedCount} 名` : ''
                  }`
                : '我还没有提交'}
            </div>
          )}

          {orderedRows.length === 0 ? (
            <div className="text-xs text-gray-400 text-center py-4">暂无提交</div>
          ) : (
            <>
              {staffView && (
                <div className="text-[10px] text-gray-400 mb-1 px-1.5 flex items-center justify-between">
                  <span>名次 · 学生</span>
                  <span>分数 · 完成度</span>
                </div>
              )}
              <div className="space-y-1.5">
                {orderedRows.slice(0, visibleCount).map((row) => {
                  const scoreNum = typeof row.score === 'number' ? row.score : null;
                  const completionPct = typeof row.completion === 'number' ? Math.round(row.completion * 100) : null;
                  const rank = ranks.get(row.studentId);
                  const isSelf = !!myStudentId && row.studentId === myStudentId;
                  const attemptId = typeof row.attemptId === 'string' && row.attemptId ? row.attemptId : null;
                  const expanded = expandedStudentId === row.studentId;
                  return (
                    <div key={row.studentId} data-testid={`courseware-attempt-entry-${row.studentId}`}>
                      <div
                        className={`flex items-center justify-between gap-2 text-xs rounded-md px-1.5 py-1 ${
                          isSelf ? 'bg-blue-50 ring-1 ring-blue-200' : ''
                        }`}
                        data-testid={`courseware-attempt-row-${row.studentId}`}
                      >
                        {staffView && (
                          <span className="w-4 shrink-0 text-right font-mono text-gray-400">{rank ?? '-'}</span>
                        )}
                        <span className="font-medium text-gray-700 truncate flex-1 min-w-0">
                          {row.studentName || row.studentId}
                          {isSelf && <span className="ml-1 font-normal text-blue-600">（我）</span>}
                        </span>
                        {attemptId && (
                          <button
                            type="button"
                            aria-expanded={expanded}
                            aria-label={expanded ? '收起该学生的作答明细' : '查看该学生的作答明细'}
                            title={expanded ? '收起作答明细' : '查看作答明细'}
                            onClick={() => setExpandedStudentId(expanded ? null : row.studentId)}
                            data-testid={`courseware-attempt-answers-toggle-${row.studentId}`}
                            className="shrink-0 p-0.5 rounded text-gray-400 hover:text-primary-theme hover:bg-gray-100 transition-colors"
                          >
                            {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                          </button>
                        )}
                        <span
                          className={`font-mono font-bold shrink-0 ${
                            scoreNum !== null && scoreNum >= passScore ? 'text-green-600' : 'text-red-500'
                          }`}
                        >
                          {scoreNum !== null ? scoreNum : '-'}
                          {completionPct !== null && (
                            <span className="ml-1 text-[10px] text-gray-400 font-normal">完成度 {completionPct}%</span>
                          )}
                        </span>
                      </div>
                      {expanded && attemptId && (
                        <div
                          data-testid={`courseware-attempt-answers-${row.studentId}`}
                          className="mt-1 mb-1 rounded-lg border border-gray-200 bg-white p-2"
                        >
                          <CoursewareAnswerDetailsPanel attemptId={attemptId} coursewareId={coursewareUuid} lang="zh" />
                        </div>
                      )}
                    </div>
                  );
                })}
                {orderedRows.length > visibleCount && (
                  <button
                    type="button"
                    data-testid="courseware-scores-load-more"
                    onClick={() => setVisibleCount((count) => count + PAGE_ROWS)}
                    className="w-full py-1 text-xs text-primary-theme hover:underline"
                  >
                    加载更多（剩余 {orderedRows.length - visibleCount} 人）
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </>
  );
}
