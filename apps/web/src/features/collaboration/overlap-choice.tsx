'use client';

import type { ReactNode } from 'react';
import { Field, Fieldset, RadioGroup, Textarea, describedBy } from '../../ui';
import { FORM_NAMES } from './labels';

/** One overlapping change, ready to show: where it is and both versions side by side. */
export interface OverlapView {
  /** The conflict id. */
  id: string;
  entryId: string;
  /** The entry and field, in screen words. */
  where: string;
  ours: ReactNode;
  theirs: ReactNode;
  /** Whether a hand-written value may be given (a single text field). */
  editable: boolean;
  /** The text to start a hand-written value from. */
  editDefault: string;
}

export type OverlapAnswer = { choice?: string; edited?: string };

/**
 * Both versions of an overlapping change side by side, and the choice: keep one, take the
 * other, or write your own. Nothing is chosen until the person chooses.
 */
export function OverlapChoice({
  overlap,
  index,
  oursLabel,
  theirsLabel,
  keepOursLabel,
  takeTheirsLabel,
  answer,
  onChange,
  disabled,
}: {
  overlap: OverlapView;
  index: string;
  oursLabel: string;
  theirsLabel: string;
  keepOursLabel: string;
  takeTheirsLabel: string;
  answer: OverlapAnswer;
  onChange: (answer: OverlapAnswer) => void;
  disabled?: boolean;
}) {
  const options = [
    { value: 'ours', label: keepOursLabel },
    { value: 'theirs', label: takeTheirsLabel },
    ...(overlap.editable ? [{ value: 'edited', label: 'Write your own version' }] : []),
  ];
  const editId = `overlap-${index}-edited`;
  return (
    <Fieldset
      id={`overlap-${index}`}
      legend={<span data-user-content="">{overlap.where}</span>}
      hint="Both sides changed this. Choose which version to keep."
      boxed
    >
      <input type="hidden" name={FORM_NAMES.conflictEntry(overlap.id)} value={overlap.entryId} />
      <div className="grid gap-3 pt-1 text-sm sm:grid-cols-2">
        <div className="min-w-0 space-y-1 rounded-md border border-line bg-canvas p-3">
          <p className="font-medium text-ink">{oursLabel}</p>
          <div className="text-ink">{overlap.ours}</div>
        </div>
        <div className="min-w-0 space-y-1 rounded-md border border-line bg-canvas p-3">
          <p className="font-medium text-ink">{theirsLabel}</p>
          <div className="text-ink">{overlap.theirs}</div>
        </div>
      </div>
      <RadioGroup
        name={FORM_NAMES.resolution(overlap.id)}
        value={answer.choice}
        direction="column"
        disabled={disabled}
        onChange={(choice) =>
          onChange({
            choice,
            edited: answer.edited ?? (choice === 'edited' ? overlap.editDefault : undefined),
          })
        }
        options={options}
      />
      {answer.choice === 'edited' ? (
        <Field id={editId} label="Your version" hint="This replaces both versions.">
          <Textarea
            id={editId}
            name={FORM_NAMES.edited(overlap.id)}
            rows={4}
            value={answer.edited ?? ''}
            disabled={disabled}
            onChange={(e) => onChange({ choice: 'edited', edited: e.currentTarget.value })}
            aria-describedby={describedBy(editId, { hint: true })}
          />
        </Field>
      ) : null}
    </Fieldset>
  );
}

/** Whether an overlap has an answer the services will take. */
export function answered(answer: OverlapAnswer | undefined): boolean {
  if (!answer?.choice) return false;
  if (answer.choice !== 'edited') return true;
  return (answer.edited ?? '').trim().length > 0;
}
