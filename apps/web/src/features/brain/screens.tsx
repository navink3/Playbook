/**
 * The Company Brain screens, as server components: the brain itself (facts by kind, what is
 * missing, relationships and industry knowledge), one fact, adding and changing facts, and
 * setting up the company. Route files under app/company only render these. Every fact shows its
 * basis and its sources, each of which opens.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { Brain, CircleAlert, Link2 } from 'lucide-react';
import {
  HubError,
  TERMS,
  type Actor,
  type EntryTypeDefinition,
  type ResolvedSource,
} from '@hub/contracts';
import {
  BRAIN_PROFILE_TYPE,
  BRAIN_RELATIONSHIP_TYPE,
  appDatabase,
  getEntry,
  getOrganization,
  listIndustryKnowledge,
  listMissingInformation,
  listRelationships,
  type Brain as BrainRecord,
  type EntryDetails,
  type IndustryKnowledge,
  type MissingItem,
  type Relationship,
} from '@hub/core';
import {
  AuthorLine,
  BasisBadge,
  ButtonLink,
  EmptyState,
  EntryView,
  Field,
  PageHeader,
  Panel,
  Section,
  Select,
  SourceItem,
  formatDate,
} from '../../ui';
import { AnswerPanel } from '../answers/panel';
import { Confirmation, param } from '../repository/screens';
import {
  catalogue,
  nameOf,
  orNotFound,
  peopleNames,
  requireUuid,
  storedEntryType,
} from '../repository/server';
import { BrainEntryForm, type Choice, type ChoiceGroup, type DataChoices } from './entry-form';
import { ConfirmFactForm, RemoveFactForm } from './fact-forms';
import { connectorSourceValue, datasetSourceValue, relationLabel } from './labels';
import {
  brainContext,
  brainFacts,
  connectionChoices,
  datasetChoices,
  documentList,
  type BrainContext,
} from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const BRAIN_HOME = '/company';

export function factHref(entryId: string, rest = ''): string {
  return `${BRAIN_HOME}/entries/${encodeURIComponent(entryId)}${rest}`;
}

/** The entry types a Company Brain holds, as stored, by label. */
async function brainTypes(actor: Actor): Promise<EntryTypeDefinition[]> {
  const { types } = await catalogue(actor);
  return types
    .filter((t) => t.allowedIn.includes('brain'))
    .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
}

