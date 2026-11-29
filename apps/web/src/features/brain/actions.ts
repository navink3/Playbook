'use server';

/**
 * Server actions for the Company Brain screens. A fact is written through core/brain
 * (putBrainEntry, confirmBrainEntry), which checks its type, links, basis and sources, into a
 * draft of its own; the action then saves that draft as a version and applies it, so a person's
 * change takes effect at once. Every check of what the person may do is made by the services.
 */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import {
  PlaybookError,
  validationError,
  type Actor,
  type Basis,
  type FileValue,
  type PlaybookErrorShape,
  type SourceRef,
} from '@playbook/contracts';
import {
  BRAIN_PROFILE_TYPE,
  appDatabase,
  checkBrainEntry,
  confirmBrainEntry,
  createDraft,
  deleteDraft,
  ensureBrain,
  getEntry,
  publishDraft,
  putBrainEntry,
  removeDraftEntry,
  saveVersion,
  updateOrganization,
  uploadFile,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { roleAllows } from '../repository/labels';
import {
  connectorSourceFrom,
  datasetSourceFrom,
  documentSourceFrom,
  externalSourceFrom,
  isBrainBasis,
} from './labels';

type Database = ReturnType<typeof appDatabase>;

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function optional(form: FormData, name: string): string | undefined {
  const value = text(form, name).trim();
  return value ? value : undefined;
}

function failed(error: unknown): { error: PlaybookErrorShape } {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

/** The entry's data, sent by the editor as text. */
function dataFrom(form: FormData): Record<string, unknown> {
  try {
    const value: unknown = JSON.parse(text(form, 'data') || '{}');
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch {
    // reported below
  }
  throw validationError([
    { field: '/entry/data', code: 'invalid', message: 'The form could not be read. Try again.' },
  ]);
}

/** A short description of a change, for the version's "what changed". */
function describe(change: string, title: string): string {
  const what = title.trim() ? `"${title.trim().slice(0, 150)}"` : 'a fact';
  return `${change === 'added' ? 'Added' : 'Changed'} ${what} in the Company Brain`;
}

/**
 * Saves a draft of the Company Brain as a version and applies it, then closes the draft. If
 * anything fails, the draft is removed, so no half-made change is left behind.
 */
async function applyDraft(
  db: Database,
  actor: Actor,
  repositoryId: string,
  draftId: string,
  message: string,
): Promise<void> {
  try {
    await saveVersion(db, actor, { repositoryId, draftId, message });
    await publishDraft(db, actor, { repositoryId, draftId });
  } catch (error) {
    await deleteDraft(db, actor, { repositoryId, draftId }).catch(() => undefined);
    throw error;
  }
  await deleteDraft(db, actor, { repositoryId, draftId });
}

/** The sources of an existing fact the person chose to keep, read from the fact itself. */
async function keptSources(
  db: Database,
  actor: Actor,
  repositoryId: string,
  entryId: string,
  keep: readonly FormDataEntryValue[],
): Promise<SourceRef[]> {
  const entry = await getEntry(db, actor, { repositoryId, entryId });
  const chosen = new Set(keep.filter((v): v is string => typeof v === 'string').map(Number));
  return (entry.provenance?.sources ?? []).filter((_, i) => chosen.has(i));
}

/** A document chosen in the form, if one was. */
function documentFrom(form: FormData): File | undefined {
  const value = form.get('document');
  return value instanceof File && value.size > 0 && value.name ? value : undefined;
}

/** Problems with the document belong beside the document field. */
function asDocumentProblem(error: unknown): unknown {
  if (!(error instanceof PlaybookError) || error.code === 'INTERNAL') return error;
  return new PlaybookError(error.code, {
    message: error.message,
    field: '/document',
    ...(error.details ? { details: error.details } : {}),
  });
}

export interface BrainEntryResult {
  error?: PlaybookErrorShape;
  entryId?: string;
  /** The fact was saved exactly as it was: nothing changed. */
  unchanged?: boolean;
}

/**
 * Adds or changes a Company Brain fact and applies it. The form sends the entry's type and data,
 * the basis, and the sources chosen: existing sources to keep, "stated by me", a document to
 * upload, a dataset, a connected app and an outside publication.
 */
export async function saveBrainEntryAction(form: FormData): Promise<BrainEntryResult> {
  const { actor, person, organisation } = await requireOrganisation('/company');
  const db = appDatabase();
  let entryId: string;
  try {
    const typeId = text(form, 'typeId');
    const existingId = optional(form, 'entryId');
    const data = dataFrom(form);
    const brain = await ensureBrain(db, actor);
    const now = new Date().toISOString();

    const sources: SourceRef[] = existingId
      ? await keptSources(db, actor, brain.id, existingId, form.getAll('keep'))
      : [];
    if (form.get('statedByMe') === 'on')
      sources.push({ kind: 'person', userId: person.userId, statedAt: now });
    const uploadedDocument = documentSourceFrom(text(form, 'uploadedDocument'));
    if (uploadedDocument) sources.push(uploadedDocument);
    const dataset = datasetSourceFrom(text(form, 'dataset'));
    if (dataset) sources.push(dataset);
    const connector = connectorSourceFrom(text(form, 'connection'), now);
    if (connector) sources.push(connector);
    const external = externalSourceFrom(text(form, 'externalTitle'), text(form, 'externalUrl'));
    if (external) sources.push(external);

    const basis = text(form, 'basis');
    const provenance = (all: SourceRef[]) => ({
      ...(isBrainBasis(basis) ? { basis: basis as Basis } : {}),
      sources: all,
    });
    const input = {
      ...(existingId ? { entryId: existingId } : {}),
      entry: { typeId, data },
    };

    const document = documentFrom(form);
    if (document) {
      // Check everything else first, so a document is never stored for a fact that cannot be saved.
      const placeholder: SourceRef = { kind: 'person', userId: person.userId, statedAt: now };
      await checkBrainEntry(db, actor, {
        ...input,
        provenance: provenance([...sources, placeholder]),
      });
      try {
        const uploaded = await uploadFile(db, actor, {
          fileName: document.name,
          bytes: new Uint8Array(await document.arrayBuffer()),
        });
        sources.push({ kind: 'file', fileId: uploaded.id });
      } catch (error) {
        throw asDocumentProblem(error);
      }
    }

    const put = await putBrainEntry(db, actor, { ...input, provenance: provenance(sources) });
    entryId = put.entryId;
    if (put.change === 'unchanged') {
      await deleteDraft(db, actor, { repositoryId: put.repositoryId, draftId: put.draftId });
      return { entryId, unchanged: true };
    }
    await applyDraft(
      db,
      actor,
      put.repositoryId,
      put.draftId,
      describe(put.change, put.entry.title),
    );

    // Setting up the company also sets the organisation's industry, which industry knowledge
    // is matched on, when the person may change the organisation.
    const industry = data.industry;
    if (
      form.get('setup') === 'on' &&
      typeId === BRAIN_PROFILE_TYPE &&
      typeof industry === 'string' &&
      industry &&
      roleAllows(organisation.role, 'orgUpdate')
    )
      await updateOrganization(db, actor, {
        organizationId: organisation.id,
        industryCode: industry,
      });
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/company', 'layout');
  revalidatePath('/settings');
  return { entryId };
}

/**
 * Confirms an assumption as a verified fact, stated now by the person confirming it, without
 * changing what it says. Its other sources are kept.
 */
export async function confirmBrainEntryAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const entryId = text(form, 'entryId');
  const { actor, person } = await requireOrganisation(`/company/entries/${entryId}`);
  const db = appDatabase();
  try {
    const brain = await ensureBrain(db, actor);
    const entry = await getEntry(db, actor, { repositoryId: brain.id, entryId });
    const others = (entry.provenance?.sources ?? []).filter(
      (s) => !(s.kind === 'person' && s.userId === person.userId),
    );
    const put = await confirmBrainEntry(db, actor, {
      entryId,
      provenance: {
        basis: 'verified-fact',
        sources: [
          ...others,
          { kind: 'person', userId: person.userId, statedAt: new Date().toISOString() },
        ],
      },
    });
    await applyDraft(
      db,
      actor,
      put.repositoryId,
      put.draftId,
      `Confirmed "${put.entry.title.slice(0, 150)}" as a verified fact`,
    );
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/company', 'layout');
  redirect(`/company/entries/${encodeURIComponent(entryId)}?saved=confirmed`);
}

/** Removes a fact from the Company Brain. A relationship that still points at it stops this. */
export async function removeBrainEntryAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const entryId = text(form, 'entryId');
  const { actor } = await requireOrganisation(`/company/entries/${entryId}`);
  const db = appDatabase();
  try {
    const brain = await ensureBrain(db, actor);
    const entry = await getEntry(db, actor, { repositoryId: brain.id, entryId });
    const draft = await createDraft(db, actor, {
      repositoryId: brain.id,
      title: 'Removing a fact',
    });
    try {
      await removeDraftEntry(db, actor, { repositoryId: brain.id, draftId: draft.id, entryId });
    } catch (error) {
      await deleteDraft(db, actor, { repositoryId: brain.id, draftId: draft.id }).catch(
        () => undefined,
      );
      throw error;
    }
    await applyDraft(
      db,
      actor,
      brain.id,
      draft.id,
      `Removed "${entry.title.slice(0, 150)}" from the Company Brain`,
    );
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/company', 'layout');
  redirect('/company?removed=1');
}

export interface DocumentUploadResult {
  error?: PlaybookErrorShape;
  file?: FileValue;
}

/** Uploads a document for a file field of a fact (such as a fact's evidence). */
export async function uploadDocumentAction(form: FormData): Promise<DocumentUploadResult> {
  const { actor } = await requireOrganisation('/company');
  try {
    const document = documentFrom(form);
    if (!document)
      throw validationError([
        { field: '/document', code: 'required', message: 'Choose a document to upload.' },
      ]);
    const uploaded = await uploadFile(appDatabase(), actor, {
      fileName: document.name,
      bytes: new Uint8Array(await document.arrayBuffer()),
    });
    return { file: { fileId: uploaded.id, name: uploaded.name, mediaType: uploaded.mediaType } };
  } catch (error) {
    return failed(asDocumentProblem(error));
  }
}
