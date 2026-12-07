import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  FileBarChart2,
  Award,
  CheckCircle2,
  Clock,
  TrendingUp,
  Download,
  Printer,
  RotateCcw,
  Sparkles,
  Users,
  Search,
  Star,
  Activity,
  AlertTriangle,
  Lightbulb,
  ChevronRight,
  Filter,
  FileText,
  Archive,
  Loader2,
} from 'lucide-react';
import type { StudentType } from '../../types/app';
import type { BroadcastNoticeResult } from '../../services/classroom-sync-channel';
import { escapeCSV } from '../../utils/csv';
import { AccessibleTableRegion } from '../../components/AccessibleTableRegion';
import {
  generateCoPilotReflection,
  buildFollowupTiers,
  generateStudentPersonalDigest,
  DifferentiatedFollowupHub,
  StudentLearningDigestModal,
} from './post-class';
import type { FollowupTierGroup, StudentPersonalDigest } from './post-class';

export interface ClassroomBriefingViewProps {
  selectedLesson: string | null;
  sessionId?: string | null;
  lessonTitle: string;
  selectedClassId: string | null;
  className: string;
  students: StudentType[];
  lang: 'zh' | 'en';
  onReturnToTeaching: () => void;
  onReturnToPreClass: () => void;
  /** 归档成功后离开课堂、回到起始门户（由 LiveClassroomView 注入）。 */
  onArchived?: () => void;
  addToast: (title: string, message: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  /** 差异化派发后的实时学生提醒，与课前/课后作业共用同一条广播通道。 */
  onBroadcastNotice?: (msg: string) => Promise<BroadcastNoticeResult> | BroadcastNoticeResult | void;
}

export function ClassroomBriefingView({
  selectedLesson,
  sessionId,
  lessonTitle,
  selectedClassId,
  className,
  students,
  lang,
  onReturnToTeaching,
  onReturnToPreClass,
  onArchived,
  addToast,
  onBroadcastNotice,
}: ClassroomBriefingViewProps) {
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [reportData, setReportData] = useState<any>(null);
  const [pacingData, setPacingData] = useState<{ TOO_FAST: number; SLOW: number; CONFUSED: number; CLEAR: number }>({
    TOO_FAST: 0,
    SLOW: 0,
    CONFUSED: 0,
    CLEAR: 0,
  });
  const [segmentNames, setSegmentNames] = useState<Record<string, string>>({});
  const [selectedStudentForDigest, setSelectedStudentForDigest] = useState<StudentPersonalDigest | null>(null);

  // ── 「归档并结束课堂」常驻提示 ─────────────────────────────────────────
  //
  // 需求：学情简报页面**固定**提供「归档 / 结束课堂」的提示与入口，而不是
  // 只有「结课通票 → 学情简报」那一次阶段切换时才出现一次瞬时提示。
  //
  // 归档目标 = 本课节最新一条课堂会话（GET /api/classroom/sessions/:lessonId
  // 返回最近会话，含 stage 与 ended_at）。归档动作走服务端既有接口
  // POST /api/classroom/sessions/:sessionId/archive（幂等：补齐 ended_at
  // 封存时间戳、置 stage=ARCHIVED_REPORT、广播课堂事件）。
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; archived: boolean } | null>(null);
  const [archiving, setArchiving] = useState(false);

  /** GET /api/classroom/sessions/:lessonId 返回的会话快照（只取归档判定所需字段） */
  interface ArchiveSessionSnapshot {
    id?: string;
    stage?: string;
    ended_at?: number | null;
  }

  const loadArchiveTarget = useCallback(async () => {
    if (!selectedLesson) {
      setArchiveTarget(null);
      return;
    }
    try {
      const res = await fetch(`/api/classroom/sessions/${encodeURIComponent(selectedLesson)}`);
      if (!res.ok) return;
      const json = (await res.json().catch(() => null)) as { session?: ArchiveSessionSnapshot } | null;
      const session = json?.session;
      if (!session?.id) {
        setArchiveTarget(null);
        return;
      }
      const fetchedId = String(session.id);
      // sessionId 由外部显式传入时优先用它（父组件可能持有特定会话）；
      // 但「是否已归档」只在二者指向同一会话时才采信服务端状态。
      const id = sessionId ? String(sessionId) : fetchedId;
      const archived =
        sessionId && fetchedId !== String(sessionId)
          ? false
          : session.stage === 'ARCHIVED_REPORT' && !!session.ended_at;
      setArchiveTarget({ id, archived });
    } catch {
      // 拉取失败不阻断页面渲染：按钮保留，点击时给出明确提示
    }
  }, [selectedLesson, sessionId]);

  useEffect(() => {
    void loadArchiveTarget();
  }, [loadArchiveTarget]);

