'use client';

import { useCallback, useMemo, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type {
  EntryTypeDefinition,
  PlaybookErrorShape,
  IndustryList,
  ReferenceField,
  ReferenceValue,
  UnitsRegistry,
} from '@playbook/contracts';
import {
  Button,
  ButtonLink,
  Dialog,
  SchemaForm,
  type SchemaFormLabels,
  type SchemaFormPickers,
} from '../../ui';
import { putEntryAction } from './actions';
import { MarkdownEditor } from './rich-text-editor';

/** Another entry in the draft, which a reference field can point at. */
export interface ReferenceOption {
  id: string;
  typeId: string;
  typeLabel: string;
  title: string;
}

interface PendingPick {
  field: ReferenceField;
  resolve: (value: ReferenceValue | null | undefined) => void;
}

function matches(field: ReferenceField, option: ReferenceOption): boolean {
  return field.targetTypes.includes('*') || field.targetTypes.includes(option.typeId);
}

/** Chooses another entry of the draft for a reference field. */
function ReferencePicker({
  pending,
  options,
  onClose,
}: {
  pending: PendingPick | null;
  options: readonly ReferenceOption[];
  onClose: (value: ReferenceValue | undefined) => void;
}) {
  const choices = pending ? options.filter((o) => matches(pending.field, o)) : [];
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose(undefined);
      }}
      title={pending ? `Choose: ${pending.field.label}` : 'Choose an entry'}
      description="Entries in this draft that this field can point to."
    >
      {choices.length === 0 ? (
        <p className="text-base text-ink-muted">
          There is no suitable entry in this draft yet. Add one first, then come back to choose it.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {choices.map((option) => (
            <li key={option.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate font-medium text-ink" data-user-content>
                  {option.title}
                </div>
                <div className="text-sm text-ink-muted">{option.typeLabel}</div>
              </div>
              <Button size="sm" onClick={() => onClose({ entryId: option.id })}>
                Choose
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

export interface EntryEditorProps {
  repositoryId: string;
  draftId: string;
  /** Left out for a new entry. */
  entryId?: string;
  type: EntryTypeDefinition;
  units: UnitsRegistry;
  industries: IndustryList;
  defaultValue?: Record<string, unknown>;
  /** The other entries of the draft, for reference fields. */
  references: readonly ReferenceOption[];
  /** The draft screen, to go back to. */
  draftHref: string;
}

/**
 * Writes one entry of a draft with the form generated from its type. Problems found when it is
 * checked appear beside their fields and nothing is stored until they are fixed.
 */
export function EntryEditor({
  repositoryId,
  draftId,
  entryId,
  type,
  units,
  industries,
  defaultValue,
  references,
  draftHref,
}: EntryEditorProps) {
  const router = useRouter();
  const [error, setError] = useState<PlaybookErrorShape | null>(null);
  const [navigating, startNavigation] = useTransition();
  const [pending, setPending] = useState<PendingPick | null>(null);
  const pendingRef = useRef<PendingPick | null>(null);

  const titles = useMemo(
    () => Object.fromEntries(references.map((r) => [r.id, r.title])),
    [references],
  );
  const pickers = useMemo<SchemaFormPickers>(
    () => ({
      reference: (field) =>
        new Promise((resolve) => {
          const pick = { field, resolve };
          pendingRef.current = pick;
          setPending(pick);
        }),
    }),
    [],
  );
  const labels = useMemo<SchemaFormLabels>(
    () => ({ reference: (value) => titles[value.entryId] ?? 'An entry no longer in this draft' }),
    [titles],
  );
  const closePicker = useCallback((value: ReferenceValue | undefined) => {
    pendingRef.current?.resolve(value);
    pendingRef.current = null;
    setPending(null);
  }, []);

  const submit = async (data: Record<string, unknown>) => {
    setError(null);
    const result = await putEntryAction({
      repositoryId,
      draftId,
      ...(entryId ? { entryId } : {}),
      typeId: type.id,
      data,
    });
    if (result.error) {
      setError(result.error);
      return;
    }
    startNavigation(() => {
      router.push(`${draftHref}?saved=${result.change ?? 'changed'}`);
      router.refresh();
    });
  };

  return (
    <>
      <SchemaForm
        type={type}
        units={units}
        industries={industries}
        {...(defaultValue ? { defaultValue } : {})}
        onSubmit={submit}
        error={error}
        pickers={pickers}
        labels={labels}
        richTextEditor={MarkdownEditor}
        submitLabel={entryId ? 'Save changes to the draft' : 'Add to the draft'}
        disabled={navigating}
        secondaryActions={
          <ButtonLink href={draftHref} variant="quiet">
            Cancel
          </ButtonLink>
        }
      />
      <ReferencePicker
        pending={pending}
        options={references.filter((r) => r.id !== entryId)}
        onClose={closePicker}
      />
    </>
  );
}
