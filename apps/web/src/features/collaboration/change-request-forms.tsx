'use client';

import { useEffect, useRef, useState } from 'react';
import { TERMS } from '@playbook/contracts';
import {
  Button,
  Field,
  Fieldset,
  Input,
  RadioGroup,
  Select,
  Textarea,
  describedBy,
} from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import {
  acceptAction,
  askForReviewAction,
  closeAction,
  commentAction,
  resolveCommentAction,
  reviewAction,
} from './actions';
import { REVIEW_CHOICES } from './labels';
import { OverlapChoice, answered, type OverlapAnswer, type OverlapView } from './overlap-choice';

interface RequestRef {
  repositoryId: string;
  number: number;
}

function Hidden({ repositoryId, number }: RequestRef) {
  return (
    <>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="number" value={number} />
    </>
  );
}

/** Resets a form after each success, so it is ready for the next one. */
function useResetOnSuccess(version: number | undefined) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (version) form.current?.reset();
  }, [version]);
  return form;
}

/** Proposes a saved draft for review: a change request with a title and description. */
export function AskForReviewForm({
  repositoryId,
  draftId,
  defaultTitle,
}: {
  repositoryId: string;
  draftId: string;
  defaultTitle: string;
}) {
  const { state, pending, formProps } = useFormAction(askForReviewAction);
  const titleIssues = issuesFor(state, '/title');
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="draftId" value={draftId} />
      <Field id="review-title" label="Title" required issues={titleIssues}>
        <Input
          id="review-title"
          name="title"
          defaultValue={defaultTitle}
          maxLength={200}
          required
          invalid={titleIssues.length > 0}
          aria-describedby={describedBy('review-title', { issues: titleIssues.length > 0 })}
        />
      </Field>
      <Field
        id="review-description"
        label="What and why"
        hint="Tell reviewers what you changed and why. Optional."
      >
        <Textarea
          id="review-description"
          name="description"
          rows={3}
          maxLength={20000}
          aria-describedby={describedBy('review-description', { hint: true })}
        />
      </Field>
      <FormFeedback state={state} fields={['/title']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Asking…' : 'Ask for a review'}
      </Button>
    </form>
  );
}

/** Approve, ask for changes, or comment, on the version the reviewer read. */
export function ReviewForm({
  repositoryId,
  number,
  expectedVersionId,
}: RequestRef & { expectedVersionId: string }) {
  const { state, pending, formProps } = useFormAction(reviewAction);
  const [decision, setDecision] = useState<string | undefined>(undefined);
  const form = useResetOnSuccess(state.version);
  useEffect(() => {
    if (state.version) setDecision(undefined);
  }, [state.version]);
  return (
    <form ref={form} {...formProps} className="space-y-3">
      <Hidden repositoryId={repositoryId} number={number} />
      <input type="hidden" name="expectedVersionId" value={expectedVersionId} />
      <Fieldset id="review-decision" legend="Your review">
        <RadioGroup
          name="decision"
          value={decision}
          direction="column"
          onChange={setDecision}
          options={REVIEW_CHOICES.map((c) => ({ value: c.value, label: c.label }))}
        />
      </Fieldset>
      <Field id="review-body" label="Note for the author" hint="Optional.">
        <Textarea
          id="review-body"
          name="body"
          rows={3}
          maxLength={20000}
          aria-describedby={describedBy('review-body', { hint: true })}
        />
      </Field>
      <FormFeedback state={state} />
      <Button type="submit" variant="primary" disabled={pending || !decision}>
        {pending ? 'Sending…' : 'Send review'}
      </Button>
    </form>
  );
}

export interface CommentTarget {
  entryId: string;
  title: string;
}

