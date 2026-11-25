/**
 * How automations are doing (change request 042), as server components: the Progress screen,
 * listing every automation with its runs, last and next run and goal; and the Progress section on
 * an automation's screen, with what it did, why it failed, the numbers it works out as charts and
 * its goal. Everything comes from @hub/core; test runs are never counted.
 */
import Link from 'next/link';
import { TrendingUp } from 'lucide-react';
import type { Actor, AutomationSpec, OrgRole, UnitsRegistry } from '@hub/contracts';
import {
  PROGRESS_PERIODS,
  appDatabase,
  getAutomationProgress,
  listAutomationProgress,
  listUnits,
  type AutomationGoal,
  type AutomationProgress,
  type AutomationProgressSummary,
  type ProgressPeriod,
  type RunCounts,
} from '@hub/core';
import {
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Section,
  StatusBadge,
  formatDate,
  formatDateTime,
  formatNumber,
  formatQuantity,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import { ClearGoalForm, GoalForm, type GoalChoice } from './forms';
import { automationAllows, plural } from './labels';
import { AUTOMATIONS_PATH, PROGRESS_PATH, automationHref } from './links';
import { ResultChart } from './progress-chart';

type SearchParams = Record<string, string | string[] | undefined>;

/** The period asked for in ?days=, or the default. */
export function periodFrom(params: SearchParams): ProgressPeriod | undefined {
  const raw = Array.isArray(params.days) ? params.days[0] : params.days;
  const days = Number(raw);
  return (PROGRESS_PERIODS as readonly number[]).includes(days)
    ? (days as ProgressPeriod)
    : undefined;
}

/** A number as people read it: with its unit when it has one. */
export function valueFormatter(units: UnitsRegistry, unit: string | undefined) {
  return (value: number) => {
    const rounded = Math.round(value * 100) / 100;
    return unit ? formatQuantity(units, { value: rounded, unit }) : formatNumber(rounded);
  };
}

/** What a goal's status says, in a few words. */
export function goalStatusText(goal: AutomationGoal): string {
  switch (goal.status) {
    case 'achieved':
      return 'Target reached';
    case 'in-progress':
      return `${Math.round((goal.progress ?? 0) * 100)}% of the way`;
    case 'no-value-yet':
      return 'No value yet';
    case 'no-longer-worked-out':
      return 'The workflow no longer works this out';
  }
}

const GOAL_TONES = {
  achieved: 'positive',
  'in-progress': 'accent',
  'no-value-yet': 'neutral',
  'no-longer-worked-out': 'caution',
} as const;

function PeriodLinks({ days, href }: { days: ProgressPeriod; href: (days: number) => string }) {
  return (
    <nav aria-label="Period" className="flex flex-wrap gap-2 text-sm">
      {PROGRESS_PERIODS.map((d) => (
        <Link
          key={d}
          href={href(d)}
          aria-current={d === days ? 'true' : undefined}
          className={
            d === days
              ? 'rounded-md border border-accent bg-accent-soft px-2 py-1 font-medium text-accent-ink'
              : 'rounded-md border border-line px-2 py-1 text-accent'
          }
        >
          Last {d} days
        </Link>
      ))}
    </nav>
  );
}

function runsText(runs: RunCounts): string {
  if (runs.total === 0) return 'No runs';
  const parts = [`${runs.succeeded} succeeded`];
  if (runs.failed) parts.push(`${runs.failed} failed`);
  if (runs.cancelled) parts.push(`${runs.cancelled} cancelled`);
  if (runs.inProgress) parts.push(`${runs.inProgress} under way`);
  return `${plural(runs.total, 'run')}: ${parts.join(', ')}`;
}

function GoalBar({ progress }: { progress: number }) {
  const percent = Math.round(progress * 100);
  return (
    <div
      className="h-2 w-full overflow-hidden rounded-full bg-surface-sunken"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-label="How far along"
    >
      <div className="h-full rounded-full bg-accent" style={{ width: `${percent}%` }} />
    </div>
  );
}

function GoalSummary({ goal, units }: { goal: AutomationGoal; units: UnitsRegistry }) {
  const format = valueFormatter(units, goal.unit);
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium" data-user-content>
          {goal.label}
        </span>
        <Badge tone={GOAL_TONES[goal.status]}>{goalStatusText(goal)}</Badge>
      </div>
      {goal.progress !== undefined ? <GoalBar progress={goal.progress} /> : null}
      <p className="text-sm text-ink-muted">
        {goal.startingValue !== undefined ? `Started at ${format(goal.startingValue)}. ` : ''}
        {goal.current ? `Now ${format(goal.current.value)}. ` : ''}
        {`Target ${format(goal.target)}, ${goal.direction === 'higher' ? 'higher' : 'lower'} is better`}
        {goal.dueOn ? `, by ${formatDate(goal.dueOn)}` : ''}.
      </p>
    </div>
  );
}

// ------------------------------------------------------------ the Progress screen

