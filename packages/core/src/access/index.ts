export {
  principalFor,
  stricterRole,
  type ActingPrincipal,
  type ResolvedPrincipal,
} from './principal.js';
export {
  accessError,
  authorize,
  can,
  type AccessDecision,
  type AccessResource,
  type CanOptions,
  type DenialCode,
} from './can.js';
export { canSeeOrganization, canSeeRepository } from './visibility.js';
