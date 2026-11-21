/** Better Auth's web endpoints (sign-in, sessions). Organisation changes go through core services. */
import { getAuth } from '@hub/core';

function handle(request: Request): Promise<Response> {
  return getAuth().handler(request);
}

export const GET = handle;
export const POST = handle;
