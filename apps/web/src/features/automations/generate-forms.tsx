'use client';

/**
 * Generating an automation: from a recipe of an adapted playbook, or from what the person
 * describes. Each form calls generateAutomationAction; the proposal comes back as a draft, shown
 * here with what it does and what it assumes before the person opens it. Without AI connected, a
 * description (or a recipe with no workflow template) cannot be proposed, and the form offers the
 * way to build it by hand.
 */
import { startTransition, useActionState, useId, type FormEvent } from 'react';
import { Lightbulb } from 'lucide-react';
import { AiBadge, Button, ButtonLink, Field, Select, Textarea } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor } from '../identity/form-state';
import { generateAutomationAction } from './actions';
import {
  EMPTY_GENERATION_STATE,
  type GenerationState,
  type ProposalSummary,
} from './generation-state';
import { AUTOMATIONS_PATH, automationHref } from './links';

/** Limit on a description, as core's (MAX_DESCRIPTION_LENGTH). */
const MAX_DESCRIPTION_LENGTH = 5000;

function useGenerate() {
  const [state, dispatch, pending] = useActionState(
    generateAutomationAction,
    EMPTY_GENERATION_STATE,
  );
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => dispatch(data));
  };
  return { state, pending, formProps: { action: dispatch, onSubmit, noValidate: true } } as const;
}

/** When AI is not connected, the way on: build the automation by hand. */
function ByHand({ state }: { state: GenerationState }) {
  if (state.error?.code !== 'AI_NOT_CONNECTED') return null;
  return (
    <ButtonLink href={`${AUTOMATIONS_PATH}?new=1`} variant="secondary">
      Build it by hand
    </ButtonLink>
  );
}

/** A proposal just saved as a draft: what it does, what to check, and the way to the draft. */
export function ProposalPanel({ proposal }: { proposal: ProposalSummary }) {
  return (
    <section
      aria-label={`Proposed automation: ${proposal.name}`}
      className="space-y-3 rounded-md border border-line bg-surface p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-base font-semibold text-ink">
          Draft saved: <span data-user-content>{proposal.name}</span>
        </p>
        {proposal.aiUsed ? <AiBadge ai="ai-proposed" /> : null}
      </div>
      <p className="text-sm text-ink-muted">
        It is a draft. It cannot run until it has had a test run and someone else has approved it.
      </p>
      {proposal.explanation.length > 0 ? (
        <div className="space-y-1">
          <p className="text-sm font-medium text-ink">What it does</p>
          <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink" data-user-content>
            {proposal.explanation.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {proposal.assumptions.length > 0 ? (
        <div className="space-y-1">
          <p className="flex items-center gap-1.5 text-sm font-medium text-caution">
            <Lightbulb aria-hidden className="size-4" />
            Check before asking for approval
          </p>
          <ul
            aria-label="What it assumes"
            className="list-disc space-y-0.5 pl-5 text-sm text-ink"
            data-user-content
          >
            {proposal.assumptions.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <ButtonLink href={automationHref(proposal.automationId)} variant="primary">
        Open the draft
      </ButtonLink>
    </section>
  );
}

/**
 * Creates a draft automation from one recipe of an adapted playbook. A recipe with a workflow
 * template is built straight from the company's data links; one without is proposed by AI.
 */
export function GenerateFromRecipeForm({
  repositoryId,
  recipeEntryId,
  recipeTitle,
  usesAi,
}: {
  repositoryId: string;
  recipeEntryId: string;
  recipeTitle: string;
  /** The recipe has no workflow template, so AI proposes the workflow. */
  usesAi: boolean;
}) {
  const { state, pending, formProps } = useGenerate();
  if (state.proposal) return <ProposalPanel proposal={state.proposal} />;
  return (
    <form {...formProps} className="space-y-2" aria-label={`Create an automation: ${recipeTitle}`}>
      <input type="hidden" name="from" value="recipe" />
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="recipeEntryId" value={recipeEntryId} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="secondary" disabled={pending}>
          {pending ? 'Creating the draft…' : 'Create a draft automation'}
        </Button>
        <span className="text-sm text-ink-muted">
          {usesAi
            ? 'AI proposes the steps from the recipe and your data.'
            : 'Built from the recipe and your linked data.'}
        </span>
      </div>
      <FormFeedback state={state} />
      <ByHand state={state} />
    </form>
  );
}

export interface GenerationHome {
  id: string;
  name: string;
  kind: 'knowledge' | 'brain';
}

/** Asks AI for a draft automation from what the person describes. */
export function DescribeAutomationForm({
  homes,
  aiConnected,
}: {
  /** Where the draft may be kept: the Company Brain and the organisation's private repositories. */
  homes: readonly GenerationHome[];
  aiConnected: boolean;
}) {
  const id = useId();
  const { state, pending, formProps } = useGenerate();
  if (state.proposal) return <ProposalPanel proposal={state.proposal} />;
  const descriptionIssues = issuesFor(state, '/description');
  return (
    <form {...formProps} className="space-y-3" aria-label="Describe an automation">
      <input type="hidden" name="from" value="description" />
      <Field
        id={`${id}-description`}
        label="What should it do?"
        hint="In your own words: what starts it, what it looks at, what it decides and who it tells. AI proposes the steps from this and your company’s information."
        required
        issues={descriptionIssues}
      >
        <Textarea
          id={`${id}-description`}
          name="description"
          rows={4}
          maxLength={MAX_DESCRIPTION_LENGTH}
          disabled={pending}
          invalid={descriptionIssues.length > 0}
          aria-describedby={`${id}-description-hint`}
        />
      </Field>
      {homes.length > 1 ? (
        <Field
          id={`${id}-home`}
          label="Keep it in"
          hint="Automations are always private to your organisation."
        >
          <Select id={`${id}-home`} name="repositoryId" disabled={pending} className="max-w-md">
            {homes.map((home) => (
              <option key={home.id} value={home.id}>
                {home.kind === 'brain' ? 'Company Brain' : home.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      {!aiConnected ? (
        <p role="note" className="text-sm text-ink-muted">
          AI is not connected yet, so a description cannot be turned into steps. Build the
          automation by hand instead, or create one from a playbook’s recipe on its Adapt page.
        </p>
      ) : null}
      <FormFeedback state={state} fields={['/description']} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Proposing…' : 'Propose an automation'}
        </Button>
        <ByHand state={state} />
      </div>
    </form>
  );
}
