'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { Button, Field, Fieldset, RadioGroup, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from '../identity/form-state';
import {
  deleteDraftAction,
  discardChangeAction,
  publishDraftAction,
  removeEntryAction,
  saveVersionAction,
} from './actions';
import { useFormAction } from './use-form-action';

interface DraftRef {
  repositoryId: string;
  draftId: string;
}

function Hidden({ repositoryId, draftId, entryId }: DraftRef & { entryId?: string }) {
  return (
    <>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="draftId" value={draftId} />
      {entryId ? <input type="hidden" name="entryId" value={entryId} /> : null}
    </>
  );
}

/** Removes an entry from the draft, or undoes its unsaved change. */
export function EntryChangeForm({
  repositoryId,
  draftId,
  entryId,
  title,
  kind,
}: DraftRef & { entryId: string; title: string; kind: 'remove' | 'undo' }) {
  const [state, action, pending] = useActionState(
    kind === 'remove' ? removeEntryAction : discardChangeAction,
    EMPTY_FORM_STATE,
  );
  const label = kind === 'remove' ? 'Remove' : 'Undo change';
  return (
    <form
      action={action}
      className="inline-flex flex-col items-end gap-1"
      onSubmit={(e) => {
        if (kind === 'remove' && !window.confirm(`Remove "${title}" from this draft?`))
          e.preventDefault();
      }}
    >
      <Hidden repositoryId={repositoryId} draftId={draftId} entryId={entryId} />
      <Button
        type="submit"
        size="sm"
        variant="quiet"
        disabled={pending}
        aria-label={`${label}: ${title}`}
      >
        {label}
      </Button>
      {state.error ? <FormFeedback state={state} /> : null}
    </form>
  );
}

/** Saves the draft's unsaved changes as a version, with a short description of what changed. */
export function SaveVersionForm({
  repositoryId,
  draftId,
  changes,
}: DraftRef & { changes: number }) {
  const { state, pending, formProps } = useFormAction(saveVersionAction);
  const issues = issuesFor(state, '/message');
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.version) form.current?.reset();
  }, [state.version]);
  // Problems with entries come back at /entries/<id>/...: the summary lists them.
  return (
    <form ref={form} {...formProps} className="space-y-3">
      <Hidden repositoryId={repositoryId} draftId={draftId} />
      <Field
        id="version-message"
        label="What changed"
        hint="A short description, such as “Added the collection process”. Everyone sees it in the history."
        required
        issues={issues}
      >
        <Textarea
          id="version-message"
          name="message"
          rows={2}
          maxLength={2000}
          required
          disabled={changes === 0}
          invalid={issues.length > 0}
          aria-describedby={describedBy('version-message', {
            hint: true,
            issues: issues.length > 0,
          })}
        />
      </Field>
      <FormFeedback state={state} fields={['/message']} />
      <Button type="submit" variant="primary" disabled={pending || changes === 0}>
        {pending ? 'Saving…' : 'Save version'}
      </Button>
    </form>
  );
}

export interface OverlapChoice {
  id: string;
  /** Where it is: the entry and the field, in screen words. */
  where: string;
  repositoryValue: string;
  draftValue: string;
}

/**
 * Publishes the draft to the repository. When someone else published changes to the same
 * things meanwhile, the person chooses which version to keep for each overlap.
 */
export function PublishDraftForm({
  repositoryId,
  draftId,
  expectedMainVersionId,
  overlaps,
}: DraftRef & { expectedMainVersionId: string; overlaps: readonly OverlapChoice[] }) {
  const [state, action, pending] = useActionState(publishDraftAction, EMPTY_FORM_STATE);
  const [choices, setChoices] = useState<Record<string, string>>({});
  const unresolved = overlaps.filter((o) => !choices[o.id]).length;
  return (
    <form action={action} className="space-y-4">
      <Hidden repositoryId={repositoryId} draftId={draftId} />
      <input type="hidden" name="expectedMainVersionId" value={expectedMainVersionId} />
      {overlaps.map((overlap, i) => (
        <Fieldset
          key={overlap.id}
          id={`overlap-${i}`}
          legend={overlap.where}
          hint="This was also changed in the repository since your draft started. Choose which to keep."
          boxed
        >
          <div className="grid gap-3 pt-1 text-sm sm:grid-cols-2">
            <div>
              <p className="font-medium text-ink">In the repository now</p>
              <p className="whitespace-pre-wrap text-ink-muted" data-user-content>
                {overlap.repositoryValue}
              </p>
            </div>
            <div>
              <p className="font-medium text-ink">In your draft</p>
              <p className="whitespace-pre-wrap text-ink-muted" data-user-content>
                {overlap.draftValue}
              </p>
            </div>
          </div>
          <RadioGroup
            name={`resolution:${overlap.id}`}
            value={choices[overlap.id]}
            onChange={(value) => setChoices((c) => ({ ...c, [overlap.id]: value }))}
            options={[
              { value: 'ours', label: 'Keep the repository’s version' },
              { value: 'theirs', label: 'Keep your draft’s version' },
            ]}
          />
        </Fieldset>
      ))}
      <FormFeedback state={state} />
      <Button type="submit" variant="primary" disabled={pending || unresolved > 0}>
        {pending ? 'Publishing…' : 'Publish draft'}
      </Button>
      {unresolved > 0 ? (
        <p className="text-sm text-ink-muted">
          Choose a version for each overlapping change to publish.
        </p>
      ) : null}
    </form>
  );
}

/** Throws the draft away. Versions already published stay in the repository. */
export function DiscardDraftForm({ repositoryId, draftId }: DraftRef) {
  const [state, action, pending] = useActionState(deleteDraftAction, EMPTY_FORM_STATE);
  return (
    <form
      action={action}
      className="space-y-2"
      onSubmit={(e) => {
        if (!window.confirm('Discard this draft? Its unpublished changes will be lost.'))
          e.preventDefault();
      }}
    >
      <Hidden repositoryId={repositoryId} draftId={draftId} />
      <FormFeedback state={state} />
      <Button type="submit" variant="danger" disabled={pending}>
        Discard draft
      </Button>
    </form>
  );
}
