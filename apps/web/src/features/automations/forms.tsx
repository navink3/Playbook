'use client';

/**
 * The forms on the automation screens: starting a test run or a live run (with the values it
 * asks for), the life-cycle steps, cancelling a run, deciding an approval and the organisation's
 * pause switch. Each calls one server action; problems appear beside the form.
 */
import { useId } from 'react';
import type { AutomationInput } from '@hub/contracts';
import { Button, Checkbox, Field, Input, Textarea } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { useFormAction } from '../repository/use-form-action';
import {
  cancelRunAction,
  decideApprovalAction,
  lifecycleAction,
  pauseSwitchAction,
  runNowAction,
  testRunAction,
} from './actions';
import { VALUE_KIND_LABELS } from './labels';

function RunInputFields({
  inputs,
  disabled,
}: {
  inputs: readonly AutomationInput[];
  disabled: boolean;
}) {
  const id = useId();
  return (
    <>
      {inputs.map((input) => {
        const fieldId = `${id}-${input.key}`;
        return (
          <div key={input.key}>
            <input type="hidden" name={`kind:${input.key}`} value={input.kind} />
            {input.unit ? (
              <input type="hidden" name={`unit:${input.key}`} value={input.unit} />
            ) : null}
            {input.kind === 'boolean' ? (
              <Checkbox
                id={fieldId}
                name={`input:${input.key}`}
                label={<span data-user-content>{input.label}</span>}
                disabled={disabled}
              />
            ) : (
              <Field
                id={fieldId}
                label={<span data-user-content>{input.label}</span>}
                hint={`${VALUE_KIND_LABELS[input.kind]}${input.unit ? ` in ${input.unit}` : ''}`}
                required={input.required === true}
              >
                {input.kind === 'table' ||
                input.kind === 'list' ||
                input.kind === 'record' ||
                input.kind === 'document' ? (
                  <Textarea
                    id={fieldId}
                    name={`input:${input.key}`}
                    rows={3}
                    disabled={disabled}
                    aria-describedby={`${fieldId}-hint`}
                  />
                ) : (
                  <Input
                    id={fieldId}
                    name={`input:${input.key}`}
                    type={input.kind === 'date' ? 'date' : 'text'}
                    inputMode={
                      input.kind === 'number' || input.kind === 'quantity' ? 'decimal' : undefined
                    }
                    disabled={disabled}
                    aria-describedby={`${fieldId}-hint`}
                    className="max-w-xs"
                  />
                )}
              </Field>
            )}
          </div>
        );
      })}
    </>
  );
}

/** Starts a test run (every side effect simulated) or a live run of the approved version. */
export function RunForm({
  automationId,
  mode,
  inputs,
}: {
  automationId: string;
  mode: 'test' | 'live';
  inputs: readonly AutomationInput[];
}) {
  const { state, pending, formProps } = useFormAction(
    mode === 'test' ? testRunAction : runNowAction,
  );
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="automationId" value={automationId} />
      <RunInputFields inputs={inputs} disabled={pending} />
      <FormFeedback state={state} />
      <Button type="submit" variant={mode === 'live' ? 'primary' : 'secondary'} disabled={pending}>
        {mode === 'test' ? 'Run a test' : 'Run now'}
      </Button>
    </form>
  );
}

/** One step of the life cycle: approve, switch on, pause or retire. */
export function LifecycleForm({
  automationId,
  step,
  label,
  primary,
}: {
  automationId: string;
  step: 'approve' | 'activate' | 'pause' | 'retire';
  label: string;
  primary?: boolean;
}) {
  const { state, pending, formProps } = useFormAction(lifecycleAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="automationId" value={automationId} />
      <input type="hidden" name="step" value={step} />
      <Button type="submit" variant={primary ? 'primary' : 'secondary'} disabled={pending}>
        {label}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Cancels a run that has not ended. */
export function CancelRunForm({ automationId, runId }: { automationId: string; runId: string }) {
  const { state, pending, formProps } = useFormAction(cancelRunAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="automationId" value={automationId} />
      <input type="hidden" name="runId" value={runId} />
      <Button type="submit" disabled={pending}>
        Cancel this run
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Approves or rejects a run waiting at an approval step, with an optional comment. */
export function DecideApprovalForm({
  approvalId,
  automationId,
  name,
}: {
  approvalId: string;
  automationId: string;
  /** What the approval is for, so each form's controls are named apart. */
  name: string;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(decideApprovalAction);
  if (state.done) return <FormFeedback state={state} />;
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="approvalId" value={approvalId} />
      <input type="hidden" name="automationId" value={automationId} />
      <Field
        id={`${id}-comment`}
        label={`Comment on ${name}`}
        hint="Optional. Kept in the run record."
      >
        <Textarea
          id={`${id}-comment`}
          name="comment"
          rows={2}
          disabled={pending}
          maxLength={2000}
        />
      </Field>
      <FormFeedback state={state} fields={[]} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="approved" variant="primary" disabled={pending}>
          Approve
        </Button>
        <Button type="submit" name="decision" value="rejected" disabled={pending}>
          Reject
        </Button>
      </div>
    </form>
  );
}

/** The organisation's pause switch: stops every live run, leaving each automation as it is. */
export function PauseSwitchForm({ paused }: { paused: boolean }) {
  const { state, pending, formProps } = useFormAction(pauseSwitchAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="paused" value={paused ? 'off' : 'on'} />
      <Button type="submit" variant={paused ? 'primary' : 'danger'} disabled={pending}>
        {paused ? 'Resume all automations' : 'Pause all automations'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
