/**
 * Readiness check for a hosting service (review after Wave 9, finding 11): 200 only when the
 * database answers, 503 otherwise, so a server that cannot serve anyone is not shown as healthy.
 * /api/health stays the liveness check: the server process is up.
 */
import { databaseReady } from '@hub/core';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'cache-control': 'no-store' };

export async function GET(): Promise<Response> {
  return (await databaseReady())
    ? Response.json({ status: 'ok' }, { headers: NO_STORE })
    : Response.json({ status: 'unavailable' }, { status: 503, headers: NO_STORE });
}
