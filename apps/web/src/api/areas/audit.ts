/**
 * The organisation's own audit log (queryAuditLog) to core queryAuditLog. Owners and admins only;
 * the service decides, and anyone else gets NOT_FOUND. Platform rows are read by operators through
 * queryPlatformAudit (operators.ts).
 */
import { queryAuditLog } from '@playbook/core';
import { operations } from '../types';

export const auditOperations = operations({
  queryAuditLog: {
    handle: ({ db, actor, path, query, options }) => {
      const input: Record<string, unknown> = { organizationId: path.orgId };
      for (const key of ['action', 'since', 'cursor', 'limit'] as const)
        if (query[key] !== undefined) input[key] = query[key];
      return queryAuditLog(db, actor, input, options);
    },
  },
});
