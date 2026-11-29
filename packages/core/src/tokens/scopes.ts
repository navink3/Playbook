/**
 * Token scopes for calls that are not a permission matrix action (creating an organisation, the
 * person's own details, platform data). defineService services check scopes themselves through
 * can(); these calls are checked here, with the refusal audited like any other denial.
 */
import { PlaybookError, type Actor, type TokenScope } from '@playbook/contracts';
import { withActor, type Database } from '@playbook/db';
import { recordAudit } from '../audit/index.js';

/**
 * Throws unless the token's scopes include `scope`. A missing read scope is NOT_FOUND (refused
 * reads never reveal anything); any other is FORBIDDEN. Sessions (no tokenScopes) always pass.
 */
export async function requireTokenScope(
  db: Database,
  actor: Actor | null,
  scope: TokenScope,
  operation: string,
  tokenScopes: readonly TokenScope[] | undefined,
): Promise<void> {
  if (tokenScopes === undefined || tokenScopes.includes(scope)) return;
  const reason = `The access token lacks the ${scope} scope.`;
  if (actor?.orgId) {
    try {
      await withActor(db, actor, (tx) =>
        recordAudit(tx, {
          actor,
          action: operation,
          resourceKind: 'api',
          result: 'denied',
          details: { code: scope === 'read' ? 'NOT_FOUND' : 'FORBIDDEN', reason },
        }),
      );
    } catch {
      // The actor could not be recorded (no longer a member); it is refused all the same.
    }
  }
  throw new PlaybookError(scope === 'read' ? 'NOT_FOUND' : 'FORBIDDEN', { cause: { reason } });
}
