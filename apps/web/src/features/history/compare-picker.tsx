/**
 * Choosing the two versions to compare. A plain form that reloads the compare screen with
 * ?from=…&to=…, so it works without scripts and the address can be shared.
 */
import { Button, Field, Select } from '../../ui';

export interface VersionOption {
  /** What the compare screen is given: a version id or a release number. */
  value: string;
  label: string;
}

export function ComparePicker({
  action,
  options,
  from,
  to,
}: {
  /** The compare screen's path. */
  action: string;
  options: readonly VersionOption[];
  from: string;
  to: string;
}) {
  return (
    <form
      method="get"
      action={action}
      className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]"
      aria-label="Choose versions to compare"
    >
      <Field id="compare-from" label="Earlier version">
        {/* The option labels quote what people wrote when they saved each version. */}
        <Select id="compare-from" name="from" defaultValue={from} data-user-content="">
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field id="compare-to" label="Later version">
        <Select id="compare-to" name="to" defaultValue={to} data-user-content="">
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" variant="primary">
        Compare
      </Button>
    </form>
  );
}
