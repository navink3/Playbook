/**
 * Contribute back: a fork offers some of its changes to the source's author. The company picks
 * the changed entries to offer, then sees exactly what would be sent (knowledge only: company
 * information is taken out, company sources are replaced by "Contributed by"), what was taken
 * out, and anything that blocks sending until it is edited.
 */
import Link from 'next/link';
import { PlaybookError, TERMS, type SourceRef } from '@playbook/contracts';
import {
  appDatabase,
  compareRepositoryVersions,
  listContributions,
  listEntries,
  previewContribution,
  type ContributionPreview,
} from '@playbook/core';
import {
  Badge,
  BasisBadge,
  Button,
  Checkbox,
  EmptyState,
  ErrorMessage,
  Panel,
  Section,
  StatusBadge,
  formatDate,
  toPlaybookErrorShape,
  type BadgeTone,
} from '../../ui';
import type { ValueContext } from '../history/field-value';
import { CHANGE_LABELS, typeLabel } from '../history/labels';
import { entryTypes, valueContext } from '../history/server';
import { licenceLabel, roleAllows } from '../repository/labels';
import { Confirmation, param } from '../repository/screens';
import { SendContributionForm } from './contribute-form';
import { EntryFields } from './entry-fields';
import { collaborationPaths, contributionTitle, releaseName } from './labels';
import { requireFork, type ForkContext } from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const TONES: Record<'added' | 'changed' | 'removed', BadgeTone> = {
  added: 'positive',
  changed: 'accent',
  removed: 'critical',
};

function all(params: Record<string, string | string[] | undefined>, name: string): string[] {
  const value = params[name];
  if (Array.isArray(value)) return value;
  return typeof value === 'string' && value ? [value] : [];
}

/** A source as sent, in words. */
function sourceText(source: SourceRef): string {
  if (source.kind === 'external') return source.title;
  if (source.kind === 'entry') return 'Another entry';
  return 'A source';
}

interface Candidate {
  entryId: string;
  title: string;
  typeLabel: string;
  change: 'added' | 'changed' | 'removed';
  companyPrivate: boolean;
}

/** The entries the fork changed since the release it last took, knowledge and company alike. */
async function candidatesOf(context: ForkContext, baseVersionId: string) {
  const db = appDatabase();
  const { actor, repository } = context;
  const [comparison, main] = await Promise.all([
    compareRepositoryVersions(db, actor, {
      repositoryId: repository.id,
      from: baseVersionId,
      to: 'main',
    }),
    listEntries(db, actor, { repositoryId: repository.id }),
  ]);
  const types = await entryTypes(
    actor,
    comparison.changes.map((c) => c.typeId),
  );
  const privateIds = new Set(main.entries.filter((e) => e.companyPrivate).map((e) => e.id));
  const candidates: Candidate[] = comparison.changes.map((c) => ({
    entryId: c.entryId,
    title: c.title || 'Untitled entry',
    typeLabel: typeLabel(types, c.typeId),
    change: c.change,
    companyPrivate:
      privateIds.has(c.entryId) || types.get(c.typeId)?.sharingClass === 'company-private',
  }));
  return { candidates, types };
}

