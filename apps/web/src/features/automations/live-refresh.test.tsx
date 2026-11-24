// @vitest-environment jsdom
/**
 * The run record keeps itself up to date while the run is in progress, and stops once it ends,
 * while the tab is hidden and while someone is typing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const { LIVE_REFRESH_MS, LiveRunRefresh } = await import('./live-refresh');

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('live run progress', () => {
  it('fetches the run again every few seconds while it runs, and says so', () => {
    render(<LiveRunRefresh pace="running" statusLabel="Test run: Running" />);
    expect(screen.getByText('This page updates by itself as each step completes.')).toBeTruthy();
    expect(screen.getByRole('status').textContent).toBe('Test run: Running');
    act(() => vi.advanceTimersByTime(LIVE_REFRESH_MS.running * 3));
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it('checks less often while the run waits for an approval', () => {
    render(<LiveRunRefresh pace="waiting" statusLabel="Live run: Waiting for approval" />);
    expect(screen.getByText(/once the approval is decided/)).toBeTruthy();
    act(() => vi.advanceTimersByTime(LIVE_REFRESH_MS.waiting - 1));
    expect(refresh).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('stops once the run has ended, and the new status is announced', () => {
    const { rerender } = render(<LiveRunRefresh pace="running" statusLabel="Test run: Running" />);
    rerender(<LiveRunRefresh pace="ended" statusLabel="Test run: Completed" />);
    expect(screen.getByRole('status').textContent).toBe('Test run: Completed');
    expect(screen.queryByText(/updates by itself/)).toBeNull();
    act(() => vi.advanceTimersByTime(LIVE_REFRESH_MS.running * 5));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('waits while the tab is hidden or someone is typing', () => {
    render(
      <>
        <LiveRunRefresh pace="running" statusLabel="Live run: Running" />
        <textarea aria-label="Comment" />
      </>,
    );
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => vi.advanceTimersByTime(LIVE_REFRESH_MS.running * 2));
    expect(refresh).not.toHaveBeenCalled();
    visibility.mockReturnValue('visible');
    screen.getByLabelText('Comment').focus();
    act(() => vi.advanceTimersByTime(LIVE_REFRESH_MS.running * 2));
    expect(refresh).not.toHaveBeenCalled();
    screen.getByLabelText('Comment').blur();
    act(() => vi.advanceTimersByTime(LIVE_REFRESH_MS.running));
    expect(refresh).toHaveBeenCalledTimes(1);
    visibility.mockRestore();
  });
});
