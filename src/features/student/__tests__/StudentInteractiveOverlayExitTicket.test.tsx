import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { StudentInteractiveOverlay } from '../StudentInteractiveOverlay';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('StudentInteractiveOverlay · 结课通票完成回调', () => {
  it('提交后点「完成」把解锁+回看板交给宿主，提交阶段不触发', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation((url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          return Promise.resolve({ ok: true, json: async () => ({ success: true }) });
        }
        if (url.includes('/api/classroom/sessions/')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ hasActiveSession: true, stage: 'WRAP_UP_EXIT_TICKET', session: {} }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      }),
    );
    const onExitTicketComplete = vi.fn();

    render(<StudentInteractiveOverlay lessonId="les-exit" onExitTicketComplete={onExitTicketComplete} lang="zh" />);

    await waitFor(() => expect(screen.getByTestId('adaptive-exit-ticket-modal')).toBeTruthy());
    fireEvent.click(screen.getByText('提交自适应结课通票'));
    await waitFor(() => expect(screen.getByText('结课通票提交成功！')).toBeTruthy());
    expect(onExitTicketComplete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText('完成'));
    await waitFor(() => expect(onExitTicketComplete).toHaveBeenCalledTimes(1));
  });
});
