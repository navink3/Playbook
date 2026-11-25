'use client';

/**
 * The adaptation screen's forms: link a requirement to company data, remove a link, choose a
 * setting, ask AI for customisations, decline one of them, and start a draft for a fork that
 * changes only through review. Each submits to a server action and shows its result in place,
 * with problems beside the field they belong to.
 */
import { useId } from 'react';
import { Button, Field, Input, Select, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import {
  acceptSuggestedLinkAction,
  clearSettingAction,
  declineCustomisationAction,
  linkRequirementAction,
  proposeCustomisationsAction,
  saveSettingAction,
  startAdaptationDraftAction,
  unlinkRequirementAction,
} from './actions';
import { PROPOSAL_SCOPE_CHOICES, type ValueKind } from './labels';

/** Company data offered for linking, by group. */
export interface DataChoiceGroupProps {
  label: string;
  choices: { value: string; label: string }[];
}

interface Where {
  repositoryId: string;
  draftId?: string;
}

function WhereFields({ repositoryId, draftId }: Where) {
  return (
    <>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      {draftId ? <input type="hidden" name="draftId" value={draftId} /> : null}
    </>
  );
}

/** Links one data requirement to a piece of company data, or changes its link. */
export function LinkRequirementForm({
  where,
  requirementId,
  requirementTitle,
  groups,
  current,
}: {
  where: Where;
  requirementId: string;
  requirementTitle: string;
  groups: readonly DataChoiceGroupProps[];
  /** The value of the data linked now, when linked. */
  current?: string;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(linkRequirementAction);
  const issues = issuesFor(state, '/source');
  return (
    <form {...formProps} className="space-y-2">
      <WhereFields {...where} />
      <input type="hidden" name="requirementId" value={requirementId} />
      <Field id={`${id}-source`} label={`Company data for ${requirementTitle}`} issues={issues}>
        <Select
          id={`${id}-source`}
          name="source"
          defaultValue={current ?? ''}
          invalid={issues.length > 0}
          aria-describedby={describedBy(`${id}-source`, { issues: issues.length > 0 })}
        >
          <option value="">Choose…</option>
          {groups.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.choices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
      </Field>
      <FormFeedback state={state} fields={['/source']} />
      <Button
        type="submit"
        size="sm"
        variant={current ? 'secondary' : 'primary'}
        disabled={pending}
      >
        {pending ? 'Linking…' : current ? 'Change the link' : 'Link'}
      </Button>
    </form>
  );
}

/** Removes a requirement's link. */
export function UnlinkRequirementForm({
  where,
  requirementId,
  requirementTitle,
}: {
  where: Where;
  requirementId: string;
  requirementTitle: string;
}) {
  const { state, pending, formProps } = useFormAction(unlinkRequirementAction);
  return (
    <form {...formProps} className="space-y-1">
      <WhereFields {...where} />
      <input type="hidden" name="requirementId" value={requirementId} />
      <Button
        type="submit"
        size="sm"
        variant="quiet"
        disabled={pending}
        aria-label={`Remove the link for ${requirementTitle}`}
      >
        {pending ? 'Removing…' : 'Remove the link'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Chooses the company's value for one of the playbook's parameters. */
export function SettingForm({
  where,
  parameterId,
  title,
  kind,
  choices,
  unit,
  unitChoices,
  currentValue,
  currentUnit,
  currentRationale,
  isSet,
}: {
  where: Where;
  parameterId: string;
  title: string;
  kind: ValueKind;
  /** The options of a choice parameter. */
  choices: readonly string[];
  /** The unit the parameter's amounts are in, when it names one. */
  unit?: string;
  /** Units to choose from, for an amount whose parameter names no unit. */
  unitChoices: readonly { value: string; label: string }[];
  currentValue: string;
  currentUnit?: string;
  currentRationale: string;
  isSet: boolean;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(saveSettingAction);
  const valueIssues = issuesFor(state, '/value');
  const unitIssues = issuesFor(state, '/unit');
  const rationaleIssues = issuesFor(state, '/rationale');
  const label = `Your value for ${title}`;
  const describe = describedBy(`${id}-value`, { issues: valueIssues.length > 0 });
  return (
    <div className="space-y-2">
      <form {...formProps} className="space-y-2">
        <WhereFields {...where} />
        <input type="hidden" name="parameterId" value={parameterId} />
        <input type="hidden" name="valueKind" value={kind} />
        {unit ? <input type="hidden" name="defaultUnit" value={unit} /> : null}
        {choices.map((choice) => (
          <input key={choice} type="hidden" name="choice" value={choice} />
        ))}
        <div className="flex flex-wrap items-start gap-3">
          <Field id={`${id}-value`} label={label} issues={valueIssues}>
            {kind === 'yes-no' ? (
              <Select
                id={`${id}-value`}
                name="value"
                defaultValue={currentValue}
                invalid={valueIssues.length > 0}
                aria-describedby={describe}
              >
                <option value="">Choose…</option>
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </Select>
            ) : kind === 'choice' && choices.length > 0 ? (
              <Select
                id={`${id}-value`}
                name="value"
                defaultValue={currentValue}
                invalid={valueIssues.length > 0}
                aria-describedby={describe}
              >
                <option value="">Choose…</option>
                {choices.map((choice) => (
                  <option key={choice} value={choice}>
                    {choice}
                  </option>
                ))}
              </Select>
            ) : (
              <Input
                id={`${id}-value`}
                name="value"
                defaultValue={currentValue}
                inputMode={kind === 'number' || kind === 'quantity' ? 'decimal' : undefined}
                maxLength={500}
                invalid={valueIssues.length > 0}
                aria-describedby={describe}
              />
            )}
          </Field>
          {kind === 'quantity' && !unit ? (
            <Field id={`${id}-unit`} label="Unit" issues={unitIssues}>
              <Select
                id={`${id}-unit`}
                name="unit"
                defaultValue={currentUnit ?? ''}
                invalid={unitIssues.length > 0}
                aria-describedby={describedBy(`${id}-unit`, { issues: unitIssues.length > 0 })}
              >
                <option value="">Choose…</option>
                {unitChoices.map((u) => (
                  <option key={u.value} value={u.value}>
                    {u.label}
                  </option>
                ))}
              </Select>
            </Field>
          ) : null}
        </div>
        <Field
          id={`${id}-rationale`}
          label="Why this value"
          hint="Optional. Your colleagues see it beside the setting."
          issues={rationaleIssues}
        >
          <Textarea
            id={`${id}-rationale`}
            name="rationale"
            rows={2}
            maxLength={20000}
            defaultValue={currentRationale}
            invalid={rationaleIssues.length > 0}
            aria-describedby={describedBy(`${id}-rationale`, {
              hint: true,
              issues: rationaleIssues.length > 0,
            })}
          />
        </Field>
        <FormFeedback state={state} fields={['/value', '/unit', '/rationale']} />
        <Button
          type="submit"
          size="sm"
          variant={isSet ? 'secondary' : 'primary'}
          disabled={pending}
        >
          {pending ? 'Saving…' : isSet ? 'Change the setting' : 'Save the setting'}
        </Button>
      </form>
      {isSet ? <ClearSettingForm where={where} parameterId={parameterId} title={title} /> : null}
    </div>
  );
}

function ClearSettingForm({
  where,
  parameterId,
  title,
}: {
  where: Where;
  parameterId: string;
  title: string;
}) {
  const { state, pending, formProps } = useFormAction(clearSettingAction);
  return (
    <form {...formProps} className="space-y-1">
      <WhereFields {...where} />
      <input type="hidden" name="parameterId" value={parameterId} />
      <Button
        type="submit"
        size="sm"
        variant="quiet"
        disabled={pending}
        aria-label={`Clear the setting for ${title}`}
      >
        {pending ? 'Clearing…' : 'Clear the setting'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Asks AI to propose customisations of the fork, as a change request to review. */
export function ProposeCustomisationsForm({ repositoryId }: { repositoryId: string }) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(proposeCustomisationsAction);
  const instructionIssues = issuesFor(state, '/instructions');
  const scopeIssues = issuesFor(state, '/scope');
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <Field id={`${id}-scope`} label="What to customise" issues={scopeIssues}>
        <Select id={`${id}-scope`} name="scope" defaultValue="all" invalid={scopeIssues.length > 0}>
          {PROPOSAL_SCOPE_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id={`${id}-instructions`}
        label="Anything AI should bear in mind"
        hint="Optional."
        issues={instructionIssues}
      >
        <Textarea
          id={`${id}-instructions`}
          name="instructions"
          rows={2}
          maxLength={2000}
          invalid={instructionIssues.length > 0}
          aria-describedby={describedBy(`${id}-instructions`, {
            hint: true,
            issues: instructionIssues.length > 0,
          })}
        />
      </Field>
      <FormFeedback state={state} fields={['/instructions', '/scope']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Asking AI…' : 'Propose customisations'}
      </Button>
    </form>
  );
}

/** Declines one AI-proposed customisation, taking it out of the change request. */
export function DeclineCustomisationForm({
  repositoryId,
  number,
  entryId,
  title,
}: {
  repositoryId: string;
  number: number;
  entryId: string;
  title: string;
}) {
  const { state, pending, formProps } = useFormAction(declineCustomisationAction);
  return (
    <form {...formProps} className="space-y-1">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="number" value={number} />
      <input type="hidden" name="entryId" value={entryId} />
      <Button
        type="submit"
        size="sm"
        disabled={pending}
        aria-label={`Decline the change to ${title}`}
      >
        {pending ? 'Declining…' : 'Decline'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Starts a draft to adapt a fork that changes only through review. */
export function StartAdaptationDraftForm({ repositoryId }: { repositoryId: string }) {
  const { state, pending, formProps } = useFormAction(startAdaptationDraftAction);
  return (
    <form {...formProps} className="space-y-2">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Starting…' : 'Adapt in a draft'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Links a requirement to the company data the opportunity scan suggested, in one click. */
export function SuggestedLinkForm({
  where,
  requirementId,
  requirementTitle,
  source,
}: {
  where: Where;
  requirementId: string;
  requirementTitle: string;
  /** The data source, as JSON. */
  source: string;
}) {
  const { state, pending, formProps } = useFormAction(acceptSuggestedLinkAction);
  return (
    <form {...formProps} className="space-y-1">
      <WhereFields {...where} />
      <input type="hidden" name="requirementId" value={requirementId} />
      <input type="hidden" name="source" value={source} />
      <Button
        type="submit"
        size="sm"
        disabled={pending}
        aria-label={`Link it for ${requirementTitle}`}
      >
        {pending ? 'Linking…' : 'Link it'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
