/**
 * 只读 Markdown 渲染（学案内容字段等）。
 *
 * 复用题目 Markdown 的 URL 白名单（`bankUrlTransform`）：http/https、平台
 * `/api/files/`、同站相对路径与锚点，`javascript:` 等协议一律丢弃；不渲染
 * 原始 HTML。外链统一新窗口 + `noopener noreferrer`。
 *
 * 只有被标记为 Markdown 的字段才走这里（`MarkdownOrPlain`），历史纯文本
 * 内容继续按 `whitespace-pre-wrap` 原样展示，避免 `*`、`#` 被误解析。
 */
import ReactMarkdown from 'react-markdown';
import { bankUrlTransform } from '../features/assessment/markdown-policy';

const MARKDOWN_CLASS = 'prose prose-sm dark:prose-invert max-w-none [&_img]:max-w-full [&_img]:h-auto';

export function MarkdownContent({ value, className }: { value: string; className?: string }) {
  return (
    <div className={className ? `${MARKDOWN_CLASS} ${className}` : MARKDOWN_CLASS}>
      <ReactMarkdown
        urlTransform={bankUrlTransform}
        components={{
          a: ({ node: _node, ...props }) => <a {...props} target="_blank" rel="noopener noreferrer" />,
        }}
      >
        {value}
      </ReactMarkdown>
    </div>
  );
}

/** 按字段格式标记选择 Markdown 或纯文本渲染；容器样式由调用方传入。 */
export function MarkdownOrPlain({
  value,
  markdown,
  className,
}: {
  value: string;
  markdown: boolean;
  className?: string;
}) {
  if (markdown) {
    return (
      <div className={className}>
        <MarkdownContent value={value} />
      </div>
    );
  }
  return <div className={className ? `${className} whitespace-pre-wrap` : 'whitespace-pre-wrap'}>{value}</div>;
}
