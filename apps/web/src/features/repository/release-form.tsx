'use client';

import { useState } from 'react';
import { Button, Field, Input, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor } from '../identity/form-state';
import { createReleaseAction } from './actions';
import { releaseNumberProblem } from './labels';
import { useFormAction } from './use-form-action';

/** Publishes a release of the repository's current content, with its number and notes. */
export function ReleaseForm({
  repositoryId,
  versionId,
  suggested,
  latest,
}: {
  repositoryId: string;
  /** The version the person is releasing, as shown to them. */
  versionId: string;
  suggested: string;
  latest: string | null;
}) {
  const { state, pending, formProps } = useFormAction(createReleaseAction);
  const [version, setVersion] = useState(suggested);
  const [touched, setTouched] = useState(false);
  const typed = touched ? releaseNumberProblem(version, latest) : null;
  const versionIssues = [...issuesFor(state, '/version'), ...(typed ? [typed] : [])];
  const notesIssues = issuesFor(state, '/notes');
  return (
    <form {...formProps} className="max-w-2xl space-y-5">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="versionId" value={versionId} />
      <Field
        id="release-version"
        label="Release number"
        hint={
          latest
            ? `Higher than the last release, ${latest}. Use 2.0 for a big change, ${suggested} for a smaller one.`
            : 'Usually 1.0 for the first release.'
        }
        required
        issues={[...new Set(versionIssues)]}
      >
        <Input
          id="release-version"
          name="version"
          value={version}
          onChange={(e) => setVersion(e.target.value)}
          onBlur={() => setTouched(true)}
          required
          inputMode="decimal"
          className="w-32"
          invalid={versionIssues.length > 0}
          aria-describedby={describedBy('release-version', {
            hint: true,
            issues: versionIssues.length > 0,
          })}
        />
      </Field>
      <Field
        id="release-notes"
        label="Release notes"
        hint="What is in this release and what changed, for the people who use it. You can use simple formatting: **bold**, lists starting with -."
        issues={notesIssues}
      >
        <Textarea
          id="release-notes"
          name="notes"
          rows={6}
          maxLength={20000}
          invalid={notesIssues.length > 0}
          aria-describedby={describedBy('release-notes', {
            hint: true,
            issues: notesIssues.length > 0,
          })}
        />
      </Field>
      <p className="text-sm text-ink-muted">
        A release never changes once it is published. To change something, publish a new release.
      </p>
      <FormFeedback state={state} fields={['/version', '/notes']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Publishing…' : 'Publish release'}
      </Button>
    </form>
  );
}
