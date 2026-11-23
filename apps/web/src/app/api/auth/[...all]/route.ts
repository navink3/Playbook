/**
 * Better Auth's web endpoints: only reading and ending a session (WEB_AUTH_PATHS). Signing up and
 * in, passwords and organisation changes go through core services (security review S-01).
 */
import { handleAuthRequest } from '@hub/core';

export const GET = handleAuthRequest;
export const POST = handleAuthRequest;