/** A fact's basis and sources, compactly, for lists. */
function FactProvenance({ fact }: { fact: EntryDetails }) {
  // core/provenance gives every source the reader may open a link, a person's statement
  // included: it opens the fact's history (change request 020 A).
  const sources = fact.sources;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      {fact.provenance ? <BasisBadge basis={fact.provenance.basis} /> : null}
      {sources.length === 0 ? (
        <span className="text-ink-muted">No sources recorded.</span>
      ) : (
        <span className="flex flex-wrap items-center gap-x-1.5 text-ink-muted">
          <span>From</span>
          {sources.map((s, i) => (
            <span key={i}>
              {s.href ? (
                <a href={s.href} className="text-accent underline underline-offset-2">
                  {s.label}
                </a>
              ) : (
                <span>{s.label}</span>
              )}
              {i < sources.length - 1 ? ',' : ''}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}

/** Facts grouped by kind, in the order of the kinds' labels. */
function groupFacts(
  facts: readonly EntryDetails[],
  types: readonly EntryTypeDefinition[],
): { typeId: string; label: string; facts: EntryDetails[] }[] {
  const groups = new Map<string, EntryDetails[]>();
  for (const fact of facts) groups.set(fact.typeId, [...(groups.get(fact.typeId) ?? []), fact]);
  return [...groups.entries()]
    .map(([typeId, list]) => ({
      typeId,
      label: types.find((t) => t.id === typeId)?.pluralLabel ?? 'Other facts',
      facts: list,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
}

/** Everything in a paged brain list, page by page. */
async function allPages<T>(
  read: (cursor: string | undefined) => Promise<{ items: T[]; nextCursor?: string }>,
): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/** Where to act on a missing item: add the kind, fill in the fact, or confirm it. */
function missingHref(item: MissingItem): string {
  if (item.kind === 'no-entries')
    return item.typeId === BRAIN_PROFILE_TYPE
      ? `${BRAIN_HOME}/setup`
      : `${BRAIN_HOME}?add=${encodeURIComponent(item.typeId)}`;
  if (item.kind === 'required-field' && item.entryId) return factHref(item.entryId, '?edit=1');
  return item.entryId ? factHref(item.entryId) : BRAIN_HOME;
}

function MissingList({ items, canEdit }: { items: readonly MissingItem[]; canEdit: boolean }) {
  if (items.length === 0)
    return <p className="text-sm text-ink-muted">Nothing is missing. Every fact is confirmed.</p>;
  return (
    <ul className="space-y-2.5 text-sm">
      {items.map((item) => (
        <li key={item.key} className="space-y-0.5">
          {canEdit || item.kind !== 'no-entries' ? (
            <Link href={missingHref(item)} className="font-medium text-accent">
              <span data-user-content>{item.label}</span>
            </Link>
          ) : (
            <span className="font-medium text-ink" data-user-content>
              {item.label}
            </span>
          )}
          <p className="text-ink-muted">{item.reason}</p>
        </li>
      ))}
    </ul>
  );
}

function RelationshipList({
  items,
  type,
  facts,
}: {
  items: readonly Relationship[];
  type: EntryTypeDefinition | undefined;
  /** The facts, for each relationship's own basis. */
  facts: readonly EntryDetails[];
}) {
  const basisOf = (id: string) => facts.find((f) => f.id === id)?.provenance?.basis;
  if (items.length === 0)
    return <p className="text-sm text-ink-muted">No relationships recorded yet.</p>;
  return (
    <ul className="space-y-2 text-sm">
      {items.map((r) => (
        <li key={r.id} className="space-y-0.5">
          <div className="flex flex-wrap items-baseline gap-x-1.5">
            <Link href={factHref(r.from)} className="font-medium text-accent">
              <span data-user-content>{r.fromTitle ?? 'A fact'}</span>
            </Link>
            <span className="text-ink-muted">{relationLabel(type, r.kind)}</span>
            <Link href={factHref(r.to)} className="font-medium text-accent">
              <span data-user-content>{r.toTitle ?? 'A fact'}</span>
            </Link>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {basisOf(r.id) ? <BasisBadge basis={basisOf(r.id)!} /> : null}
            <Link href={factHref(r.id)} className="text-ink-muted underline underline-offset-2">
              <span data-user-content>{r.name}</span>
            </Link>
          </div>
        </li>
      ))}
    </ul>
  );
}

function IndustryList({ items }: { items: readonly IndustryKnowledge[] }) {
  return (
    <ul className="space-y-2.5 text-sm">
      {items.map((item) => (
        <li key={`${item.packRepositoryId}:${item.entry.id}`} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <BasisBadge basis={item.basis} />
            <span className="font-medium text-ink" data-user-content>
              {item.entry.title}
            </span>
          </div>
          <a
            href={`/repositories/${encodeURIComponent(item.source.repositoryId)}/entries/${encodeURIComponent(item.source.entryId)}?at=${encodeURIComponent(item.releaseVersion)}`}
            className="text-accent underline underline-offset-2"
          >
            <span data-user-content>{item.packName}</span>, {TERMS.release.label.toLowerCase()}{' '}
            {item.releaseVersion}
          </a>
        </li>
      ))}
    </ul>
  );
}

/** Industry knowledge for the company's industry; empty when it has none or it is refused. */
async function industryKnowledge(actor: Actor): Promise<IndustryKnowledge[]> {
  try {
    const page = await listIndustryKnowledge(appDatabase(), actor, {
      organizationId: actor.orgId,
      limit: 20,
    });
    return page.items;
  } catch (error) {
    if (error instanceof HubError && error.code === 'NOT_FOUND') return [];
    throw error;
  }
}

/** A plain GET form to choose what kind of fact to add, which works before the page is interactive. */
function AddFactChooser({
  types,
  hasProfile,
}: {
  types: readonly EntryTypeDefinition[];
  hasProfile: boolean;
}) {
  const offered = types.filter((t) => t.id !== BRAIN_PROFILE_TYPE || !hasProfile);
  return (
    <form method="get" action={BRAIN_HOME} className="flex flex-wrap items-end gap-2">
      <Field id="add-fact-kind" label="Kind of fact" className="min-w-56">
        <Select id="add-fact-kind" name="add" defaultValue="" required>
          <option value="" disabled>
            Choose…
          </option>
          {offered.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </Select>
      </Field>
      <button
        type="submit"
        className="inline-flex h-8 items-center rounded-md border border-accent bg-accent px-3 font-medium text-ink-inverse hover:bg-accent-hover"
      >
        Add a fact
      </button>
    </form>
  );
}

/** Nothing to show: the Company Brain has not been started and this person cannot start it. */
function NoBrain() {
  return (
    <>
      <PageHeader title={TERMS.brain.label} description={TERMS.brain.explanation} />
      <EmptyState
        icon={<Brain />}
        title="Your company has not been set up yet"
        explanation="Someone who can edit the Company Brain needs to describe the company first."
      />
    </>
  );
}

// ------------------------------------------------------------ editor choices

interface EditorChoices {
  facts: { id: string; typeId: string; typeLabel: string; title: string }[];
  datasetSources: ChoiceGroup[];
  connectionSources: Choice[];
  /** Documents already uploaded, which a fact can rest on (change request 020 D). */
  documentSources: Choice[];
  data: DataChoices;
}

/** The facts, datasets and connected apps a fact can point to or rest on. */
async function editorChoices(
  context: BrainContext,
  brain: BrainRecord,
  types: readonly EntryTypeDefinition[],
): Promise<EditorChoices> {
  const [facts, datasets, connections, documents] = await Promise.all([
    brainFacts(context.actor, brain.repository.id),
    datasetChoices(context.actor),
    connectionChoices(context.actor),
    documentList(context.actor),
  ]);
  const connectorTools: DataChoices['connectorTools'] = [];
  for (const { connection, definition } of connections)
    for (const tool of definition?.tools ?? [])
      connectorTools.push({
        value: connectorSourceValue(connection.id, tool.id),
        label: `${connection.name}: ${tool.name}`,
        connectionId: connection.id,
        toolId: tool.id,
      });
  return {
    facts: facts.map((f) => ({
      id: f.id,
      typeId: f.typeId,
      typeLabel: types.find((t) => t.id === f.typeId)?.label ?? 'Fact',
      title: f.title || 'Untitled fact',
    })),
    datasetSources: datasets.map(({ dataset, version, columns }) => ({
      label: dataset.name,
      choices: [
        {
          value: datasetSourceValue(dataset.id, version),
          label: `${dataset.name}, version ${version} (the whole dataset)`,
        },
        ...columns.map((c) => ({
          value: datasetSourceValue(dataset.id, version, c.key),
          label: `${dataset.name}, version ${version}: ${c.label}`,
        })),
      ],
    })),
    connectionSources: connectorTools.map(({ value, label }) => ({ value, label })),
    documentSources: documents.map((d) => ({ value: d.id, label: d.name })),
    data: {
      datasetColumns: datasets.flatMap(({ dataset, columns }) =>
        columns.map((c) => ({
          value: `${dataset.id}:${c.key}`,
          label: `${dataset.name}: ${c.label}`,
          datasetId: dataset.id,
          column: c.key,
        })),
      ),
      connectorTools,
    },
  };
}

// ------------------------------------------------------------ the Company Brain

async function AddFactScreen({
  context,
  brain,
  typeId,
  from,
}: {
  context: BrainContext;
  brain: BrainRecord;
  typeId: string;
  from: string;
}) {
  const types = await brainTypes(context.actor);
  const type = types.find((t) => t.id === typeId);
  const [{ units, industries }, choices] = await Promise.all([
    catalogue(context.actor),
    editorChoices(context, brain, types),
  ]);
  const header = (
    <PageHeader
      title={type ? `New ${type.label.toLowerCase()}` : 'New fact'}
      breadcrumbs={[{ label: TERMS.brain.label, href: BRAIN_HOME }]}
      {...(type ? { description: type.description } : {})}
    />
  );
  if (!type || !context.canEdit)
    return (
      <>
        {header}
        <EmptyState
          title={type ? 'You cannot add facts' : 'This kind of fact is not available'}
          explanation={
            type
              ? 'Only people who can edit the Company Brain add facts to it.'
              : 'Choose another kind of fact from the Company Brain.'
          }
          action={<ButtonLink href={BRAIN_HOME}>Back to the Company Brain</ButtonLink>}
        />
      </>
    );
  const fromFact = choices.facts.find((f) => f.id === from);
  return (
    <>
      {header}
      <Panel>
        <BrainEntryForm
          type={type}
          units={units}
          industries={industries}
          {...(typeId === BRAIN_RELATIONSHIP_TYPE && fromFact
            ? { defaultValue: { from: { entryId: fromFact.id } } }
            : {})}
          facts={choices.facts}
          datasetSources={choices.datasetSources}
          connectionSources={choices.connectionSources}
          documentSources={choices.documentSources}
          data={choices.data}
          {...(typeId === BRAIN_PROFILE_TYPE ? { setup: true } : {})}
          submitLabel="Add to the Company Brain"
          cancelHref={fromFact ? factHref(fromFact.id) : BRAIN_HOME}
        />
      </Panel>
    </>
  );
}

export async function BrainScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const context = await brainContext(BRAIN_HOME);
  const { brain, actor, canEdit } = context;
  if (!brain) return <NoBrain />;
  const add = param(params, 'add');
  if (add)
    return (
      <AddFactScreen context={context} brain={brain} typeId={add} from={param(params, 'from')} />
    );

  const db = appDatabase();
  const [types, facts, missing, relationships, knowledge, names] = await Promise.all([
    brainTypes(actor),
    brainFacts(actor, brain.repository.id),
    allPages((cursor) =>
      listMissingInformation(db, actor, { limit: 200, ...(cursor ? { cursor } : {}) }),
    ),
    allPages((cursor) =>
      listRelationships(db, actor, { limit: 200, ...(cursor ? { cursor } : {}) }),
    ),
    industryKnowledge(actor),
    peopleNames(actor),
  ]);
  const profile = facts.find((f) => f.typeId === BRAIN_PROFILE_TYPE);
  const { units, industries } = await catalogue(actor);
  const profileType = types.find((t) => t.id === BRAIN_PROFILE_TYPE);
  const relationshipType = types.find((t) => t.id === BRAIN_RELATIONSHIP_TYPE);
  const others = facts.filter(
    (f) => f.typeId !== BRAIN_PROFILE_TYPE && f.typeId !== BRAIN_RELATIONSHIP_TYPE,
  );
  const actorName = (a: Actor) => nameOf(names, a, false);

  return (
    <>
      <PageHeader
        title={TERMS.brain.label}
        description={TERMS.brain.explanation}
        actions={
          canEdit ? <AddFactChooser types={types} hasProfile={profile !== undefined} /> : null
        }
      />
      {param(params, 'setup') ? (
        <Confirmation>Your company is set up. Its profile is in the Company Brain.</Confirmation>
      ) : null}
      {param(params, 'removed') ? (
        <Confirmation>The fact was removed from the Company Brain.</Confirmation>
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-8">
          <AnswerPanel
            actor={actor}
            scope={{ kind: 'brain', repositoryId: brain.repository.id }}
            answerId={param(params, 'answer')}
          />
          <Section
            title="Company profile"
            actions={
              canEdit ? (
                <ButtonLink href={`${BRAIN_HOME}/setup`}>
                  {profile ? 'Change the profile' : 'Set up your company'}
                </ButtonLink>
              ) : null
            }
          >
            {profile && profileType ? (
              <Panel>
                <EntryView
                  type={profileType}
                  data={profile.data}
                  units={units}
                  industries={industries}
                  {...(profile.authorship ? { authorship: profile.authorship } : {})}
                  {...(profile.provenance
                    ? { basis: profile.provenance.basis, ai: profile.provenance.ai }
                    : {})}
                  sources={profile.sources}
                  actorName={actorName}
                />
                <p className="mt-3 text-sm">
                  <Link href={factHref(profile.id)} className="text-accent">
                    Open the profile
                  </Link>
                </p>
              </Panel>
            ) : (
              <EmptyState
                icon={<Brain />}
                title="Describe your company"
                explanation="Start with what the company does and its industry. Everything else in the Company Brain builds on it."
                action={
                  canEdit ? (
                    <ButtonLink href={`${BRAIN_HOME}/setup`} variant="primary">
                      Set up your company
                    </ButtonLink>
                  ) : undefined
                }
              />
            )}
          </Section>

          <Section
            title="What the Company Brain knows"
            description="Every fact shows what it rests on and where it comes from."
          >
            {others.length === 0 ? (
              <p className="text-sm text-ink-muted">No other facts yet.</p>
            ) : (
              <div className="space-y-5">
                {groupFacts(others, types).map((group) => (
                  <section
                    key={group.typeId}
                    aria-labelledby={`kind-${group.typeId}`}
                    className="space-y-2"
                  >
                    <h3 id={`kind-${group.typeId}`} className="text-base font-semibold text-ink">
                      {group.label}{' '}
                      <span className="font-normal text-ink-muted">({group.facts.length})</span>
                    </h3>
                    <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                      {group.facts.map((fact) => (
                        <li key={fact.id} className="space-y-1 px-4 py-2.5" data-fact={fact.id}>
                          <Link href={factHref(fact.id)} className="font-medium text-accent">
                            <span data-user-content>{fact.title || 'Untitled fact'}</span>
                          </Link>
                          <FactProvenance fact={fact} />
                          {fact.authorship ? (
                            <AuthorLine authorship={fact.authorship} actorName={actorName} />
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  </section>
                ))}
              </div>
            )}
          </Section>

          <Section
            title="How things connect"
            description="Relationships between teams, processes, systems and the rest."
            actions={
              canEdit ? (
                <ButtonLink
                  href={`${BRAIN_HOME}?add=${encodeURIComponent(BRAIN_RELATIONSHIP_TYPE)}`}
                >
                  Add a relationship
                </ButtonLink>
              ) : null
            }
          >
            <Panel>
              <RelationshipList items={relationships} type={relationshipType} facts={facts} />
            </Panel>
          </Section>
        </div>
        <aside className="space-y-8" aria-label="About the Company Brain">
          <Section
            title="Missing information"
            description="What would make the Company Brain more complete."
          >
            <MissingList items={missing} canEdit={canEdit} />
          </Section>
          <Section title={TERMS.industryPack.label} description={TERMS.industryPack.explanation}>
            {knowledge.length === 0 ? (
              <p className="text-sm text-ink-muted">
                Nothing for your industry yet. Choose your industry in the company profile to see
                what is typically true for companies like yours.
              </p>
            ) : (
              <IndustryList items={knowledge} />
            )}
          </Section>
        </aside>
      </div>
    </>
  );
}

// ------------------------------------------------------------ one fact

function SourceList({ sources }: { sources: readonly ResolvedSource[] }) {
  if (sources.length === 0) return <p className="text-sm text-ink-muted">No sources recorded.</p>;
  return (
    <ul className="space-y-2">
      {sources.map((source, i) => (
        <SourceItem key={i} source={source} />
      ))}
    </ul>
  );
}

export async function BrainEntryScreen({
  entryId,
  searchParams,
}: {
  entryId: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  // ?at=<version>: the fact as it was at that version, as a citation of it opens (C4 point 3).
  const at = param(params, 'at') || undefined;
  const context = await brainContext(factHref(entryId, at ? `?at=${encodeURIComponent(at)}` : ''));
  const { brain, actor } = context;
  if (!brain) return <NoBrain />;
  // An earlier version is read only: changes are made to the fact as it is now.
  const canEdit = context.canEdit && !at;
  const db = appDatabase();
  const brainId = brain.repository.id;
  const entry = await orNotFound(
    getEntry(db, actor, {
      repositoryId: brainId,
      entryId: requireUuid(entryId),
      ...(at ? { at } : {}),
    }),
  );
  const [{ units, industries }, type, types, names, related] = await Promise.all([
    catalogue(actor),
    storedEntryType(actor, entry.typeId, entry.typeVersion),
    brainTypes(actor),
    peopleNames(actor),
    allPages((cursor) =>
      listRelationships(db, actor, {
        entryId: entry.id,
        limit: 200,
        ...(cursor ? { cursor } : {}),
      }),
    ),
  ]);
  const sources = entry.sources;
  const title = entry.title || 'Untitled fact';
  const breadcrumbs = [{ label: TERMS.brain.label, href: BRAIN_HOME }];

  if (param(params, 'edit') && canEdit && type) {
    const latest = types.find((t) => t.id === entry.typeId) ?? type;
    const choices = await editorChoices(context, brain, types);
    return (
      <>
        <PageHeader
          title={<span data-user-content>{title}</span>}
          breadcrumbs={breadcrumbs}
          description={`Change this ${latest.label.toLowerCase()}. It takes effect as soon as you save it.`}
        />
        <Panel>
          <BrainEntryForm
            type={latest}
            units={units}
            industries={industries}
            entryId={entry.id}
            defaultValue={entry.data}
            {...(entry.provenance ? { basis: entry.provenance.basis } : {})}
            existingSources={entry.sources.map((s, i) => ({ value: String(i), label: s.label }))}
            facts={choices.facts}
            datasetSources={choices.datasetSources}
            connectionSources={choices.connectionSources}
            documentSources={choices.documentSources}
            data={choices.data}
            {...(entry.typeId === BRAIN_PROFILE_TYPE ? { setup: true } : {})}
            submitLabel="Save changes"
            cancelHref={factHref(entry.id)}
          />
        </Panel>
      </>
    );
  }

  const allFacts = await brainFacts(actor, brainId);
  const titles = Object.fromEntries(allFacts.map((f) => [f.id, f.title || 'Untitled fact']));
  const relationshipType = types.find((t) => t.id === BRAIN_RELATIONSHIP_TYPE);
  const saved = param(params, 'saved');
  const assumption = entry.provenance?.basis === 'assumption';
  const actorName = (a: Actor) => nameOf(names, a, false);
  const badges: ReactNode = entry.provenance ? <BasisBadge basis={entry.provenance.basis} /> : null;
  // When the version shown was last changed: its newest change by anyone.
  const lastChanged = entry.authorship
    ? [entry.authorship.createdAt, ...entry.authorship.contributors.map((c) => c.lastChangedAt)]
        .sort()
        .at(-1)
    : undefined;

  return (
    <>
      <PageHeader
        title={<span data-user-content>{title}</span>}
        breadcrumbs={breadcrumbs}
        badges={badges}
        {...(type ? { description: type.label } : {})}
        actions={
          canEdit ? (
            <ButtonLink href={factHref(entry.id, '?edit=1')} variant="primary">
              Change this fact
            </ButtonLink>
          ) : null
        }
      />
      {at ? (
        <p
          role="note"
          className="mb-6 rounded-lg border border-line bg-surface-muted p-3 text-base"
        >
          This is the fact as it was when it was cited
          {lastChanged ? `, last changed on ${formatDate(lastChanged)}` : ''}.{' '}
          <Link href={factHref(entry.id)} className="text-accent underline">
            See the fact as it is now
          </Link>
        </p>
      ) : null}
      {saved === 'changed' ? <Confirmation>Saved in the Company Brain.</Confirmation> : null}
      {saved === 'confirmed' ? (
        <Confirmation>Confirmed. This is now a verified fact.</Confirmation>
      ) : null}
      {saved === 'unchanged' ? (
        <Confirmation>No changes: the fact is exactly as it was.</Confirmation>
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0 space-y-4">
          {/* The fact's own heading, for the headings inside it (its title is the page's). */}
          <h2 className="sr-only">The fact</h2>
          <Panel>
            {type ? (
              <EntryView
                type={type}
                data={entry.data}
                units={units}
                industries={industries}
                {...(entry.authorship ? { authorship: entry.authorship } : {})}
                {...(entry.provenance
                  ? { basis: entry.provenance.basis, ai: entry.provenance.ai }
                  : {})}
                sources={sources}
                actorName={actorName}
                showTitle={false}
                referenceLabel={(v) => titles[v.entryId]}
                referenceHref={(v) => (titles[v.entryId] ? factHref(v.entryId) : undefined)}
              />
            ) : (
              <div className="space-y-3">
                {entry.authorship ? (
                  <AuthorLine authorship={entry.authorship} actorName={actorName} />
                ) : null}
                <section aria-label="Sources" className="space-y-2">
                  <h3 className="text-sm font-semibold text-ink">Sources</h3>
                  <SourceList sources={sources} />
                </section>
              </div>
            )}
          </Panel>
        </div>
        <aside className="space-y-8" aria-label="About this fact">
          {assumption && canEdit ? (
            <Section title="Confirm this fact">
              <ConfirmFactForm entryId={entry.id} />
            </Section>
          ) : null}
          {assumption && !canEdit && !at ? (
            <Section title="Not yet confirmed">
              <p className="flex items-start gap-1.5 text-sm text-ink-muted">
                <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
                This is an assumption. Someone who can edit the Company Brain can confirm it.
              </p>
            </Section>
          ) : null}
          {entry.typeId !== BRAIN_RELATIONSHIP_TYPE ? (
            <Section
              title="How it connects"
              actions={
                canEdit ? (
                  <Link
                    href={`${BRAIN_HOME}?add=${encodeURIComponent(BRAIN_RELATIONSHIP_TYPE)}&from=${encodeURIComponent(entry.id)}`}
                    className="inline-flex items-center gap-1 text-sm text-accent"
                  >
                    <Link2 aria-hidden className="size-3.5" />
                    Add a relationship
                  </Link>
                ) : null
              }
            >
              <RelationshipList items={related} type={relationshipType} facts={allFacts} />
            </Section>
          ) : null}
          <Section title="History">
            <p className="space-y-1 text-sm">
              <Link
                href={`/repositories/${encodeURIComponent(brainId)}/entries/${encodeURIComponent(entry.id)}/history`}
                className="text-accent"
              >
                See how this fact changed
              </Link>
            </p>
            {entry.authorship ? (
              <p className="text-sm text-ink-muted">
                First recorded on {formatDate(entry.authorship.createdAt)}.
              </p>
            ) : null}
          </Section>
          {canEdit ? (
            <Section title="Remove">
              <RemoveFactForm entryId={entry.id} />
            </Section>
          ) : null}
        </aside>
      </div>
    </>
  );
}

// ------------------------------------------------------------ setting up the company

export async function OnboardingScreen() {
  const context = await brainContext(`${BRAIN_HOME}/setup`);
  const { brain, actor, organisation, canEdit } = context;
  const header = (
    <PageHeader
      title="Set up your company"
      breadcrumbs={[{ label: TERMS.brain.label, href: BRAIN_HOME }]}
      description="Describe the business and choose its industry. This becomes the company profile in your Company Brain, which playbooks are adapted to. It is never shared outside your organisation."
    />
  );
  if (!brain || !canEdit)
    return (
      <>
        {header}
        <EmptyState
          title="You cannot set up the company"
          explanation="Only people who can edit the Company Brain describe the company."
          action={<ButtonLink href={BRAIN_HOME}>Back to the Company Brain</ButtonLink>}
        />
      </>
    );
  const types = await brainTypes(actor);
  const type = types.find((t) => t.id === BRAIN_PROFILE_TYPE);
  if (!type) throw new HubError('INTERNAL', { message: 'The company profile type is missing.' });
  const db = appDatabase();
  const [{ units, industries }, facts, choices, details] = await Promise.all([
    catalogue(actor),
    brainFacts(actor, brain.repository.id),
    editorChoices(context, brain, types),
    getOrganization(db, actor, { organizationId: organisation.id }).catch(() => null),
  ]);
  const profile = facts.find((f) => f.typeId === BRAIN_PROFILE_TYPE);
  const defaultValue = profile
    ? profile.data
    : {
        name: organisation.name,
        ...(details?.industryCode ? { industry: details.industryCode } : {}),
      };
  return (
    <>
      {header}
      <Panel>
        <BrainEntryForm
          type={type}
          units={units}
          industries={industries}
          {...(profile ? { entryId: profile.id } : {})}
          defaultValue={defaultValue}
          {...(profile?.provenance ? { basis: profile.provenance.basis } : {})}
          existingSources={(profile?.sources ?? []).map((s, i) => ({
            value: String(i),
            label: s.label,
          }))}
          facts={choices.facts}
          datasetSources={choices.datasetSources}
          connectionSources={choices.connectionSources}
          documentSources={choices.documentSources}
          data={choices.data}
          setup
          submitLabel={profile ? 'Save the profile' : 'Save and continue'}
          cancelHref={BRAIN_HOME}
          doneHref={`${BRAIN_HOME}?setup=1`}
        />
      </Panel>
    </>
  );
}
