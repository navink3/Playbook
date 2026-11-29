/**
 * The draft screen: a person's working copy. It lists every entry as it stands in the draft
 * with its unsaved changes, adds, edits and removes entries, saves a version with a description
 * of what changed, and publishes the draft to the repository.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { TERMS, type EntryTypeDefinition } from '@playbook/contracts';
import {
  appDatabase,
  getDraft,
  previewPublishDraft,
  type DraftPreview,
  type DraftWithEntries,
} from '@playbook/core';
import {
  Badge,
  Button,
  ButtonLink,
  EmptyState,
  ErrorMessage,
  Panel,
  Section,
  Select,
} from '../../ui';
import { CHANGE_LABELS, editsAnyDraft, roleAllows } from './labels';
import { describeValue, overlapPlace } from './describe-value';
import {
  DiscardDraftForm,
  EntryChangeForm,
  PublishDraftForm,
  SaveVersionForm,
  type OverlapChoice,
} from './draft-forms';
import { AskForReview } from '../collaboration/ask-for-review';
import { EntryEditor, type ReferenceOption } from './entry-editor';
import { Confirmation, entryTitle, groupByType, param, repositoryHref } from './screens';
import {
  catalogue,
  entryType,
  nameOf,
  orNotFound,
  peopleNames,
  repositoryContext,
  requireUuid,
  typesFor,
  writableTypes,
  type Catalogue,
  type RepositoryContext,
} from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const SAVED_MESSAGES: Record<string, string> = {
  added: 'Entry added to your draft. Save a version when you are ready.',
  changed: 'Entry changed in your draft. Save a version when you are ready.',
  unchanged: 'No changes: the entry is the same as in the last saved version.',
};

function referenceOptions(
  draft: DraftWithEntries,
  types: readonly EntryTypeDefinition[],
): ReferenceOption[] {
  return draft.entries.map((e) => ({
    id: e.id,
    typeId: e.typeId,
    typeLabel: entryType(types, e.typeId)?.label ?? 'Entry',
    title: entryTitle(e),
  }));
}

/** Writing one entry: a new one of a chosen type, or an existing one. */
function EditorView({
  context,
  catalogue: { units, industries, types: offered },
  types,
  draft,
  entryId,
  addTypeId,
}: {
  context: RepositoryContext;
  catalogue: Catalogue;
  /** Every type the draft's entries use, offered or not. */
  types: readonly EntryTypeDefinition[];
  draft: DraftWithEntries;
  entryId: string;
  addTypeId: string;
}) {
  const repositoryId = context.repository.id;
  const draftHref = repositoryHref(repositoryId, `/drafts/${draft.id}`);
  const existing = entryId ? draft.entries.find((e) => e.id === entryId) : undefined;
  if (entryId && !existing) notFound();
  const typeId = existing?.typeId ?? addTypeId;
  const allowed = writableTypes(offered, context.repository.kind, context.repository.visibility);
  const type = entryType(types, typeId);
  if (!type || (!existing && !allowed.some((t) => t.id === typeId)))
    return (
      <Panel className="space-y-3">
        <p className="text-base text-ink">
          {existing
            ? 'This kind of entry cannot be edited on this screen yet.'
            : 'This kind of entry cannot be added to this repository.'}
        </p>
        <ButtonLink href={draftHref}>Back to the draft</ButtonLink>
      </Panel>
    );
  return (
    <Section
      title={existing ? `Edit: ${entryTitle(existing)}` : `New ${type.label.toLowerCase()}`}
      description={type.description}
    >
      <Panel>
        <EntryEditor
          repositoryId={repositoryId}
          draftId={draft.id}
          {...(existing ? { entryId: existing.id, defaultValue: existing.data } : {})}
          type={type}
          units={units}
          industries={industries}
          references={referenceOptions(draft, types)}
          draftHref={draftHref}
        />
      </Panel>
    </Section>
  );
}