  const handleArchiveSession = async () => {
    const target = archiveTarget;
    if (!target?.id) {
      addToast(
        lang === 'zh' ? '暂时无法归档' : 'Cannot Archive Yet',
        lang === 'zh'
          ? '未找到本课节的课堂会话，请稍后重试，或到「课堂会话与档案管理」中处理。'
          : 'No classroom session found for this lesson. Try again later.',
        'warning',
      );
      return;
    }

    const confirmed = window.confirm(
      lang === 'zh'
        ? '归档并结束课堂？\n归档后本次课堂会话将被封存，并移入「已归档战报」库。'
        : 'Archive and end this class?\nThe classroom session will be sealed and moved to the archived reports.',
    );
    if (!confirmed) return;

    setArchiving(true);
    try {
      const res = await fetch(`/api/classroom/sessions/${encodeURIComponent(target.id)}/archive`, {
        method: 'POST',
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body?.error || `HTTP ${res.status}`);
      }
      addToast(
        target.archived
          ? lang === 'zh'
            ? '本课节已归档'
            : 'Already Archived'
          : lang === 'zh'
            ? '归档成功'
            : 'Archived successfully',
        target.archived
          ? lang === 'zh'
            ? '该课节课堂会话已封存并移入「已归档战报」库，无需重复归档。'
            : 'This session is already sealed in the archived reports.'
          : lang === 'zh'
            ? '课堂会话已封存并移入「已归档战报」库，课堂已结束。'
            : 'Session sealed and moved to the archived reports. The class is now closed.',
        target.archived ? 'info' : 'success',
      );
      // 归档即结束课堂：回到起始门户，避免仍停留在学情简报页。
      if (onArchived) {
        onArchived();
        return;
      }
    } catch (err) {
      addToast(
        lang === 'zh' ? '归档失败' : 'Failed to archive',
        err instanceof Error ? err.message : lang === 'zh' ? '未知错误' : 'Unknown error',
        'error',
      );
    } finally {
      setArchiving(false);
      if (!onArchived) void loadArchiveTarget();
    }
  };

