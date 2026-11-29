/**
 * The automation screens, as server components: the organisation's automations with its pause
 * switch; one automation with its visual workflow, plain-language explanation, step editor, life
 * cycle, runs and versions; one run's record; and the approvals inbox. Route files under
 * app/automations and app/approvals only render these. Every read goes through @playbook/core.
 *
 * There is no way to run an automation before it is approved: "Run now" appears only on an
 * active automation, and core refuses a live run of anything else.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { CircleAlert, Workflow } from 'lucide-react';
import {
  PlaybookError,
  STATUS_LABELS,
  TERMS,
  type Actor,
  type AutomationSpec,
  type RiskClass,
  type StepRunRecord,
  type StepRunStatus,
} from '@playbook/contracts';
import {
  appDatabase,
  explainAutomation,
  getOrganisationAutomationsPause,
  getRun,
  listAutomationRecommendations,
  listAutomationVersions,
  listAutomations,
  listPendingApprovals,
  listReports,
  listRuns,
  type AutomationVersion,
  type AutomationView,
  type RunView,
} from '@playbook/core';
import {
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  NeedsApprovalAgainBadge,
  PageHeader,
  Panel,
  Section,
  StatusBadge,
  formatDateTime,
} from '../../ui';
import { aiConnected } from '../authoring/server';
import { requireOrganisation } from '../identity/server';
import { Confirmation, param } from '../repository/screens';
import { nameOf, orNotFound, peopleNames, requireUuid } from '../repository/server';
import { layoutWorkflow } from './diagram-layout';
import { LiveRunRefresh } from './live-refresh';
import { ProgressSection } from './progress';
import { DescribeAutomationForm, GenerateFromRecipeForm } from './generate-forms';
import {
  CancelRunForm,
  DecideApprovalForm,
  DetailsForm,
  LifecycleForm,
  PauseSwitchForm,
  RunForm,
} from './forms';
import {
  INVALIDATION_LABELS,
  LIFECYCLE_DONE,
  type LifecycleStep,
  PAUSED_REASON_LABELS,
  RISK_TEXT,
  RUN_MODE_LABELS,
  STATE_EXPLANATIONS,
  STEP_STATUS_LABELS,
  STEP_STATUS_TONES,
  TRIGGER_KIND_LABELS,
  automationAllows,
  plural,
  runTriggerText,
  shortVersion,
  stepKindLabel,
  valueText,
} from './labels';
import {
  APPROVALS_PATH,
  AUTOMATIONS_PATH,
  PROGRESS_PATH,
  automationHref,
  runHref,
  versionHref,
} from './links';
import { runTimeInputs } from './run-inputs';
import { automationContext, editorChoices } from './server';
import { emptySpec, allSteps } from './spec-draft';
import { AutomationEditor } from './step-editor';
import { WorkflowDiagramView } from './workflow-diagram';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** A read that may refuse (a workflow removed, a right not held) gives nothing instead. */
async function optional<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof PlaybookError && error.code !== 'INTERNAL') return undefined;
    throw error;
  }
}

/** A colleague's name by user id. */
function personName(names: Record<string, string>, userId: string): string {
  return names[userId] ?? 'A former member';
}

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm font-medium text-ink">{term}</dt>
      <dd className="text-sm text-ink-muted">{children}</dd>
    </div>
  );
}

function Notice({ tone, children }: { tone: 'caution' | 'critical'; children: ReactNode }) {
  return (
    <div
      className={
        tone === 'critical'
          ? 'flex gap-2.5 rounded-lg border border-critical/30 bg-critical-soft px-3.5 py-3 text-ink'
          : 'flex gap-2.5 rounded-lg border border-caution/30 bg-caution-soft px-3.5 py-3 text-ink'
      }
    >
      <CircleAlert
        aria-hidden
        className={
          tone === 'critical'
            ? 'mt-0.5 size-4 shrink-0 text-critical'
            : 'mt-0.5 size-4 shrink-0 text-caution'
        }
      />
      <div className="min-w-0 space-y-1 text-base">{children}</div>
    </div>
  );
}

function StateBadges({ automation }: { automation: AutomationView }) {
  return (
    <>
      <StatusBadge kind="automation" status={automation.state} />
      {automation.state === 'draft' && automation.invalidatedReason ? (
        <NeedsApprovalAgainBadge />
      ) : null}
      {automation.organisationPaused && automation.state === 'active' ? (
        <Badge tone="caution">Paused for the organisation</Badge>
      ) : null}
    </>
  );
}

function triggerKindText(spec: AutomationSpec | undefined): string {
  return spec ? TRIGGER_KIND_LABELS[spec.trigger.kind] : 'No workflow';
}

/** Where a failed run stopped and why, in one sentence. */
function failureText(run: RunView, labels: Record<string, string>): string | undefined {
  if (run.status !== 'failed' && run.status !== 'cancelled') return undefined;
  const failed = [...run.steps].reverse().find((s) => s.status === 'failed');
  const stepId = run.error?.stepId ?? failed?.stepId;
  const reason = run.error?.message ?? failed?.error?.message;
  if (!stepId) return reason;
  return `${labels[stepId] ?? 'A step'}: ${reason ?? 'it did not complete.'}`;
}

function stepLabels(spec: AutomationSpec | undefined): Record<string, string> {
  return Object.fromEntries(allSteps(spec?.steps ?? []).map((s) => [s.id, s.label]));
}

// ------------------------------------------------------------ the list

