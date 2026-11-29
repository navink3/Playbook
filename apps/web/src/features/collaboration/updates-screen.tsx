/**
 * Updates from source: where the fork came from, whether its source has a newer release, and a
 * preview of every change that release brings, with the company's own overlapping changes beside
 * them. The company takes or declines each change and chooses for each overlap; nothing in the
 * fork changes until it applies the update.
 */
import Link from 'next/link';
import { PlaybookError, TERMS, type Conflict, type EntryTypeDefinition } from '@playbook/contracts';
import {
  appDatabase,
  listEntries,
  listForkUpdates,
  previewUpdate,
  type ForkUpdatePreview,
} from '@playbook/core';
import {
  EmptyState,
  ErrorMessage,
  Panel,
  Section,
  formatDate,
  toPlaybookErrorShape,
} from '../../ui';
import type { ValueContext } from '../history/field-value';
import { CHANGE_LABELS, fieldDefinition, fieldKeyOf, typeLabel } from '../history/labels';
import { orderChanges } from '../history/comparison-view';
import { entryTypes, valueContext } from '../history/server';
import { overlapPlace } from '../repository/describe-value';
import { roleAllows } from '../repository/labels';
import { Confirmation, param } from '../repository/screens';
import { nameOf, peopleNames } from '../repository/server';
import { EntryFields, FieldChanges, OverlapSide } from './entry-fields';
import { decisionsSentence, editableOverlap, releaseName } from './labels';
import type { OverlapView } from './overlap-choice';
import { releaseNumbers, requireFork, type ForkContext } from './server';
import { UpdateForm, type IncomingView } from './update-form';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

interface Snapshot {
  typeId: string;
  title: string;
  data: Record<string, unknown>;
}

function byId(entries: readonly (Snapshot & { id: string })[]): Map<string, Snapshot> {
  return new Map(entries.map((e) => [e.id, e]));
}

