'use server';

/**
 * Server actions for the data screens: check a spreadsheet's columns, upload it as a dataset,
 * and upload a new version of a dataset. Everything goes through core/datasets, which checks
 * the file and every row; a version with problems is kept with them, by row and column.
 */
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';
import { validationError, type PlaybookErrorShape } from '@playbook/contracts';
import {
  appDatabase,
  createDataset,
  previewDataset,
  uploadDatasetVersion,
  type DatasetColumn,
  type DatasetPreview,
} from '@playbook/core';
import { toPlaybookErrorShape } from '../../ui';
import type { FormState } from '../identity/form-state';
import { requireOrganisation } from '../identity/server';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value : '';
}

function failed(error: unknown): { error: PlaybookErrorShape } {
  const shape = toPlaybookErrorShape(error);
  if (shape.code === 'INTERNAL') console.error(error);
  return { error: shape };
}

/** The spreadsheet chosen in the form, or a problem beside the file field. */
async function spreadsheetFrom(form: FormData): Promise<{ fileName: string; bytes: Uint8Array }> {
  const value = form.get('file');
  if (!(value instanceof File) || value.size === 0 || !value.name)
    throw validationError([
      { field: '/file', code: 'required', message: 'Choose a spreadsheet to upload.' },
    ]);
  return { fileName: value.name, bytes: new Uint8Array(await value.arrayBuffer()) };
}

/** The columns the person checked, sent by the form as text. */
function columnsFrom(form: FormData): DatasetColumn[] | undefined {
  const raw = text(form, 'columns');
  if (!raw) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (Array.isArray(value)) return value as DatasetColumn[];
  } catch {
    // reported below
  }
  throw validationError([
    { field: '/columns', code: 'invalid', message: 'The columns could not be read. Try again.' },
  ]);
}

export interface PreviewState {
  error?: PlaybookErrorShape;
  preview?: DatasetPreview;
  /** Increases with every preview, so the column choices start again from the suggestion. */
  version?: number;
}

/** Reads a spreadsheet without storing it: its columns as suggested, and its first rows. */
export async function previewDatasetAction(
  previous: PreviewState,
  form: FormData,
): Promise<PreviewState> {
  const { actor } = await requireOrganisation('/data');
  try {
    const preview = await previewDataset(appDatabase(), actor, await spreadsheetFrom(form));
    return { preview, version: (previous.version ?? 0) + 1 };
  } catch (error) {
    return failed(error);
  }
}

/** Uploads a spreadsheet as a new dataset with the columns the person checked. */
export async function createDatasetAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const { actor } = await requireOrganisation('/data');
  let datasetId: string;
  let version: number;
  try {
    const file = await spreadsheetFrom(form);
    const name = text(form, 'name').trim();
    const description = text(form, 'description').trim();
    const columns = columnsFrom(form);
    const created = await createDataset(appDatabase(), actor, {
      ...file,
      ...(name ? { name } : {}),
      ...(description ? { description } : {}),
      ...(columns ? { columns } : {}),
    });
    datasetId = created.dataset.id;
    version = created.version.version;
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/data', 'layout');
  redirect(`/data/${encodeURIComponent(datasetId)}?version=${version}&uploaded=1`);
}

/**
 * Uploads a new version of a dataset. It keeps the columns of the current version when the
 * spreadsheet has the same columns; earlier versions stay as they were.
 */
export async function uploadDatasetVersionAction(
  _previous: FormState,
  form: FormData,
): Promise<FormState> {
  const datasetId = text(form, 'datasetId');
  const { actor } = await requireOrganisation(`/data/${datasetId}`);
  let version: number;
  try {
    const stored = await uploadDatasetVersion(appDatabase(), actor, {
      datasetId,
      ...(await spreadsheetFrom(form)),
    });
    version = stored.version;
  } catch (error) {
    return failed(error);
  }
  revalidatePath('/data', 'layout');
  redirect(`/data/${encodeURIComponent(datasetId)}?version=${version}&uploaded=1`);
}
