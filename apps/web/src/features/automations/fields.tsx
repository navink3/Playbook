'use client';

/**
 * Small form pieces the step editor is built from: a value typed as text or as a formula, a
 * fixed value, people to tell, and the step to go to. Each is labelled, so every control can be
 * found by its name.
 */
import { useId, type ReactNode } from 'react';
import {
  ORG_ROLES,
  type OrgRole,
  type Recipients,
  type Step,
  type Value,
} from '@playbook/contracts';
import { Checkbox, Field, Fieldset, Input, Select, Textarea } from '../../ui';
import { ROLE_PLURALS } from './labels';
import type { Choice } from './server';
import {
  fromLiteral,
  fromValue,
  toLiteral,
  toValue,
  type LiteralKind,
  type ValueMode,
} from './spec-draft';

export const FORMULA_HINT =
  'A formula over the inputs (inputs.name), earlier steps (steps.name.output) and, inside a For each item step, the item (item).';

/** A text box, or a larger one for longer text. */
export function TextField({
  label,
  value,
  onChange,
  hint,
  required,
  multiline,
  issues,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  required?: boolean;
  multiline?: boolean;
  issues?: readonly string[];
  className?: string;
}) {
  const id = useId();
  const invalid = (issues?.length ?? 0) > 0;
  return (
    <Field
      id={id}
      label={label}
      hint={hint}
      required={required}
      issues={issues ?? []}
      className={className}
    >
      {multiline ? (
        <Textarea
          id={id}
          rows={3}
          value={value}
          invalid={invalid}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          id={id}
          value={value}
          invalid={invalid}
          aria-describedby={hint ? `${id}-hint` : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

/** A formula, in a box wide enough to read. */
export function FormulaField(props: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  hint?: ReactNode;
}) {
  return <TextField {...props} hint={props.hint ?? FORMULA_HINT} multiline />;
}

/** A drop-down list of choices. */
export function SelectField({
  label,
  value,
  onChange,
  options,
  hint,
  required,
  className,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
  hint?: ReactNode;
  required?: boolean;
  className?: string;
}) {
  const id = useId();
  return (
    <Field id={id} label={label} hint={hint} required={required} className={className}>
      <Select
        id={id}
        value={value}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(e) => onChange(e.target.value)}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

const VALUE_MODES: { value: ValueMode; label: string }[] = [
  { value: 'text', label: 'Written here' },
  { value: 'formula', label: 'Worked out with a formula' },
];

/** A Value: plain text written here, or a formula worked out when it runs. */
export function ValueField({
  label,
  value,
  onChange,
  required,
  multiline,
}: {
  label: string;
  value: Value | undefined;
  onChange: (value: Value) => void;
  required?: boolean;
  multiline?: boolean;
}) {
  const shown = fromValue(value);
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_14rem]">
      <TextField
        label={label}
        value={shown.text}
        required={required}
        multiline={multiline || shown.mode === 'formula'}
        {...(shown.mode === 'formula' ? { hint: FORMULA_HINT } : {})}
        onChange={(text) => onChange(toValue(shown.mode, text))}
      />
      <SelectField
        label={`${label} is`}
        value={shown.mode}
        options={VALUE_MODES}
        onChange={(mode) => onChange(toValue(mode as ValueMode, shown.text))}
      />
    </div>
  );
}

const LITERAL_KINDS: { value: LiteralKind; label: string }[] = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Yes or no' },
];

/** A fixed value: text, a number, or yes or no. Other values are kept as they are. */
export function LiteralField({
  label,
  value,
  onChange,
  required,
}: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  required?: boolean;
}) {
  const shown = fromLiteral(value);
  if (!shown)
    return (
      <p className="text-sm text-ink-muted">
        {label}: a list or record set outside this form. It is kept as it is.
      </p>
    );
  return (
    <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]">
      {shown.kind === 'boolean' ? (
        <SelectField
          label={label}
          value={shown.text}
          required={required}
          options={[
            { value: 'yes', label: 'Yes' },
            { value: 'no', label: 'No' },
          ]}
          onChange={(text) => onChange(toLiteral('boolean', text))}
        />
      ) : (
        <TextField
          label={label}
          value={shown.text}
          required={required}
          onChange={(text) => onChange(toLiteral(shown.kind, text))}
        />
      )}
      <SelectField
        label={`${label}: kind`}
        value={shown.kind}
        options={LITERAL_KINDS}
        onChange={(kind) =>
          onChange(
            toLiteral(
              kind as LiteralKind,
              kind === 'boolean' ? 'yes' : shown.text === 'yes' ? '' : shown.text,
            ),
          )
        }
      />
    </div>
  );
}

/** Roles and people to tell or to ask. */
export function RecipientsField({
  legend,
  value,
  onChange,
  people,
  required,
  hint,
}: {
  legend: string;
  value: Recipients | undefined;
  onChange: (value: Recipients) => void;
  people: readonly Choice[];
  required?: boolean;
  hint?: string;
}) {
  const id = useId();
  const roles = value?.roles ?? [];
  const userIds = value?.userIds ?? [];
  const toggle = <T,>(list: readonly T[], item: T, on: boolean): T[] =>
    on ? [...list.filter((x) => x !== item), item] : list.filter((x) => x !== item);
  const set = (next: { roles?: OrgRole[]; userIds?: string[] }) => {
    const out: Recipients = {};
    const r = next.roles ?? roles;
    const u = next.userIds ?? userIds;
    if (r.length) out.roles = r;
    if (u.length) out.userIds = u;
    onChange(out);
  };
  return (
    <Fieldset id={id} legend={legend} hint={hint} required={required} boxed>
      <div className="flex flex-wrap gap-x-4 gap-y-1.5">
        {ORG_ROLES.map((role) => (
          <Checkbox
            key={role}
            id={`${id}-role-${role}`}
            label={ROLE_PLURALS[role]}
            checked={roles.includes(role)}
            onChange={(e) => set({ roles: toggle(roles, role, e.target.checked) })}
          />
        ))}
      </div>
      {people.length > 0 ? (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1.5">
          {people.map((person) => (
            <Checkbox
              key={person.id}
              id={`${id}-person-${person.id}`}
              label={<span data-user-content>{person.name}</span>}
              checked={userIds.includes(person.id)}
              onChange={(e) => set({ userIds: toggle(userIds, person.id, e.target.checked) })}
            />
          ))}
        </div>
      ) : null}
    </Fieldset>
  );
}

/** "Step 3: Work out the VAT", for choosing a step to go to. */
export function stepOption(step: Step, number: string): { value: string; label: string } {
  return { value: step.id, label: `${number}: ${step.label}` };
}
