/**
 * A line chart of one number an automation works out, drawn as SVG with no chart library
 * (change request 042), with the goal's target as a dashed line. The same values are listed in a
 * table under "Show the values", so nothing is only in the picture.
 */
import type { ResultPoint } from '@hub/core';
import { formatDate, formatDateTime } from '../../ui';

const WIDTH = 640;
const HEIGHT = 200;
const PAD = { top: 12, right: 12, bottom: 28, left: 64 };

/** Where each point and the target sit on the chart, in SVG units. */
export function chartLayout(points: readonly ResultPoint[], target?: number) {
  const values = points.map((p) => p.value);
  if (target !== undefined) values.push(target);
  let low = Math.min(...values);
  let high = Math.max(...values);
  if (low === high) {
    const pad = Math.abs(low) * 0.1 || 1;
    low -= pad;
    high += pad;
  } else {
    const pad = (high - low) * 0.1;
    low -= pad;
    high += pad;
  }
  const times = points.map((p) => new Date(p.at).getTime());
  const first = Math.min(...times);
  const last = Math.max(...times);
  const innerW = WIDTH - PAD.left - PAD.right;
  const innerH = HEIGHT - PAD.top - PAD.bottom;
  const x = (t: number) =>
    last === first ? PAD.left + innerW / 2 : PAD.left + ((t - first) / (last - first)) * innerW;
  const y = (v: number) => PAD.top + (1 - (v - low) / (high - low)) * innerH;
  return {
    low,
    high,
    first,
    last,
    dots: points.map((p, i) => ({ x: x(times[i]!), y: y(p.value) })),
    ...(target !== undefined ? { targetY: y(target) } : {}),
    y,
  };
}

/**
 * The chart for one series. Its name (the step's label, written by people) is read out from a
 * marked element rather than an attribute, so the check that the Hub's own words use no banned
 * term never reads people's words as the Hub's (review after the plumbing, progress and scan,
 * finding 10). `id` must be unique on the page.
 */
export function ResultChart({
  id,
  label,
  points,
  format,
  target,
}: {
  id: string;
  label: string;
  points: readonly ResultPoint[];
  format: (value: number) => string;
  target?: number;
}) {
  if (points.length === 0) return null;
  const layout = chartLayout(points, target);
  const latest = points[points.length - 1]!;
  const summary = `${points.length} ${points.length === 1 ? 'value' : 'values'} from ${formatDate(points[0]!.at)} to ${formatDate(latest.at)}, latest ${format(latest.value)}${target !== undefined ? `, target ${format(target)}` : ''}.`;
  const ticks = [layout.high, (layout.high + layout.low) / 2, layout.low];
  return (
    <figure className="space-y-2">
      <span id={`${id}-name`} className="sr-only" data-user-content>
        {label}
      </span>
      <span id={`${id}-summary`} className="sr-only">
        {summary}
      </span>
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="h-auto w-full"
        role="img"
        aria-labelledby={`${id}-name ${id}-summary`}
      >
        {ticks.map((t, i) => (
          <g key={i}>
            <line
              x1={PAD.left}
              x2={WIDTH - PAD.right}
              y1={layout.y(t)}
              y2={layout.y(t)}
              stroke="var(--color-line)"
              strokeWidth={1}
            />
            <text
              x={PAD.left - 8}
              y={layout.y(t) + 4}
              textAnchor="end"
              fontSize={11}
              fill="var(--color-ink-muted)"
            >
              {format(t)}
            </text>
          </g>
        ))}
        {layout.targetY !== undefined ? (
          <line
            x1={PAD.left}
            x2={WIDTH - PAD.right}
            y1={layout.targetY}
            y2={layout.targetY}
            stroke="var(--color-positive)"
            strokeWidth={1.5}
            strokeDasharray="6 4"
          />
        ) : null}
        {layout.dots.length > 1 ? (
          <polyline
            points={layout.dots.map((d) => `${d.x},${d.y}`).join(' ')}
            fill="none"
            stroke="var(--color-accent)"
            strokeWidth={2}
            strokeLinejoin="round"
          />
        ) : null}
        {layout.dots.map((d, i) => (
          <circle key={i} cx={d.x} cy={d.y} r={3} fill="var(--color-accent)" />
        ))}
        <text x={PAD.left} y={HEIGHT - 8} fontSize={11} fill="var(--color-ink-muted)">
          {formatDate(new Date(layout.first).toISOString())}
        </text>
        <text
          x={WIDTH - PAD.right}
          y={HEIGHT - 8}
          textAnchor="end"
          fontSize={11}
          fill="var(--color-ink-muted)"
        >
          {formatDate(new Date(layout.last).toISOString())}
        </text>
      </svg>
      <figcaption className="text-sm text-ink-muted">
        {target !== undefined ? 'The dashed line is the target. ' : ''}
        <details className="inline">
          <summary className="cursor-pointer font-medium text-accent">Show the values</summary>
          <table className="mt-2 w-full text-left text-sm">
            <caption className="sr-only">
              <span data-user-content>{label}</span>, by run
            </caption>
            <thead>
              <tr>
                <th scope="col" className="py-1 pr-4 font-medium">
                  When
                </th>
                <th scope="col" className="py-1 font-medium">
                  Value
                </th>
              </tr>
            </thead>
            <tbody>
              {points.map((p, i) => (
                <tr key={i} className="border-t border-line">
                  <td className="py-1 pr-4">
                    {p.runs
                      ? `${formatDate(p.at)} (average of ${p.runs} runs)`
                      : formatDateTime(p.at)}
                  </td>
                  <td className="py-1">{format(p.value)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </figcaption>
    </figure>
  );
}