function AddEntry({
  context,
  offered,
  draft,
}: {
  context: RepositoryContext;
  offered: readonly EntryTypeDefinition[];
  draft: DraftWithEntries;
}) {
  const present = new Set(draft.entries.map((e) => e.typeId));
  const types = writableTypes(
    offered,
    context.repository.kind,
    context.repository.visibility,
  ).filter((t) => !(t.singleton && present.has(t.id)));
  const knowledge = types.filter((t) => !t.companyPrivate);
  const company = types.filter((t) => t.companyPrivate);
  return (
    <form method="get" className="flex flex-wrap items-end gap-2">
      <div className="space-y-1">
        <label htmlFor="add-entry-type" className="block text-base font-medium text-ink">
          Kind of entry
        </label>
        <Select id="add-entry-type" name="add" className="w-72" required defaultValue="">
          <option value="" disabled>
            Choose…
          </option>
          <optgroup label="Knowledge">
            {knowledge.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </optgroup>
          {company.length > 0 ? (
            <optgroup label="Company information, which keeps this repository private for good">
              {company.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </optgroup>
          ) : null}
        </Select>
      </div>
      <Button type="submit">Add entry</Button>
    </form>
  );
}

function overlapsOf(
  preview: DraftPreview,
  draft: DraftWithEntries,
  types: readonly EntryTypeDefinition[],
): OverlapChoice[] {
  return preview.conflicts.map((c) => {
    const entry = draft.entries.find((e) => e.id === c.entryId);
    const title = entry ? entryTitle(entry) : 'An entry';
    return {
      id: c.id,
      where: overlapPlace(c, title, entry ? entryType(types, entry.typeId) : undefined),
      repositoryValue: describeValue(c.ours),
      draftValue: describeValue(c.theirs),
    };
  });
}

function Publish({
  context,
  draft,
  types,
  preview,
  canPublish,
  canEdit,
}: {
  context: RepositoryContext;
  draft: DraftWithEntries;
  types: readonly EntryTypeDefinition[];
  preview: DraftPreview;
  canPublish: boolean;
  canEdit: boolean;
}) {
  if (preview.hasUnsavedChanges)
    return (
      <p className="text-sm text-ink-muted">
        Save a version first. Only saved versions can be published.
      </p>
    );
  if (preview.changes.length === 0 && preview.conflicts.length === 0)
    return (
      <p className="text-sm text-ink-muted">
        Nothing to publish: the repository already has everything in this draft.
      </p>
    );
  return (
    <div className="space-y-4">
      <div>
        <p className="mb-1 text-sm font-medium text-ink">Publishing will:</p>
        <ul className="list-disc space-y-0.5 pl-5 text-sm text-ink-muted" data-user-content>
          {preview.summary.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      </div>
      {preview.reviewRequired ? (
        <>
          <ErrorMessage
            error={{
              code: 'REVIEW_REQUIRED',
              message: `Changes to this repository need a reviewed ${TERMS.changeRequest.label.toLowerCase()}. Ask for a review to publish this draft.`,
            }}
          />
          <AskForReview
            actor={context.actor}
            role={context.role}
            repositoryId={context.repository.id}
            draftId={draft.id}
            draftTitle={draft.title || 'Untitled draft'}
            canEdit={canEdit}
          />
        </>
      ) : canPublish ? (
        <PublishDraftForm
          repositoryId={context.repository.id}
          draftId={draft.id}
          expectedMainVersionId={preview.mainVersionId}
          overlaps={overlapsOf(preview, draft, types)}
        />
      ) : (
        <p className="text-sm text-ink-muted">Ask an editor, approver or admin to publish it.</p>
      )}
    </div>
  );
}

export async function DraftScreen({
  id,
  draftId,
  searchParams,
}: {
  id: string;
  draftId: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await repositoryContext(id);
  const { repository, actor, person, role, outsider } = context;
  if (outsider) notFound();
  const db = appDatabase();
  const input = { repositoryId: repository.id, draftId: requireUuid(draftId) };
  const [draft, preview, names] = await Promise.all([
    orNotFound(getDraft(db, actor, input)),
    orNotFound(previewPublishDraft(db, actor, input)),
    peopleNames(actor),
  ]);
  const [offered, types] = await Promise.all([
    catalogue(actor),
    typesFor(
      actor,
      draft.entries.map((e) => e.typeId),
    ),
  ]);
  const own = draft.ownerUserId === person.userId;
  const active = repository.status === 'active';
  const canEdit = active && (own ? roleAllows(role, 'draftEdit') : editsAnyDraft(role));
  const draftHref = repositoryHref(repository.id, `/drafts/${draft.id}`);
  const entryId = param(params, 'entry');
  const addTypeId = param(params, 'add');

  if (canEdit && (entryId || addTypeId))
    return (
      <EditorView
        context={context}
        catalogue={offered}
        types={types}
        draft={draft}
        entryId={entryId}
        addTypeId={addTypeId}
      />
    );

  const pendingById = new Map(draft.pendingChanges.map((p) => [p.entryId, p]));
  const removed = draft.pendingChanges.filter((p) => p.change === 'removed');
  const saved = SAVED_MESSAGES[param(params, 'saved')];
  const owner = draft.ownerUserId
    ? own
      ? 'you'
      : nameOf(names, { kind: 'user', id: draft.ownerUserId, orgId: actor.orgId }, false)
    : 'an AI agent';

  return (
    <div className="space-y-8">
      {saved ? <Confirmation>{saved}</Confirmation> : null}
      <Section
        title={
          <>
            {TERMS.draft.label}: <span data-user-content>{draft.title || 'Untitled draft'}</span>
          </>
        }
        description={`Started by ${owner}. ${TERMS.draft.explanation}`}
        actions={
          <Link href={repositoryHref(repository.id)} className="text-sm text-accent">
            Back to the repository
          </Link>
        }
      >
        {!canEdit ? (
          <p className="text-sm text-ink-muted">
            {active
              ? 'You can read this draft. Only the person who started it, or an admin, can change it.'
              : 'This repository is archived, so its drafts cannot be changed.'}
          </p>
        ) : null}
      </Section>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Section
          title={TERMS.entry.plural}
          description={`${draft.entries.length} ${draft.entries.length === 1 ? 'entry' : 'entries'} in this draft.`}
        >
          {canEdit ? (
            <Panel>
              <AddEntry context={context} offered={offered.types} draft={draft} />
            </Panel>
          ) : null}
          {draft.entries.length === 0 && removed.length === 0 ? (
            <EmptyState
              title="This draft has no entries yet"
              explanation="Choose a kind of entry above and write it. Each one is checked against its kind before it is kept."
            />
          ) : null}
          {groupByType(draft.entries, types).map((group) => (
            <section
              key={group.typeId}
              aria-labelledby={`draft-type-${group.typeId}`}
              className="space-y-2"
            >
              <h3 id={`draft-type-${group.typeId}`} className="text-base font-semibold text-ink">
                {group.type?.pluralLabel ?? 'Other entries'}
              </h3>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {group.entries.map((entry) => {
                  const change = pendingById.get(entry.id);
                  const title = entryTitle(entry);
                  return (
                    <li
                      key={entry.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="truncate font-medium text-ink" data-user-content>
                          {title}
                        </span>
                        {change ? (
                          <Badge tone={change.change === 'added' ? 'positive' : 'caution'}>
                            {CHANGE_LABELS[change.change]}, not saved
                          </Badge>
                        ) : null}
                      </div>
                      {canEdit ? (
                        <div className="flex items-center gap-1">
                          <ButtonLink
                            href={`${draftHref}?entry=${encodeURIComponent(entry.id)}`}
                            size="sm"
                            variant="quiet"
                            aria-label={`Edit: ${title}`}
                          >
                            Edit
                          </ButtonLink>
                          {change?.change === 'changed' ? (
                            <EntryChangeForm
                              repositoryId={repository.id}
                              draftId={draft.id}
                              entryId={entry.id}
                              title={title}
                              kind="undo"
                            />
                          ) : null}
                          <EntryChangeForm
                            repositoryId={repository.id}
                            draftId={draft.id}
                            entryId={entry.id}
                            title={title}
                            kind="remove"
                          />
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {removed.length > 0 ? (
            <section aria-labelledby="draft-removed" className="space-y-2">
              <h3 id="draft-removed" className="text-base font-semibold text-ink">
                Removed in this draft
              </h3>
              <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                {removed.map((p) => (
                  <li
                    key={p.entryId}
                    className="flex flex-wrap items-center justify-between gap-2 px-4 py-2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="text-ink-muted line-through" data-user-content>
                        {p.title || 'Untitled entry'}
                      </span>
                      <Badge tone="critical">{CHANGE_LABELS.removed}, not saved</Badge>
                    </div>
                    {canEdit ? (
                      <EntryChangeForm
                        repositoryId={repository.id}
                        draftId={draft.id}
                        entryId={p.entryId}
                        title={p.title || 'Untitled entry'}
                        kind="undo"
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </Section>

        <aside className="space-y-8" aria-label="Save and publish">
          {canEdit ? (
            <Section
              title="Save a version"
              description={
                draft.pendingChanges.length === 0
                  ? 'No unsaved changes.'
                  : `${draft.pendingChanges.length} unsaved ${draft.pendingChanges.length === 1 ? 'change' : 'changes'}.`
              }
            >
              <Panel>
                <SaveVersionForm
                  repositoryId={repository.id}
                  draftId={draft.id}
                  changes={draft.pendingChanges.length}
                />
              </Panel>
            </Section>
          ) : null}
          <Section
            title="Publish to the repository"
            description="Makes the saved versions of this draft the repository's content. Others outside your organisation see it once you publish a release."
          >
            <Panel>
              <Publish
                context={context}
                draft={draft}
                types={types}
                preview={preview}
                canPublish={active && roleAllows(role, 'versionSaveToMain')}
                canEdit={canEdit}
              />
            </Panel>
          </Section>
          {canEdit && roleAllows(role, 'draftDelete') ? (
            <Section title="Discard this draft">
              <DiscardDraftForm repositoryId={repository.id} draftId={draft.id} />
            </Section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
