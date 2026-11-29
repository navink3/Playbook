import { STEP_KIND_LABELS } from '@playbook/contracts';
import { Badge } from '../primitives/badge';

interface SpecLike {
  name?: unknown;
  description?: unknown;
  trigger?: { kind?: unknown; timezone?: unknown };
  steps?: unknown;
}

interface StepLike {
  id?: unknown;
  kind?: unknown;
  label?: unknown;
  explanation?: unknown;
  config?: { steps?: unknown };
}

function triggerText(trigger: SpecLike['trigger']): string {
  switch (trigger?.kind) {
    case 'manual':
      return 'Runs when someone starts it';
    case 'schedule':
      return typeof trigger.timezone === 'string'
        ? `Runs on a schedule (${trigger.timezone} time)`
        : 'Runs on a schedule';
    case 'event':
      return 'Runs when something happens in Playbook';
    default:
      return 'No start set';
  }
}

function stepKindLabel(kind: unknown): string {
  return typeof kind === 'string' && kind in STEP_KIND_LABELS
    ? STEP_KIND_LABELS[kind as keyof typeof STEP_KIND_LABELS]
    : 'Step';
}

function Steps({ steps, depth }: { steps: unknown; depth: number }) {
  if (!Array.isArray(steps) || steps.length === 0)
    return <p className="text-sm text-ink-muted">No steps yet.</p>;
  return (
    <ol className="space-y-1.5">
      {(steps as StepLike[]).map((step, i) => (
        <li key={typeof step.id === 'string' ? step.id : i} className="flex items-start gap-2">
          <span className="mt-0.5 w-5 shrink-0 text-right text-sm text-ink-subtle tabular-nums">
            {i + 1}.
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone="accent">{stepKindLabel(step.kind)}</Badge>
              <span className="text-base text-ink">
                {typeof step.label === 'string' ? step.label : 'Unnamed step'}
              </span>
            </div>
            {typeof step.explanation === 'string' ? (
              <p className="text-sm text-ink-muted">{step.explanation}</p>
            ) : null}
            {step.kind === 'for-each' && depth < 2 ? (
              <div className="mt-1.5 border-l border-line pl-3">
                <Steps steps={step.config?.steps} depth={depth + 1} />
              </div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** A plain-language outline of an automation workflow: its name, when it runs and its steps. */
export function AutomationSummary({ spec }: { spec: unknown }) {
  if (!spec || typeof spec !== 'object')
    return <p className="text-sm text-ink-muted">No workflow yet.</p>;
  const s = spec as SpecLike;
  return (
    <div className="space-y-2 rounded-md border border-line bg-surface p-3">
      <div>
        <p className="font-medium text-ink">
          {typeof s.name === 'string' ? s.name : 'Untitled workflow'}
        </p>
        <p className="text-sm text-ink-muted">{triggerText(s.trigger)}</p>
        {typeof s.description === 'string' ? (
          <p className="mt-1 text-sm text-ink">{s.description}</p>
        ) : null}
      </div>
      <Steps steps={s.steps} depth={0} />
    </div>
  );
}
