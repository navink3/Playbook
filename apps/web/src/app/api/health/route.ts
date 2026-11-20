/** Liveness check used by setup and the end-to-end tests. */
export function GET(): Response {
  return Response.json({ status: 'ok' });
}
