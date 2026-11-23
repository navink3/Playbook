'use client';

/** The question box: one question at a time, answered on the same screen. */
import { Button, Field, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import { askQuestionAction } from './actions';

const QUESTION_FIELD = '/question';

export function AskQuestionForm({
  scopeKind,
  repositoryId,
  defaultQuestion,
  hint,
}: {
  scopeKind: 'repository' | 'brain';
  repositoryId: string;
  defaultQuestion?: string;
  hint: string;
}) {
  const { state, pending, formProps } = useFormAction(askQuestionAction);
  const id = `question-${repositoryId}`;
  const issues = issuesFor(state, QUESTION_FIELD);
  return (
    <form {...formProps} className="space-y-3" aria-label="Ask a question">
      <input type="hidden" name="scopeKind" value={scopeKind} />
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <Field id={id} label="Your question" hint={hint} issues={issues}>
        <Textarea
          id={id}
          name="question"
          rows={2}
          maxLength={2000}
          required
          defaultValue={defaultQuestion ?? ''}
          invalid={issues.length > 0}
          disabled={pending}
          aria-describedby={describedBy(id, { hint: true, issues: issues.length > 0 })}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Finding the answer…' : 'Ask'}
        </Button>
        <FormFeedback state={state} fields={[QUESTION_FIELD]} />
      </div>
    </form>
  );
}
