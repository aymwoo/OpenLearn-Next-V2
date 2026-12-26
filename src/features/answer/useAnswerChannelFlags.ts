import { useEffect, useState } from 'react';

/**
 * `AnswerHost` 双闸开关（阶段 3）：
 * - 构建期：`VITE_ANSWER_HOST=0` 可强制回到旧组件（回滚用）；
 * - 运行期：`GET /api/feature-flags` 的 `answerChannel.read` 必须是 `unified`。
 *
 * 默认（未配置 / 请求失败 / read=legacy）返回 `false`，宿主继续渲染旧 UI，
 * 行为与阶段 3 之前完全一致。
 */
export function useAnswerHostEnabled(): boolean {
  const buildFlag = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ANSWER_HOST;
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    if (buildFlag === '0') {
      setEnabled(false);
      return;
    }
    let mounted = true;
    fetch('/api/feature-flags')
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!mounted) return;
        const read = json?.answerChannel?.read;
        setEnabled(read === 'unified');
      })
      .catch(() => {
        if (mounted) setEnabled(false);
      });
    return () => {
      mounted = false;
    };
  }, [buildFlag]);

  return enabled;
}
