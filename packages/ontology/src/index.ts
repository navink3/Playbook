/** @playbook/ontology: Ontology engine: type registry, validation, units. */

/** The type registry: type versions, units and industries held as data, with registration checks. */
export { TypeRegistry, RESERVED_TYPE_PREFIX, type TypeRegistryInput } from './registry.js';

/** Base types, units and industries from the contracts, and a registry built from them (server only). */
export { createBaseRegistry, loadPlatformData, type PlatformData } from './platform-data.js';

/** Validates entry data against its type version; assertValidEntry throws VALIDATION_FAILED. */
export {
  validateEntry,
  assertValidEntry,
  type ResolveEntry,
  type ResolvedEntry,
  type ValidateEntryOptions,
} from './validate.js';

/** Units: lookup, dimension checks and conversion where a fixed factor exists. */
export {
  findUnit,
  findDimension,
  unitsInDimension,
  checkUnit,
  canConvert,
  convertQuantity,
  UNIT_CONVERSIONS,
  type Unit,
  type UnitDimension,
  type HasUnits,
} from './units.js';

/** Sharing class of a type, and whether a type may be used in a kind of repository. */
export { sharingClassOf, isAllowedIn } from './sharing.js';

/** Database-backed registry: seeding, loading and registering type versions at runtime. */
export {
  seedPlatformData,
  loadRegistry,
  loadRegistryInTransaction,
  registerType,
  registerTypeInTransaction,
  type RegisteredType,
  type SeedSummary,
} from './database.js';

/** Maps Ajv errors to standard validation issues with labelled, plain-language messages. */
export {
  mapAjvErrors,
  locateField,
  describeLocation,
  type LabelledField,
  type FieldLocation,
} from './issues.js';
