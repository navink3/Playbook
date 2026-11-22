'use client';

/**
 * The capture screens' forms: start an interview, answer a question, add a document, organise
 * the material, accept what cites it, and put accepted entries into a draft.
 */
import { useActionState } from 'react';
import { Button, Field, Input, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import {
  acceptCitedAction,
  addMaterialAction,
  answerAction,
  draftAction,
  extractAction,
  startCaptureAction,
} from './actions';

const DOCUMENT_TYPES = '.pdf,.docx,.txt,.md';

function Hidden({ values }: { values: Record<string, string> }) {
  return (
    <>
      {Object.entries(values).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
    </>
  );
}

/** Starts a new interview and opens it. */
export function StartCaptureForm({
  repositoryId,
  label = 'Start an interview',
}: {
  repositoryId: string;
  label?: string;
}) {
  const [state, action, pending] = useActionState(startCaptureAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="inline-flex flex-col items-start gap-2">
      <Hidden values={{ repositoryId }} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Starting…' : label}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Answers one question. A saved answer is kept as given; another answer adds to it. */
export function AnswerForm({
  repositoryId,
  sessionId,
  questionKey,
  label,
  answered,
}: {
  repositoryId: string;
  sessionId: string;
  questionKey: string;
  /** The question, as the field's accessible name. */
  label: string;
  answered: boolean;
}) {
  const { state, pending, formProps } = useFormAction(answerAction);
  const id = `answer-${questionKey}`;
  const issues = issuesFor(state, '/answer');
  return (
    <form {...formProps} key={state.version ?? 0} className="space-y-2">
      <Hidden values={{ repositoryId, sessionId, questionKey }} />
      <Field
        id={id}
        label={answered ? 'Add to your answer' : 'Your answer'}
        hint="Write as you would explain it to a new colleague. Your answer is kept as you write it."
        issues={issues}
      >
        <Textarea
          id={id}
          name="answer"
          rows={5}
          maxLength={50_000}
          aria-label={`${answered ? 'Add to your answer' : 'Your answer'}: ${label}`}
          invalid={issues.length > 0}
          disabled={pending}
          aria-describedby={describedBy(id, { hint: true, issues: issues.length > 0 })}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save answer'}
        </Button>
        <FormFeedback state={state} fields={['/answer']} />
      </div>
    </form>
  );
}

/** Uploads a document as material for the interview. */
export function MaterialForm({
  repositoryId,
  sessionId,
}: {
  repositoryId: string;
  sessionId: string;
}) {
  const { state, pending, formProps } = useFormAction(addMaterialAction);
  const issues = issuesFor(state, '/file');
  return (
    <form
      {...formProps}
      key={state.version ?? 0}
      className="space-y-2"
      encType="multipart/form-data"
    >
      <Hidden values={{ repositoryId, sessionId }} />
      <Field
        id="capture-document"
        label="Add a document"
        hint="A PDF, Word, text or Markdown file you already use: a guide, notes or slides saved as PDF. It stays private to your organisation."
        issues={issues}
      >
        <Input
          id="capture-document"
          name="file"
          type="file"
          accept={DOCUMENT_TYPES}
          invalid={issues.length > 0}
          disabled={pending}
          aria-describedby={describedBy('capture-document', {
            hint: true,
            issues: issues.length > 0,
          })}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>
          {pending ? 'Adding…' : 'Add document'}
        </Button>
        <FormFeedback state={state} fields={['/file']} />
      </div>
    </form>
  );
}

/** Organises the answers and documents into proposed entries with AI. */
export function ExtractForm({
  repositoryId,
  sessionId,
}: {
  repositoryId: string;
  sessionId: string;
}) {
  const [state, action, pending] = useActionState(extractAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="space-y-2">
      <Hidden values={{ repositoryId, sessionId }} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Organising your material…' : 'Organise into entries with AI'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Accepts every pending entry that cites the material. */
export function AcceptCitedForm({
  repositoryId,
  sessionId,
  proposalId,
}: {
  repositoryId: string;
  sessionId: string;
  proposalId: string;
}) {
  const [state, action, pending] = useActionState(acceptCitedAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="inline-flex flex-col items-start gap-2">
      <Hidden values={{ repositoryId, sessionId, proposalId }} />
      <Button type="submit" disabled={pending}>
        {pending ? 'Accepting…' : 'Accept every entry from your material'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Puts the accepted entries into the interview's draft. */
export function DraftForm({
  repositoryId,
  sessionId,
  proposalId,
  accepted,
}: {
  repositoryId: string;
  sessionId: string;
  proposalId: string;
  accepted: number;
}) {
  const [state, action, pending] = useActionState(draftAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="inline-flex flex-col items-start gap-2">
      <Hidden values={{ repositoryId, sessionId, proposalId }} />
      <Button type="submit" variant="primary" disabled={pending || accepted === 0}>
        {pending
          ? 'Putting them into a draft…'
          : `Put ${accepted} accepted ${accepted === 1 ? 'entry' : 'entries'} into a draft`}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
