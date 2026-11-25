/**
 * Adapt to your company: the workspace where a company fits its fork of a playbook to its own
 * business, step by step. What the playbook needs and what is linked to the company's data, what
 * is missing, the settings the company chooses, where the playbook may not apply, the
 * customisations AI proposed (each with what it rests on and where it comes from, reviewed on the
 * change request screen), and the automations the linked data makes possible.
 *
 * Everything works without AI: links and settings are made by hand. With AI connected, a person
 * may also ask for proposed customisations, which arrive as a change request for review.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import {
  ERROR_CODES,
  TERMS,
  type Actor,
  type QuantityValue,
  type UnitsRegistry,
} from '@hub/contracts';
import {
  appDatabase,
  getAdaptation,
  listAutomationRecommendations,
  listSuggestedLinks,
  type Adaptation,
  type AdaptationRequirement,
  type EntryView as EntryRecord,
} from '@hub/core';
import {
  AiBadge,
  Badge,
  BasisBadge,
  EmptyState,
  Panel,
  Section,
  SourceItem,
  StatusBadge,
  formatQuantity,
  industryLabel,
  unitLabel,
  type BadgeTone,
} from '../../ui';
import { aiConnected } from '../authoring/server';
import { GenerateFromRecipeForm } from '../automations/generate-forms';
import { automationAllows } from '../automations/labels';
import { EntryFields, FieldChanges } from '../collaboration/entry-fields';
import { collaborationPaths } from '../collaboration/labels';
import type { ValueContext } from '../history/field-value';
import { FieldValue } from '../history/field-value';
import { CHANGE_LABELS, fieldDefinition } from '../history/labels';
import { entryTypes, valueContext } from '../history/server';
import { orNotFound } from '../repository/server';
import {
  DeclineCustomisationForm,
  LinkRequirementForm,
  ProposeCustomisationsForm,
  SettingForm,
  StartAdaptationDraftForm,
  SuggestedLinkForm,
  UnlinkRequirementForm,
} from './forms';
import {
  REQUIREMENT_STATUS_LABELS,
  WARNING_KIND_LABELS,
  adaptationPaths,
  dataChoiceValue,
  dataSourceHref,
  linkedSource,
  parameterOptions,
  parameterUnit,
  progressSentence,
  settingFormValue,
  suggestedValue,
  valueKindOf,
} from './labels';
import {
  adaptContext,
  dataChoices,
  describeSource,
  forkEntries,
  proposalView,
  type AdaptContext,
  type DataChoiceGroup,
  type ProposalView,
} from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function param(params: Record<string, string | string[] | undefined>, name: string): string {
  const value = params[name];
  return typeof value === 'string' ? value : '';
}

const STATUS_TONES: Record<AdaptationRequirement['status'], BadgeTone> = {
  linked: 'positive',
  'not-linked': 'caution',
  'link-broken': 'critical',
};

/** A setting's value in words: a number, an amount, text, or yes or no. */
export function settingText(
  data: Record<string, unknown> | undefined | null,
  units: UnitsRegistry,
): string | null {
  if (!data) return null;
  if (typeof data.flag === 'boolean') return data.flag ? 'Yes' : 'No';
  if (typeof data.number === 'number') return new Intl.NumberFormat('en-GB').format(data.number);
  const quantity = data.quantity as QuantityValue | undefined;
  if (quantity && typeof quantity.value === 'number' && typeof quantity.unit === 'string')
    return formatQuantity(units, quantity);
  if (typeof data.text === 'string' && data.text) return data.text;
  return null;
}

function UserText({ children }: { children: ReactNode }) {
  return (
    <span className="whitespace-pre-wrap" data-user-content="">
      {children}
    </span>
  );
}

// ------------------------------------------------------------ the screen

