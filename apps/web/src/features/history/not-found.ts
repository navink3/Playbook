/**
 * Which errors mean "there is nothing here for you". Reads the actor cannot make are NOT_FOUND
 * (C7), and a malformed id in the address names nothing, so both show the not-found screen.
 */
import { HubError } from '@hub/contracts';

/** Route parameters that name things. A malformed one is simply something that does not exist. */
const ROUTE_FIELDS = ['/repositoryId', '/versionId', '/entryId'];

/** Whether an error means "there is nothing here for you": NOT_FOUND, or a malformed route id. */
export function isNotFound(error: unknown): boolean {
  if (!(error instanceof HubError)) return false;
  if (error.code === 'NOT_FOUND') return true;
  const issues = error.details?.issues ?? [];
  return (
    error.code === 'VALIDATION_FAILED' &&
    issues.length > 0 &&
    issues.every((i) => ROUTE_FIELDS.includes(i.field))
  );
}
