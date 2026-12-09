/**
 * 教师端讨论留言视图（Issue IL1BEQ）。
 *
 * 学生在讨论活动里发言 / 回复后，服务端发布 `lesson.discussion_changed`
 * （只带定位字段），本组件按 activityId 过滤后 300ms 防抖静默回拉 ——
 * 教师停留在学案进度面板时就能看到新留言，无需手动刷新。
 *
 * 同时提供回帖入口：课堂里「看到学生的发言」和「回应」是同一件事，
 * 教师回复同样落 `lesson_discussions`，学生端讨论卡片会按同一事件刷新。
 */
import { useCallback, useEffect, useState } from 'react';
import type { Socket } from 'socket.io-client';
import { RefreshCw } from 'lucide-react';
import {
  getLessonDiscussions,
  postLessonDiscussion,
  type LessonDiscussionPost,
} from '../../../services/lessonActivitiesService.js';
import { onSocketInstance } from '../../../services/socket-service';
import { MarkdownOrPlain } from '../../../components/MarkdownContent';
import { parseActivityConfig, readBoolean, readString } from '../../xuean/activity-config';
import { readXueanFieldFormat } from '../../../../packages/core/activity-contract/editor-fields';
import { LESSON_DISCUSSION_EVENT, lessonStaffRoomName } from '../../xuean/live-events';

export interface DiscussionThreadProps {
  activityId: string;
  /** 用于加入课节教师房间；缺省时只回拉一次、不订阅实时事件。 */
  lessonId?: string;
  /** 活动 config_json：取讨论话题（prompt）与是否允许回复（allowReplies）。 */
  configJson?: string | null;
}

function formatTime(value: number): string {
  try {
    return new Date(value).toLocaleString();
  } catch {
    return '';
  }
}

