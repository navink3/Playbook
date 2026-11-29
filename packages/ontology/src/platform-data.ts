/** The platform data published in the contracts: base types, units and industries. Server only. */
import { loadBaseTypes, loadIndustries, loadUnits } from '@playbook/contracts/data';
import type { EntryTypeDefinition, IndustryList, UnitsRegistry } from '@playbook/contracts';
import { TypeRegistry } from './registry.js';

export interface PlatformData {
  types: EntryTypeDefinition[];
  units: UnitsRegistry;
  industries: IndustryList;
}

/** Base types, units and industries as the contracts publish them. */
export function loadPlatformData(): PlatformData {
  return { types: loadBaseTypes(), units: loadUnits(), industries: loadIndustries() };
}

/** A registry of the contract's base types, units and industries, with no database. */
export function createBaseRegistry(data: PlatformData = loadPlatformData()): TypeRegistry {
  return new TypeRegistry(data);
}
