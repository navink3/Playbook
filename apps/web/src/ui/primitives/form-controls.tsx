import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from 'react';
import { CircleExclamationPoint } from 'lucide-react';
import { cn } from '../cn';

const controlBase =
  'w-full rounded-md border border-line-strong bg-surface px-2.5 text-base text-ink placeholder:text-ink-subtle disabled:cursor-not-allowed disabled:bg-surface-muted disabled:text-ink-muted aria-[invalid=true]:border-critical';

/** Ids of the hint and issue text for a control, for aria-describedby. */
export function describedBy(id: string, opts: { hint?: boolean; issues?: boolean }): string {
  return [opts.hint ? `${id}-hint` : '', opts.issues ? `${id}-issues` : '']
    .filter(Boolean)
    .join(' ');
}

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

/** A single-line text, number or date input. */
export function Input({ className, invalid, ...props }: InputProps) {
  return (
    <input
      className={cn(controlBase, 'h-8', className)}
      aria-invalid={invalid || undefined}
      {...props}
    />
  );
}

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

/** A multi-line text input. */
export function Textarea({ className, invalid, rows = 4, ...props }: TextareaProps) {
  return (
    <textarea
      rows={rows}
      className={cn(controlBase, 'py-1.5 leading-normal', className)}
      aria-invalid={invalid || undefined}
      {...props}
    />
  );
}

export interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  invalid?: boolean;
}

/** A native drop-down list. Native, so it works with keyboards, screen readers and phones. */
export function Select({ className, invalid, children, ...props }: SelectProps) {
  return (
    <select
      className={cn(controlBase, 'h-8 pr-7', className)}
      aria-invalid={invalid || undefined}
      {...props}
    >
      {children}
    </select>
  );
}

export interface CheckboxProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: ReactNode;
}

/** A checkbox with its label. */
export function Checkbox({ className, label, id, ...props }: CheckboxProps) {
  return (
    <label htmlFor={id} className={cn('inline-flex items-center gap-2 text-base', className)}>
      <input id={id} type="checkbox" className="size-4 accent-accent" {...props} />
      <span>{label}</span>
    </label>
  );
}

export interface RadioOption {
  value: string;
  label: string;
}

export interface RadioGroupProps {
  name: string;
  value: string | undefined;
  options: RadioOption[];
  onChange: (value: string) => void;
  invalid?: boolean;
  disabled?: boolean;
  'aria-describedby'?: string;
  /** Lay options out side by side (default) or one per line. */
  direction?: 'row' | 'column';
}

/** A set of radio buttons. Put it inside a Fieldset, whose legend names the question. */
export function RadioGroup({
  name,
  value,
  options,
  onChange,
  invalid,
  disabled,
  direction = 'row',
  ...rest
}: RadioGroupProps) {
  return (
    <div
      className={cn('flex gap-x-4 gap-y-1.5', direction === 'column' && 'flex-col')}
      aria-describedby={rest['aria-describedby'] || undefined}
    >
      {options.map((o) => (
        <label key={o.value} className="inline-flex items-center gap-2 text-base">
          <input
            type="radio"
            name={name}
            value={o.value}
            checked={value === o.value}
            disabled={disabled}
            aria-invalid={invalid || undefined}
            onChange={() => onChange(o.value)}
            className="size-4 accent-accent"
          />
          <span>{o.label}</span>
        </label>
      ))}
    </div>
  );
}

/** The problems with one field, shown beside it. */
export function FieldIssues({ id, issues }: { id: string; issues: readonly string[] }) {
  if (issues.length === 0) return null;
  return (
    <ul id={`${id}-issues`} className="mt-1 space-y-0.5">
      {issues.map((message, i) => (
        <li key={i} className="flex items-start gap-1 text-sm font-medium text-critical">
          <CircleExclamationPoint aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <span>{message}</span>
        </li>
      ))}
    </ul>
  );
}

export interface FieldProps {
  /** Id of the control inside, used for the label and descriptions. */
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  required?: boolean;
  issues?: readonly string[];
  children: ReactNode;
  className?: string;
}

/** A labelled form field: label, hint, the control and any problems. */
export function Field({ id, label, hint, required, issues = [], children, className }: FieldProps) {
  return (
    <div className={cn('space-y-1', className)} data-field-id={id}>
      <label htmlFor={id} className="block text-base font-medium text-ink">
        {label}
        {required ? (
          <span aria-hidden className="ml-0.5 text-critical">
            *
          </span>
        ) : null}
      </label>
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      ) : null}
      {children}
      <FieldIssues id={id} issues={issues} />
    </div>
  );
}

export interface FieldsetProps {
  /** Id used for the hint and issues of the whole set. */
  id: string;
  legend: ReactNode;
  hint?: ReactNode;
  required?: boolean;
  issues?: readonly string[];
  children: ReactNode;
  className?: string;
  /** Draw a box around the set, for groups of fields. */
  boxed?: boolean;
  /** Keep the legend for screen readers only, when the context already shows it. */
  legendHidden?: boolean;
}

/** A labelled set of controls, such as radio buttons or a group of fields. */
export function Fieldset({
  id,
  legend,
  hint,
  required,
  issues = [],
  children,
  className,
  boxed,
  legendHidden,
}: FieldsetProps) {
  const describedById = describedBy(id, { hint: !!hint, issues: issues.length > 0 });
  return (
    <fieldset
      id={id}
      data-field-id={id}
      aria-describedby={describedById || undefined}
      className={cn(
        'min-w-0 space-y-1',
        boxed && 'rounded-lg border border-line bg-surface-muted/40 p-3',
        className,
      )}
    >
      <legend className={cn('mb-1 text-base font-medium text-ink', legendHidden && 'sr-only')}>
        {legend}
        {required ? (
          <span aria-hidden className="ml-0.5 text-critical">
            *
          </span>
        ) : null}
      </legend>
      {hint ? (
        <p id={`${id}-hint`} className="text-sm text-ink-muted">
          {hint}
        </p>
      ) : null}
      {children}
      <FieldIssues id={id} issues={issues} />
    </fieldset>
  );
}
