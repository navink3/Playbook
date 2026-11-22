'use client';

import { useState, type ReactNode } from 'react';
import { Badge, Button, Fieldset, Panel, RadioGroup, type BadgeTone } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { useFormAction } from '../repository/use-form-action';
import { applyUpdateAction } from './actions';
import { DECISION_LABELS, FORM_NAMES } from './labels';
import { OverlapChoice, answered, type OverlapAnswer, type OverlapView } from './overlap-choice';

/** One incoming change from the source, ready to show. */
export interface IncomingView {
  entryId: string;
  title: string;
  typeLabel: string;
  change: 'added' | 'changed' | 'removed';
  changeLabel: string;
  /** What the source changed, already laid out. */
  body: ReactNode;
  overlaps: OverlapView[];
}

const TONES: Record<IncomingView['change'], BadgeTone> = {
  added: 'positive',
  changed: 'accent',
  removed: 'critical',
};

/**
 * The company's answer to each incoming change: take it or keep its own version, and for each
 * overlap on a change it takes, which version to keep. Nothing is chosen in advance, and the
 * fork does not change until the update is applied.
 */
export function UpdateForm({
  repositoryId,
  updateId,
  expectedVersionId,
  incoming,
  releaseLabel,
  canApply,
}: {
  repositoryId: string;
  updateId: string;
  expectedVersionId: string;
  incoming: readonly IncomingView[];
  /** "Release 1.1" */
  releaseLabel: string;
  canApply: boolean;
}) {
  const { state, pending, formProps } = useFormAction(applyUpdateAction);
  const [decisions, setDecisions] = useState<Record<string, string>>({});
  const [answers, setAnswers] = useState<Record<string, OverlapAnswer>>({});
  const decided = incoming.filter((c) => decisions[c.entryId]).length;
  const openOverlaps = incoming
    .filter((c) => decisions[c.entryId] === 'accept')
    .flatMap((c) => c.overlaps)
    .filter((o) => !answered(answers[o.id])).length;

  return (
    <form {...formProps} className="space-y-4">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="updateId" value={updateId} />
      <input type="hidden" name="expectedVersionId" value={expectedVersionId} />
      <ol className="space-y-4" aria-label="Incoming changes">
        {incoming.map((change, i) => {
          const decision = decisions[change.entryId];
          return (
            <li key={change.entryId}>
              <Panel className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone={TONES[change.change]}>{change.changeLabel}</Badge>
                  <span className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
                    {change.typeLabel}
                  </span>
                  <h3 className="text-base font-semibold text-ink" data-user-content="">
                    {change.title}
                  </h3>
                  {change.overlaps.length > 0 ? (
                    <Badge tone="caution">Overlaps your changes</Badge>
                  ) : null}
                </div>
                {change.body}
                {canApply ? (
                  <Fieldset
                    id={`decision-${i}`}
                    legend={
                      <>
                        Your decision on <span data-user-content="">{change.title}</span>
                      </>
                    }
                    legendHidden
                  >
                    <RadioGroup
                      name={FORM_NAMES.decision(change.entryId)}
                      value={decision}
                      onChange={(value) => setDecisions((d) => ({ ...d, [change.entryId]: value }))}
                      options={[
                        { value: 'accept', label: DECISION_LABELS.accept },
                        { value: 'decline', label: DECISION_LABELS.decline },
                      ]}
                    />
                  </Fieldset>
                ) : null}
                {canApply && decision === 'accept'
                  ? change.overlaps.map((overlap, j) => (
                      <OverlapChoice
                        key={overlap.id}
                        overlap={overlap}
                        index={`${i}-${j}`}
                        oursLabel="Your version"
                        theirsLabel={`In ${releaseLabel.toLowerCase()}`}
                        keepOursLabel="Keep your version"
                        takeTheirsLabel={`Take the version in ${releaseLabel.toLowerCase()}`}
                        answer={answers[overlap.id] ?? {}}
                        onChange={(answer) => setAnswers((a) => ({ ...a, [overlap.id]: answer }))}
                      />
                    ))
                  : change.overlaps.map((overlap) => (
                      <div key={overlap.id} className="space-y-1 text-sm">
                        <p className="font-medium text-ink" data-user-content="">
                          {overlap.where}
                        </p>
                        <div className="grid gap-3 sm:grid-cols-2">
                          <div className="rounded-md border border-line bg-canvas p-3">
                            <p className="font-medium text-ink">Your version</p>
                            {overlap.ours}
                          </div>
                          <div className="rounded-md border border-line bg-canvas p-3">
                            <p className="font-medium text-ink">In {releaseLabel.toLowerCase()}</p>
                            {overlap.theirs}
                          </div>
                        </div>
                      </div>
                    ))}
              </Panel>
            </li>
          );
        })}
      </ol>
      {canApply ? (
        <div className="space-y-3">
          <p className="text-sm text-ink-muted" role="status">
            {decided} of {incoming.length} {incoming.length === 1 ? 'change' : 'changes'} decided
            {openOverlaps > 0
              ? `; ${openOverlaps} overlapping ${openOverlaps === 1 ? 'change needs' : 'changes need'} a choice`
              : ''}
            . Nothing in your fork changes until you apply the update.
          </p>
          <FormFeedback state={state} />
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? 'Applying…' : 'Apply the update'}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
