'use client';

/** Asking AI why a playbook fits or not (change request 043): a button and what it says. */
import { Button } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { useFormAction } from '../repository/use-form-action';
import { explainOpportunityAction } from './actions';
import type { ExplanationState } from './explanation-state';

export function ExplainOpportunityForm({ repositoryId }: { repositoryId: string }) {
  const { state, pending, formProps } = useFormAction(explainOpportunityAction);
  const statements = (state as ExplanationState).statements;
  return (
    <div className="space-y-3">
      <form {...formProps} aria-label="Ask AI why it fits">
        <input type="hidden" name="repositoryId" value={repositoryId} />
        <Button type="submit" disabled={pending}>
          {pending ? 'Asking…' : 'Ask AI why it fits'}
        </Button>
      </form>
      <FormFeedback state={state} />
      {statements ? (
        statements.length === 0 ? (
          <p className="text-sm text-ink-muted">
            AI found nothing it could support from the playbook and your Company Brain.
          </p>
        ) : (
          <ul className="list-disc space-y-1 pl-5 text-base" aria-label="What AI says">
            {statements.map((s, i) => (
              <li key={i}>
                {s.text}{' '}
                <span className="text-sm text-ink-muted">
                  ({s.sourceCount === 1 ? '1 source' : `${s.sourceCount} sources`})
                </span>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}
