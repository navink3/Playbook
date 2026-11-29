'use server';

/**
 * Server actions for the capture screens. Each resolves the actor and calls core/authoring (and,
 * for uploads, core/files). Every check of what the person may do is made by the services.
 */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { validationError, type PlaybookErrorShape } from '@playbook/contracts';
import {
  acceptCitedItems,
  addCaptureMaterial,
  answerCaptureQuestion,
  appDatabase,
  createCaptureSession,
  createDraftFromProposal,
  decideProposalItem,
  extractProposals,
  uploadFile,
  writeProposalItem,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';
import { capturePaths } from './server';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): { error: PlaybookErrorShape } {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

function refresh(repositoryId: string): void {
  revalidatePath(capturePaths.capture(repositoryId), 'layout');
}

/** Starts an interview and opens it. */
export async function startCaptureAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const { actor } = await requireOrganisation(capturePaths.capture(repositoryId));
  let sessionId: string;
  try {
    sessionId = (await createCaptureSession(appDatabase(), actor, { repositoryId })).id;
  } catch (error) {
    return failed(error);
  }
  refresh(repositoryId);
  redirect(capturePaths.interview(repositoryId, sessionId));
}

/** Saves an answer to one question. */
export async function answerAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const sessionId = text(form, 'sessionId');
  const { actor } = await requireOrganisation(capturePaths.interview(repositoryId, sessionId));
  try {
    await answerCaptureQuestion(appDatabase(), actor, {
      sessionId,
      questionKey: text(form, 'questionKey'),
      answer: text(form, 'answer'),
    });
  } catch (error) {
    return failed(error);
  }
  refresh(repositoryId);
  return { done: 'Answer saved.', version: (previous.version ?? 0) + 1 };
}

/** Uploads a document and adds it to the interview's material. */
export async function addMaterialAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const sessionId = text(form, 'sessionId');
  const { actor } = await requireOrganisation(capturePaths.interview(repositoryId, sessionId));
  try {
    const value = form.get('file');
    if (!(value instanceof File) || value.size === 0 || !value.name)
      throw validationError([
        { field: '/file', code: 'required', message: 'Choose a document to add.' },
      ]);
    const db = appDatabase();
    const file = await uploadFile(db, actor, {
      repositoryId,
      fileName: value.name,
      bytes: new Uint8Array(await value.arrayBuffer()),
    });
    await addCaptureMaterial(db, actor, { sessionId, fileId: file.id });
  } catch (error) {
    const shape = failed(error);
    // A problem with the document itself is shown beside the file field.
    const issues = shape.error.details?.issues;
    if (issues?.length)
      shape.error = {
        ...shape.error,
        details: {
          ...shape.error.details,
          issues: issues.map((i) => (i.field === '/fileId' ? { ...i, field: '/file' } : i)),
        },
      };
    else if (shape.error.code !== 'INTERNAL') shape.error = { ...shape.error, field: '/file' };
    return shape;
  }
  refresh(repositoryId);
  return { done: 'Document added.', version: (previous.version ?? 0) + 1 };
}

/** Organises the material into proposed entries with AI, then opens the review. */
export async function extractAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const sessionId = text(form, 'sessionId');
  const { actor } = await requireOrganisation(capturePaths.interview(repositoryId, sessionId));
  try {
    await extractProposals(appDatabase(), actor, { sessionId });
  } catch (error) {
    return failed(error);
  }
  refresh(repositoryId);
  redirect(`${capturePaths.review(repositoryId, sessionId)}?organised=1`);
}

export interface ItemActionInput {
  repositoryId: string;
  sessionId: string;
  proposalId: string;
  itemId: string;
  decision: 'accepted' | 'edited' | 'rejected';
  data?: Record<string, unknown>;
}

/** The problems of an entry's data, with paths the entry form understands (without /data). */
function forForm(shape: PlaybookErrorShape): PlaybookErrorShape {
  const issues = shape.details?.issues;
  if (!issues) return shape;
  return {
    ...shape,
    ...(shape.field?.startsWith('/data') ? { field: shape.field.slice(5) } : {}),
    details: {
      ...shape.details,
      issues: issues.map((i) =>
        i.field.startsWith('/data') ? { ...i, field: i.field.slice('/data'.length) } : i,
      ),
    },
  };
}

/** Accepts, edits or rejects one proposed entry. */
export async function decideItemAction(
  input: ItemActionInput,
): Promise<{ error?: PlaybookErrorShape }> {
  const { actor } = await requireOrganisation(
    capturePaths.review(input.repositoryId, input.sessionId),
  );
  try {
    await decideProposalItem(appDatabase(), actor, {
      sessionId: input.sessionId,
      proposalId: input.proposalId,
      itemId: input.itemId,
      decision: input.decision,
      ...(input.data ? { data: input.data } : {}),
    });
  } catch (error) {
    return { error: forForm(failed(error).error) };
  }
  refresh(input.repositoryId);
  return {};
}

/** Accepts every pending entry that cites the material. */
export async function acceptCitedAction(previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const sessionId = text(form, 'sessionId');
  const { actor } = await requireOrganisation(capturePaths.review(repositoryId, sessionId));
  try {
    const proposal = await acceptCitedItems(appDatabase(), actor, {
      sessionId,
      proposalId: text(form, 'proposalId'),
    });
    const pending = proposal.items.filter((i) => i.cited && i.decision === 'pending').length;
    refresh(repositoryId);
    return {
      done:
        pending > 0
          ? `Accepted. ${pending} ${pending === 1 ? 'entry needs' : 'entries need'} editing before it can be accepted.`
          : 'Every entry from your material is accepted.',
      version: (previous.version ?? 0) + 1,
    };
  } catch (error) {
    return failed(error);
  }
}

/** Puts a proposal's accepted entries into the interview's draft and opens it. */
export async function draftAction(_previous: FormState, form: FormData): Promise<FormState> {
  const repositoryId = text(form, 'repositoryId');
  const sessionId = text(form, 'sessionId');
  const { actor } = await requireOrganisation(capturePaths.review(repositoryId, sessionId));
  let draftId: string;
  try {
    draftId = (
      await createDraftFromProposal(appDatabase(), actor, {
        sessionId,
        proposalId: text(form, 'proposalId'),
      })
    ).id;
  } catch (error) {
    return failed(error);
  }
  refresh(repositoryId);
  revalidatePath(capturePaths.draft(repositoryId, draftId));
  redirect(`${capturePaths.draft(repositoryId, draftId)}?saved=added`);
}

export interface WriteEntryInput {
  repositoryId: string;
  sessionId: string;
  questionKey: string;
  typeId: string;
  data: Record<string, unknown>;
  answerIds: string[];
}

/**
 * Adds an entry written by hand beside the answers, and puts it into the interview's draft.
 * Returns the draft, so the screen can link to it.
 */
export async function writeEntryAction(
  input: WriteEntryInput,
): Promise<{ error?: PlaybookErrorShape; draftId?: string }> {
  const { actor } = await requireOrganisation(
    capturePaths.review(input.repositoryId, input.sessionId),
  );
  const db = appDatabase();
  try {
    const proposal = await writeProposalItem(db, actor, {
      sessionId: input.sessionId,
      typeId: input.typeId,
      data: input.data,
      answerIds: input.answerIds,
    });
    const draft = await createDraftFromProposal(db, actor, {
      sessionId: input.sessionId,
      proposalId: proposal.id,
    });
    refresh(input.repositoryId);
    revalidatePath(capturePaths.draft(input.repositoryId, draft.id));
    return { draftId: draft.id };
  } catch (error) {
    return { error: forForm(failed(error).error) };
  }
}
