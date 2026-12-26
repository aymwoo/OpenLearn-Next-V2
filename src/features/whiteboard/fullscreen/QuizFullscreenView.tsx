import React, { useEffect, useState } from 'react';
import type { FullscreenRendererProps } from './FullscreenRendererRegistry';
import { listFromEnvelope } from '../../../utils/listEnvelope.js';
import { AccessibleTableRegion } from '../../../components/AccessibleTableRegion';
import {
  gradeQuizSubmission,
  resolveCorrectIndex,
  resolveSubmittedIndex,
} from '../../../../packages/core/whiteboard/quiz-answer.js';
import { AnswerHost } from '../../answer/AnswerHost';
import { useAnswerHostEnabled } from '../../answer/useAnswerChannelFlags';

interface QuizSubmission {
  answer?: number | string;
  optionIndex?: number;
  score?: number | string;
  time?: number | string;
  timestamp?: number | string;
}

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * 全屏 quiz 视图 —— 在原来「提交统计: N 人已作答」的基础上渲染完整成绩表格：
 *   - 顶部统计：提交人数 / 通过人数 / 通过率 / 平均分
 *   - 明细表格：学生、选择、得分、提交时间；选项自带正确答案高亮
 *
 * 兼容两种历史数据形态（旧的 optionIndex/timestamp 与新的 answer/score/time），
 * 这样不需要同步改 server 端 quiz-submit 路由也能渲染已有数据。
 *
 * 单独抽出该文件，是为了方便在不加载 InteractiveWhiteboard 整体（包含 react-konva
 * 等重型依赖）的情况下单独对该渲染器做单元测试。
 */
