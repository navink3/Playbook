/**
 * Loaders for the contract data files: base types, units, industries, connector catalogue, JSON
 * Schemas and API documents. Server-side only (uses the file system): import from
 * "@playbook/contracts/data", never from client components. Paths resolve relative to this package,
 * wherever it is imported from.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EntryTypeDefinition, IndustryList, UnitsRegistry } from './ontology.js';
import type { ConnectorDefinition } from './connectors.js';

export const CONTRACTS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function readJson<T>(...parts: string[]): T {
  return JSON.parse(readFileSync(join(CONTRACTS_ROOT, ...parts), 'utf8')) as T;
}

function readDir<T>(...parts: string[]): T[] {
  const dir = join(CONTRACTS_ROOT, ...parts);
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as T);
}

export function loadBaseTypes(): EntryTypeDefinition[] {
  return readDir<EntryTypeDefinition>('ontology', 'base-types');
}

export function loadUnits(): UnitsRegistry {
  return readJson<UnitsRegistry>('ontology', 'units.json');
}

export function loadIndustries(): IndustryList {
  return readJson<IndustryList>('ontology', 'industries.json');
}

export function loadConnectorCatalogue(): ConnectorDefinition[] {
  return readDir<ConnectorDefinition>('connectors', 'catalogue');
}

export interface TypeExamples {
  typeId: string;
  typeVersion: number;
  valid: Record<string, unknown>[];
  invalid: {
    description: string;
    data: Record<string, unknown>;
    expect: { path: string; code: string };
  }[];
}

export function loadTypeExamples(): TypeExamples[] {
  return readDir<TypeExamples>('ontology', 'examples');
}

/** The JSON Schemas, for registering with Ajv. */
export function loadSchemas(): {
  metamodel: object;
  automationSpec: object;
  connectorDefinition: object;
} {
  return {
    metamodel: readJson<object>('ontology', 'metamodel.schema.json'),
    automationSpec: readJson<object>('automation', 'spec.schema.json'),
    connectorDefinition: readJson<object>('connectors', 'definition.schema.json'),
  };
}

export const API_FILES = {
  openapi: join(CONTRACTS_ROOT, 'api', 'openapi.yaml'),
  mcpTools: join(CONTRACTS_ROOT, 'api', 'mcp-tools.json'),
} as const;
