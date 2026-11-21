/**
 * One entry, read only: its content, who wrote it and who changed it since, what it rests on,
 * and where to edit it.
 */
import Link from 'next/link';
import type { ResolvedSource } from '@hub/contracts';
import { appDatabase, getEntry, listDrafts, listEntries, type EntryDetails } from '@hub/core';
import { AuthorLine, ButtonLink, EntryView, Panel, Section } from '../../ui';
import { roleAllows } from './labels';
import { StartDraftForm } from './repository-forms';
import { entryTitle, param, repositoryHref } from './screens';
import { catalogue, entryType, nameOf, orNotFound, peopleNames, repositoryContext } from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Sources this screen can show without looking anything up: outside material, as written. Other
 * sources are shown on the screens that resolve them for the reader.
 */
function outsideSources(entry: EntryDetails): ResolvedSource[] | undefined {
  const sources = entry.provenance?.sources ?? [];
  if (sources.some((s) => s.kind !== 'external')) return undefined;
  return sources.flatMap((s) =>
    s.kind === 'external'
      ? [
          {
            source: s,
            label: s.title,
            accessible: true,
            ...(s.url && /^https?:\/\//i.test(s.url) ? { href: s.url } : {}),
          },
        ]
      : [],
  );
}

/** The entry's fields when its kind is not known to this screen. */
function PlainFields({ data }: { data: Record<string, unknown> }) {
  return (
    <dl className="space-y-2 text-base">
      {Object.entries(data).map(([key, value]) => (
        <div key={key}>
          <dt className="font-medium text-ink">{key}</dt>
          <dd className="whitespace-pre-wrap text-ink-muted" data-user-content>
            {typeof value === 'string' ? value : String(JSON.stringify(value))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export async function EntryScreen({
  id,
  entryId,
  searchParams,
}: {
  id: string;
  entryId: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await repositoryContext(id);
  const { repository, actor, person, role, outsider } = context;
  const db = appDatabase();
  const at = param(params, 'at') || undefined;
  const input = { repositoryId: repository.id, ...(at ? { at } : {}) };
  const [entry, listing, drafts, names] = await Promise.all([
    orNotFound(getEntry(db, actor, { ...input, entryId })),
    orNotFound(listEntries(db, actor, input)),
    outsider ? Promise.resolve([]) : listDrafts(db, actor, { repositoryId: repository.id }),
    outsider ? Promise.resolve({}) : peopleNames(actor),
  ]);
  const { units, industries } = catalogue();
  const type = entryType(entry.typeId);
  const base = repositoryHref(repository.id);
  const titles = Object.fromEntries(listing.entries.map((e) => [e.id, entryTitle(e)]));
  const actorName = (a: Parameters<typeof nameOf>[1]) => nameOf(names, a, outsider);
  const canEdit =
    !outsider &&
    repository.status === 'active' &&
    roleAllows(role, 'draftCreate') &&
    roleAllows(role, 'draftEdit');
  const ownDrafts = drafts.filter((d) => d.ownerUserId === person.userId);
  const sources = outsideSources(entry);

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-w-0 space-y-4">
        <p className="text-sm">
          <Link href={base} className="text-accent">
            Back to the contents
          </Link>
          {listing.release && at ? (
            <span className="text-ink-muted"> · as in release {listing.release.version}</span>
          ) : null}
        </p>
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
              {...(sources ? { sources } : {})}
              actorName={actorName}
              referenceLabel={(v) => titles[v.entryId]}
              referenceHref={(v) =>
                titles[v.entryId]
                  ? `${base}/entries/${encodeURIComponent(v.entryId)}${at ? `?at=${encodeURIComponent(at)}` : ''}`
                  : undefined
              }
            />
          ) : (
            <div className="space-y-3">
              <h2 className="text-xl font-semibold text-ink" data-user-content>
                {entryTitle(entry)}
              </h2>
              {entry.authorship ? (
                <AuthorLine authorship={entry.authorship} actorName={actorName} />
              ) : null}
              <PlainFields data={entry.data} />
            </div>
          )}
        </Panel>
      </div>
      <aside className="space-y-8" aria-label="About this entry">
        {canEdit ? (
          <Section title="Change this entry" description="Changes are made in a draft first.">
            <div className="space-y-2">
              {ownDrafts.map((d) => (
                <ButtonLink
                  key={d.id}
                  href={`${base}/drafts/${d.id}?entry=${encodeURIComponent(entry.id)}`}
                  className="w-full justify-start"
                >
                  <span className="truncate">
                    Edit in <span data-user-content>{d.title || 'your untitled draft'}</span>
                  </span>
                </ButtonLink>
              ))}
              <StartDraftForm
                repositoryId={repository.id}
                entryId={entry.id}
                label="Edit in a new draft"
                variant={ownDrafts.length > 0 ? 'secondary' : 'primary'}
              />
            </div>
          </Section>
        ) : null}
        <Section title="History">
          <Link
            href={`${base}/entries/${encodeURIComponent(entry.id)}/history`}
            className="text-sm text-accent"
          >
            See how this entry changed
          </Link>
        </Section>
      </aside>
    </div>
  );
}