export const QuizFullscreenView: React.FC<FullscreenRendererProps> = ({ data, lessonId, elementId }) => {
  const [studentMap, setStudentMap] = useState<Record<string, string>>({});
  const [currentUser, setCurrentUser] = useState<{ id: string; role: string; studentId?: string } | null>(null);
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<{
    isCorrect: boolean;
    score: number;
    answer?: string;
    correctIndex?: number;
  } | null>(null);
  const [localSubmissions, setLocalSubmissions] = useState<Record<string, QuizSubmission>>(
    (data.submissions || {}) as Record<string, QuizSubmission>,
  );
  // 阶段 5：随堂测学生端切到 AnswerHost 统一渲染器；默认（关）仍走本文件旧 UI。
  const answerHostEnabled = useAnswerHostEnabled();

  useEffect(() => {
    setLocalSubmissions((data.submissions || {}) as Record<string, QuizSubmission>);
  }, [data.submissions]);

  // DATA-INT-02: 服务端 quiz-submit 已不再写 data JSON（并发读改写丢成绩），
  // 教师视图的成绩明细改从关系表权威接口 /quiz-submissions 拉取合并。
  // 学生不拉取（接口为 teacher/admin 专属，且明细含他人答案不应外露）。
  useEffect(() => {
    if (!currentUser || currentUser.role === 'student') return;
    if (!lessonId) return;
    let cancelled = false;
    fetch(`/api/lessons/${encodeURIComponent(lessonId)}/quiz-submissions`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j?.quizzes) return;
        const quiz = j.quizzes.find((q: any) => q.elementId === (elementId || data.id));
        if (!quiz?.submissions) return;
        setLocalSubmissions((prev) => ({ ...prev, ...quiz.submissions }));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [currentUser, lessonId, elementId]);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/students?pageSize=all')
      .then((r) => (r.ok ? r.json() : { data: [] }))
      .then((body) => {
        if (cancelled) return;
        const arr = listFromEnvelope<{ id: string; name: string }>(body);
        const map: Record<string, string> = {};
        for (const s of arr) map[s.id] = s.name;
        setStudentMap(map);
      })
      .catch(() => {});

    const fetchUser = async () => {
      try {
        let r = await fetch('/api/auth/session').catch(() => null);
        if (!r || !r.ok) r = await fetch('/api/auth/me').catch(() => null);
        if (r && r.ok && !cancelled) {
          const raw = await r.json();
          const u = raw.session || raw;
          if (u && typeof u === 'object' && !Array.isArray(u) && u.role) {
            setCurrentUser({ id: u.id || u.userId, role: u.role, studentId: u.studentId || u.userId || u.id });
          }
        }
      } catch (_e) {}
    };
    fetchUser();

    return () => {
      cancelled = true;
    };
  }, []);

  const entries = Object.entries(localSubmissions);
  // Issue #107：以 correctIndex 为权威，旧数据只有 correctAnswer（选项文本 / 字母）时自动换算，
  // 保证大屏统计的「正确选项」与判定口径和服务端判分完全一致。
  const resolvedCorrectIndex = resolveCorrectIndex(data);
  const payloadCorrectIndex: number | undefined = resolvedCorrectIndex === null ? undefined : resolvedCorrectIndex;
  // 学生端的元素 payload 可能不含答案字段（防作弊剥离），提交后改用服务端回传的索引
  const correctIndex: number | undefined = submitFeedback?.correctIndex ?? payloadCorrectIndex;
  const passScore: number = typeof data.passScore === 'number' ? data.passScore : 60;

  const currentStudentId = currentUser?.studentId || currentUser?.id;
  const mySubmission = currentStudentId ? localSubmissions[currentStudentId] : null;
  const isStudentLiveMode =
    typeof window !== 'undefined' &&
    (new URLSearchParams(window.location?.search || '').get('mode') === 'student_live' ||
      (window.location?.hash || '').includes('student_live'));
  const isStudent = currentUser?.role === 'student' || isStudentLiveMode;
  const hasSubmitted = Boolean(mySubmission) || Boolean(submitFeedback);
  // 教师、管理员或已提交作答的学生可查看正确答案解析；未作答的学生不剧透
  const canShowAnswers = !isStudent || hasSubmitted;

  const parseScore = (v: any): number | null => {
    if (typeof v === 'number' && !isNaN(v)) return v;
    if (typeof v === 'string') {
      const n = parseFloat(v);
      return isNaN(n) ? null : n;
    }
    return null;
  };
  const quizOptions: string[] = Array.isArray(data.options) ? data.options.map((o: any) => String(o)) : [];
  // Issue #107：历史提交里有字母（'B'）、索引（1）、选项文本三种写法，统一归一化成索引，
  // 否则 'B' 会被 parseInt 成 NaN，大屏把已答对的学生统计成未答。
  const parseAnswerIdx = (v: QuizSubmission): number | undefined => {
    const idx = resolveSubmittedIndex(v, quizOptions);
    return idx === null ? undefined : idx;
  };

  const handleStudentSubmit = async (overrideIndex?: number) => {
    const index = overrideIndex ?? selectedIdx;
    if (index === null || index === undefined || isSubmitting) return;
    setIsSubmitting(true);
    const chosenLetter = LETTERS[index] || String(index);
    // Issue #107：提交统一发**选项索引**。旧实现按「correctAnswer 是否像字母」猜该发字母还是选项文本，
    // 选项本身是单个字母或文本重复时会误判；现在服务端按索引归一化判分，不需要再猜。
    const answerToSend: number = index;

    try {
      const targetLessonId = lessonId || 'current';
      const targetElementId = elementId || data.id || 'quiz';
      const res = await fetch(`/api/lessons/${encodeURIComponent(targetLessonId)}/quiz-submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          elementId: targetElementId,
          answer: answerToSend,
        }),
      });
      const resData = await res.json().catch(() => null);
      if (res.ok && resData?.success) {
        setSubmitFeedback({
          isCorrect: resData.isCorrect,
          score: resData.score,
          answer: chosenLetter,
          // 服务端在判分时回传正确索引，用于提交后的正确选项高亮
          correctIndex: typeof resData.correctIndex === 'number' ? resData.correctIndex : undefined,
        });
        const sid = resData.studentId || currentStudentId || 'me';
        setLocalSubmissions((prev) => ({
          ...prev,
          [sid]: {
            answer: index,
            score: resData.score,
            time: Date.now(),
          },
        }));
        window.dispatchEvent(
          new CustomEvent('openlearn:segment-gate-changed', { detail: { lessonId: targetLessonId } }),
        );
      }
    } catch (_e) {
      // silent
    } finally {
      setIsSubmitting(false);
    }
  };

  const scored = entries.map(([sid, v]) => {
    const answerIdx = parseAnswerIdx(v);
    const scoreNum = parseScore(v.score);
    const isCorrect =
      answerIdx !== undefined && correctIndex !== undefined
        ? answerIdx === correctIndex
        : scoreNum !== null
          ? scoreNum >= passScore
          : false;
    return { sid, v, answerIdx, scoreNum, isCorrect };
  });

  const submittedCount = entries.length;
  const passedCount = scored.filter((s) => s.isCorrect).length;
  const passRate = submittedCount > 0 ? Math.round((passedCount / submittedCount) * 100) : 0;
  const scoresArr = scored.map((s) => s.scoreNum).filter((n): n is number => n !== null);
  const avgScore = scoresArr.length > 0 ? scoresArr.reduce((a, b) => a + b, 0) / scoresArr.length : null;

  const formatTime = (t: any): string => {
    if (t === undefined || t === null) return '-';
    const n = typeof t === 'number' ? t : Number(t);
    const d = !isNaN(n) ? new Date(n) : new Date(String(t));
    if (isNaN(d.getTime())) return '-';
    return d.toLocaleTimeString();
  };

  // 学生端统一渲染（双闸：VITE_ANSWER_HOST + answerChannel.read=unified）。
  // 关闭时继续走下面的旧 UI；教师统计视图保持原样。
  if (answerHostEnabled && isStudent) {
    return (
      <div className="max-w-2xl mx-auto space-y-4">
        {submitFeedback && (
          <div
            data-testid="quiz-feedback"
            className={`p-4 rounded-xl border text-sm font-bold ${
              submitFeedback.isCorrect
                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                : 'bg-rose-50 border-rose-300 text-rose-800'
            }`}
          >
            {submitFeedback.isCorrect
              ? `🎉 回答正确！得分：${submitFeedback.score} 分`
              : `❌ 回答错误。得分：${submitFeedback.score} 分`}
          </div>
        )}
        <AnswerHost
          activity={{
            id: elementId || data.id || 'quiz',
            adapter: 'quiz',
            title: data.question,
            options: quizOptions,
            selectedKey: selectedIdx === null ? null : String(selectedIdx),
          }}
          lang="zh"
          submitted={hasSubmitted}
          onSubmit={async (itemKey) => {
            const index = Number(itemKey);
            if (!Number.isFinite(index)) return;
            setSelectedIdx(index);
            await handleStudentSubmit(index);
          }}
        />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <h3 className="text-xl font-bold text-gray-800" data-testid="quiz-question">
        {data.question}
      </h3>

      {/* 提交反馈横幅 */}
      {submitFeedback && (
        <div
          data-testid="quiz-feedback"
          className={`p-4 rounded-xl border flex items-center justify-between text-sm font-bold ${
            submitFeedback.isCorrect
              ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
              : 'bg-rose-50 border-rose-300 text-rose-800'
          }`}
        >
          <span>
            {submitFeedback.isCorrect
              ? `🎉 回答正确！得分：${submitFeedback.score} 分`
              : `❌ 回答错误。得分：${submitFeedback.score} 分`}
          </span>
          <span className="text-xs font-normal">提交已实时同步至教师大屏</span>
        </div>
      )}

      {/* 选项作答与展示区 */}
      <div className="flex flex-col gap-3">
        {(data.options || []).map((opt: string, i: number) => {
          const isSelected = selectedIdx === i;
          const isCorrect = correctIndex === i;
          let itemStyle = 'bg-gray-50 border-gray-200 text-gray-700';

          if (canShowAnswers && isCorrect) {
            itemStyle = 'bg-green-50 border-green-300 text-green-800';
          } else if (isSelected) {
            itemStyle = 'bg-indigo-50 border-indigo-400 text-indigo-900 ring-2 ring-indigo-200 shadow-xs';
          } else if (isStudent && !hasSubmitted) {
            itemStyle = 'bg-white hover:bg-gray-50 border-gray-200 text-gray-800 cursor-pointer';
          }

          return (
            <div
              key={i}
              data-testid={`quiz-option-${i}`}
              onClick={() => {
                if (isStudent && !hasSubmitted) {
                  setSelectedIdx(i);
                }
              }}
              className={`px-5 py-4 text-left rounded-xl text-base border-2 transition-all ${itemStyle}`}
            >
              <span className="font-bold text-indigo-600 mr-3">{LETTERS[i]}.</span>
              {opt}
              {canShowAnswers && isCorrect && <span className="ml-2 text-xs font-bold text-green-600">✓ 正确答案</span>}
            </div>
          );
        })}
      </div>

      {/* 学生提交动作栏 */}
      {isStudent && !hasSubmitted && (
        <div className="pt-2 flex justify-end">
          <button
            data-testid="quiz-submit-btn"
            disabled={selectedIdx === null || isSubmitting}
            onClick={() => void handleStudentSubmit()}
            className="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 disabled:cursor-not-allowed text-white font-bold text-sm rounded-xl shadow-sm transition-all cursor-pointer"
          >
            {isSubmitting ? '提交中...' : '提交答案'}
          </button>
        </div>
      )}

      {/* 成绩统计与明细（DATA-INT-02: 仅教师/管理员可见 —— 明细含他人答案与学生身份，
          学生提交后经 submitFeedback 获得个人反馈即可） */}
      {!isStudent &&
        (submittedCount === 0 ? (
          <div className="mt-4 p-4 bg-gray-50 rounded-xl text-center text-sm text-gray-400">暂无学生提交</div>
        ) : (
          <div className="mt-4 space-y-4">
            <div className="grid grid-cols-4 gap-3" data-testid="quiz-summary">
              <div className="bg-gray-50 rounded-xl p-3 text-center">
                <div className="text-xs text-gray-400">提交</div>
                <div className="text-xl font-bold text-gray-700" data-testid="quiz-stat-submitted">
                  {submittedCount}
                </div>
              </div>
              <div className="bg-green-50 rounded-xl p-3 text-center">
                <div className="text-xs text-gray-400">通过</div>
                <div className="text-xl font-bold text-green-600" data-testid="quiz-stat-passed">
                  {passedCount}
                </div>
              </div>
              <div className="bg-indigo-50 rounded-xl p-3 text-center">
                <div className="text-xs text-gray-400">通过率</div>
                <div className="text-xl font-bold text-indigo-600">{passRate}%</div>
              </div>
              <div className="bg-amber-50 rounded-xl p-3 text-center">
                <div className="text-xs text-gray-400">均分</div>
                <div className="text-xl font-bold text-amber-600">{avgScore !== null ? avgScore.toFixed(1) : '-'}</div>
              </div>
            </div>

            <AccessibleTableRegion labelledBy="quiz-submissions-caption" className="border border-gray-200 rounded-xl">
              <table
                className="responsive-data-table w-full text-sm"
                data-testid="quiz-submissions-table"
                data-stack-mobile="true"
              >
                <caption id="quiz-submissions-caption" className="sr-only">
                  测验提交成绩明细
                </caption>
                <thead className="bg-gray-50 text-gray-500 text-xs uppercase">
                  <tr>
                    <th scope="col" className="px-4 py-2 text-left">
                      学生
                    </th>
                    <th scope="col" className="px-4 py-2 text-left">
                      答案
                    </th>
                    <th scope="col" className="px-4 py-2 text-right">
                      得分
                    </th>
                    <th scope="col" className="px-4 py-2 text-right">
                      提交时间
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-100">
                  {scored.map(({ sid, v, answerIdx, scoreNum, isCorrect }) => {
                    const answerLetter =
                      answerIdx !== undefined && answerIdx >= 0 && answerIdx < LETTERS.length
                        ? LETTERS[answerIdx]
                        : '-';
                    const displayScore = scoreNum !== null ? scoreNum : isCorrect ? 100 : 0;
                    const studentName = studentMap[sid] || sid;
                    return (
                      <tr key={sid} className="hover:bg-gray-50" data-testid={`quiz-row-${sid}`}>
                        <th scope="row" data-label="学生" className="px-4 py-2 font-medium text-gray-700 text-left">
                          {studentName}
                        </th>
                        <td
                          data-label="答案"
                          className={`px-4 py-2 font-mono ${isCorrect ? 'text-green-600 font-bold' : 'text-red-500'}`}
                        >
                          {answerLetter}
                          {isCorrect ? ' ✓' : ''}
                        </td>
                        <td
                          data-label="得分"
                          className={`px-4 py-2 text-right font-mono font-bold ${
                            displayScore >= passScore ? 'text-green-600' : 'text-gray-600'
                          }`}
                        >
                          {displayScore}
                        </td>
                        <td data-label="提交时间" className="px-4 py-2 text-right text-gray-500 text-xs">
                          {formatTime(v.time ?? v.timestamp)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </AccessibleTableRegion>
          </div>
        ))}
    </div>
  );
};

export default QuizFullscreenView;
