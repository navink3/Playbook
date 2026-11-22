/**
 * Connected apps (C9 Connections) to @hub/connectors (WP-10). Credentials go in and are never
 * returned. The OAuth return (completeOAuth) needs the person's session: the state it carries is
 * found through their organisation.
 */
import { HubError } from '@hub/contracts';
import {
  completeAuthorisation,
  createConnection,
  disconnectConnection,
  getConnection,
  listConnections,
  listConnectors,
  testConnection,
  updateConnection,
} from '@hub/connectors';
import { escapeHtml } from '@hub/core';
import { operations } from '../types';
import { paged, sameOrganisation } from '../wire';

/** The page the browser lands on after signing in to an app: it moves straight on. */
function returnPage(to: string): Response {
  const href = escapeHtml(to);
  const html = `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${href}">
<title>Connected</title></head>
<body><p>The app is connected. <a href="${href}">Continue</a></p></body></html>`;
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

export const connectionOperations = operations({
  listConnectors: {
    handle: async ({ db, actor, query, options }) =>
      paged(
        await listConnectors(
          db,
          actor,
          query.category !== undefined ? { category: query.category } : {},
          options,
        ),
        query,
      ),
  },

  listConnections: {
    handle: async ({ db, actor, path, query, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return paged(await listConnections(db, actor, {}, options), query);
    },
  },

  createConnection: {
    handle: ({ db, actor, path, body, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return createConnection(db, actor, body, options);
    },
  },

  getConnection: {
    handle: ({ db, actor, path, options }) =>
      getConnection(db, actor, { connectionId: path.connectionId }, options),
  },

  updateConnection: {
    handle: ({ db, actor, path, body, options }) =>
      updateConnection(db, actor, { ...body, connectionId: path.connectionId }, options),
  },

  disconnectConnection: {
    handle: ({ db, actor, path, options }) =>
      disconnectConnection(db, actor, { connectionId: path.connectionId }, options),
  },

  testConnection: {
    handle: ({ db, actor, path, options }) =>
      testConnection(db, actor, { connectionId: path.connectionId }, options),
  },

  completeOAuth: {
    caller: 'public',
    handle: async ({ db, caller, query }) => {
      if (caller.kind !== 'session') throw new HubError('UNAUTHENTICATED');
      if (!caller.actor) throw new HubError('NOT_FOUND');
      const done = await completeAuthorisation(db, caller.actor, {
        state: query.state as string,
        ...(query.code !== undefined ? { code: query.code as string } : {}),
        ...(query.error !== undefined ? { error: query.error as string } : {}),
      });
      return returnPage(done.redirectTo ?? `/connections/${done.connection.id}`);
    },
  },
});
