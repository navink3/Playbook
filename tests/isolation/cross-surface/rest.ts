/**
 * REST helpers for the WP-36 criterion tests: writing a repository's main version, releasing and
 * reading, exactly as a program with an access token does.
 */
import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { ApiHarness, ApiResult } from './web.js';

export interface RestEntry {
  entryId?: string;
  typeId: string;
  data: Record<string, unknown>;
  basis?: string;
  sources?: unknown[];
}

/** Expects a response status, showing the body when it differs. */
export function expectStatus(result: ApiResult, status: number, what = ''): void {
  expect(result.status, `${what} ${result.text}`).toBe(status);
}

/** Creates a repository; its id. */
export async function newRepository(
  h: ApiHarness,
  token: string,
  body: Record<string, unknown>,
): Promise<string> {
  const created = await h.call('POST', '/repositories', {
    token,
    body: { slug: `repository-${randomUUID().slice(0, 8)}`, ...body },
  });
  expectStatus(created, 201, 'create repository');
  return (created.body as { id: string }).id;
}

/**
 * Writes entries in a new draft, saves one version and publishes it to the main version. Returns
 * the entry ids (in order) and the new main version's id.
 */
export async function writeVersion(
  h: ApiHarness,
  token: string,
  repositoryId: string,
  message: string,
  entries: RestEntry[],
  removed: string[] = [],
): Promise<{ entryIds: string[]; versionId: string }> {
  const draft = await h.call('POST', `/repositories/${repositoryId}/drafts`, {
    token,
    body: { title: message },
  });
  expectStatus(draft, 201, 'create draft');
  const draftId = (draft.body as { id: string }).id;
  const entryIds: string[] = [];
  for (const { entryId = randomUUID(), typeId, data, basis, sources } of entries) {
    const put = await h.call(
      'PUT',
      `/repositories/${repositoryId}/drafts/${draftId}/entries/${entryId}`,
      {
        token,
        body: {
          typeId,
          typeVersion: 1,
          data,
          ...(basis ? { basis } : {}),
          ...(sources ? { sources } : {}),
        },
      },
    );
    expect([200, 201], `put ${typeId}: ${put.text}`).toContain(put.status);
    entryIds.push(entryId);
  }
  for (const entryId of removed) {
    const gone = await h.call(
      'DELETE',
      `/repositories/${repositoryId}/drafts/${draftId}/entries/${entryId}`,
      { token },
    );
    expect([200, 204], `remove: ${gone.text}`).toContain(gone.status);
  }
  const saved = await h.call('POST', `/repositories/${repositoryId}/drafts/${draftId}/versions`, {
    token,
    body: { message },
  });
  expectStatus(saved, 201, 'save version');
  const published = await h.call(
    'POST',
    `/repositories/${repositoryId}/drafts/${draftId}/publish`,
    { token },
  );
  expectStatus(published, 200, 'publish draft');
  const versions = await h.call('GET', `/repositories/${repositoryId}/versions`, { token });
  return { entryIds, versionId: (versions.body as { items: { id: string }[] }).items[0]!.id };
}

/** Publishes the main version as a release; the release's id. */
export async function release(
  h: ApiHarness,
  token: string,
  repositoryId: string,
  version: string,
): Promise<string> {
  const released = await h.call('POST', `/repositories/${repositoryId}/releases`, {
    token,
    body: { version, notes: `Release ${version}.` },
  });
  expectStatus(released, 201, `release ${version}`);
  return (released.body as { id: string }).id;
}

/** The entries of a repository at a version (the main version when `at` is left out), by title. */
export async function entriesAt(
  h: ApiHarness,
  token: string,
  repositoryId: string,
  at?: string,
): Promise<Map<string, Record<string, unknown>>> {
  const listed = await h.call(
    'GET',
    `/repositories/${repositoryId}/entries${at ? `?at=${encodeURIComponent(at)}` : ''}`,
    { token },
  );
  expectStatus(listed, 200, 'list entries');
  const items = (listed.body as { items: { title: string; data: Record<string, unknown> }[] })
    .items;
  return new Map(items.map((e) => [e.title, e.data]));
}
