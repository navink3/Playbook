/** Where a type's entries may go: its sharing class and the repository kinds it may be used in. */
import {
  PlaybookError,
  type RepositoryKind,
  type SharingClass,
  type TypeRef,
} from '@playbook/contracts';
import type { TypeRegistry } from './registry.js';

function find(registry: TypeRegistry, typeRef: TypeRef | string) {
  return typeof typeRef === 'string' ? registry.latestType(typeRef) : registry.getType(typeRef);
}

/**
 * The sharing class of a type: "knowledge" or "company-private". Every version of a type has the
 * same sharing class, so a bare type id is enough. Throws NOT_FOUND for an unknown type.
 */
export function sharingClassOf(registry: TypeRegistry, typeRef: TypeRef | string): SharingClass {
  const def = find(registry, typeRef);
  if (!def)
    throw new PlaybookError('NOT_FOUND', {
      details: { typeId: typeof typeRef === 'string' ? typeRef : typeRef.id },
    });
  return def.sharingClass;
}

/** True when entries of this type version may be used in a repository of this kind. */
export function isAllowedIn(
  registry: TypeRegistry,
  typeRef: TypeRef | string,
  repositoryKind: RepositoryKind,
): boolean {
  return find(registry, typeRef)?.allowedIn.includes(repositoryKind) ?? false;
}