/** The organisation's pause switch, for everyone to see and for owners and admins to use. */
async function PauseSwitchSection({ actor, canSwitch }: { actor: Actor; canSwitch: boolean }) {
  const pause = await getOrganisationAutomationsPause(appDatabase(), actor, {});
  const names = pause.pausedBy ? await peopleNames(actor) : {};
  return (
    <Section
      title="Pause switch"
      description="Stops every live run in the organisation at once. Each automation keeps its own state, so resuming leaves every automation as it was."
    >
      <Panel className="space-y-3">
        {pause.paused ? (
          <Notice tone="caution">
            <p className="font-medium">All automations are paused.</p>
            <p className="text-sm">
              No live run starts, and runs under way stop before their next step.
              {pause.pausedAt
                ? ` Paused ${formatDateTime(pause.pausedAt)}${pause.pausedBy ? ` by ${personName(names, pause.pausedBy)}` : ''}.`
                : ''}
            </p>
          </Notice>
        ) : (
          <p className="text-sm text-ink-muted">Automations that are switched on are running.</p>
        )}
        {canSwitch ? (
          <PauseSwitchForm paused={pause.paused} />
        ) : (
          <p className="text-sm text-ink-muted">Only owners and admins use the pause switch.</p>
        )}
      </Panel>
    </Section>
  );
}