function titleIn(entries: ReadonlyMap<string, Snapshot>) {
  return (entryId: string) => entries.get(entryId)?.title || undefined;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** One overlap, with both versions laid out and whether a hand-written value fits. */
export function overlapView(
  conflict: Conflict,
  title: string,
  type: EntryTypeDefinition | undefined,
  ours: ValueContext,
  theirs: ValueContext,
): OverlapView {
  const field = conflict.fieldPath
    ? fieldDefinition(type, fieldKeyOf(conflict.fieldPath))
    : undefined;
  return {
    id: conflict.id,
    entryId: conflict.entryId,
    where: overlapPlace(conflict, title, type),
    ours: (
      <OverlapSide type={type} fieldPath={conflict.fieldPath} value={conflict.ours} ctx={ours} />
    ),
    theirs: (
      <OverlapSide
        type={type}
        fieldPath={conflict.fieldPath}
        value={conflict.theirs}
        ctx={theirs}
      />
    ),
    editable: editableOverlap(conflict, field?.kind, field?.many === true),
    editDefault: textOf(conflict.ours) || textOf(conflict.theirs),
  };
}

async function previewView(context: ForkContext, preview: ForkUpdatePreview) {
  const db = appDatabase();
  const { actor, repository, fork } = context;
  const sourceId = fork.forkOf.repositoryId;
  const [base, ours, theirs] = await Promise.all([
    listEntries(db, actor, { repositoryId: repository.id, at: preview.baseCommitId }),
    listEntries(db, actor, { repositoryId: repository.id, at: preview.forkVersionId }),
    listEntries(db, actor, { repositoryId: sourceId, at: preview.toRelease.version }),
  ]);
  const baseEntries = byId(base.entries);
  const ourEntries = byId(ours.entries);
  const theirEntries = byId(theirs.entries);
  const [types, values] = await Promise.all([
    entryTypes(
      actor,
      preview.incoming.map((c) => c.typeId),
    ),
    valueContext(actor),
  ]);
  const before: ValueContext = { ...values, entryTitle: titleIn(baseEntries) };
  const after: ValueContext = { ...values, entryTitle: titleIn(theirEntries) };
  const yours: ValueContext = { ...values, entryTitle: titleIn(ourEntries) };
  const from = releaseName(preview.fromRelease.version);
  const to = releaseName(preview.toRelease.version);

  const incoming: IncomingView[] = orderChanges(types, preview.incoming).map((change) => {
    const type = types.get(change.typeId);
    const label = typeLabel(types, change.typeId);
    const title = change.title || `Untitled ${label.toLowerCase()}`;
    const body =
      change.change === 'changed' ? (
        <FieldChanges
          type={type}
          fields={change.fields}
          beforeLabel={`In ${from.toLowerCase()}`}
          afterLabel={`In ${to.toLowerCase()}`}
          before={before}
          after={after}
        />
      ) : change.change === 'added' ? (
        <div className="space-y-2">
          <p className="text-sm text-ink-muted">The author added this entry in {to}.</p>
          <EntryFields type={type} data={theirEntries.get(change.entryId)?.data} ctx={after} />
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-ink-muted">The author removed this entry in {to}.</p>
          <EntryFields type={type} data={baseEntries.get(change.entryId)?.data} ctx={before} />
        </div>
      );
    return {
      entryId: change.entryId,
      title,
      typeLabel: label,
      change: change.change,
      changeLabel: CHANGE_LABELS[change.change],
      body,
      overlaps: preview.conflicts
        .filter((c) => c.entryId === change.entryId)
        .map((c) => overlapView(c, title, type, yours, after)),
    };
  });
  return { incoming, from, to };
}

async function UpdateHistory({ context }: { context: ForkContext }) {
  const { actor, repository, fork } = context;
  const [updates, numbers, names] = await Promise.all([
    listForkUpdates(appDatabase(), actor, { repositoryId: repository.id }),
    fork.accessRevoked
      ? Promise.resolve(new Map<string, string>())
      : releaseNumbers(context, fork.forkOf.repositoryId),
    peopleNames(actor),
  ]);
  const applied = updates.filter((u) => u.status === 'applied');
  const release = (id: string) => {
    const n = numbers.get(id);
    return n ? releaseName(n) : 'a release';
  };
  return (
    <Section title="Updates taken" description="Every update applied to this fork, newest first.">
      {applied.length === 0 ? (
        <p className="text-sm text-ink-muted">No updates taken yet.</p>
      ) : (
        <ul
          aria-label="Updates taken"
          className="divide-y divide-line rounded-lg border border-line bg-surface"
        >
          {applied.map((u) => (
            <li key={u.id} className="space-y-0.5 px-4 py-2.5 text-sm">
              <p className="font-medium text-ink">
                From {release(u.fromReleaseId).toLowerCase()} to{' '}
                {release(u.toReleaseId).toLowerCase()}
              </p>
              <p className="text-ink-muted">
                {decisionsSentence(u.decisions)} Applied by{' '}
                {nameOf(names, { kind: 'user', id: u.createdBy, orgId: actor.orgId }, false)}
                {u.appliedAt ? ` on ${formatDate(u.appliedAt)}` : ''}.
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

export async function UpdatesScreen({
  id,
  searchParams,
}: {
  id: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await requireFork(id);
  const { actor, repository, fork, role } = context;
  const applied = param(params, 'applied');
  const confirmation = applied ? (
    <Confirmation>
      {releaseName(applied)} is now in your fork: you took {param(params, 'taken') || '0'} and kept
      your version for {param(params, 'kept') || '0'}.
    </Confirmation>
  ) : null;

  let main;
  if (fork.accessRevoked)
    main = (
      <EmptyState
        title="The original is no longer available"
        explanation="Your organisation can no longer see the repository this fork came from. Your fork keeps its current version, and no further updates are offered."
      />
    );
  else if (!fork.updateAvailable)
    main = (
      <EmptyState
        title="Your fork is up to date"
        explanation={`It has ${fork.currentRelease ? releaseName(fork.currentRelease.version).toLowerCase() : 'the latest release'}, the newest release of the source. When the author publishes a new one, it appears here.`}
      />
    );
  else {
    const chosen = param(params, 'to');
    const toReleaseId = fork.newerReleases.some((r) => r.id === chosen) ? chosen : undefined;
    let preview: ForkUpdatePreview | null = null;
    let problem = null;
    try {
      preview = await previewUpdate(appDatabase(), actor, {
        repositoryId: repository.id,
        ...(toReleaseId ? { toReleaseId } : {}),
      });
    } catch (error) {
      if (!(error instanceof PlaybookError)) throw error;
      problem = toPlaybookErrorShape(error);
    }
    if (!preview) main = problem ? <ErrorMessage error={problem} /> : null;
    else {
      const view = await previewView(context, preview);
      const others = fork.newerReleases.filter((r) => r.id !== preview.toRelease.id);
      main = (
        <div className="space-y-6">
          <Panel className="space-y-3">
            <p className="text-base text-ink">
              {view.to} of the source is available. Your fork has {view.from.toLowerCase()}.{' '}
              {preview.incoming.length}{' '}
              {preview.incoming.length === 1 ? 'change comes' : 'changes come'} with it
              {preview.conflicts.length > 0
                ? `, and ${preview.conflicts.length} ${preview.conflicts.length === 1 ? 'overlaps a change' : 'overlap changes'} your company made`
                : ''}
              .
            </p>
            <ul aria-label="Summary of incoming changes" className="list-disc space-y-1 pl-5">
              {preview.summary.map((line, i) => (
                <li key={i}>{line}</li>
              ))}
            </ul>
            {others.length > 0 ? (
              <p className="text-sm text-ink-muted">
                Also available:{' '}
                {others.map((r, i) => (
                  <span key={r.id}>
                    {i > 0 ? ', ' : ''}
                    <Link
                      href={`/repositories/${repository.id}/updates?to=${r.id}`}
                      className="text-accent underline underline-offset-2"
                    >
                      take {releaseName(r.version).toLowerCase()} instead
                    </Link>
                  </span>
                ))}
                .
              </p>
            ) : null}
          </Panel>
          {!roleAllows(role, 'forkUpdate') ? (
            <p className="text-sm text-ink-muted">
              You can read this update. Ask an editor, approver, admin or owner to apply it.
            </p>
          ) : null}
          <UpdateForm
            repositoryId={repository.id}
            updateId={preview.updateId}
            expectedVersionId={preview.forkVersionId}
            incoming={view.incoming}
            releaseLabel={view.to}
            canApply={roleAllows(role, 'forkUpdate') && repository.status === 'active'}
          />
        </div>
      );
    }
  }

  return (
    <div className="space-y-8">
      {confirmation}
      <Section title={TERMS.update.plural} description={TERMS.update.explanation}>
        {main}
      </Section>
      <UpdateHistory context={context} />
    </div>
  );
}
