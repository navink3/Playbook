'use client';

import { Button, Field, Input, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import { sendContributionAction } from './actions';

/**
 * Sends exactly the contribution previewed above it: the same entries, checked against the
 * preview's content so nothing different is sent.
 */
export function SendContributionForm({
  repositoryId,
  entryIds,
  contentId,
  defaultTitle,
  sourceName,
}: {
  repositoryId: string;
  entryIds: readonly string[];
  contentId: string;
  defaultTitle: string;
  sourceName: string;
}) {
  const { state, pending, formProps } = useFormAction(sendContributionAction);
  const titleIssues = issuesFor(state, '/title');
  const descriptionIssues = issuesFor(state, '/description');
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="expectedContentId" value={contentId} />
      {entryIds.map((id) => (
        <input key={id} type="hidden" name="entry" value={id} />
      ))}
      <Field
        id="contribution-title"
        label="Title"
        hint={`The author of ${sourceName} sees this.`}
        required
        issues={titleIssues}
      >
        <Input
          id="contribution-title"
          name="title"
          defaultValue={defaultTitle}
          maxLength={200}
          required
          invalid={titleIssues.length > 0}
          aria-describedby={describedBy('contribution-title', {
            hint: true,
            issues: titleIssues.length > 0,
          })}
        />
      </Field>
      <Field
        id="contribution-description"
        label="Why these changes help"
        hint="Optional. Checked for company information like everything else that is sent."
        issues={descriptionIssues}
      >
        <Textarea
          id="contribution-description"
          name="description"
          rows={3}
          maxLength={20000}
          invalid={descriptionIssues.length > 0}
          aria-describedby={describedBy('contribution-description', {
            hint: true,
            issues: descriptionIssues.length > 0,
          })}
        />
      </Field>
      <FormFeedback state={state} fields={['/title', '/description']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Sending…' : 'Send contribution'}
      </Button>
    </form>
  );
}