  useEffect(() => {
    if (!selectedLesson) return;
    setLoading(true);
    const reportQuery = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : '';

    Promise.all([
      fetch(`/api/classroom/sessions/${selectedLesson}/panoramic-report${reportQuery}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/classroom/stage/${selectedLesson}/data`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch(`/api/lessons/${selectedLesson}`)
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]).then(([rep, stage, lessonRes]) => {
      if (rep) {
        setReportData(rep);
        if (rep.metrics?.pacingOverall) {
          setPacingData({
            TOO_FAST: 0,
            SLOW: 0,
            CONFUSED: 0,
            CLEAR: 0,
            ...rep.metrics.pacingOverall,
          });
        }
      }
      if (stage?.pacing && (!rep || !rep.metrics?.pacingOverall)) {
        setPacingData({
          TOO_FAST: 0,
          SLOW: 0,
          CONFUSED: 0,
          CLEAR: 0,
          ...stage.pacing,
        });
      }
      if (lessonRes?.timeline) {
        try {
          const raw = typeof lessonRes.timeline === 'string' ? JSON.parse(lessonRes.timeline) : lessonRes.timeline;
          if (Array.isArray(raw)) {
            const map: Record<string, string> = {};
            raw.forEach((s: any) => {
              if (s?.id && s?.title) map[s.id] = s.title;
            });
            setSegmentNames(map);
          }
        } catch (_) {}
      }
      setLoading(false);
    });
  }, [selectedLesson, sessionId]);

  // ── 真实指标（全部来自 panoramic-report，缺失时为 0/null，不再回退到假值） ──
  const totalStudents = students.length || reportData?.students?.length || 0;
  // v0.6.1 数据真实性：出勤率来自 panoramic-report 逐生真实互动记录
  // （attendance = 出现在投票/测验/通票任一真实记录中），不再写死 100%
  const attendanceCount =
    (reportData?.students as Array<{ attendance?: boolean }> | undefined)?.filter((s) => s.attendance).length ?? 0;
  const attendanceRate = totalStudents > 0 ? Math.round((attendanceCount / totalStudents) * 100) : null;
  const quizAccuracy = reportData?.metrics?.quizAccuracy ?? 0;
  const pollVotes = reportData?.metrics?.pollVotesTotal ?? 0;
  const pollOptionBreakdown: Array<{ option: string; count: number; percent: number }> = Array.isArray(
    reportData?.metrics?.pollOptionBreakdown,
  )
    ? reportData.metrics.pollOptionBreakdown
    : [];
  // v0.6.1 数据真实性：无通票为 null（显示「—」），不再回退 0/5.0
  const exitRating = reportData?.metrics?.exitTicketsAvgRating ?? null;
  const durationMin = reportData?.session?.durationMin ?? 0;

  const rawPacingSum =
    (pacingData.CLEAR || 0) + (pacingData.CONFUSED || 0) + (pacingData.TOO_FAST || 0) + (pacingData.SLOW || 0);
  const hasPacingData = rawPacingSum > 0;
  const totalPacing = hasPacingData ? rawPacingSum : 0;
  const clearPercent = hasPacingData ? Math.round(((pacingData.CLEAR || 0) / rawPacingSum) * 100) : 0;
  const confusedPercent = hasPacingData ? Math.round(((pacingData.CONFUSED || 0) / rawPacingSum) * 100) : 0;
  const fastPercent = hasPacingData ? Math.round(((pacingData.TOO_FAST || 0) / rawPacingSum) * 100) : 0;
  const slowPercent = hasPacingData ? Math.max(0, 100 - clearPercent - confusedPercent - fastPercent) : 0;
  const pacingBySegment: Record<string, Record<string, number>> = reportData?.metrics?.pacingBySegment || {};

  /**
   * 逐生学情记录 —— 全部来自服务端 panoramic-report.students 真实聚合：
   *   quizScore    ← lesson_quiz_submissions AVG(score)
   *   accuracy     ← AVG(is_correct)
   *   pollsAnswered← classroom_poll_votes COUNT
   *   exitRating   ← classroom_exit_tickets.rating
   *   attendance   ← 是否出现在任一真实互动记录中
   * 无数据的字段保持 null → UI 显示「—」，不再用 score = 80 + ((i * 7) % 21) 编造。
   */
  const studentRecords = useMemo(() => {
    const breakdown: any[] = Array.isArray(reportData?.students) ? reportData.students : [];
    // 服务端未就绪（如未建会话）时，用花名册占位但所有指标为 null（诚实空态）
    const rows =
      breakdown.length > 0
        ? breakdown
        : students.map((st) => ({
            studentId: st.id,
            studentName: st.name,
            studentNumber: st.student_number,
            attendance: false,
            quizScore: null,
            accuracy: null,
            pollsAnswered: 0,
            exitRating: null,
            puzzledConcept: null,
          }));

    return rows.map((r) => {
      const score = typeof r.quizScore === 'number' ? r.quizScore : null;
      const status = score === null ? '无数据' : score >= 90 ? '优秀' : score >= 75 ? '良好' : '需关注';
      const note =
        score === null ? '本节无可用的随堂测记录' : score < 75 ? '建议课后补充探究微练习' : '课堂掌握扎实，互动积极';
      return {
        id: r.studentId,
        name: r.studentName,
        studentNumber: r.studentNumber || r.studentId,
        attendance: r.attendance ? '出勤' : '未互动',
        quizScore: score,
        accuracy: typeof r.accuracy === 'number' ? r.accuracy : null,
        pollsAnswered: Number(r.pollsAnswered) || 0,
        rating: typeof r.exitRating === 'number' ? r.exitRating : null,
        puzzledConcept: r.puzzledConcept || '',
        status,
        note,
      };
    });
  }, [reportData, students]);

  const filteredRecords = studentRecords.filter(
    (r) =>
      r.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      r.studentNumber.toLowerCase().includes(searchQuery.toLowerCase()),
  );

  // 教学副驾反思与量化归因计算
  const reflectionReport = useMemo(() => {
    return generateCoPilotReflection({
      lessonTitle: lessonTitle || '当堂课节',
      durationMin,
      totalStudents,
      quizAccuracy,
      interactiveCount: pollVotes,
      pacingData,
      primaryPuzzledConcept: reportData?.metrics?.topPuzzledConcepts?.[0],
    });
  }, [lessonTitle, durationMin, totalStudents, quizAccuracy, pollVotes, pacingData, reportData]);

  const lectureRatio = reflectionReport.lectureRatio;
  const lectureOverLimit = lectureRatio !== null && lectureRatio > reflectionReport.recommendedLectureMaxRatio;

  // 差异化课后分流计算
  const initialTiers = useMemo(() => {
    return buildFollowupTiers(studentRecords, lessonTitle || '本节课');
  }, [studentRecords, lessonTitle]);

  /**
   * IL0ZWT：差异化派发的真实写入口。
   *
   * 统一写入口目前没有 targetStudents 字段（assignments 表只有 class_id/lesson_id），
   * 因此按「每个非空梯队建一份班级作业」落库：标题与描述里写明梯队和成员名单，
   * 配合通知里的「梯队→学生→资源包」映射，学生能认出自己该做哪一份；
   * 不静默退化成全班同一份，也不改数据库/读侧口径。
   *
   * 只有每次 POST 都返回 assignmentId 才 resolve；任何一次失败都抛错，
   * 由中枢显示 error toast，绝不出现「教师误报成功」。
   */
  const handleDispatchDifferentiatedHomework = useCallback(
    async (tiers: FollowupTierGroup[]) => {
      const groups = tiers.filter((group) => group.students.length > 0);
      if (groups.length === 0) throw new Error('没有归入梯队的学生');
      if (!selectedClassId) throw new Error('未选择班级，无法派发课后任务');

      for (const group of groups) {
        const studentNames = group.students.map((s) => s.studentName).join('、');
        const detail = `${group.packageDescription}\n适用梯队：${group.title}\n适用学生：${studentNames}`;
        const res = await fetch('/api/learning-surface-assignments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            kind: 'traditional',
            classId: selectedClassId,
            lessonId: selectedLesson,
            title: `${group.packageTitle}（${group.title}）`,
            description: detail,
            content: detail,
            status: 'published',
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.assignmentId) {
          throw new Error(data?.error || `HTTP ${res.status}（${group.title}）`);
        }
      }
    },
    [selectedClassId, selectedLesson],
  );

  const handleExportBriefingCSV = () => {
    const headers = [
      '学生学号',
      '学生姓名',
      '考勤状态',
      '随堂测验得分',
      '互动投票参与数',
      '通票掌握评价',
      '学情评级',
      '教师诊断建议',
    ];

    const rows = filteredRecords.map((r) => [
      escapeCSV(r.studentNumber),
      escapeCSV(r.name),
      escapeCSV(r.attendance),
      escapeCSV(r.quizScore === null ? '—' : `${r.quizScore}分`),
      escapeCSV(`${r.pollsAnswered}次`),
      escapeCSV(r.rating === null ? '—' : `${r.rating}星`),
      escapeCSV(r.status),
      escapeCSV(r.note),
    ]);

    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' + [headers.join(','), ...rows.map((e) => e.join(','))].join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    link.setAttribute('download', `${className || 'Class'}_${lessonTitle || 'Lesson'}_学情简报.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    addToast(
      lang === 'zh' ? '✓ 学情简报已导出' : '✓ Report Exported',
      lang === 'zh' ? 'CSV 简报报表已下载至本地。' : 'CSV report downloaded.',
      'success',
    );
  };