/** A comment on the change request, or on one of the entries it changes. */
export function CommentForm({
  repositoryId,
  number,
  targets,
}: RequestRef & { targets: readonly CommentTarget[] }) {
  const { state, pending, formProps } = useFormAction(commentAction);
  const form = useResetOnSuccess(state.version);
  const issues = issuesFor(state, '/body');
  return (
    <form ref={form} {...formProps} className="space-y-3">
      <Hidden repositoryId={repositoryId} number={number} />
      {targets.length > 0 ? (
        <Field id="comment-about" label="About">
          <Select id="comment-about" name="entryId" defaultValue="">
            <option value="">The whole change request</option>
            {targets.map((t) => (
              <option key={t.entryId} value={t.entryId}>
                {t.title}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field id="comment-body" label="Comment" required issues={issues}>
        <Textarea
          id="comment-body"
          name="body"
          rows={3}
          maxLength={20000}
          required
          invalid={issues.length > 0}
          aria-describedby={describedBy('comment-body', { issues: issues.length > 0 })}
        />
      </Field>
      <FormFeedback state={state} fields={['/body']} />
      <Button type="submit" disabled={pending}>
        {pending ? 'Adding…' : 'Add comment'}
      </Button>
    </form>
  );
}

/** Marks one comment as dealt with. */
export function ResolveCommentForm({
  repositoryId,
  number,
  commentId,
}: RequestRef & { commentId: string }) {
  const { state, pending, formProps } = useFormAction(resolveCommentAction);
  return (
    <form {...formProps} className="inline-flex flex-col items-end gap-1">
      <Hidden repositoryId={repositoryId} number={number} />
      <input type="hidden" name="commentId" value={commentId} />
      <Button type="submit" size="sm" variant="quiet" disabled={pending}>
        Mark as dealt with
      </Button>
      {state.error ? <FormFeedback state={state} /> : null}
    </form>
  );
}

/**
 * Accepts the change request into the repository. Where the repository changed the same things
 * meanwhile, the person chooses for each overlap.
 */
export function AcceptForm({
  repositoryId,
  number,
  expectedVersionId,
  expectedMainVersionId,
  overlaps,
}: RequestRef & {
  expectedVersionId: string;
  expectedMainVersionId: string;
  overlaps: readonly OverlapView[];
}) {
  const { state, pending, formProps } = useFormAction(acceptAction);
  const [answers, setAnswers] = useState<Record<string, OverlapAnswer>>({});
  const open = overlaps.filter((o) => !answered(answers[o.id])).length;
  return (
    <form {...formProps} className="space-y-4">
      <Hidden repositoryId={repositoryId} number={number} />
      <input type="hidden" name="expectedVersionId" value={expectedVersionId} />
      <input type="hidden" name="expectedMainVersionId" value={expectedMainVersionId} />
      {overlaps.map((overlap, i) => (
        <OverlapChoice
          key={overlap.id}
          overlap={overlap}
          index={`accept-${i}`}
          oursLabel="In the repository now"
          theirsLabel="In this change request"
          keepOursLabel="Keep the repository’s version"
          takeTheirsLabel="Take this change request’s version"
          answer={answers[overlap.id] ?? {}}
          onChange={(answer) => setAnswers((a) => ({ ...a, [overlap.id]: answer }))}
        />
      ))}
      <FormFeedback state={state} />
      <Button type="submit" variant="primary" disabled={pending || open > 0}>
        {pending ? 'Accepting…' : TERMS.accept.label}
      </Button>
      {open > 0 ? (
        <p className="text-sm text-ink-muted">
          Choose a version for each overlapping change to accept these changes.
        </p>
      ) : null}
    </form>
  );
}

/** Closes the change request without accepting it. */
export function CloseForm({ repositoryId, number }: RequestRef) {
  const { state, pending, formProps } = useFormAction(closeAction);
  return (
    <form
      {...formProps}
      onSubmit={(e) => {
        if (!window.confirm('Close this change request without accepting it?')) {
          e.preventDefault();
          return;
        }
        formProps.onSubmit(e);
      }}
      className="space-y-2"
    >
      <Hidden repositoryId={repositoryId} number={number} />
      <FormFeedback state={state} />
      <Button type="submit" variant="danger" disabled={pending}>
        Close without accepting
      </Button>
    </form>
  );
}
