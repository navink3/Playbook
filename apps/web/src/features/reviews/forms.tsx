'use client';

/**
 * Forms on the Reviews screen (change request 046): the company's own review, the publisher's
 * reply, and an operator hiding or showing a review. Each posts to one server action.
 */
import { useActionState, useState } from 'react';
import { Button, Checkbox, Field, Fieldset, RadioGroup, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, issuesFor, type FormState } from '../identity/form-state';
import {
  deleteReplyAction,
  deleteReviewAction,
  hideReviewAction,
  replyAction,
  saveReviewAction,
  showReviewAction,
} from './actions';
import { STAR_CHOICES } from './labels';

type Action = (previous: FormState, form: FormData) => Promise<FormState>;

/** Writes or changes the company's review: stars, optional text, and whether it is named. */
export function ReviewForm({
  repositoryId,
  current,
  companyName,
}: {
  repositoryId: string;
  current?: { rating: number; text?: string; named: boolean };
  companyName: string;
}) {
  const [state, action, pending] = useActionState(saveReviewAction, EMPTY_FORM_STATE);
  const [rating, setRating] = useState(current ? String(current.rating) : undefined);
  const ratingIssues = issuesFor(state, '/rating');
  const textIssues = issuesFor(state, '/text');
  return (
    <form action={action} className="space-y-4" noValidate>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <Fieldset id="review-rating" legend="Your rating" required issues={ratingIssues}>
        <RadioGroup
          name="rating"
          value={rating}
          options={STAR_CHOICES}
          onChange={setRating}
          invalid={ratingIssues.length > 0}
          disabled={pending}
        />
      </Fieldset>
      <Field
        id="review-text"
        label="What your company found"
        hint="Optional. What worked, what did not, and for what kind of business."
        issues={textIssues}
      >
        <Textarea
          id="review-text"
          name="text"
          rows={5}
          maxLength={5000}
          defaultValue={current?.text ?? ''}
          invalid={textIssues.length > 0}
          aria-describedby={describedBy('review-text', {
            hint: true,
            issues: textIssues.length > 0,
          })}
        />
      </Field>
      <div className="space-y-1">
        <Checkbox
          id="review-show-names"
          name="showNames"
          defaultChecked={current ? current.named : true}
          label={
            <>
              Show <span data-user-content>{companyName}</span> and your name with this review
            </>
          }
        />
        <p className="text-sm text-ink-muted">
          Named reviews tell the publisher and every reader that your company uses this playbook.
          Without names it shows as a company in your industry.
        </p>
      </div>
      <FormFeedback state={state} fields={['/rating', '/text']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : current ? 'Save your review' : 'Post your review'}
      </Button>
    </form>
  );
}

function OneButtonForm({
  action,
  fields,
  label,
  pendingLabel,
  variant = 'secondary',
}: {
  action: Action;
  fields: Record<string, string>;
  label: string;
  pendingLabel: string;
  variant?: 'secondary' | 'danger';
}) {
  const [state, run, pending] = useActionState(action, EMPTY_FORM_STATE);
  return (
    <form action={run} className="space-y-2">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Button type="submit" variant={variant} disabled={pending}>
        {pending ? pendingLabel : label}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Removes the company's own review. */
export function DeleteReviewForm({ repositoryId }: { repositoryId: string }) {
  return (
    <OneButtonForm
      action={deleteReviewAction}
      fields={{ repositoryId }}
      label="Remove your review"
      pendingLabel="Removing…"
      variant="danger"
    />
  );
}

/** The publisher's reply under a review: writes it or replaces it. */
export function ReplyForm({
  repositoryId,
  reviewId,
  current,
}: {
  repositoryId: string;
  reviewId: string;
  current?: string;
}) {
  const [state, action, pending] = useActionState(replyAction, EMPTY_FORM_STATE);
  const id = `reply-${reviewId}`;
  const issues = issuesFor(state, '/text');
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="reviewId" value={reviewId} />
      <Field id={id} label="Your reply" hint="Shown under the review to everyone." issues={issues}>
        <Textarea
          id={id}
          name="text"
          rows={3}
          maxLength={2000}
          defaultValue={current ?? ''}
          invalid={issues.length > 0}
          aria-describedby={describedBy(id, { hint: true, issues: issues.length > 0 })}
        />
      </Field>
      <FormFeedback state={state} fields={['/text']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : current ? 'Save your reply' : 'Post your reply'}
      </Button>
    </form>
  );
}

/** Removes the publisher's reply. */
export function DeleteReplyForm({
  repositoryId,
  reviewId,
}: {
  repositoryId: string;
  reviewId: string;
}) {
  return (
    <OneButtonForm
      action={deleteReplyAction}
      fields={{ repositoryId, reviewId }}
      label="Remove your reply"
      pendingLabel="Removing…"
      variant="danger"
    />
  );
}

/** Operators: hides a review, with the reason its company will see. */
export function HideReviewForm({
  repositoryId,
  reviewId,
}: {
  repositoryId: string;
  reviewId: string;
}) {
  const [state, action, pending] = useActionState(hideReviewAction, EMPTY_FORM_STATE);
  const id = `hide-${reviewId}`;
  const issues = issuesFor(state, '/reason');
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="reviewId" value={reviewId} />
      <Field
        id={id}
        label="Why it is hidden"
        hint="The company that wrote it sees this. It is recorded in the audit log."
        issues={issues}
      >
        <Textarea
          id={id}
          name="reason"
          rows={2}
          maxLength={500}
          invalid={issues.length > 0}
          aria-describedby={describedBy(id, { hint: true, issues: issues.length > 0 })}
        />
      </Field>
      <FormFeedback state={state} fields={['/reason']} />
      <Button type="submit" variant="danger" disabled={pending}>
        {pending ? 'Hiding…' : 'Hide this review'}
      </Button>
    </form>
  );
}

/** Operators: shows a hidden review again. */
export function ShowReviewForm({
  repositoryId,
  reviewId,
}: {
  repositoryId: string;
  reviewId: string;
}) {
  return (
    <OneButtonForm
      action={showReviewAction}
      fields={{ repositoryId, reviewId }}
      label="Show this review again"
      pendingLabel="Showing…"
    />
  );
}
