/** The Ajv set-up shared by the registry: draft 2020-12, formats, and the contract schemas. */
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { loadSchemas } from '@playbook/contracts/data';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;

let schemas: ReturnType<typeof loadSchemas> | undefined;

/**
 * A new Ajv instance with the metamodel and automation spec schemas registered. `verbose` keeps
 * the failing value on each error, which the issue mapping uses to tell empty values apart.
 */
export function createAjv(): Ajv2020 {
  schemas ??= loadSchemas();
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, verbose: true });
  addFormats(ajv);
  ajv.addSchema(schemas.metamodel);
  ajv.addSchema(schemas.automationSpec);
  return ajv;
}