export async function AutomationsScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const { actor, organisation } = await requireOrganisation(AUTOMATIONS_PATH);
  const role = organisation.role;
  const canEdit = automationAllows(role, 'edit');
  if (param(params, 'new') && canEdit) {
    const choices = await editorChoices(actor);
    return (
      <>
        <PageHeader
          title="New automation"
          breadcrumbs={[{ label: TERMS.automation.plural, href: AUTOMATIONS_PATH }]}
          description="Build the workflow step by step. It is saved as a draft and cannot run until it has been tested and approved."
        />
        <AutomationEditor spec={emptySpec('')} choices={choices} cancelHref={AUTOMATIONS_PATH} />
      </>
    );
  }
  const automations = await listAutomations(appDatabase(), actor, {});
  const attention = automations.filter(
    (a) =>
      a.state !== 'retired' &&
      (a.lastRun?.status === 'failed' ||
        (a.state === 'draft' && a.invalidatedReason) ||
        (a.state === 'paused' && a.pausedReason && a.pausedReason !== 'by-person')),
  );
  return (
    <>
      <PageHeader
        title={TERMS.automation.plural}
        description={`${TERMS.automation.explanation} Each run is recorded with everything it read, decided and did.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink href={PROGRESS_PATH}>Progress</ButtonLink>
            {canEdit ? (
              <ButtonLink href={`${AUTOMATIONS_PATH}?new=1`} variant="primary">
                New automation
              </ButtonLink>
            ) : null}
          </div>
        }
      />
      <div className="space-y-8">
        {attention.length > 0 ? (
          <Section title="Needs attention">
            <ul className="space-y-2" aria-label="Automations that need attention">
              {attention.map((a) => (
                <li key={a.id}>
                  <Notice tone={a.lastRun?.status === 'failed' ? 'critical' : 'caution'}>
                    <p>
                      <Link href={automationHref(a.id)} className="font-medium text-accent">
                        <span data-user-content>{a.name}</span>
                      </Link>
                    </p>
                    <p className="text-sm">
                      {a.lastRun?.status === 'failed'
                        ? `Its last run failed${a.lastRun.endedAt ? ` ${formatDateTime(a.lastRun.endedAt)}` : ''}. ${failureText(a.lastRun, stepLabels(a.spec)) ?? ''}`
                        : a.state === 'draft' && a.invalidatedReason
                          ? `${STATUS_LABELS.automationInvalidated}. ${INVALIDATION_LABELS[a.invalidatedReason]}`
                          : a.pausedReason
                            ? PAUSED_REASON_LABELS[a.pausedReason]
                            : ''}
                    </p>
                  </Notice>
                </li>
              ))}
            </ul>
          </Section>
        ) : null}
        <Section title={`In ${organisation.name}`}>
          <Panel className="p-0">
            <DataTable<AutomationView>
              caption={`Automations in ${organisation.name}`}
              captionHidden
              rows={automations}
              rowKey={(a) => a.id}
              empty={
                <EmptyState
                  icon={<Workflow />}
                  title="No automations yet"
                  explanation={
                    canEdit
                      ? 'Build one by hand with New automation, or generate one below. It runs only once it has been tested and approved.'
                      : 'Editors build automations; none has been built yet.'
                  }
                />
              }
              columns={[
                {
                  key: 'name',
                  header: 'Name',
                  cell: (a) => (
                    <div>
                      <Link href={automationHref(a.id)} className="font-medium text-accent">
                        <span data-user-content>{a.name}</span>
                      </Link>
                      <div className="text-sm text-ink-muted">{triggerKindText(a.spec)}</div>
                    </div>
                  ),
                },
                {
                  key: 'state',
                  header: 'Status',
                  width: 'w-56',
                  cell: (a) => (
                    <div className="flex flex-wrap gap-1">
                      <StateBadges automation={a} />
                    </div>
                  ),
                },
                {
                  key: 'last',
                  header: 'Last run',
                  width: 'w-64',
                  cell: (a) =>
                    a.lastRun ? (
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <StatusBadge kind="run" status={a.lastRun.status} />
                          <span className="text-sm text-ink-muted">
                            {RUN_MODE_LABELS[a.lastRun.mode]}
                          </span>
                        </div>
                        <div className="text-sm text-ink-muted">
                          {formatDateTime(a.lastRun.queuedAt)}
                        </div>
                      </div>
                    ) : (
                      <span className="text-sm text-ink-muted">Not run yet</span>
                    ),
                },
              ]}
            />
          </Panel>
        </Section>
        {canEdit ? <GenerateSection actor={actor} /> : null}
        <PauseSwitchSection actor={actor} canSwitch={automationAllows(role, 'pauseAll')} />
      </div>
    </>
  );
}

/**
 * Generating an automation (core/automation-generation, on screen): the recipes of the
 * organisation's adapted playbooks, each with what it still needs or the way to create it, and a
 * description in plain language for AI to propose from.
 */
async function GenerateSection({ actor }: { actor: Actor }) {
  const db = appDatabase();
  const [recommendations, choices, connected] = await Promise.all([
    optional(listAutomationRecommendations(db, actor, {})),
    editorChoices(actor),
    aiConnected(),
  ]);
  const recipes = recommendations ?? [];
  return (
    <Section
      title="Generate an automation"
      description="Start from a playbook you adapted, or describe what you want. Either way it arrives as a draft: you check it, test it, and someone else approves it before it can run."
    >
      <div className="space-y-6">
        <div className="space-y-2">
          <h3 className="text-base font-semibold text-ink">From your adapted playbooks</h3>
          {recipes.length === 0 ? (
            <p className="text-base text-ink-muted">
              None of your playbooks describes an automation yet. Fork a playbook with automation
              recipes and adapt it to your company; its recipes appear here.
            </p>
          ) : (
            <ul aria-label="Automation recipes" className="space-y-2">
              {recipes.map((r) => (
                <li
                  key={`${r.forkRepositoryId}:${r.recipeEntryId}`}
                  aria-label={r.title}
                  className="space-y-2 rounded-md border border-line bg-surface px-3 py-2"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink" data-user-content>
                      {r.title}
                    </span>
                    <span className="text-sm text-ink-muted">
                      from <span data-user-content>{r.forkName}</span>
                    </span>
                    {r.ready ? (
                      <Badge tone="positive">Ready: your data is linked</Badge>
                    ) : (
                      <Badge tone="caution">Needs more data</Badge>
                    )}
                  </div>
                  {r.ready ? (
                    <GenerateFromRecipeForm
                      repositoryId={r.forkRepositoryId}
                      recipeEntryId={r.recipeEntryId}
                      recipeTitle={r.title}
                      usesAi={!r.hasTemplate}
                    />
                  ) : (
                    <p className="text-sm text-ink-muted">
                      Link first: <span data-user-content>{r.missing.join(', ')}</span>.{' '}
                      <Link
                        href={`/repositories/${r.forkRepositoryId}/adapt`}
                        className="font-medium text-accent"
                      >
                        Adapt the playbook
                      </Link>
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className="space-y-2">
          <h3 className="text-base font-semibold text-ink">From a description</h3>
          <DescribeAutomationForm homes={choices.homes} aiConnected={connected} />
        </div>
      </div>
    </Section>
  );
}

// ------------------------------------------------------------ one automation

/** The workflow drawn as a diagram beside the same steps in words. */
function WorkflowView({
  spec,
  explanation,
  statuses,
}: {
  spec: AutomationSpec;
  explanation?: Awaited<ReturnType<typeof explainAutomation>>;
  statuses?: Record<string, StepRunStatus>;
}) {
  const explained = new Map((explanation?.steps ?? []).map((s) => [s.stepId, s]));
  const risks: Record<string, RiskClass> = {};
  for (const [id, s] of explained) risks[id] = s.risk as RiskClass;
  const diagram = layoutWorkflow(spec, {
    trigger: explanation?.trigger ?? triggerKindText(spec),
    risks,
    ...(statuses ? { statuses } : {}),
  });
  const list = (steps: AutomationSpec['steps'], prefix: string): ReactNode => (
    <ol
      className="space-y-3"
      aria-label={prefix ? `Steps for each item of step ${prefix}` : 'Step by step'}
    >
      {steps.map((step, i) => {
        const number = `${prefix ? `${prefix}.` : ''}${i + 1}`;
        const e = explained.get(step.id);
        return (
          <li key={step.id} className="flex items-start gap-2">
            <span className="mt-0.5 w-7 shrink-0 text-right text-sm text-ink-subtle tabular-nums">
              {number}.
            </span>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="accent">{stepKindLabel(step.kind)}</Badge>
                <span className="font-medium text-ink" data-user-content>
                  {step.label}
                </span>
                {e?.risk === 'consequential' ? (
                  <Badge tone="caution">{RISK_TEXT.consequential}</Badge>
                ) : null}
                {statuses?.[step.id] ? (
                  <Badge tone={STEP_STATUS_TONES[statuses[step.id]!]}>
                    {STEP_STATUS_LABELS[statuses[step.id]!]}
                  </Badge>
                ) : null}
              </div>
              {e ? <p className="text-sm text-ink">{e.explanation}</p> : null}
              {step.explanation ? (
                <p className="text-sm text-ink-muted" data-user-content>
                  {step.explanation}
                </p>
              ) : null}
              {step.kind === 'for-each' ? (
                <div className="mt-2 border-l border-line pl-3">
                  {list(step.config.steps, number)}
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <WorkflowDiagramView diagram={diagram} />
      <div className="space-y-3">
        {explanation?.trigger ? <p className="text-base text-ink">{explanation.trigger}</p> : null}
        {list(spec.steps, '')}
      </div>
    </div>
  );
}

/** What can be done next with the automation, by state and role. Never a run before approval. */
function NextSteps({
  automation,
  role,
  approverNote,
}: {
  automation: AutomationView;
  role: Parameters<typeof automationAllows>[0];
  approverNote: string | undefined;
}) {
  const state = automation.state;
  const can = (action: Parameters<typeof automationAllows>[1]) => automationAllows(role, action);
  const inputs = runTimeInputs(automation.spec);
  const blocks: ReactNode[] = [];
  if (state !== 'retired' && automation.spec && can('testRun'))
    blocks.push(
      <div key="test" className="space-y-2">
        <h3 className="text-base font-semibold text-ink">Test run</h3>
        <p className="text-sm text-ink-muted">
          Runs the workflow as it stands. Reports, messages, emails and app changes are simulated
          and labelled; nothing is saved or sent.
        </p>
        <RunForm automationId={automation.id} mode="test" inputs={inputs} />
      </div>,
    );
  if (state === 'tested' && can('approve'))
    blocks.push(
      <div key="approve" className="space-y-2">
        <h3 className="text-base font-semibold text-ink">Approval</h3>
        <p className="text-sm text-ink-muted">
          {approverNote ??
            'Approving allows this exact version to run. Someone who built or changed it cannot approve it.'}
        </p>
        {approverNote ? null : (
          <LifecycleForm automationId={automation.id} step="approve" label="Approve" primary />
        )}
      </div>,
    );
  if ((state === 'approved' || state === 'paused') && can('activate'))
    blocks.push(
      <div key="activate" className="space-y-2">
        <h3 className="text-base font-semibold text-ink">Switch on</h3>
        <p className="text-sm text-ink-muted">
          Once switched on it runs as approved. Scheduled and event runs act as you.
        </p>
        <LifecycleForm automationId={automation.id} step="activate" label="Switch on" primary />
      </div>,
    );
  if (state === 'active' && can('run'))
    blocks.push(
      <div key="run" className="space-y-2">
        <h3 className="text-base font-semibold text-ink">Run now</h3>
        {automation.organisationPaused ? (
          <p className="text-sm text-ink-muted">
            The organisation&apos;s automations are paused, so no live run can start.
          </p>
        ) : (
          <>
            <p className="text-sm text-ink-muted">Runs the approved version, for real.</p>
            <RunForm automationId={automation.id} mode="live" inputs={inputs} />
          </>
        )}
      </div>,
    );
  if (state === 'active' && can('pause'))
    blocks.push(
      <div key="pause" className="space-y-2">
        <h3 className="text-base font-semibold text-ink">Pause</h3>
        <p className="text-sm text-ink-muted">Runs under way stop before their next step.</p>
        <LifecycleForm automationId={automation.id} step="pause" label="Pause" />
      </div>,
    );
  if (state !== 'retired' && can('retire'))
    blocks.push(
      <div key="retire" className="space-y-2">
        <h3 className="text-base font-semibold text-ink">Retire</h3>
        <p className="text-sm text-ink-muted">It never runs again, not even as a test.</p>
        <LifecycleForm automationId={automation.id} step="retire" label="Retire" />
      </div>,
    );
  if (blocks.length === 0)
    return <p className="text-sm text-ink-muted">There is nothing you can do with it now.</p>;
  return <div className="space-y-5">{blocks}</div>;
}

function RunsTable({ runs, labels }: { runs: RunView[]; labels: Record<string, string> }) {
  return (
    <DataTable<RunView>
      caption="Runs, newest first"
      captionHidden
      rows={runs}
      rowKey={(r) => r.id}
      empty={
        <EmptyState
          title="No runs yet"
          explanation="Start with a test run. Every run is recorded here with what it read, decided and did."
        />
      }
      columns={[
        {
          key: 'when',
          header: 'Started',
          width: 'w-48',
          cell: (r) => (
            <Link href={runHref(r.automationId, r.id)} className="font-medium text-accent">
              {formatDateTime(r.startedAt ?? r.queuedAt)}
            </Link>
          ),
        },
        {
          key: 'how',
          header: 'Run',
          width: 'w-44',
          cell: (r) => <span className="text-sm">{runTriggerText(r.trigger, r.mode)}</span>,
        },
        {
          key: 'status',
          header: 'Status',
          width: 'w-44',
          cell: (r) => <StatusBadge kind="run" status={r.status} />,
        },
        {
          key: 'problem',
          header: 'Where it stopped',
          cell: (r) => (
            <span className="text-sm text-ink-muted">{failureText(r, labels) ?? ''}</span>
          ),
        },
      ]}
    />
  );
}

function VersionsList({
  versions,
  names,
  repositoryId,
}: {
  versions: AutomationVersion[];
  names: Record<string, string>;
  repositoryId: string;
}) {
  if (versions.length === 0) return <p className="text-sm text-ink-muted">No versions yet.</p>;
  return (
    <ol className="space-y-2" aria-label="Versions of the workflow, newest first">
      {versions.map((v) => (
        <li key={v.versionId} className="rounded-md border border-line bg-surface px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <Link href={versionHref(repositoryId, v.versionId)} className="font-medium text-accent">
              Version {shortVersion(v.versionId)}
            </Link>
            {v.approved ? <Badge tone="positive">Approved version</Badge> : null}
            {v.change === 'removed' ? <Badge>Removed</Badge> : null}
          </div>
          <p className="text-sm text-ink" data-user-content>
            {v.message}
          </p>
          <p className="text-sm text-ink-muted">
            {nameOf(names, v.author, false)}, {formatDateTime(v.createdAt)}
          </p>
        </li>
      ))}
    </ol>
  );
}

export async function AutomationScreen({
  automationId,
  searchParams,
}: {
  automationId: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const { actor, organisation, automation } = await automationContext(automationId);
  const role = organisation.role;
  const db = appDatabase();
  const editing =
    !!param(params, 'edit') && automationAllows(role, 'edit') && automation.state !== 'retired';
  if (
    param(params, 'details') &&
    automationAllows(role, 'edit') &&
    automation.state !== 'retired' &&
    !editing
  )
    return (
      <>
        <PageHeader
          title="Name and description"
          breadcrumbs={[
            { label: TERMS.automation.plural, href: AUTOMATIONS_PATH },
            { label: automation.name, href: automationHref(automation.id) },
          ]}
          badges={<StateBadges automation={automation} />}
          description="Saving makes a new version. The workflow is not changed, so its test run and approval stand. You will not be able to approve it yourself afterwards."
        />
        <DetailsForm
          automationId={automation.id}
          name={automation.name}
          {...(automation.description !== undefined ? { description: automation.description } : {})}
          cancelHref={automationHref(automation.id)}
        />
      </>
    );
  if (editing) {
    const choices = await editorChoices(actor, automation);
    return (
      <>
        <PageHeader
          title={<span data-user-content>{automation.name}</span>}
          breadcrumbs={[
            { label: TERMS.automation.plural, href: AUTOMATIONS_PATH },
            { label: automation.name, href: automationHref(automation.id) },
          ]}
          badges={<StateBadges automation={automation} />}
          description={
            automation.state === 'draft'
              ? 'Change the workflow step by step. Saving makes a new version.'
              : 'Saving a change makes a new version and takes it back to draft: it then needs a test run and approval again.'
          }
        />
        <AutomationEditor
          automationId={automation.id}
          name={automation.name}
          spec={automation.spec ?? emptySpec(automation.name)}
          choices={choices}
          cancelHref={automationHref(automation.id)}
        />
      </>
    );
  }
  const [explanation, runs, versions, names] = await Promise.all([
    automation.spec ? optional(explainAutomation(db, actor, { automationId })) : undefined,
    optional(listRuns(db, actor, { automationId, limit: 25 })),
    optional(listAutomationVersions(db, actor, { automationId })),
    peopleNames(actor),
  ]);
  const labels = stepLabels(automation.spec);
  const authors = new Set((versions ?? []).map((v) => v.author.id));
  authors.add(automation.createdBy.id);
  const approverNote =
    actor.kind === 'user' && authors.has(actor.id)
      ? 'You built or changed this automation, so someone else allowed to approve must approve it.'
      : undefined;
  const canEdit = automationAllows(role, 'edit') && automation.state !== 'retired';
  return (
    <>
      <PageHeader
        title={<span data-user-content>{automation.name}</span>}
        breadcrumbs={[{ label: TERMS.automation.plural, href: AUTOMATIONS_PATH }]}
        badges={<StateBadges automation={automation} />}
        {...(automation.description
          ? { description: <span data-user-content>{automation.description}</span> }
          : {})}
        actions={
          canEdit ? (
            <>
              <ButtonLink href={automationHref(automation.id, '?details=1')} variant="secondary">
                Change the name or description
              </ButtonLink>
              <ButtonLink href={automationHref(automation.id, '?edit=1')}>
                Change the workflow
              </ButtonLink>
            </>
          ) : null
        }
      />
      {param(params, 'created') ? (
        <Confirmation>
          Saved as a draft. Run a test next; it cannot run for real until it is approved.
        </Confirmation>
      ) : null}
      {Object.hasOwn(LIFECYCLE_DONE, param(params, 'done')) ? (
        <Confirmation>{LIFECYCLE_DONE[param(params, 'done') as LifecycleStep]}</Confirmation>
      ) : null}
      {param(params, 'saved') ? (
        <Confirmation>The workflow is saved as a new version.</Confirmation>
      ) : null}
      {param(params, 'renamed') ? (
        <Confirmation>
          The name and description are saved. The workflow, its test run and its approval are
          unchanged.
        </Confirmation>
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <Section
            title="Workflow"
            description="What it does, step by step, as approved runs carry it out."
          >
            {automation.spec ? (
              <WorkflowView spec={automation.spec} {...(explanation ? { explanation } : {})} />
            ) : (
              <p className="text-sm text-ink-muted">
                Its workflow has been removed from its repository.
              </p>
            )}
          </Section>
          <ProgressSection
            actor={actor}
            role={role}
            automationId={automation.id}
            spec={automation.spec ?? undefined}
            params={params}
          />
          <Section title={TERMS.run.plural} description={TERMS.run.explanation}>
            <Panel className="p-0">
              <RunsTable runs={runs?.items ?? []} labels={labels} />
            </Panel>
          </Section>
          <Section
            title="Versions"
            description="Every saved version of the automation. Live runs carry out only the approved workflow."
          >
            <VersionsList
              versions={versions ?? []}
              names={names}
              repositoryId={automation.repositoryId}
            />
          </Section>
        </div>
        <aside className="space-y-8" aria-label="About this automation">
          <Section title="Status">
            <div className="space-y-3">
              <p className="text-sm text-ink">{STATE_EXPLANATIONS[automation.state]}</p>
              {automation.generated && automation.state === 'draft' ? (
                <Notice tone="caution">
                  <p className="font-medium">Proposed for you</p>
                  <p className="text-sm">
                    This automation was generated, not built by hand. Read every step and what it
                    reads, then run a test before asking for approval.
                  </p>
                </Notice>
              ) : null}
              {automation.state === 'draft' && automation.invalidatedReason ? (
                <Notice tone="caution">
                  <p className="font-medium">{STATUS_LABELS.automationInvalidated}</p>
                  <p className="text-sm">{INVALIDATION_LABELS[automation.invalidatedReason]}</p>
                </Notice>
              ) : null}
              {automation.pausedReason ? (
                <Notice tone="caution">
                  <p className="font-medium">Why it is paused</p>
                  <p className="text-sm">{PAUSED_REASON_LABELS[automation.pausedReason]}</p>
                </Notice>
              ) : null}
              {automation.changedSinceApproval ? (
                <Notice tone="caution">
                  <p className="text-sm">
                    The workflow changed after it was approved. Live runs still carry out the
                    approved version; test it and have it approved again.
                  </p>
                </Notice>
              ) : null}
              <dl className="space-y-2">
                <Detail term="Built by">{nameOf(names, automation.createdBy, false)}</Detail>
                {automation.lastTestRun ? (
                  <Detail term="Last test run">
                    <Link
                      href={runHref(automation.id, automation.lastTestRun.id)}
                      className="text-accent underline underline-offset-2"
                    >
                      {STATUS_LABELS.run[automation.lastTestRun.status]},{' '}
                      {formatDateTime(automation.lastTestRun.queuedAt)}
                    </Link>
                  </Detail>
                ) : null}
                {automation.approvedBy ? (
                  <Detail term="Approved by">
                    {personName(names, automation.approvedBy)}
                    {automation.approvedAt ? `, ${formatDateTime(automation.approvedAt)}` : ''}
                  </Detail>
                ) : null}
                {automation.activatedBy && automation.state === 'active' ? (
                  <Detail term="Switched on by">
                    {personName(names, automation.activatedBy)}
                    {automation.activatedAt ? `, ${formatDateTime(automation.activatedAt)}` : ''}
                  </Detail>
                ) : null}
                <Detail term="Kept in">
                  <Link
                    href={`/repositories/${automation.repositoryId}`}
                    className="text-accent underline underline-offset-2"
                  >
                    Its repository
                  </Link>
                </Detail>
              </dl>
            </div>
          </Section>
          <Section title="Next">
            <NextSteps automation={automation} role={role} approverNote={approverNote} />
          </Section>
        </aside>
      </div>
    </>
  );
}

// ------------------------------------------------------------ one run

function StepRecord({
  record,
  label,
  kind,
  number,
  names,
}: {
  record: StepRunRecord;
  label: string;
  kind: string | undefined;
  number: string | undefined;
  names: Record<string, string>;
}) {
  const inputs = Object.entries(record.inputs ?? {});
  return (
    <li
      className={
        record.status === 'failed'
          ? 'space-y-2 rounded-lg border border-critical/40 bg-surface p-4'
          : 'space-y-2 rounded-lg border border-line bg-surface p-4'
      }
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold text-ink">
          {number ? `${number}. ` : ''}
          <span data-user-content>{label}</span>
        </h3>
        {kind ? <Badge tone="accent">{stepKindLabel(kind)}</Badge> : null}
        <Badge tone={STEP_STATUS_TONES[record.status]}>{STEP_STATUS_LABELS[record.status]}</Badge>
        {record.attempt > 1 ? <Badge>Attempt {record.attempt}</Badge> : null}
        {record.itemIndex !== undefined ? <Badge>Item {record.itemIndex + 1}</Badge> : null}
      </div>
      <dl className="grid gap-2 sm:grid-cols-2">
        {inputs.length > 0 ? (
          <Detail term="Inputs">
            <span data-user-content>
              {inputs.map(([key, value]) => `${key}: ${valueText(value)}`).join('; ')}
            </span>
          </Detail>
        ) : null}
        {record.output !== undefined && record.status !== 'failed' ? (
          <Detail term="Output">
            <span data-user-content>{valueText(record.output)}</span>
          </Detail>
        ) : null}
        {record.decision ? (
          <Detail term="Decision">
            <span data-user-content>{record.decision.explanation}</span>
          </Detail>
        ) : null}
        {record.simulated ? (
          <Detail term="In this test run">
            <span data-user-content>{record.simulated.description}</span>
          </Detail>
        ) : null}
        {record.approval ? (
          <Detail term={record.approval.decision === 'approved' ? 'Approved by' : 'Rejected by'}>
            {nameOf(names, record.approval.decidedBy, false)}, {formatDateTime(record.approval.at)}
            {record.approval.comment ? (
              <>
                {': '}
                <span data-user-content>{record.approval.comment}</span>
              </>
            ) : null}
          </Detail>
        ) : null}
        {record.aiCallId ? (
          <Detail term="AI">This step asked AI; the call is logged.</Detail>
        ) : null}
        {record.sources && record.sources.length > 0 ? (
          <Detail term="Sources">{plural(record.sources.length, 'source')} recorded</Detail>
        ) : null}
        {record.startedAt ? (
          <Detail term="When">
            {formatDateTime(record.startedAt)}
            {record.endedAt && formatDateTime(record.endedAt) !== formatDateTime(record.startedAt)
              ? ` to ${formatDateTime(record.endedAt)}`
              : ''}
          </Detail>
        ) : null}
      </dl>
      {record.error ? (
        <Notice tone="critical">
          <p className="font-medium">Why it failed</p>
          <p className="text-sm" data-user-content>
            {record.error.message}
          </p>
        </Notice>
      ) : null}
    </li>
  );
}

export async function RunScreen({
  automationId,
  runId,
  searchParams,
}: {
  automationId: string;
  runId: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const { actor, organisation, automation } = await automationContext(automationId);
  const db = appDatabase();
  const run = await orNotFound(getRun(db, actor, { runId: requireUuid(runId) }));
  if (run.automationId !== automation.id) notFound();
  const [versions, names, reports] = await Promise.all([
    optional(listAutomationVersions(db, actor, { automationId })),
    peopleNames(actor),
    run.mode === 'live' ? optional(listReports(db, actor, { runId: run.id })) : undefined,
  ]);
  const ran = (versions ?? []).find((v) => v.specHash === run.specHash);
  const spec = ran?.spec ?? (automation.specHash === run.specHash ? automation.spec : undefined);
  const byId = new Map(allSteps(spec?.steps ?? []).map((s) => [s.id, s]));
  const numbers = new Map<string, string>();
  (spec?.steps ?? []).forEach((s, i) => {
    numbers.set(s.id, String(i + 1));
    if (s.kind === 'for-each')
      s.config.steps.forEach((inner, n) => numbers.set(inner.id, `${i + 1}.${n + 1}`));
  });
  const statuses: Record<string, StepRunStatus> = {};
  for (const record of run.steps) statuses[record.stepId] = record.status;
  const labels = Object.fromEntries([...byId].map(([id, s]) => [id, s.label]));
  const failure = failureText(run, labels);
  const ended = ['succeeded', 'failed', 'cancelled'].includes(run.status);
  const canCancel =
    !ended && automationAllows(organisation.role, run.mode === 'live' ? 'pause' : 'testRun');
  const approvedThis = automation.approvedSpecHash === run.specHash && automation.approvedBy;
  return (
    <>
      <PageHeader
        title={`${RUN_MODE_LABELS[run.mode]} of ${run.automationName}`}
        breadcrumbs={[
          { label: TERMS.automation.plural, href: AUTOMATIONS_PATH },
          { label: automation.name, href: automationHref(automation.id) },
        ]}
        badges={<StatusBadge kind="run" status={run.status} />}
        description={
          run.mode === 'test'
            ? 'A test run: every report, message, email and app change was simulated and labelled. Nothing was saved or sent.'
            : 'A live run of the approved version: everything it read, decided and did.'
        }
      />
      {param(params, 'started') && !ended ? (
        <Confirmation>Started. It is taken on in the background.</Confirmation>
      ) : null}
      <LiveRunRefresh
        pace={ended ? 'ended' : run.status === 'waiting-for-approval' ? 'waiting' : 'running'}
        statusLabel={`${RUN_MODE_LABELS[run.mode]}: ${STATUS_LABELS.run[run.status]}`}
      />
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          {failure && run.status === 'failed' ? (
            <Notice tone="critical">
              <p className="font-medium">This run failed.</p>
              <p className="text-sm" data-user-content>
                {failure}
              </p>
            </Notice>
          ) : null}
          {run.status === 'waiting-for-approval' ? (
            <Notice tone="caution">
              <p className="font-medium">Waiting for an approval.</p>
              <p className="text-sm">
                It carries on once one of its approvers decides in{' '}
                <Link href={APPROVALS_PATH} className="text-accent underline">
                  Approvals
                </Link>
                .
              </p>
            </Notice>
          ) : null}
          {spec ? (
            <Section title="Workflow">
              <WorkflowView spec={spec} statuses={statuses} />
            </Section>
          ) : null}
          <Section
            title="Step by step, as it ran"
            description="Every step's inputs, output and decision, in the order they ran."
          >
            {run.steps.length === 0 ? (
              <p className="text-sm text-ink-muted">No step has run yet.</p>
            ) : (
              <ol className="space-y-3" aria-label="Steps as they ran">
                {run.steps.map((record, i) => (
                  <StepRecord
                    key={`${record.stepId}-${record.itemIndex ?? ''}-${record.attempt}-${i}`}
                    record={record}
                    label={byId.get(record.stepId)?.label ?? record.stepId}
                    kind={byId.get(record.stepId)?.kind}
                    number={numbers.get(record.stepId)}
                    names={names}
                  />
                ))}
              </ol>
            )}
          </Section>
          {reports && reports.items.length > 0 ? (
            <Section title="Reports it saved">
              <ul className="space-y-2">
                {reports.items.map((r) => (
                  <li key={r.id} className="rounded-md border border-line bg-surface px-3 py-2">
                    <p className="font-medium text-ink" data-user-content>
                      {r.title}
                    </p>
                    <p className="text-sm text-ink-muted">
                      {plural(r.sectionCount, 'section')}, {plural(r.sourceCount, 'source')},{' '}
                      {formatDateTime(r.createdAt)}
                    </p>
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}
        </div>
        <aside className="space-y-8" aria-label="About this run">
          <Section title="Run record">
            <dl className="space-y-2">
              <Detail term="How it started">{runTriggerText(run.trigger, run.mode)}</Detail>
              <Detail term="Started by">{nameOf(names, run.startedBy, false)}</Detail>
              <Detail term="Queued">{formatDateTime(run.queuedAt)}</Detail>
              {run.startedAt ? (
                <Detail term="Started">{formatDateTime(run.startedAt)}</Detail>
              ) : null}
              {run.endedAt ? <Detail term="Ended">{formatDateTime(run.endedAt)}</Detail> : null}
              <Detail term="Workflow version">
                <Link
                  href={versionHref(automation.repositoryId, run.specCommitId)}
                  className="text-accent underline underline-offset-2"
                >
                  Version {shortVersion(run.specCommitId)}
                </Link>
                {ran ? (
                  <>
                    {', saved by '}
                    {nameOf(names, ran.author, false)}
                    {`, ${formatDateTime(ran.createdAt)}`}
                  </>
                ) : null}
              </Detail>
              {approvedThis ? (
                <Detail term="Workflow approved by">
                  {personName(names, automation.approvedBy!)}
                  {automation.approvedAt ? `, ${formatDateTime(automation.approvedAt)}` : ''}
                </Detail>
              ) : null}
              {run.approvedBy ? (
                <Detail term="Approval step decided by">
                  {nameOf(names, run.approvedBy, false)}
                </Detail>
              ) : null}
              <Detail term="Playbook versions">
                {run.basedOn.length === 0 ? (
                  'Not based on a playbook'
                ) : (
                  <ul className="space-y-0.5">
                    {run.basedOn.map((b) => (
                      <li key={`${b.entryId}-${b.commitId}`}>
                        <Link
                          href={versionHref(b.repositoryId, b.commitId)}
                          className="text-accent underline underline-offset-2"
                        >
                          Version {shortVersion(b.commitId)}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </Detail>
              <Detail term="AI cost">
                {run.costUsd === 0 ? 'None' : `$${run.costUsd.toFixed(2)}`}
              </Detail>
              {run.error ? (
                <Detail term="Why it ended">
                  <span data-user-content>{run.error.message}</span>
                </Detail>
              ) : null}
            </dl>
          </Section>
          {canCancel ? (
            <Section title="Cancel">
              <CancelRunForm automationId={automation.id} runId={run.id} />
            </Section>
          ) : null}
        </aside>
      </div>
    </>
  );
}

// ------------------------------------------------------------ approvals inbox

export async function ApprovalsScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const decided = param(params, 'decided');
  const { actor, organisation } = await requireOrganisation(APPROVALS_PATH);
  const page = await listPendingApprovals(appDatabase(), actor, {});
  const canDecide = automationAllows(organisation.role, 'decide');
  return (
    <>
      <PageHeader
        title="Approvals"
        description="Runs waiting for your approval before they continue. Approving lets the run take the steps listed; rejecting stops them."
      />
      {decided === 'approved' ? (
        <Confirmation>Approved. The run carries on.</Confirmation>
      ) : decided === 'rejected' ? (
        <Confirmation>Rejected. The run does not take the steps this approval covers.</Confirmation>
      ) : null}
      {page.items.length === 0 ? (
        <EmptyState
          title="Nothing is waiting for your approval"
          explanation="When a run reaches an approval step that names you or your role, it waits here."
        />
      ) : (
        <ul className="space-y-4" aria-label="Waiting for your approval">
          {page.items.map((approval) => {
            const shown = Object.entries(approval.shown ?? {});
            return (
              <li key={approval.id}>
                <Panel className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-lg font-semibold text-ink">
                      <Link
                        href={automationHref(approval.automationId)}
                        className="text-accent underline underline-offset-2"
                      >
                        <span data-user-content>{approval.automationName}</span>
                      </Link>
                    </h2>
                    <Link
                      href={runHref(approval.automationId, approval.runId)}
                      className="text-sm text-accent underline"
                    >
                      Open the run record
                    </Link>
                  </div>
                  <p className="text-base text-ink" data-user-content>
                    {approval.message}
                  </p>
                  {shown.length > 0 ? (
                    <dl className="grid gap-2 sm:grid-cols-2">
                      {shown.map(([key, value]) => (
                        <Detail key={key} term={key}>
                          <span data-user-content>{valueText(value)}</span>
                        </Detail>
                      ))}
                    </dl>
                  ) : null}
                  {approval.covers.length > 0 ? (
                    <div>
                      <p className="text-sm font-medium text-ink">Approving allows</p>
                      <ul className="list-disc pl-5 text-sm text-ink-muted">
                        {approval.covers.map((c) => (
                          <li key={c.stepId}>
                            <span data-user-content>{c.label}</span> (
                            {RISK_TEXT[c.risk as RiskClass] ?? RISK_TEXT.consequential})
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  <p className="text-sm text-ink-muted">
                    Waiting since {formatDateTime(approval.requestedAt)}
                    {approval.expiresAt
                      ? `. Without a decision by ${formatDateTime(approval.expiresAt)} it counts as rejected.`
                      : '.'}
                  </p>
                  {canDecide ? (
                    <DecideApprovalForm
                      approvalId={approval.id}
                      automationId={approval.automationId}
                      name={approval.automationName}
                    />
                  ) : null}
                </Panel>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