function Preview({
  preview,
  types,
  ctx,
  titles,
  sourceName,
}: {
  preview: ContributionPreview;
  types: Awaited<ReturnType<typeof entryTypes>>;
  ctx: ValueContext;
  titles: ReadonlyMap<string, string>;
  sourceName: string;
}) {
  const titleOf = (entryId: string) =>
    entryId ? (titles.get(entryId) ?? 'An entry') : 'The title and description';
  return (
    <div className="space-y-6">
      <section aria-label="What will be sent" className="space-y-3">
        <h3 className="text-base font-semibold text-ink">
          What will be sent to <span data-user-content>{sourceName}</span>
        </h3>
        <p className="text-sm text-ink-muted">
          Built on {releaseName(preview.baseRelease.version).toLowerCase()}, the release your fork
          last took. This is exactly what the author will receive: no version history, no
          descriptions of your versions and no names of your colleagues.
        </p>
        {preview.summary.length > 0 ? (
          <ul aria-label="Summary of what will be sent" className="list-disc space-y-1 pl-5">
            {preview.summary.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        ) : null}
        {preview.payload.length === 0 ? (
          <p className="text-base text-ink">Nothing would be sent.</p>
        ) : (
          <ol aria-label="Entries that will be sent" className="space-y-3">
            {preview.payload.map((item) => {
              const type = item.entry
                ? types.get(item.entry.typeId)
                : types.get(preview.entries.find((e) => e.entryId === item.entryId)?.typeId ?? '');
              return (
                <li key={item.entryId}>
                  <Panel className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={TONES[item.change]}>{CHANGE_LABELS[item.change]}</Badge>
                      <span className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
                        {type?.label ?? TERMS.entry.label}
                      </span>
                      <h4 className="text-base font-semibold text-ink" data-user-content="">
                        {item.title || 'Untitled entry'}
                      </h4>
                      {item.provenance ? <BasisBadge basis={item.provenance.basis} /> : null}
                    </div>
                    {item.entry ? (
                      <EntryFields type={type} data={item.entry.data} ctx={ctx} />
                    ) : (
                      <p className="text-sm text-ink-muted">
                        Asks the author to remove this entry.
                      </p>
                    )}
                    {item.provenance && item.provenance.sources.length > 0 ? (
                      <p className="text-sm text-ink-muted">
                        Sources:{' '}
                        <span data-user-content>
                          {item.provenance.sources.map(sourceText).join('; ')}
                        </span>
                      </p>
                    ) : null}
                  </Panel>
                </li>
              );
            })}
          </ol>
        )}
      </section>
      {preview.removed.length > 0 ? (
        <section aria-label="Taken out before sending" className="space-y-2">
          <h3 className="text-base font-semibold text-ink">Taken out before sending</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm text-ink-muted">
            {preview.removed.map((r, i) => (
              <li key={i}>
                <span className="font-medium text-ink" data-user-content>
                  {titleOf(r.entryId)}
                </span>
                : <span data-user-content>{r.reason}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {preview.blocked.length > 0 ? (
        <section aria-label="Must be edited before sending" className="space-y-2">
          <h3 className="text-base font-semibold text-ink">Must be edited before sending</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {preview.blocked.map((b, i) => (
              <li key={i}>
                <span className="font-medium text-ink" data-user-content>
                  {titleOf(b.entryId)}
                </span>
                : <span data-user-content>{b.reason}</span>
              </li>
            ))}
          </ul>
          <p className="text-sm text-ink-muted">
            Edit these in a draft of your fork, then preview again.
          </p>
        </section>
      ) : null}
    </div>
  );
}

async function PastContributions({ context }: { context: ForkContext }) {
  const { actor, repository, fork } = context;
  const sent = await listContributions(appDatabase(), actor, { repositoryId: repository.id });
  return (
    <Section title={`${TERMS.contribution.plural} sent`}>
      {sent.length === 0 ? (
        <p className="text-sm text-ink-muted">Nothing sent yet.</p>
      ) : (
        <ul
          aria-label={`${TERMS.contribution.plural} sent`}
          className="divide-y divide-line rounded-lg border border-line bg-surface"
        >
          {sent.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-2 px-4 py-2.5 text-sm">
              <Link
                href={collaborationPaths.changeRequest(fork.forkOf.repositoryId, c.number)}
                className="font-medium text-accent"
              >
                #{c.number} <span data-user-content>{c.title}</span>
              </Link>
              <StatusBadge kind="changeRequest" status={c.status} />
              <span className="text-ink-muted">sent on {formatDate(c.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export async function ContributeScreen({
  id,
  searchParams,
}: {
  id: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await requireFork(id);
  const { actor, repository, fork, role, organisation } = context;
  const source = fork.repository;
  const sent = param(params, 'sent');
  const confirmation = sent ? (
    <Confirmation>
      {TERMS.contribution.label} #{sent} is sent to{' '}
      <span data-user-content>{source?.name ?? 'the source'}</span>. Its author reviews it.{' '}
      <Link
        href={collaborationPaths.changeRequest(fork.forkOf.repositoryId, sent)}
        className="text-accent underline underline-offset-2"
      >
        Open it
      </Link>
    </Confirmation>
  ) : null;

  let main;
  if (!source || !fork.currentRelease)
    main = (
      <EmptyState
        title="The original is no longer available"
        explanation="Your organisation can no longer see the repository this fork came from, so nothing can be sent to it."
      />
    );
  else if (!source.acceptsContributions)
    main = (
      <EmptyState
        title={`The author does not accept ${TERMS.contribution.plural.toLowerCase()}`}
        explanation={`The author of ${source.name} has not turned on contributions, so changes cannot be offered back.`}
      />
    );
  else {
    const { candidates, types } = await candidatesOf(context, fork.currentRelease.commitId);
    const offered = candidates.filter((c) => !c.companyPrivate);
    const kept = candidates.filter((c) => c.companyPrivate);
    const selected = all(params, 'entry').filter((e) => offered.some((c) => c.entryId === e));
    const canSend =
      repository.status === 'active' &&
      roleAllows(role, 'contributionCreate') &&
      roleAllows(role, 'crCreate');

    let preview: ContributionPreview | null = null;
    let problem = null;
    if (selected.length > 0)
      try {
        preview = await previewContribution(appDatabase(), actor, {
          repositoryId: repository.id,
          entryIds: selected,
        });
      } catch (error) {
        if (!(error instanceof PlaybookError)) throw error;
        problem = toPlaybookErrorShape(error);
      }
    const ctx: ValueContext = { ...(await valueContext(actor)) };
    const titles = new Map(candidates.map((c) => [c.entryId, c.title]));

    main = (
      <div className="space-y-6">
        <p className="text-sm text-ink-muted">
          Contributions are licensed to the author under this repository&rsquo;s licence (
          {licenceLabel(source.licence)}).
        </p>
        {candidates.length === 0 ? (
          <EmptyState
            title="Nothing to offer yet"
            explanation={`Your fork has the same content as ${releaseName(fork.currentRelease.version).toLowerCase()} of the source. Change it in a draft first.`}
          />
        ) : (
          <Panel className="space-y-4">
            <form method="get" className="space-y-4">
              <fieldset className="space-y-2">
                <legend className="text-base font-medium text-ink">
                  Changes you can offer, since{' '}
                  {releaseName(fork.currentRelease.version).toLowerCase()}
                </legend>
                {offered.length === 0 ? (
                  <p className="text-sm text-ink-muted">
                    Only company information changed, and that is never sent.
                  </p>
                ) : (
                  <ul className="space-y-1.5">
                    {offered.map((c) => (
                      <li key={c.entryId} className="flex flex-wrap items-center gap-2">
                        <Checkbox
                          id={`offer-${c.entryId}`}
                          name="entry"
                          value={c.entryId}
                          defaultChecked={selected.includes(c.entryId)}
                          label={
                            <>
                              <span data-user-content>{c.title}</span>{' '}
                              <span className="text-sm text-ink-muted">
                                ({c.typeLabel.toLowerCase()},{' '}
                                {CHANGE_LABELS[c.change].toLowerCase()})
                              </span>
                            </>
                          }
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </fieldset>
              {kept.length > 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-ink">
                    Stays in {organisation.name}, never sent
                  </p>
                  <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-muted">
                    {kept.map((c) => (
                      <li key={c.entryId}>
                        <span data-user-content>{c.title}</span> ({c.typeLabel.toLowerCase()})
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {offered.length > 0 ? <Button type="submit">Preview what will be sent</Button> : null}
            </form>
          </Panel>
        )}
        {problem ? <ErrorMessage error={problem} /> : null}
        {preview ? (
          <Panel className="space-y-6">
            <Preview
              preview={preview}
              types={types}
              ctx={ctx}
              titles={titles}
              sourceName={source.name}
            />
            {preview.canSend && canSend ? (
              <SendContributionForm
                repositoryId={repository.id}
                entryIds={selected}
                contentId={preview.contentId}
                defaultTitle={contributionTitle(organisation.name)}
                sourceName={source.name}
              />
            ) : !canSend ? (
              <p className="text-sm text-ink-muted">
                Ask an editor, approver, admin or owner to send it.
              </p>
            ) : null}
          </Panel>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {confirmation}
      <Section
        title={
          source ? (
            <>
              Contribute to <span data-user-content>{source.name}</span>
            </>
          ) : (
            'Contribute to the source'
          )
        }
        description={TERMS.contribution.explanation}
      >
        {main}
      </Section>
      <PastContributions context={context} />
    </div>
  );
}