  const handlePrint = () => {
    window.print();
  };

  return (
    <div
      id="classroom-briefing-view"
      className="flex-1 flex flex-col min-h-0 bg-surface-secondary/20 p-4 gap-4 overflow-y-auto"
    >
      {/* 1. Header Banner */}
      <div className="bg-surface border border-theme rounded-2xl p-5 shadow-sm flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400 flex items-center justify-center shrink-0">
            <FileBarChart2 size={24} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2.5 py-0.5 rounded-full text-xs font-black bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 uppercase tracking-wider">
                {lang === 'zh' ? '阶段 4 / 4 · 课堂学情全景简报' : 'Stage 4/4 · Panoramic Classroom Briefing'}
              </span>
              <span className="text-xs text-muted font-semibold">
                {className} · {lessonTitle}
              </span>
            </div>
            <h1 className="text-lg font-black text-main tracking-tight mt-1 flex items-center gap-2">
              <span>{lang === 'zh' ? '多维学情数据分析、教学反思与学业总览' : 'Learning Analytics & Reflection'}</span>
            </h1>
            <p className="text-xs text-muted mt-0.5">
              {lang === 'zh'
                ? `总教学时长: ${durationMin} 分钟 · 到课互动 ${attendanceCount}/${totalStudents} 人 · 随堂测验准确率 ${quizAccuracy}%`
                : `Duration: ${durationMin} mins · Active: ${attendanceCount}/${totalStudents} · Quiz Accuracy: ${quizAccuracy}%`}
            </p>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2.5 flex-wrap w-full md:w-auto justify-end">
          <button
            type="button"
            onClick={onReturnToTeaching}
            className="px-3 py-2 text-xs font-bold rounded-xl border border-theme bg-surface hover:bg-surface-secondary text-main transition-colors cursor-pointer flex items-center gap-1.5 shadow-2xs"
          >
            <RotateCcw size={13} />
            <span>{lang === 'zh' ? '返回课中白板' : 'Back to Whiteboard'}</span>
          </button>

          <button
            type="button"
            onClick={onReturnToPreClass}
            className="px-3 py-2 text-xs font-bold rounded-xl border border-theme bg-surface hover:bg-surface-secondary text-main transition-colors cursor-pointer flex items-center gap-1.5 shadow-2xs"
          >
            <Clock size={13} />
            <span>{lang === 'zh' ? '新课节准备 (课前)' : 'Next Lesson (Pre-Class)'}</span>
          </button>

          <button
            id="briefing-archive-session-btn"
            type="button"
            onClick={handleArchiveSession}
            disabled={archiving}
            title={
              archiveTarget?.archived
                ? lang === 'zh'
                  ? '本课节已归档，点击可再次确认归档状态'
                  : 'Already archived — click to confirm the archive state'
                : lang === 'zh'
                  ? '封存本次课堂会话并结束课堂'
                  : 'Seal the classroom session and end the class'
            }
            className="px-3 py-2 text-xs font-bold rounded-xl border border-theme bg-surface hover:bg-surface-secondary text-main transition-colors cursor-pointer flex items-center gap-1.5 shadow-2xs disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {archiving ? <Loader2 size={13} className="animate-spin" /> : <Archive size={13} />}
            <span>{lang === 'zh' ? '归档并结束课堂' : 'Archive & End Class'}</span>
          </button>

          <button
            id="briefing-export-csv-btn"
            type="button"
            onClick={handleExportBriefingCSV}
            className="px-4 py-2 bg-primary-theme hover:bg-primary-theme-hover text-white rounded-xl text-xs font-bold flex items-center gap-1.5 shadow-xs cursor-pointer"
          >
            <Download size={13} />
            <span>{lang === 'zh' ? '导出学情简报 (CSV)' : 'Export CSV'}</span>
          </button>
        </div>
      </div>

      {/* 2. Key Metrics 5-Card Bento Row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3.5">
        <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col">
          <span className="text-xs font-semibold text-muted uppercase tracking-wider">
            {lang === 'zh' ? '全班出勤率' : 'Attendance'}
          </span>
          <div className="text-2xl font-black text-emerald-700 dark:text-emerald-400 font-mono mt-1">
            {attendanceRate != null ? `${attendanceRate}%` : '—'}
          </div>
          <span className="text-xs text-muted mt-1">
            {attendanceCount} / {totalStudents} 人到课
          </span>
        </div>

        <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col">
          <span className="text-xs font-semibold text-muted uppercase tracking-wider">
            {lang === 'zh' ? '随堂测验正确率' : 'Quiz Accuracy'}
          </span>
          <div className="text-2xl font-black text-primary-theme font-mono mt-1">{quizAccuracy}%</div>
          <span className="text-xs text-muted mt-1">{lang === 'zh' ? '交互题作答均分' : 'Interactive Avg'}</span>
        </div>

        <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col">
          <span className="text-xs font-semibold text-muted uppercase tracking-wider">
            {lang === 'zh' ? '口播投票与抢答' : 'Interactions'}
          </span>
          <div className="text-2xl font-black text-amber-700 dark:text-amber-400 font-mono mt-1">
            {pollVotes} <span className="text-xs font-normal">人次</span>
          </div>
          <span className="text-xs text-muted mt-1">{lang === 'zh' ? '高参与度活跃' : 'High engagement'}</span>
        </div>

        <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col">
          <span className="text-xs font-semibold text-muted uppercase tracking-wider">
            {lang === 'zh' ? '结课通票评分' : 'Exit Rating'}
          </span>
          <div className="text-2xl font-black text-indigo-500 font-mono mt-1">
            {exitRating != null ? `${exitRating} ★` : '—'}
          </div>
          <span className="text-xs text-muted mt-1">{lang === 'zh' ? '掌握度 5.0 满分制' : 'Out of 5.0'}</span>
        </div>

        <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col">
          <span className="text-xs font-semibold text-muted uppercase tracking-wider">
            {lang === 'zh' ? '教学节奏晴雨表' : 'Pacing Score'}
          </span>
          <div className="text-2xl font-black text-teal-600 dark:text-teal-400 font-mono mt-1">
            {hasPacingData ? `${clearPercent}%` : '—'}
          </div>
          <span className="text-xs text-muted mt-1">
            {hasPacingData
              ? lang === 'zh'
                ? '反馈节奏适宜'
                : 'Clear & Optimal'
              : lang === 'zh'
                ? '暂无反馈'
                : 'No feedback'}
          </span>
        </div>
      </div>

      {/* 3. Deep Analytics Row (2 Columns) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Column (5 cols): Pacing & Poll Analytics */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          {/* Pacing Distribution */}
          <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col gap-3">
            <div className="flex items-center justify-between border-b border-theme pb-2">
              <span className="text-xs font-black uppercase text-main tracking-wider flex items-center gap-1.5">
                <TrendingUp size={14} className="text-primary-theme" />
                <span>{lang === 'zh' ? '随堂节奏晴雨表分布' : 'Classroom Pacing Distribution'}</span>
              </span>
              <span className="text-[11px] text-muted">
                {hasPacingData ? `${totalPacing} 次反馈` : lang === 'zh' ? '暂无反馈' : 'No feedback'}
              </span>
            </div>

            {!hasPacingData ? (
              <div className="py-8 text-center text-xs text-muted italic">
                {lang === 'zh' ? '课堂中暂无学生提交节奏晴雨表反馈' : 'No student pacing feedback received yet'}
              </div>
            ) : (
              <div className="flex flex-col gap-2.5">
                <div>
                  <div className="flex justify-between text-xs font-semibold mb-1">
                    <span className="text-emerald-700 dark:text-emerald-400 flex items-center gap-1">
                      💡 听懂了 / 节奏适宜
                    </span>
                    <span className="font-mono">
                      {pacingData.CLEAR} 人 ({clearPercent}%)
                    </span>
                  </div>
                  <div className="w-full bg-surface-secondary h-2 rounded-full overflow-hidden">
                    <div className="bg-emerald-500 h-full" style={{ width: `${clearPercent}%` }} />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs font-semibold mb-1">
                    <span className="text-amber-600 dark:text-amber-400 flex items-center gap-1">
                      ❓ 有些困惑 / 需要细讲
                    </span>
                    <span className="font-mono">
                      {pacingData.CONFUSED} 人 ({confusedPercent}%)
                    </span>
                  </div>
                  <div className="w-full bg-surface-secondary h-2 rounded-full overflow-hidden">
                    <div className="bg-amber-500 h-full" style={{ width: `${confusedPercent}%` }} />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs font-semibold mb-1">
                    <span className="text-rose-600 dark:text-rose-400 flex items-center gap-1">
                      🐇 讲太快了 / 跟不上
                    </span>
                    <span className="font-mono">
                      {pacingData.TOO_FAST || 0} 人 ({fastPercent}%)
                    </span>
                  </div>
                  <div className="w-full bg-surface-secondary h-2 rounded-full overflow-hidden">
                    <div className="bg-rose-500 h-full" style={{ width: `${fastPercent}%` }} />
                  </div>
                </div>

                {(pacingData.SLOW || 0) > 0 && (
                  <div>
                    <div className="flex justify-between text-xs font-semibold mb-1">
                      <span className="text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                        🐢 讲太慢了 / 希望提速
                      </span>
                      <span className="font-mono">
                        {pacingData.SLOW} 人 ({slowPercent}%)
                      </span>
                    </div>
                    <div className="w-full bg-surface-secondary h-2 rounded-full overflow-hidden">
                      <div className="bg-indigo-500 h-full" style={{ width: `${slowPercent}%` }} />
                    </div>
                  </div>
                )}

                {/* 分环节对比细明 */}
                {Object.keys(pacingBySegment).length > 0 && (
                  <div className="pt-3 border-t border-theme/60 mt-1 flex flex-col gap-2">
                    <span className="text-3xs font-extrabold text-muted uppercase">
                      {lang === 'zh' ? '各教学环节反馈对比:' : 'Breakdown by Segment:'}
                    </span>
                    <div className="space-y-1.5">
                      {Object.entries(pacingBySegment).map(([segId, segCounts]) => {
                        const totalSeg =
                          (segCounts.CLEAR || 0) +
                          (segCounts.CONFUSED || 0) +
                          (segCounts.TOO_FAST || 0) +
                          (segCounts.SLOW || 0);
                        const segClearPercent =
                          totalSeg > 0 ? Math.round(((segCounts.CLEAR || 0) / totalSeg) * 100) : 0;
                        const segTitle =
                          segmentNames[segId] ||
                          (segId === 'default' ? (lang === 'zh' ? '课堂全段' : 'Default') : segId);

                        return (
                          <div
                            key={segId}
                            className="p-2 rounded-xl bg-surface-secondary/40 border border-theme/40 text-2xs flex flex-col gap-1"
                          >
                            <div className="flex items-center justify-between font-bold">
                              <span className="text-main truncate max-w-[140px]">{segTitle}</span>
                              <span className="text-muted font-mono">
                                {totalSeg} 人反馈 · 掌握度 {segClearPercent}%
                              </span>
                            </div>
                            <div className="w-full bg-surface-secondary h-1.5 rounded-full overflow-hidden flex">
                              <div
                                className="bg-emerald-500 h-full"
                                style={{
                                  width: `${totalSeg > 0 ? ((segCounts.CLEAR || 0) / totalSeg) * 100 : 0}%`,
                                }}
                                title={`听懂了: ${segCounts.CLEAR || 0}`}
                              />
                              <div
                                className="bg-amber-500 h-full"
                                style={{
                                  width: `${totalSeg > 0 ? ((segCounts.CONFUSED || 0) / totalSeg) * 100 : 0}%`,
                                }}
                                title={`困惑: ${segCounts.CONFUSED || 0}`}
                              />
                              <div
                                className="bg-rose-500 h-full"
                                style={{
                                  width: `${totalSeg > 0 ? ((segCounts.TOO_FAST || 0) / totalSeg) * 100 : 0}%`,
                                }}
                                title={`太快: ${segCounts.TOO_FAST || 0}`}
                              />
                              <div
                                className="bg-indigo-500 h-full"
                                style={{
                                  width: `${totalSeg > 0 ? ((segCounts.SLOW || 0) / totalSeg) * 100 : 0}%`,
                                }}
                                title={`太慢: ${segCounts.SLOW || 0}`}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Quick Poll Breakdown */}
          <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col gap-3">
            <div className="flex items-center justify-between border-b border-theme pb-2">
              <span className="text-xs font-black uppercase text-main tracking-wider flex items-center gap-1.5">
                <Sparkles size={14} className="text-amber-700 dark:text-amber-400" />
                <span>{lang === 'zh' ? '极速投票作答选项分布' : 'Quick Poll Option Breakdown'}</span>
              </span>
              <span className="text-[11px] text-muted font-mono">
                {pollVotes > 0
                  ? lang === 'zh'
                    ? `共 ${pollVotes} 票`
                    : `${pollVotes} votes`
                  : lang === 'zh'
                    ? '暂无投票'
                    : 'No votes'}
              </span>
            </div>

            {pollOptionBreakdown.length === 0 ? (
              <div className="py-5 text-center text-xs text-muted bg-surface-secondary/40 rounded-xl border border-dashed border-theme">
                {lang === 'zh' ? '本场课堂会话暂无极速投票作答记录' : 'No quick poll votes recorded in this session'}
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center text-xs">
                {pollOptionBreakdown.map((item, idx) => (
                  <div
                    key={item.option}
                    className={`p-2.5 rounded-xl flex flex-col ${
                      idx === 0
                        ? 'bg-emerald-500/10 border border-emerald-500/30'
                        : 'bg-surface-secondary border border-theme/60'
                    }`}
                  >
                    <span
                      className={`font-bold ${idx === 0 ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted'}`}
                    >
                      {lang === 'zh' ? `选项 ${item.option}` : `Option ${item.option}`}
                    </span>
                    <span
                      className={`text-xl font-black font-mono mt-1 ${
                        idx === 0 ? 'text-emerald-700 dark:text-emerald-400' : 'text-main'
                      }`}
                    >
                      {item.percent}%
                    </span>
                    <span className="text-[10px] text-muted">
                      {item.count} {lang === 'zh' ? '人' : 'votes'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right Column (7 cols): AI Insights & Teaching Reflections */}
        <div className="lg:col-span-7 bg-surface rounded-2xl border border-theme p-5 shadow-sm flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between border-b border-theme pb-3 gap-2">
            <span className="text-xs font-black uppercase text-main tracking-wider flex items-center gap-1.5">
              <Lightbulb size={14} className="text-indigo-500" />
              <span>
                {lang === 'zh' ? 'AI 教学副驾反思建议 (Teaching Co-Pilot)' : 'AI Teaching Reflection & Insights'}
              </span>
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              <span
                className={`text-[11px] px-2 py-0.5 rounded-full font-bold ${
                  lectureRatio === null
                    ? 'bg-surface-secondary text-muted border border-theme/60'
                    : lectureOverLimit
                      ? 'bg-rose-500/10 text-rose-700 dark:text-rose-400 border border-rose-500/20'
                      : 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20'
                }`}
              >
                {lectureRatio === null ? '讲授用时未采集' : `讲授用时 ${lectureRatio}%`}
              </span>
              <span className="text-[11px] px-2 py-0.5 bg-primary-theme/10 text-primary-theme rounded-full font-bold border border-primary-theme/20">
                互动覆盖率 {reflectionReport.interactionCoverage}%
              </span>
            </div>
          </div>

          <div className="flex flex-col gap-3 text-xs leading-relaxed max-h-[460px] overflow-y-auto pr-1">
            {/* 亮点 Strengths */}
            {reflectionReport.strengths.map((str, idx) => (
              <div
                key={idx}
                className="p-3.5 rounded-xl bg-emerald-500/5 border border-emerald-500/20 flex flex-col gap-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1">
                    <CheckCircle2 size={13} />
                    <span>{str.title}</span>
                  </span>
                  {str.metricTag && (
                    <span className="text-[11px] font-semibold px-2 py-0.5 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 rounded">
                      {str.metricTag}
                    </span>
                  )}
                </div>
                <p className="text-muted">{str.description}</p>
              </div>
            ))}

            {/* 瓶颈归因 Bottlenecks */}
            {reflectionReport.bottlenecks.map((btn, idx) => (
              <div
                key={idx}
                className="p-3.5 rounded-xl bg-amber-500/5 border border-amber-500/20 flex flex-col gap-1.5"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-amber-700 dark:text-amber-300 flex items-center gap-1">
                    <AlertTriangle size={13} />
                    <span>{btn.title}</span>
                  </span>
                  {btn.metricTag && (
                    <span className="text-[11px] font-semibold px-2 py-0.5 bg-amber-500/15 text-amber-700 dark:text-amber-300 rounded">
                      {btn.metricTag}
                    </span>
                  )}
                </div>
                <p className="text-muted">{btn.description}</p>
                <div className="text-[11px] text-amber-800 dark:text-amber-300/80 bg-amber-500/10 p-2 rounded-lg font-mono">
                  💡 量化归因: {btn.attribution}
                </div>
              </div>
            ))}

            {/* 下一课时策略 Action Items */}
            {reflectionReport.actionableSuggestions.map((act, idx) => (
              <div
                key={idx}
                className="p-3.5 rounded-xl bg-indigo-500/5 border border-indigo-500/20 flex flex-col gap-1"
              >
                <div className="flex items-center justify-between">
                  <span className="font-bold text-indigo-700 dark:text-indigo-300 flex items-center gap-1">
                    <Lightbulb size={13} />
                    <span>{act.title}</span>
                  </span>
                  <span className="text-[11px] font-semibold px-2 py-0.5 bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 rounded">
                    {act.timing === 'next_pre_class'
                      ? '下节课前预热'
                      : act.timing === 'next_in_class'
                        ? '课中环节调整'
                        : '课后分流巩固'}
                  </span>
                </div>
                <p className="text-muted">{act.suggestion}</p>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 3.5 差异化课后巩固派发中枢 (Differentiated Follow-up Hub) */}
      <DifferentiatedFollowupHub
        initialTiers={initialTiers}
        lessonTitle={lessonTitle}
        onDispatchHomework={handleDispatchDifferentiatedHomework}
        onBroadcastNotice={onBroadcastNotice}
        onSelectStudent={(stId) => {
          const raw = studentRecords.find((s) => s.id === stId);
          if (raw) {
            setSelectedStudentForDigest(generateStudentPersonalDigest(raw, lessonTitle, className));
          }
        }}
        addToast={addToast}
      />

      {/* 4. Student Performance Roster Table */}
      <div className="bg-surface rounded-2xl border border-theme p-4 shadow-sm flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-theme pb-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-black text-main uppercase tracking-wider">
              {lang === 'zh' ? '全班学生个体学习表现总览表' : 'Student Performance Roster'}
            </span>
            <span className="text-xs px-2 py-0.5 rounded-full bg-primary-theme/10 text-primary-theme font-bold border border-primary-theme/20">
              {filteredRecords.length} {lang === 'zh' ? '人' : 'students'}
            </span>
          </div>

          <div className="relative">
            <input
              type="text"
              placeholder={lang === 'zh' ? '搜索学生姓名或学号...' : 'Search student...'}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="bg-surface-secondary border border-theme rounded-xl text-xs pl-8 pr-3 py-1.5 text-main outline-none w-52"
            />
            <Search size={12} className="absolute left-2.5 top-2.5 text-muted" />
          </div>
        </div>

        <AccessibleTableRegion labelledBy="briefing-records-caption">
          <table
            className="responsive-data-table w-full border-collapse text-left text-xs text-main"
            data-stack-mobile="true"
          >
            <caption id="briefing-records-caption" className="sr-only">
              {lang === 'zh' ? '全员学情与考勤明细' : 'Student Learning & Attendance Records'}
            </caption>
            <thead>
              <tr className="bg-surface-secondary border-b border-theme font-bold text-muted">
                <th scope="col" className="p-3">
                  {lang === 'zh' ? '学号' : 'ID'}
                </th>
                <th scope="col" className="p-3">
                  {lang === 'zh' ? '学生姓名' : 'Student Name'}
                </th>
                <th scope="col" className="p-3">
                  {lang === 'zh' ? '考勤' : 'Attendance'}
                </th>
                <th scope="col" className="p-3 text-center">
                  {lang === 'zh' ? '随堂得分' : 'Quiz Score'}
                </th>
                <th scope="col" className="p-3 text-center">
                  {lang === 'zh' ? '互动次数' : 'Interactions'}
                </th>
                <th scope="col" className="p-3 text-center">
                  {lang === 'zh' ? '掌握度评分' : 'Rating'}
                </th>
                <th scope="col" className="p-3">
                  {lang === 'zh' ? '学情评定' : 'Rating Tier'}
                </th>
                <th scope="col" className="p-3">
                  {lang === 'zh' ? '个性化建议' : 'Recommendation'}
                </th>
                <th scope="col" className="p-3 text-center">
                  {lang === 'zh' ? '个人报告' : 'Digest'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {filteredRecords.map((r) => (
                <tr key={r.id} className="hover:bg-surface-secondary/40 transition-colors">
                  <td data-label={lang === 'zh' ? '学号' : 'ID'} className="p-3 font-mono text-muted">
                    {r.studentNumber}
                  </td>
                  <th
                    scope="row"
                    data-label={lang === 'zh' ? '学生姓名' : 'Student Name'}
                    className="p-3 font-bold text-main text-left"
                  >
                    {r.name}
                  </th>
                  <td data-label={lang === 'zh' ? '考勤' : 'Attendance'} className="p-3">
                    <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/30">
                      {r.attendance}
                    </span>
                  </td>
                  <td
                    data-label={lang === 'zh' ? '随堂得分' : 'Quiz Score'}
                    className="p-3 text-center font-mono font-bold text-main"
                  >
                    {r.quizScore === null ? '—' : `${r.quizScore} 分`}
                  </td>
                  <td data-label={lang === 'zh' ? '互动次数' : 'Interactions'} className="p-3 text-center font-mono">
                    {r.pollsAnswered} 次
                  </td>
                  <td
                    data-label={lang === 'zh' ? '掌握度评分' : 'Rating'}
                    className="p-3 text-center font-bold text-amber-700 dark:text-amber-400"
                  >
                    {r.rating === null ? '—' : `${r.rating} ★`}
                  </td>
                  <td data-label={lang === 'zh' ? '学情评定' : 'Rating Tier'} className="p-3">
                    <span
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                        r.status === '优秀'
                          ? 'bg-purple-500/10 text-purple-600 border border-purple-500/30'
                          : r.status === '良好'
                            ? 'bg-blue-500/10 text-blue-700 dark:text-blue-400 border border-blue-500/30'
                            : 'bg-amber-500/10 text-amber-700 dark:text-amber-400 border border-amber-500/30'
                      }`}
                    >
                      {r.status}
                    </span>
                  </td>
                  <td
                    data-label={lang === 'zh' ? '个性化建议' : 'Recommendation'}
                    className="p-3 text-muted text-[11px] truncate max-w-xs"
                  >
                    {r.note}
                  </td>
                  <td data-label={lang === 'zh' ? '个人报告' : 'Digest'} className="p-3 text-center">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedStudentForDigest(generateStudentPersonalDigest(r, lessonTitle, className))
                      }
                      className="px-2.5 py-1 text-[11px] font-bold rounded-lg border border-theme bg-surface hover:bg-primary-theme hover:text-white transition-colors cursor-pointer inline-flex items-center gap-1 shadow-2xs"
                    >
                      <FileText size={11} />
                      <span>{lang === 'zh' ? '查看' : 'View'}</span>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </AccessibleTableRegion>
      </div>

      {/* 学生个人课节报告与家长同步卡片弹窗 */}
      <StudentLearningDigestModal
        digest={selectedStudentForDigest}
        onClose={() => setSelectedStudentForDigest(null)}
        addToast={addToast}
      />
    </div>
  );
}
