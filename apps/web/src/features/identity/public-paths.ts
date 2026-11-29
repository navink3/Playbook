/** The signed-out screens of the screen map (SCREENS[].public), as path patterns. */
import { SCREENS } from '@playbook/contracts';

const PUBLIC_PATHS = SCREENS.filter((s) => 'public' in s && s.public).map(
  (s) => new RegExp(`^${s.path.replace(/\[[^\]]+\]/g, '[^/]+')}/?$`),
);

/** Whether a path is a signed-out screen. */
export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.some((pattern) => pattern.test(pathname));
}

/** Better Auth's session cookie (SESSION_COOKIE_PREFIX in @playbook/core), plain and secure forms. */
export const SESSION_COOKIES = ['better-auth.session_token', '__Secure-better-auth.session_token'];
