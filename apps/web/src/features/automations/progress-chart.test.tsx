// @vitest-environment jsdom
/**
 * Change request 042 on screen: a number an automation works out is drawn as a line with the
 * goal's target, and every value is also in a table, so nothing is only in the picture.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { ResultChart, chartLayout } from './progress-chart';

afterEach(cleanup);

const points = [
  { at: '2026-11-01T09:00:00.000Z', value: 12, runId: 'a' },
  { at: '2026-11-02T09:00:00.000Z', value: 9, runId: 'b' },
  { at: '2026-11-03T09:00:00.000Z', value: 6, runId: 'c' },
];

describe('the results chart', () => {
  it('describes the line in words and lists every value', () => {
    render(
      <ResultChart
        id="count"
        label="Invoices overdue"
        points={points}
        format={(v) => `${v}`}
        target={3}
      />,
    );
    screen.getByRole('img', {
      name: 'Invoices overdue 3 values from 1 November 2026 to 3 November 2026, latest 6, target 3.',
    });
    // The step's label, written by people, is never in an attribute and is marked as theirs.
    const chart = screen.getByRole('img');
    expect(chart.getAttribute('aria-label')).toBeNull();
    expect(document.getElementById('count-name')?.hasAttribute('data-user-content')).toBe(true);
    const table = screen.getByRole('table', { name: 'Invoices overdue, by run' });
    expect(within(table).getAllByRole('row')).toHaveLength(4);
    expect(within(table).getByText('9')).toBeTruthy();
    expect(screen.getByText(/The dashed line is the target/)).toBeTruthy();
  });

  it('places the target inside the chart and higher values higher up', () => {
    const layout = chartLayout(points, 3);
    const [first, , last] = layout.dots;
    expect(first!.y).toBeLessThan(last!.y);
    expect(layout.targetY).toBeGreaterThan(last!.y);
    expect(first!.x).toBeLessThan(last!.x);
  });

  it('draws a single value in the middle, and nothing with no values', () => {
    const one = chartLayout([points[0]!]);
    expect(one.dots).toHaveLength(1);
    expect(Number.isFinite(one.dots[0]!.y)).toBe(true);
    const { container } = render(
      <ResultChart id="empty" label="Empty" points={[]} format={String} />,
    );
    expect(container.innerHTML).toBe('');
  });
});