export async function AdaptScreen({
  id,
  searchParams,
}: {
  id: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await adaptContext(id, param(params, 'draft') || undefined);
  const { actor, repository } = context;
  const adaptation = await orNotFound(
    getAdaptation(appDatabase(), actor, {
      repositoryId: repository.id,
      ...(context.draftId ? { draftId: context.draftId } : {}),
    }),
  );
  // Automations are made from the fork's main version, so only there, and only by people who
  // may build automations.
  const canGenerate = !context.draftId && automationAllows(context.organisation.role, 'edit');
  const [entries, groups, values, connected, proposal, recipes] = await Promise.all([
    forkEntries(context),
    dataChoices(actor),
    valueContext(actor),
    aiConnected(),
    proposalView(context, adaptation.lastProposal),
    canGenerate
      ? listAutomationRecommendations(appDatabase(), actor, {
          forkRepositoryId: repository.id,
        }).catch(() => [])
      : Promise.resolve([]),
  ]);
  const withTemplate = new Set(recipes.filter((r) => r.hasTemplate).map((r) => r.recipeEntryId));
  const types = await entryTypes(actor, [
    'hub.data-requirement',
    'hub.parameter',
    'hub.parameter-value',
    ...(proposal?.customisations.map((c) => c.typeId) ?? []),
  ]);
  const ctx: ValueContext = {
    ...values,
    entryTitle: (entryId) => entries.get(entryId)?.title || undefined,
  };
  const reviewOnly = repository.reviewRequired && !context.draftId;
  const writable = context.canChange && !reviewOnly;
  const where = {
    repositoryId: repository.id,
    ...(context.draftId ? { draftId: context.draftId } : {}),
  };
  const linked = adaptation.requirements.filter((r) => r.linked).length;
  const set = adaptation.parameters.filter((p) => p.set).length;
  const requirementTitle = (entryId: string) =>
    adaptation.requirements.find((r) => r.entryId === entryId)?.title ?? 'A data requirement';
  const parameterTitle = (entryId: string) =>
    adaptation.parameters.find((p) => p.entryId === entryId)?.title ?? 'A setting';

  return (
    <div className="space-y-8">
      <section aria-labelledby="adapt-heading" className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="adapt-heading" className="text-lg font-semibold text-ink">
            {TERMS.adaptation.label}
          </h2>
          {adaptation.status === 'complete' ? (
            <Badge tone="positive">Complete</Badge>
          ) : (
            <Badge tone="caution">In progress</Badge>
          )}
        </div>
        <p className="max-w-3xl text-base text-ink-muted">
          Link what this playbook needs to your own data and choose its settings. Your data stays in
          your organisation: it is linked to the playbook, never copied into it, and never sent back
          to its author.
        </p>
        <p className="text-base text-ink" aria-label="Progress">
          {progressSentence({
            requirements: adaptation.requirements.length,
            linked,
            parameters: adaptation.parameters.length,
            set,
          })}
        </p>
        <IndustryLine adaptation={adaptation} industries={values.industries} />
        <DraftNotice context={context} reviewOnly={reviewOnly} />
        {param(params, 'suggestion') === 'linked' ? (
          <p role="status" className="text-base text-positive">
            Linked to your data. You can see it under What the playbook needs.
          </p>
        ) : null}
      </section>

      {writable ? <SuggestedLinksSection actor={actor} where={where} /> : null}

      <RequirementsSection
        adaptation={adaptation}
        entries={entries}
        groups={groups}
        ctx={ctx}
        types={types}
        writable={writable}
        where={where}
      />

      <Section
        title="What is missing"
        description="Requirements with no usable link to your data, the essential ones first."
      >
        {adaptation.gaps.length === 0 ? (
          <p className="text-base text-ink-muted">
            Nothing is missing: every requirement is linked to your data.
          </p>
        ) : (
          <ul aria-label="Missing data" className="space-y-2">
            {adaptation.gaps.map((gap) => (
              <li
                key={gap.entryId}
                className="flex flex-wrap items-start gap-2 rounded-md border border-line bg-surface px-3 py-2"
              >
                <span className="font-medium text-ink" data-user-content="">
                  {gap.title}
                </span>
                {gap.essential ? <Badge tone="critical">Essential</Badge> : null}
                <span className="basis-full text-sm text-ink-muted">{gap.message}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <SettingsSection
        adaptation={adaptation}
        entries={entries}
        ctx={ctx}
        types={types}
        writable={writable}
        where={where}
        units={values.units}
      />

      <Section
        title="Where it applies"
        description="Conditions of where this playbook works that your company is not yet shown to meet."
      >
        {adaptation.warnings.length === 0 ? (
          <p className="text-base text-ink-muted">
            Your linked data shows that every condition is met.
          </p>
        ) : (
          <ul aria-label="Applicability warnings" className="space-y-2">
            {adaptation.warnings.map((warning) => (
              <li key={warning.entryId}>
                <Panel className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-ink" data-user-content="">
                      {warning.title}
                    </span>
                    <Badge
                      tone={
                        warning.kind === 'fails-when' ||
                        warning.kind === 'fails-here' ||
                        warning.kind === 'does-not-apply'
                          ? 'critical'
                          : warning.kind === 'caution-when' || warning.kind === 'caution-here'
                            ? 'caution'
                            : 'neutral'
                      }
                    >
                      {WARNING_KIND_LABELS[warning.kind]}
                    </Badge>
                    <BasisBadge basis={warning.basis} />
                  </div>
                  <p className="text-base text-ink-muted">{warning.reason}</p>
                </Panel>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <ProposalSection
        context={context}
        proposal={proposal}
        connected={connected}
        writable={context.canChange && !context.draftId}
        types={types}
        values={values}
      />

      <Section
        title="Automation opportunities"
        description="Automations this playbook describes, and whether your linked data makes them possible."
      >
        {adaptation.opportunities.length === 0 ? (
          <p className="text-base text-ink-muted">This playbook describes no automations.</p>
        ) : (
          <ul aria-label="Automation opportunities" className="space-y-2">
            {adaptation.opportunities.map((opportunity) => (
              <li
                key={opportunity.recipeEntryId}
                aria-label={opportunity.title}
                className="space-y-1 rounded-md border border-line bg-surface px-3 py-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-ink" data-user-content="">
                    {opportunity.title}
                  </span>
                  {opportunity.ready ? (
                    <Badge tone="positive">Ready: your data is linked</Badge>
                  ) : (
                    <Badge tone="caution">Needs more data</Badge>
                  )}
                </div>
                {opportunity.missing.length > 0 ? (
                  <p className="text-sm text-ink-muted">
                    Link first:{' '}
                    <UserText>{opportunity.missing.map(requirementTitle).join(', ')}</UserText>.
                  </p>
                ) : null}
                {opportunity.parametersNotSet.length > 0 ? (
                  <p className="text-sm text-ink-muted">
                    Uses the author’s suggestion until you choose:{' '}
                    <UserText>
                      {opportunity.parametersNotSet.map(parameterTitle).join(', ')}
                    </UserText>
                    .
                  </p>
                ) : null}
                {opportunity.ready && canGenerate ? (
                  <GenerateFromRecipeForm
                    repositoryId={repository.id}
                    recipeEntryId={opportunity.recipeEntryId}
                    recipeTitle={opportunity.title}
                    usesAi={!withTemplate.has(opportunity.recipeEntryId)}
                  />
                ) : null}
                {opportunity.ready && context.draftId ? (
                  <p className="text-sm text-ink-muted">
                    Once this draft is applied, create the automation from the main version.
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

function IndustryLine({
  adaptation,
  industries,
}: {
  adaptation: Adaptation;
  industries: Parameters<typeof industryLabel>[0];
}) {
  const { industry } = adaptation;
  if (industry.fits !== false || !industry.company) return null;
  return (
    <p role="note" className="text-base text-caution">
      This playbook was written for{' '}
      {industry.playbook.map((code) => industryLabel(industries, code)).join(', ')}; your company is
      in {industry.company.label}. Check its settings and conditions with care.
    </p>
  );
}

function DraftNotice({ context, reviewOnly }: { context: AdaptContext; reviewOnly: boolean }) {
  const { repository, draftId } = context;
  if (draftId)
    return (
      <p role="note" className="text-base text-ink">
        You are adapting this fork in a draft. Your links and settings are kept there until you save
        the draft and propose it as a change request.{' '}
        <Link
          href={adaptationPaths.draft(repository.id, draftId)}
          className="font-medium text-accent underline-offset-2 hover:underline"
        >
          Open the draft
        </Link>
      </p>
    );
  if (!reviewOnly) return null;
  return (
    <Panel className="space-y-2">
      <p className="text-base text-ink">
        This fork changes only through reviewed change requests, so it is adapted in a draft. Link
        your data and choose settings there, then propose the draft for review.
      </p>
      {context.canChange ? <StartAdaptationDraftForm repositoryId={repository.id} /> : null}
    </Panel>
  );
}

// ------------------------------------------------------------ requirements

/**
 * Company data the opportunity scan matches to the requirements not linked yet (change request
 * 043), each linked in one click. Shown only when there is something to suggest.
 */
async function SuggestedLinksSection({
  actor,
  where,
}: {
  actor: Actor;
  where: { repositoryId: string; draftId?: string };
}) {
  const suggestions = await listSuggestedLinks(appDatabase(), actor, {
    repositoryId: where.repositoryId,
  }).catch(() => []);
  if (suggestions.length === 0) return null;
  return (
    <Section
      title="Suggested from your data"
      description="Data of yours that looks like what the playbook needs. Check each before linking it."
    >
      <ul className="space-y-3" aria-label="Suggested links">
        {suggestions.map((s) => (
          <li key={s.requirementId}>
            <Panel className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1">
                <p className="text-base">
                  <span className="font-medium">
                    <UserText>{s.title}</UserText>
                  </span>{' '}
                  from <UserText>{s.label}</UserText>{' '}
                  <Badge tone={s.status === 'met' ? 'positive' : 'caution'}>
                    {s.status === 'met' ? 'Good match' : 'Possible match'}
                  </Badge>
                </p>
                <ul className="list-disc pl-5 text-sm text-ink-muted">
                  {s.reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              </div>
              <SuggestedLinkForm
                where={where}
                requirementId={s.requirementId}
                requirementTitle={s.title}
                source={JSON.stringify(s.source)}
              />
            </Panel>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function RequirementsSection({
  adaptation,
  entries,
  groups,
  ctx,
  types,
  writable,
  where,
}: {
  adaptation: Adaptation;
  entries: ReadonlyMap<string, EntryRecord>;
  groups: readonly DataChoiceGroup[];
  ctx: ValueContext;
  types: Awaited<ReturnType<typeof entryTypes>>;
  writable: boolean;
  where: { repositoryId: string; draftId?: string };
}) {
  const type = types.get('hub.data-requirement');
  return (
    <Section
      title="What the playbook needs"
      description="Each piece of data the playbook works from, and the data of yours it is linked to."
    >
      {adaptation.requirements.length === 0 ? (
        <EmptyState
          title="This playbook needs no data"
          explanation="It lists no data requirements, so there is nothing to link."
        />
      ) : (
        <>
          {writable && groups.length === 0 ? (
            <p role="note" className="text-base text-ink-muted">
              You have no data to link yet.{' '}
              <Link href="/data" className="text-accent underline-offset-2 hover:underline">
                Upload a dataset
              </Link>
              ,{' '}
              <Link href="/connections" className="text-accent underline-offset-2 hover:underline">
                connect an app
              </Link>{' '}
              or{' '}
              <Link href="/company" className="text-accent underline-offset-2 hover:underline">
                add a fact to your {TERMS.brain.label}
              </Link>{' '}
              first.
            </p>
          ) : null}
          <ul aria-label="Data requirements" className="space-y-3">
            {adaptation.requirements.map((requirement) => {
              const entry = entries.get(requirement.entryId);
              const source = linkedSource(requirement.link?.data);
              const sourceLabel = describeSource(groups, source);
              return (
                <li key={requirement.entryId}>
                  <article aria-label={requirement.title}>
                    <Panel className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base font-semibold text-ink" data-user-content="">
                          {requirement.title}
                        </h3>
                        {requirement.essential ? <Badge tone="critical">Essential</Badge> : null}
                        <Badge tone={STATUS_TONES[requirement.status]}>
                          {REQUIREMENT_STATUS_LABELS[requirement.status]}
                        </Badge>
                      </div>
                      {entry?.data.description ? (
                        <div className="text-base text-ink-muted" data-user-content="">
                          <FieldValue
                            field={fieldDefinition(type, 'description')}
                            value={entry.data.description}
                            ctx={ctx}
                          />
                        </div>
                      ) : null}
                      {source ? (
                        <p className="flex flex-wrap items-center gap-2 text-base">
                          <span className="text-ink-muted">Linked to</span>
                          <Link
                            href={dataSourceHref(source)}
                            className="font-medium text-accent underline-offset-2 hover:underline"
                          >
                            <span data-user-content="">
                              {sourceLabel ?? 'Data that can no longer be found'}
                            </span>
                          </Link>
                          {requirement.evidenceBasis ? (
                            <BasisBadge basis={requirement.evidenceBasis} />
                          ) : null}
                        </p>
                      ) : null}
                      {requirement.problems.length > 0 ? (
                        <ul className="list-disc pl-5 text-sm text-critical">
                          {requirement.problems.map((problem) => (
                            <li key={problem}>{problem}</li>
                          ))}
                        </ul>
                      ) : null}
                      {writable ? (
                        <div className="flex flex-wrap items-end gap-3">
                          <LinkRequirementForm
                            where={where}
                            requirementId={requirement.entryId}
                            requirementTitle={requirement.title}
                            groups={groups}
                            {...(source ? { current: dataChoiceValue(source) } : {})}
                          />
                          {requirement.linkIds.length > 0 ? (
                            <UnlinkRequirementForm
                              where={where}
                              requirementId={requirement.entryId}
                              requirementTitle={requirement.title}
                            />
                          ) : null}
                        </div>
                      ) : null}
                    </Panel>
                  </article>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </Section>
  );
}

// ------------------------------------------------------------ settings

function SettingsSection({
  adaptation,
  entries,
  ctx,
  types,
  writable,
  where,
  units,
}: {
  adaptation: Adaptation;
  entries: ReadonlyMap<string, EntryRecord>;
  ctx: ValueContext;
  types: Awaited<ReturnType<typeof entryTypes>>;
  writable: boolean;
  where: { repositoryId: string; draftId?: string };
  units: UnitsRegistry;
}) {
  const type = types.get('hub.parameter');
  const unitChoices = units.units.map((u) => ({ value: u.code, label: u.label }));
  return (
    <Section
      title="Settings"
      description="Values the author left for each company to choose, such as thresholds and targets."
    >
      {adaptation.parameters.length === 0 ? (
        <p className="text-base text-ink-muted">This playbook has no settings to choose.</p>
      ) : (
        <ul aria-label="Settings" className="space-y-3">
          {adaptation.parameters.map((parameter) => {
            const data = entries.get(parameter.entryId)?.data;
            const kind = valueKindOf(data);
            const unit = parameterUnit(data);
            const suggestion = settingText(suggestedValue(data), units);
            const chosen = settingText(parameter.value?.data, units);
            const rationale = parameter.value?.data.rationale;
            const currentQuantity = parameter.value?.data.quantity as QuantityValue | undefined;
            return (
              <li key={parameter.entryId}>
                <article aria-label={parameter.title}>
                  <Panel className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-base font-semibold text-ink" data-user-content="">
                        {parameter.title}
                      </h3>
                      {parameter.set ? (
                        <Badge tone="positive">Chosen</Badge>
                      ) : (
                        <Badge tone="caution">Not chosen yet</Badge>
                      )}
                    </div>
                    {data?.description ? (
                      <div className="text-base text-ink-muted" data-user-content="">
                        <FieldValue
                          field={fieldDefinition(type, 'description')}
                          value={data.description}
                          ctx={ctx}
                        />
                      </div>
                    ) : null}
                    <dl className="grid gap-x-6 gap-y-1 text-base sm:grid-cols-[12rem_1fr]">
                      <dt className="text-sm font-medium text-ink-muted">Author’s suggestion</dt>
                      <dd data-user-content="">{suggestion ?? 'None given'}</dd>
                      <dt className="text-sm font-medium text-ink-muted">Your setting</dt>
                      <dd data-user-content="">
                        {chosen ?? 'Not chosen yet'}
                        {unit && kind === 'quantity' && !chosen
                          ? ` (${unitLabel(units, unit)})`
                          : ''}
                      </dd>
                      {typeof rationale === 'string' && rationale ? (
                        <>
                          <dt className="text-sm font-medium text-ink-muted">Why this value</dt>
                          <dd>
                            <UserText>{rationale}</UserText>
                          </dd>
                        </>
                      ) : null}
                    </dl>
                    {writable ? (
                      <SettingForm
                        where={where}
                        parameterId={parameter.entryId}
                        title={parameter.title}
                        kind={kind}
                        choices={parameterOptions(data)}
                        {...(unit ? { unit } : {})}
                        unitChoices={unitChoices}
                        currentValue={settingFormValue(parameter.value?.data)}
                        {...(currentQuantity?.unit ? { currentUnit: currentQuantity.unit } : {})}
                        currentRationale={typeof rationale === 'string' ? rationale : ''}
                        isSet={parameter.set}
                      />
                    ) : null}
                  </Panel>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );
}

// ------------------------------------------------------------ proposed customisations

function ProposalSection({
  context,
  proposal,
  connected,
  writable,
  types,
  values,
}: {
  context: AdaptContext;
  proposal: ProposalView | null;
  connected: boolean;
  writable: boolean;
  types: Awaited<ReturnType<typeof entryTypes>>;
  values: Omit<ValueContext, 'entryTitle'>;
}) {
  const { repository } = context;
  return (
    <Section
      title="Proposed customisations"
      description="Changes to the playbook’s settings, steps and rules that fit your company, each showing what it rests on and where it comes from. Nothing changes until a person accepts them."
    >
      {!connected ? (
        <p
          role="note"
          className="rounded-md border border-line bg-surface-muted px-3 py-2 text-base"
        >
          {ERROR_CODES.AI_NOT_CONNECTED.message} Link each requirement and choose each setting
          yourself above; to change a step or rule, edit it in a draft of this fork.
        </p>
      ) : writable ? (
        <Panel>
          <ProposeCustomisationsForm repositoryId={repository.id} />
        </Panel>
      ) : null}
      {proposal ? (
        <ProposalList context={context} proposal={proposal} types={types} values={values} />
      ) : (
        <p className="text-base text-ink-muted">No customisations have been proposed yet.</p>
      )}
    </Section>
  );
}

function ProposalList({
  context,
  proposal,
  types,
  values,
}: {
  context: AdaptContext;
  proposal: ProposalView;
  types: Awaited<ReturnType<typeof entryTypes>>;
  values: Omit<ValueContext, 'entryTitle'>;
}) {
  const { repository } = context;
  const { request } = proposal;
  const reviewHref = collaborationPaths.changeRequest(repository.id, request.number);
  const ctx: ValueContext = {
    ...values,
    entryTitle: (entryId) => proposal.titles.get(entryId) || undefined,
  };
  return (
    <div id={`proposed-${request.number}`} className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-semibold text-ink">
          <Link href={reviewHref} className="text-accent underline-offset-2 hover:underline">
            {TERMS.changeRequest.label} #{request.number}:{' '}
            <span data-user-content="">{request.title}</span>
          </Link>
        </h3>
        <StatusBadge kind="changeRequest" status={request.status} />
        {request.aiProposed ? <AiBadge ai="ai-proposed" /> : null}
      </div>
      <p className="text-base text-ink-muted">
        {request.status === 'open'
          ? 'Review each customisation below and decline any that do not fit. Then open the change request: another person approves it, and accepting it applies what is left to your fork.'
          : request.status === 'merged'
            ? 'These customisations were accepted and are part of your fork.'
            : 'This change request was closed without accepting its customisations.'}{' '}
        <Link
          href={reviewHref}
          className="font-medium text-accent underline-offset-2 hover:underline"
        >
          {request.status === 'open' ? 'Review and accept' : 'Open the change request'}
        </Link>
      </p>
      {proposal.customisations.length === 0 ? (
        <p className="text-base text-ink-muted">
          Nothing is left in this proposal. Close the change request without accepting it.
        </p>
      ) : (
        <ul aria-label="Proposed customisations" className="space-y-3">
          {proposal.customisations.map((c) => {
            const type = types.get(c.typeId);
            return (
              <li key={c.entryId}>
                <article aria-label={c.title}>
                  <Panel className="space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-base font-semibold text-ink" data-user-content="">
                        {c.title}
                      </h4>
                      <Badge>{type?.label ?? 'Entry'}</Badge>
                      <Badge tone={c.change === 'added' ? 'positive' : 'accent'}>
                        {CHANGE_LABELS[c.change]}
                      </Badge>
                      {c.basis ? <BasisBadge basis={c.basis} /> : null}
                      {c.ai !== 'none' ? <AiBadge ai={c.ai} /> : null}
                    </div>
                    {c.change === 'changed' && c.fields.length > 0 ? (
                      <FieldChanges
                        type={type}
                        fields={c.fields}
                        beforeLabel="Now"
                        afterLabel="Proposed"
                        before={ctx}
                        after={ctx}
                      />
                    ) : (
                      <EntryFields type={type} data={c.data} ctx={ctx} />
                    )}
                    <div className="space-y-1">
                      <p className="text-sm font-medium text-ink-muted">Where it comes from</p>
                      {c.sources.length === 0 ? (
                        <p className="text-base text-ink-muted">No source is recorded.</p>
                      ) : (
                        <ul aria-label={`Sources for ${c.title}`} className="space-y-1">
                          {c.sources.map((source, i) => (
                            <SourceItem key={i} source={source} />
                          ))}
                        </ul>
                      )}
                    </div>
                    {proposal.canDecline ? (
                      <DeclineCustomisationForm
                        repositoryId={repository.id}
                        number={request.number}
                        entryId={c.entryId}
                        title={c.title}
                      />
                    ) : null}
                  </Panel>
                </article>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
