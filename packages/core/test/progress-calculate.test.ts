/**
 * Change request 042: progress worked out from run records, with no database. Counts, what the
 * runs did, failures, the numbers charted, and how far a goal has come.
 */
import { describe, expect, it } from 'vitest';
import type { AutomationSpec, Step, StepRunRecord } from '@hub/contracts';
import {
  countActions,
  countRuns,
  goalProgress,
  goalView,
  groupFailures,
  readingsOf,
  resultSeries,
  type ProgressRun,
  type ProgressStep,
} from '../src/progress/index.js';

const step = (id: string, kind: Step['kind'], label = id, config: unknown = {}) =>
  ({ id, kind, label, config }) as unknown as Step;

const SPEC = {
  specVersion: 1,
  name: 'Chase late invoices',
  trigger: { kind: 'manual' },
  inputs: [],
  steps: [
    step('total', 'calculate', 'Total overdue', { expression: '1', unit: 'GBP' }),
    step('count', 'calculate', 'Invoices overdue', { expression: '1' }),
    step('each', 'for-each', 'For each invoice', {
      items: '[]',
      maxItems: 10,
      as: 'invoice',
      steps: [step('mail', 'email', 'Email the customer'), step('inner', 'calculate', 'Days late')],
    }),
    step('ok', 'approval', 'Check with finance'),
    step('tell', 'notify', 'Tell the team'),
    step('report', 'report', 'Save a report'),
    step('app', 'connector-tool', 'Update the ledger'),
  ],
} as unknown as AutomationSpec;

let n = 0;
function run(status: ProgressRun['status'], at: string, error?: string): ProgressRun {
  n += 1;
  return {
    id: `run-${n}`,
    status,
    queuedAt: at,
    endedAt: at,
    spec: SPEC,
    ...(error ? { error: { code: 'X', message: error } } : {}),
  };
}

function rec(
  r: ProgressRun,
  stepId: string,
  status: ProgressStep['status'],
  output?: unknown,
  extra: Partial<StepRunRecord> & { itemIndex?: number; attempt?: number } = {},
): ProgressStep {
  const { itemIndex, attempt, ...record } = extra;
  return {
    runId: r.id,
    stepId,
    itemIndex: itemIndex ?? null,
    attempt: attempt ?? 1,
    status,
    record: {
      stepId,
      attempt: attempt ?? 1,
      status,
      endedAt: r.endedAt,
      ...(output !== undefined ? { output } : {}),
      ...record,
    } as StepRunRecord,
    endedAt: r.endedAt!,
  };
}