export function DiscussionThread({ activityId, lessonId, configJson }: DiscussionThreadProps) {
  const config = parseActivityConfig(configJson);
  const prompt = readString(config, 'prompt').trim();
  const isPromptMarkdown = readXueanFieldFormat(config, 'prompt') === 'markdown';
  const allowReplies = readBoolean(config, 'allowReplies', true);

  const [posts, setPosts] = useState<LessonDiscussionPost[]>([]);
  const [content, setContent] = useState('');
  const [replyTo, setReplyTo] = useState<LessonDiscussionPost | null>(null);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true);
      const res = await getLessonDiscussions(activityId);
      if (res.ok) {
        setPosts(Array.isArray(res.data) ? res.data : []);
        setError(null);
      } else if (!silent) {
        setError('加载讨论留言失败');
      }
      if (!silent) setLoading(false);
    },
    [activityId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // 新留言到达 → 静默回拉：不切 loading 态，避免教师正在读留言时整块闪烁。
  useEffect(() => {
    let bound: Socket | null = null;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const handler = (payload?: { lessonId?: string; activityId?: string }) => {
      // 事件按活动下发时只认本活动；老载荷缺 activityId 时退回课节匹配。
      if (payload?.activityId && payload.activityId !== activityId) return;
      if (!payload?.activityId && (payload?.lessonId || lessonId) && payload?.lessonId !== lessonId) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        void load(true);
      }, 300);
    };

    const bind = (socket: Socket) => {
      if (bound === socket) return;
      bound?.off(LESSON_DISCUSSION_EVENT, handler);
      bound = socket;
      // 面板可能先于开课打开：显式订阅课节教师房间（与 ProgressPanel 同口径）。
      if (lessonId) socket.emit('join-room', lessonStaffRoomName(lessonId));
      socket.on(LESSON_DISCUSSION_EVENT, handler);
    };

    const offReady = onSocketInstance(bind);
    return () => {
      offReady();
      bound?.off(LESSON_DISCUSSION_EVENT, handler);
      if (debounceTimer) clearTimeout(debounceTimer);
    };
  }, [activityId, lessonId, load]);

  const post = async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      setError('请输入内容');
      return;
    }
    setBusy(true);
    setError(null);
    const res = await postLessonDiscussion(activityId, { content: trimmed, parentId: replyTo?.id ?? null });
    setBusy(false);
    if (!res.ok) {
      setError('发布失败，请稍后重试');
      return;
    }
    setContent('');
    setReplyTo(null);
    await load(true);
  };

  const total = posts.length;
  const topLevel = posts.filter((item) => !item.parent_id);
  const repliesOf = (id: string) => posts.filter((item) => item.parent_id === id);

  return (
    <div data-testid="discussion-thread" className="mx-3 mt-2 rounded-xl border border-theme bg-surface-secondary/30">
      <div className="flex items-center justify-between gap-2 border-b border-theme/60 px-3 py-2">
        <p className="text-xs font-bold text-main">
          讨论留言
          <span className="ml-1 font-mono text-[11px] tabular-nums text-muted">{total}</span>
        </p>
        <button
          type="button"
          onClick={() => void load()}
          aria-label="刷新讨论留言"
          title="刷新讨论留言"
          className="inline-flex items-center gap-1 rounded border border-theme/60 px-2 py-1 text-[11px] text-muted hover:bg-surface hover:text-main"
        >
          <RefreshCw size={11} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
          刷新
        </button>
      </div>

      {prompt ? (
        <MarkdownOrPlain
          value={prompt}
          markdown={isPromptMarkdown}
          className="mx-3 mt-2 rounded-lg border border-theme/60 bg-surface p-2 text-xs text-main"
        />
      ) : null}

      <div className="max-h-80 space-y-2 overflow-y-auto px-3 py-2">
        {loading ? <p className="text-xs text-muted">加载留言中…</p> : null}
        {!loading && total === 0 ? (
          <p className="py-2 text-xs text-muted">还没有学生发言；学生提交后这里会实时出现。</p>
        ) : null}
        {topLevel.map((postItem) => (
          <div key={postItem.id} className="rounded-lg border border-theme/60 bg-surface p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-main">{postItem.author_name || '学生'}</span>
              <span className="text-[10px] text-muted">{formatTime(postItem.created_at)}</span>
            </div>
            <p className="mt-1 whitespace-pre-wrap break-words text-sm text-main">{postItem.content}</p>
            {allowReplies ? (
              <button
                type="button"
                onClick={() => setReplyTo(postItem)}
                className="mt-1 text-[11px] font-semibold text-primary-theme hover:underline"
              >
                回复
              </button>
            ) : null}
            {repliesOf(postItem.id).map((reply) => (
              <div key={reply.id} className="ml-4 mt-2 rounded-lg border border-theme/50 bg-surface-secondary/40 p-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold text-main">{reply.author_name || '学生'}</span>
                  <span className="text-[10px] text-muted">{formatTime(reply.created_at)}</span>
                </div>
                <p className="whitespace-pre-wrap break-words text-xs text-main">{reply.content}</p>
              </div>
            ))}
          </div>
        ))}
      </div>

      {allowReplies ? (
        <form
          className="space-y-2 border-t border-theme/60 p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void post();
          }}
        >
          {replyTo ? (
            <div className="flex items-center justify-between gap-2 text-[11px] text-muted">
              <span>回复 {replyTo.author_name || '学生'}</span>
              <button type="button" onClick={() => setReplyTo(null)} className="underline">
                取消
              </button>
            </div>
          ) : null}
          <textarea
            value={content}
            onChange={(event) => setContent(event.target.value)}
            rows={2}
            aria-label="教师讨论回复"
            aria-invalid={Boolean(error)}
            placeholder={replyTo ? '回应这条留言…' : '以教师身份参与讨论…'}
            className="w-full rounded-lg border border-theme bg-surface px-3 py-2 text-sm text-main focus:outline-none focus:ring-2 focus:ring-primary-theme/40"
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-primary-theme px-3 py-1.5 text-xs font-bold text-white hover:opacity-90 disabled:opacity-50"
            >
              {busy ? '发布中…' : replyTo ? '发布回复' : '发布发言'}
            </button>
            {error ? (
              <span role="alert" className="text-xs text-rose-600">
                {error}
              </span>
            ) : null}
          </div>
        </form>
      ) : error ? (
        <p role="alert" className="px-3 pb-2 text-xs text-rose-600">
          {error}
        </p>
      ) : null}
    </div>
  );
}
