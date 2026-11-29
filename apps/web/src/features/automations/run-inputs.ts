/**
 * The values a person gives for an automation's run-time inputs (RunRequest.inputs), read from the
 * run form. Each input is sent as `input:<key>`, with its kind as `kind:<key>` and, for an amount,
 * its unit as `unit:<key>`. Safe for client and server.
 */
import type { AutomationInput, AutomationSpec, ValueKind } from '@playbook/contracts';

/** The inputs a person is asked for when it runs. */
export function runTimeInputs(spec: AutomationSpec | undefined): AutomationInput[] {
  return (spec?.inputs ?? []).filter((input) => input.binding.kind === 'run-input');
}

/** One value as typed, in the kind the input declares. Empty text gives nothing. */
export function runInputValue(kind: ValueKind, raw: string, unit?: string): unknown {
  const typed = raw.trim();
  switch (kind) {
    case 'boolean':
      return typed === 'on' || typed === 'yes' || typed === 'true';
    case 'number': {
      if (typed === '') return undefined;
      const n = Number(typed.replace(/,/g, ''));
      return Number.isFinite(n) ? n : typed;
    }
    case 'quantity': {
      if (typed === '') return undefined;
      const n = Number(typed.replace(/,/g, ''));
      return { value: Number.isFinite(n) ? n : typed, unit: unit ?? '' };
    }
    case 'text':
    case 'date':
      return typed === '' ? undefined : typed;
    default: {
      if (typed === '') return undefined;
      try {
        return JSON.parse(typed) as unknown;
      } catch {
        return typed;
      }
    }
  }
}

/** Every run-time input the form holds, by key. Inputs left empty are left out. */
export function runInputsFromForm(form: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [name, kindValue] of form.entries()) {
    if (!name.startsWith('kind:') || typeof kindValue !== 'string') continue;
    const key = name.slice('kind:'.length);
    const raw = form.get(`input:${key}`);
    const unit = form.get(`unit:${key}`);
    const value = runInputValue(
      kindValue as ValueKind,
      typeof raw === 'string' ? raw : '',
      typeof unit === 'string' ? unit : undefined,
    );
    if (value !== undefined) out[key] = value;
  }
  return out;
}
