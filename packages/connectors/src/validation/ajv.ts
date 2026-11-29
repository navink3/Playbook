/** The Ajv set-up for connectors: draft 2020-12, formats, and the contract schemas (server only). */
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { loadSchemas } from '@playbook/contracts/data';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;

let shared: Ajv2020 | undefined;

/** One Ajv instance with the metamodel, automation spec and connector definition schemas. */
export function connectorAjv(): Ajv2020 {
  if (!shared) {
    const schemas = loadSchemas();
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, verbose: true });
    addFormats(ajv);
    ajv.addSchema(schemas.metamodel);
    ajv.addSchema(schemas.automationSpec);
    ajv.addSchema(schemas.connectorDefinition);
    shared = ajv;
  }
  return shared;
}

export const CONNECTOR_DEFINITION_SCHEMA_ID =
  'https://schemas.hub.local/connectors/definition.schema.json';