describe('progress from run records', () => {
  it('counts live runs by outcome', () => {
    const runs = [
      run('succeeded', '2026-11-01T09:00:00.000Z'),
      run('succeeded', '2026-11-02T09:00:00.000Z'),
      run('failed', '2026-11-03T09:00:00.000Z'),
      run('cancelled', '2026-11-04T09:00:00.000Z'),
      run('waiting-for-approval', '2026-11-05T09:00:00.000Z'),
    ];
    expect(countRuns(runs)).toEqual({
      total: 5,
      succeeded: 2,
      failed: 1,
      cancelled: 1,
      inProgress: 1,
    });
  });

  it('counts what the runs did: each email in a for-each, each approval decided, never a failed step', () => {
    const a = run('succeeded', '2026-11-01T09:00:00.000Z');
    const steps = [
      rec(a, 'mail', 'succeeded', null, { itemIndex: 0 }),
      rec(a, 'mail', 'succeeded', null, { itemIndex: 1 }),
      rec(a, 'mail', 'failed', undefined, { itemIndex: 2 }),
      rec(a, 'ok', 'succeeded', null, {
        approval: {
          decidedBy: { kind: 'user', id: 'u', orgId: 'o' },
          decision: 'approved',
          at: a.endedAt!,
        },
      }),
      rec(a, 'tell', 'succeeded'),
      rec(a, 'report', 'succeeded'),
      rec(a, 'app', 'succeeded'),
      rec(a, 'app', 'failed', undefined, { attempt: 2 }),
    ];
    expect(countActions([a], steps)).toEqual({
      emailsSent: 2,
      noticesSent: 1,
      reportsSaved: 1,
      appActions: 1,
      aiTasks: 0,
      approvalsDecided: 1,
    });
  });

  it('groups failures by step and reason, commonest first, and names failures with no step', () => {
    const a = run('failed', '2026-11-01T09:00:00.000Z');
    const b = run('failed', '2026-11-02T09:00:00.000Z');
    const c = run(
      'failed',
      '2026-11-03T09:00:00.000Z',
      'The organisation’s limit for runs was reached.',
    );
    const d = run('succeeded', '2026-11-04T09:00:00.000Z');
    const steps = [
      rec(a, 'app', 'failed', undefined, {
        error: { code: 'X', message: 'The ledger did not answer.' },
      }),
      rec(b, 'app', 'failed', undefined, {
        error: { code: 'X', message: 'The ledger did not answer.' },
      }),
      rec(d, 'app', 'failed', undefined, { error: { code: 'X', message: 'Retried.' } }),
    ];
    expect(groupFailures([a, b, c, d], steps)).toEqual([
      {
        stepId: 'app',
        stepLabel: 'Update the ledger',
        reason: 'The ledger did not answer.',
        count: 2,
        lastAt: '2026-11-02T09:00:00.000Z',
      },
      {
        reason: 'The organisation’s limit for runs was reached.',
        count: 1,
        lastAt: '2026-11-03T09:00:00.000Z',
      },
    ]);
  });

  it('charts each number a top-level step worked out: the last attempt, never one inside a for-each', () => {
    const a = run('succeeded', '2026-11-01T09:00:00.000Z');
    const b = run('succeeded', '2026-11-02T09:00:00.000Z');
    const steps = [
      rec(a, 'total', 'succeeded', { value: 900, unit: 'GBP' }),
      rec(b, 'total', 'succeeded', { value: 700, unit: 'GBP' }, { attempt: 1 }),
      rec(b, 'total', 'succeeded', { value: 650, unit: 'GBP' }, { attempt: 2 }),
      rec(a, 'count', 'succeeded', 12),
      rec(b, 'count', 'succeeded', 'twelve'),
      rec(a, 'inner', 'succeeded', 4, { itemIndex: 0 }),
      rec(a, 'tell', 'succeeded', { sent: 3 }),
    ];
    const series = resultSeries(readingsOf([a, b], steps), SPEC, new Map());
    expect(series.map((s) => [s.stepId, s.label, s.unit, s.points.map((p) => p.value)])).toEqual([
      ['total', 'Total overdue', 'GBP', [900, 650]],
      ['count', 'Invoices overdue', undefined, [12]],
    ]);
    expect(series[0]!.latest).toEqual({ at: '2026-11-02T09:00:00.000Z', value: 650 });
  });

  it('leaves out points in another unit than the latest, and shows a day each beyond the limit', () => {
    const runs = [
      run('succeeded', '2026-11-01T09:00:00.000Z'),
      run('succeeded', '2026-11-01T10:00:00.000Z'),
      run('succeeded', '2026-11-02T09:00:00.000Z'),
    ];
    const steps = [
      rec(runs[0]!, 'total', 'succeeded', { value: 5, unit: 'hour' }),
      rec(runs[1]!, 'total', 'succeeded', { value: 100, unit: 'GBP' }),
      rec(runs[2]!, 'total', 'succeeded', { value: 300, unit: 'GBP' }),
    ];
    const [plain] = resultSeries(readingsOf(runs, steps), SPEC, new Map());
    expect(plain!.points.map((p) => p.value)).toEqual([100, 300]);
    const [daily] = resultSeries(readingsOf(runs, steps), SPEC, new Map(), 1);
    expect(daily!.rolledUp).toBe(true);
    expect(daily!.points).toEqual([
      { at: '2026-11-01T00:00:00.000Z', value: 100, runs: 1 },
      { at: '2026-11-02T00:00:00.000Z', value: 300, runs: 1 },
    ]);
  });

  it('works out how far a goal has come, whether higher or lower is better', () => {
    expect(goalProgress('lower', 500, 750, 1000)).toBe(0.5);
    expect(goalProgress('lower', 500, 400, 1000)).toBe(1);
    expect(goalProgress('lower', 500, 1200, 1000)).toBe(0);
    expect(goalProgress('higher', 100, 75, 50)).toBe(0.5);
    expect(goalProgress('higher', 100, 100, 50)).toBe(1);
    expect(goalProgress('higher', 100, 90)).toBe(0);
    expect(goalProgress('higher', 100, 90, 100)).toBe(0);
  });

  it('says what a goal means now: reached, under way, no value yet, or no longer worked out', () => {
    const base = {
      stepId: 'total',
      direction: 'lower' as const,
      target: 500,
      unit: 'GBP',
      startingValue: 1000,
      setBy: { kind: 'user' as const, id: 'u' },
      setAt: '2026-11-01T00:00:00.000Z',
    };
    const at = '2026-11-02T00:00:00.000Z';
    expect(goalView(base, SPEC, { at, value: 750, unit: 'GBP' })).toMatchObject({
      label: 'Total overdue',
      status: 'in-progress',
      progress: 0.5,
      current: { at, value: 750 },
    });
    expect(goalView(base, SPEC, { at, value: 450, unit: 'GBP' }).status).toBe('achieved');
    expect(goalView(base, SPEC, undefined).status).toBe('no-value-yet');
    expect(goalView(base, SPEC, { at, value: 3, unit: 'hour' }).status).toBe('no-value-yet');
    expect(goalView({ ...base, stepId: 'gone' }, SPEC, undefined)).toMatchObject({
      label: 'gone',
      status: 'no-longer-worked-out',
    });
  });
});
