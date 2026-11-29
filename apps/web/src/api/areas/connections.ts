/**
 * Connected apps (Connections) to @playbook/connectors. Credentials go in and are never returned. The
 * OAuth return (completeOAuth) needs the person's session: the state it carries is found through
 * their organisation.
 */
import { PlaybookError } from '@playbook/contracts';
import {
  completeAuthorisation,
  createConnection,
  disconnectConnection,
  getConnection,
  listConnections,
  listConnectors,
  testConnection,
  updateConnection,
} from '@playbook/connectors';
import { escapeHtml } from '@playbook/core';
import { operations } from '../types';
import { paged, sameOrganisation } from '../wire';

function htmlPage(title: string, body: string, refreshTo?: string): Response {
  const refresh = refreshTo
    ? `<meta http-equiv="refresh" content="0;url=${escapeHtml(refreshTo)}">`
    : '';
  const html = `<!doctype html>
<html lang="en-GB"><head><meta charset="utf-8">${refresh}<title>${escapeHtml(title)}</title></head>
<body>${body}</body></html>`;
  return new Response(html, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** The page the browser lands on after signing in to an app: it moves straight on. */
function returnPage(to: string): Response {
  return htmlPage(
    'Connected',
    `<p>The app is connected. <a href="${escapeHtml(to)}">Continue</a></p>`,
    to,
  );
}

/**
 * The page shown when the sign-in could not be finished (cancelled, refused, expired or already
 * used). The browser came here from the app, so the reason is shown as a page, not as data.
 */
function failurePage(error: PlaybookError): Response {
  return htmlPage(
    'Not connected',
    `<p>${escapeHtml(error.message)}</p><p><a href="/connections">Back to connected apps</a></p>`,
  );
}

/**
 * Everything else the app added to the return address, by name: some apps say there which account
 * was connected. Core reads only the names the app's definition asks for. Kept small: at most 30
 * values, each no longer than core accepts.
 */
function returnParameters(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of new URL(request.url).searchParams) {
    if (['state', 'code', 'error'].includes(name) || value.length > 2000) continue;
    if (Object.keys(out).length >= 30) break;
    out[name] = value;
  }
  return out;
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
    handle: async ({ db, caller, query, request }) => {
      if (caller.kind !== 'session') return failurePage(new PlaybookError('UNAUTHENTICATED'));
      if (!caller.actor) return failurePage(new PlaybookError('NOT_FOUND'));
      try {
        const done = await completeAuthorisation(db, caller.actor, {
          state: query.state as string,
          ...(query.code !== undefined ? { code: query.code as string } : {}),
          ...(query.error !== undefined ? { error: query.error as string } : {}),
          params: returnParameters(request),
        });
        return returnPage(done.redirectTo ?? `/connections/${done.connection.id}`);
      } catch (error) {
        if (error instanceof PlaybookError && error.code !== 'INTERNAL') return failurePage(error);
        throw error;
      }
    },
  },
});
