/**
 * A repository as the versioning functions see it: its id, the organisation that owns it and its
 * kind. Built only by openRepository, which reads the repositories row through the caller's
 * transaction, so the owning organisation written into every row is always the real one.
 */
import { eq } from 'drizzle-orm';
import type { RepositoryKind } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { notFound } from './issues.js';

declare const scopeBrand: unique symbol;

export interface RepositoryScope {
  readonly repositoryId: string;
  readonly orgId: string;
  readonly kind: RepositoryKind;
  readonly [scopeBrand]: true;
}

/**
 * Opens a repository for versioning in the caller's transaction. A repository the actor cannot
 * see is NOT_FOUND.
 */
export async function openRepository(
  tx: Transaction,
  repositoryId: string,
): Promise<RepositoryScope> {
  const rows = await tx
    .select({
      id: schema.repositories.id,
      orgId: schema.repositories.orgId,
      kind: schema.repositories.kind,
    })
    .from(schema.repositories)
    .where(eq(schema.repositories.id, repositoryId))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound();
  return { repositoryId: row.id, orgId: row.orgId, kind: row.kind } as RepositoryScope;
}
