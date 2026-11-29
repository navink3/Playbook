'use client';

/**
 * Reviewing proposed entries one by one (accept, edit, reject), and writing an entry by hand
 * beside the answers it comes from.
 */
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type {
  EntryTypeDefinition,
  PlaybookErrorShape,
  IndustryList,
  UnitsRegistry,
} from '@playbook/contracts';
import { Button, ErrorMessage, Field, SchemaForm, Select, describedBy } from '../../ui';
import { MarkdownEditor } from '../repository/rich-text-editor';
import { decideItemAction, writeEntryAction, type ItemActionInput } from './actions';

interface Ids {
  repositoryId: string;
  sessionId: string;
  proposalId: string;
}

/** Accept, Edit and Reject for one proposed entry; Edit opens the entry's form in place. */
export function ItemDecision({
  ids,
  itemId,
  title,
  decision,
  type,
  data,
  units,
  industries,
}: {
  ids: Ids;
  itemId: string;
  title: string;
  decision: string;
  type: EntryTypeDefinition;
  data: Record<string, unknown>;
  units: UnitsRegistry;
  industries: IndustryList;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState<PlaybookErrorShape | null>(null);
  const [pending, startTransition] = useTransition();

  const decide = (decisionMade: ItemActionInput['decision'], edited?: Record<string, unknown>) =>
    new Promise<void>((resolve) => {
      startTransition(async () => {
        setError(null);
        const result = await decideItemAction({
          ...ids,
          itemId,
          decision: decisionMade,
          ...(edited ? { data: edited } : {}),
        });
        if (result.error) setError(result.error);
        else {
          setEditing(false);
          router.refresh();
        }
        resolve();
      });
    });

  if (editing)
    return (
      <div className="space-y-3 rounded-md border border-line bg-surface-muted p-3">
        <SchemaForm
          type={type}
          units={units}
          industries={industries}
          defaultValue={data}
          error={error}
          richTextEditor={MarkdownEditor}
          onSubmit={(value) => decide('edited', value)}
          submitLabel="Accept with my changes"
          disabled={pending}
          secondaryActions={
            <Button variant="quiet" onClick={() => setEditing(false)} disabled={pending}>
              Cancel
            </Button>
          }
        />
      </div>
    );

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2" role="group" aria-label={`Decide on ${title}`}>
        <Button
          variant={decision === 'accepted' ? 'primary' : 'secondary'}
          size="sm"
          disabled={pending}
          aria-pressed={decision === 'accepted'}
          onClick={() => decide('accepted')}
        >
          Accept
        </Button>
        <Button
          size="sm"
          disabled={pending}
          aria-pressed={decision === 'edited'}
          onClick={() => {
            setError(null);
            setEditing(true);
          }}
        >
          Edit
        </Button>
        <Button
          variant="quiet"
          size="sm"
          disabled={pending}
          aria-pressed={decision === 'rejected'}
          onClick={() => decide('rejected')}
        >
          Reject
        </Button>
      </div>
      {error ? <ErrorMessage error={error} /> : null}
    </div>
  );
}

/**
 * An empty entry beside the answers to a question, to fill by hand. The person chooses the kind
 * of entry among those the question leads to. Adding it puts it into the interview's draft.
 */
export function ManualEntryForm({
  repositoryId,
  sessionId,
  questionKey,
  answerIds,
  types,
  units,
  industries,
}: {
  repositoryId: string;
  sessionId: string;
  questionKey: string;
  answerIds: string[];
  types: readonly EntryTypeDefinition[];
  units: UnitsRegistry;
  industries: IndustryList;
}) {
  const router = useRouter();
  const [typeId, setTypeId] = useState(types[0]?.id ?? '');
  const [error, setError] = useState<PlaybookErrorShape | null>(null);
  const [added, setAdded] = useState<{ title: string; draftId: string } | null>(null);
  const [round, setRound] = useState(0);
  const [pending, startTransition] = useTransition();
  const type = types.find((t) => t.id === typeId);
  const selectId = `kind-${questionKey}`;

  const submit = (data: Record<string, unknown>) =>
    new Promise<void>((resolve) => {
      startTransition(async () => {
        setError(null);
        const result = await writeEntryAction({
          repositoryId,
          sessionId,
          questionKey,
          typeId,
          data,
          answerIds,
        });
        if (result.error) setError(result.error);
        else if (result.draftId) {
          const titleKey = type?.titleField ?? 'name';
          const title = typeof data[titleKey] === 'string' ? (data[titleKey] as string) : '';
          setAdded({ title, draftId: result.draftId });
          setRound((n) => n + 1);
          router.refresh();
        }
        resolve();
      });
    });

  return (
    <div className="space-y-3">
      {types.length > 1 ? (
        <Field id={selectId} label="Kind of entry" hint={type?.description}>
          <Select
            id={selectId}
            value={typeId}
            onChange={(e) => {
              setTypeId(e.target.value);
              setError(null);
            }}
            disabled={pending}
            aria-describedby={describedBy(selectId, { hint: !!type?.description })}
          >
            {types.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </Select>
        </Field>
      ) : type ? (
        <p className="text-sm text-ink-muted">
          <span className="font-medium text-ink">{type.label}:</span> {type.description}
        </p>
      ) : null}
      {added ? (
        <p role="status" className="text-sm font-medium text-positive">
          Added{added.title ? ` “${added.title}”` : ''} to your draft.{' '}
          <Link
            href={`/repositories/${encodeURIComponent(repositoryId)}/drafts/${encodeURIComponent(added.draftId)}`}
            className="text-accent underline underline-offset-2"
          >
            Open the draft
          </Link>
        </p>
      ) : null}
      {type ? (
        <SchemaForm
          key={`${typeId}-${round}`}
          type={type}
          units={units}
          industries={industries}
          error={error}
          richTextEditor={MarkdownEditor}
          onSubmit={submit}
          submitLabel="Add to the draft"
          disabled={pending}
        />
      ) : null}
    </div>
  );
}