export async function ProgressScreen({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const { actor, organisation } = await requireOrganisation(PROGRESS_PATH);
  const db = appDatabase();
  const period = periodFrom(params);
  const [items, units] = await Promise.all([
    listAutomationProgress(db, actor, period ? { days: period } : {}),
    listUnits(db, actor),
  ]);
  const days = period ?? 30;
  const withGoals = items.filter((i) => i.goal);
  return (
    <>
      <PageHeader
        title="Progress"
        breadcrumbs={[{ label: 'Automations', href: AUTOMATIONS_PATH }]}
        description="How each automation is doing: how often it ran, how its runs ended, and how far it has come towards its goal. Test runs are not counted."
      />
      <div className="space-y-8">
        <PeriodLinks days={days} href={(d) => `${PROGRESS_PATH}?days=${d}`} />
        {withGoals.length > 0 ? (
          <Section title="Goals">
            <ul className="grid gap-4 md:grid-cols-2" aria-label="Goals">
              {withGoals.map((i) => (
                <li key={i.automationId}>
                  <Panel className="space-y-2">
                    <Link
                      href={automationHref(i.automationId, '#progress')}
                      className="font-medium text-accent"
                    >
                      <span data-user-content>{i.name}</span>
                    </Link>
                    <GoalSummary goal={i.goal!} units={units} />
                  </Panel>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
        <Section
          title={
            <>
              Automations in <span data-user-content>{organisation.name}</span>
            </>
          }
        >
          <Panel className="p-0">
            <DataTable<AutomationProgressSummary>
              caption="How each automation is doing"
              captionHidden
              rows={items}
              rowKey={(i) => i.automationId}
              empty={
                <EmptyState
                  icon={<TrendingUp />}
                  title="Nothing to show yet"
                  explanation="Once an automation is switched on and runs, how it is doing appears here."
                />
              }
              columns={[
                {
                  key: 'name',
                  header: 'Automation',
                  cell: (i) => (
                    <Link
                      href={automationHref(i.automationId, `?days=${days}#progress`)}
                      className="font-medium text-accent"
                    >
                      <span data-user-content>{i.name}</span>
                    </Link>
                  ),
                },
                {
                  key: 'runs',
                  header: `Last ${days} days`,
                  cell: (i) => <span className="text-sm">{runsText(i.runs)}</span>,
                },
                {
                  key: 'last',
                  header: 'Last run',
                  width: 'w-56',
                  cell: (i) =>
                    i.lastRun ? (
                      <div className="space-y-0.5">
                        <StatusBadge kind="run" status={i.lastRun.status} />
                        <div className="text-sm text-ink-muted">{formatDateTime(i.lastRun.at)}</div>
                      </div>
                    ) : (
                      <span className="text-sm text-ink-muted">Not run yet</span>
                    ),
                },
                {
                  key: 'next',
                  header: 'Next run',
                  width: 'w-48',
                  cell: (i) => (
                    <span className="text-sm text-ink-muted">
                      {i.nextRunAt ? formatDateTime(i.nextRunAt) : 'Not scheduled'}
                    </span>
                  ),
                },
                {
                  key: 'goal',
                  header: 'Goal',
                  width: 'w-56',
                  cell: (i) =>
                    i.goal ? (
                      <Badge tone={GOAL_TONES[i.goal.status]}>{goalStatusText(i.goal)}</Badge>
                    ) : (
                      <span className="text-sm text-ink-muted">None set</span>
                    ),
                },
              ]}
            />
          </Panel>
        </Section>
      </div>
    </>
  );
}

// ------------------------------------------------------------ on an automation's screen

/**
 * The numbers the goal form offers: each that a top-level step has worked out, then each
 * calculation that has not run yet.
 */
export function goalChoices(
  progress: AutomationProgress,
  spec: AutomationSpec | undefined,
): GoalChoice[] {
  const choices: GoalChoice[] = progress.results
    .filter((r) => spec?.steps.some((s) => s.id === r.stepId))
    .map((r) => ({ stepId: r.stepId, label: r.label }));
  for (const step of spec?.steps ?? [])
    if (step.kind === 'calculate' && !choices.some((c) => c.stepId === step.id))
      choices.push({ stepId: step.id, label: step.label });
  return choices;
}

const DID_LABELS: [keyof AutomationProgress['activity']['did'], string, string][] = [
  ['emailsSent', 'email sent', 'emails sent'],
  ['noticesSent', 'notice sent', 'notices sent'],
  ['reportsSaved', 'report saved', 'reports saved'],
  ['appActions', 'action in a connected app', 'actions in connected apps'],
  ['aiTasks', 'AI task', 'AI tasks'],
  ['approvalsDecided', 'approval decided', 'approvals decided'],
];

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line bg-surface p-3">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="text-xl font-semibold">{value}</dd>
    </div>
  );
}

export async function ProgressSection({
  actor,
  role,
  automationId,
  spec,
  params,
}: {
  actor: Actor;
  role: OrgRole;
  automationId: string;
  spec: AutomationSpec | undefined;
  params: SearchParams;
}) {
  const db = appDatabase();
  const period = periodFrom(params);
  const [progress, units] = await Promise.all([
    getAutomationProgress(db, actor, { automationId, ...(period ? { days: period } : {}) }),
    listUnits(db, actor),
  ]);
  const { activity, goal } = progress;
  const canEdit = automationAllows(role, 'edit') && progress.state !== 'retired';
  const editingGoal = canEdit && params.goal === 'edit';
  const choices = goalChoices(progress, spec);
  const did = DID_LABELS.filter(([key]) => activity.did[key] > 0);
  const saved =
    params.goal === 'saved' ? 'Goal saved.' : params.goal === 'removed' ? 'Goal removed.' : null;
  return (
    <div id="progress">
      <Section
        title="Progress"
        description="How it is doing in live runs. Test runs are not counted."
        actions={
          <PeriodLinks
            days={progress.period.days}
            href={(d) => automationHref(automationId, `?days=${d}#progress`)}
          />
        }
      >
        <div className="space-y-6">
          {saved ? (
            <p role="status" className="text-sm text-positive">
              {saved}
            </p>
          ) : null}
          <dl className="grid grid-cols-2 gap-3 md:grid-cols-4" aria-label="Runs">
            <Stat label="Runs" value={String(activity.runs.total)} />
            <Stat label="Succeeded" value={String(activity.runs.succeeded)} />
            <Stat label="Failed" value={String(activity.runs.failed)} />
            <Stat label="Cancelled" value={String(activity.runs.cancelled)} />
          </dl>
          <div className="space-y-1 text-sm">
            <p>
              {activity.lastRun
                ? `Last run ${formatDateTime(activity.lastRun.at)}.`
                : 'It has not run live yet.'}{' '}
              {activity.nextRunAt ? `Next run ${formatDateTime(activity.nextRunAt)}.` : ''}
            </p>
            {did.length > 0 ? (
              <p>
                In the last {progress.period.days} days:{' '}
                {did.map(([key, one, many]) => plural(activity.did[key], one, many)).join(', ')}.
              </p>
            ) : null}
          </div>
          {activity.failures.length > 0 ? (
            <div className="space-y-2">
              <h3 className="text-base font-semibold">Why runs failed</h3>
              <ul className="space-y-1 text-sm" aria-label="Why runs failed">
                {activity.failures.map((f, i) => (
                  <li key={i}>
                    <span className="font-medium">{plural(f.count, 'run')}</span>
                    {f.stepLabel ? (
                      <>
                        {' '}
                        at “<span data-user-content>{f.stepLabel}</span>”
                      </>
                    ) : null}
                    : <span data-user-content>{f.reason}</span>{' '}
                    <span className="text-ink-muted">(last {formatDateTime(f.lastAt)})</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <div className="space-y-3">
            <h3 className="text-base font-semibold">Goal</h3>
            {editingGoal && choices.length > 0 ? (
              <GoalForm
                automationId={automationId}
                choices={choices}
                {...(goal
                  ? {
                      goal: {
                        stepId: goal.stepId,
                        direction: goal.direction,
                        target: goal.target,
                        ...(goal.dueOn ? { dueOn: goal.dueOn } : {}),
                      },
                    }
                  : {})}
                cancelHref={automationHref(automationId, '#progress')}
              />
            ) : goal ? (
              <div className="space-y-3">
                <GoalSummary goal={goal} units={units} />
                {canEdit ? (
                  <div className="flex flex-wrap items-center gap-3">
                    {choices.length > 0 ? (
                      <ButtonLink href={automationHref(automationId, '?goal=edit#progress')}>
                        Change the goal
                      </ButtonLink>
                    ) : null}
                    <ClearGoalForm automationId={automationId} />
                  </div>
                ) : null}
              </div>
            ) : choices.length === 0 ? (
              <p className="text-sm text-ink-muted">
                A goal tracks a number the automation works out. This workflow does not work out a
                number yet: add a calculation step to track one.
              </p>
            ) : canEdit ? (
              <div className="space-y-2">
                <p className="text-sm text-ink-muted">
                  Set a target for one of the numbers it works out, and see how far it has come.
                  Setting a goal does not change the workflow or its approval.
                </p>
                <ButtonLink href={automationHref(automationId, '?goal=edit#progress')}>
                  Set a goal
                </ButtonLink>
              </div>
            ) : (
              <p className="text-sm text-ink-muted">No goal has been set.</p>
            )}
          </div>

          <div className="space-y-3">
            <h3 className="text-base font-semibold">Numbers it works out</h3>
            {progress.results.length === 0 ? (
              <p className="text-sm text-ink-muted">
                No live run in this period worked out a number.
              </p>
            ) : (
              progress.results.map((series) => (
                <Panel key={series.stepId} className="space-y-2">
                  <h4 className="text-sm font-medium">
                    <span data-user-content>{series.label}</span>
                    {series.rolledUp ? (
                      <span className="font-normal text-ink-muted"> (average of each day)</span>
                    ) : null}
                  </h4>
                  <ResultChart
                    id={`result-${series.stepId}`}
                    label={series.label}
                    points={series.points}
                    format={valueFormatter(units, series.unit)}
                    {...(goal && goal.stepId === series.stepId && goal.unit === series.unit
                      ? { target: goal.target }
                      : {})}
                  />
                </Panel>
              ))
            )}
          </div>
        </div>
      </Section>
    </div>
  );
}
