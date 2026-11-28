/** Test helper: an Ajv instance with every contract schema registered, and a rough issue-code mapping. */
import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { loadSchemas } from '../src/data.js';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;

export function makeAjv(): Ajv2020 {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false });
  addFormats(ajv);
  const s = loadSchemas();
  ajv.addSchema(s.metamodel);
  ajv.addSchema(s.automationSpec);
  ajv.addSchema(s.connectorDefinition);
  return ajv;
}

export interface MappedIssue {
  path: string;
  code: string;
}

/** Approximates the issue codes the ontology engine produces, so examples can state what they expect. */
export function mapErrors(errors: ErrorObject[] | null | undefined): MappedIssue[] {
  return (errors ?? []).map((e) => {
    switch (e.keyword) {
      case 'required':
        return {
          path: `${e.instancePath}/${(e.params as { missingProperty: string }).missingProperty}`,
          code: 'required',
        };
      case 'type':
      case 'oneOf':
      case 'const':
        return { path: e.instancePath, code: 'wrong-type' };
      case 'enum':
        return {
          path: e.instancePath,
          code:
            /\/unit$/.test(e.instancePath) || e.instancePath === '/unit'
              ? 'unknown-unit'
              : 'not-an-option',
        };
      case 'format':
      case 'pattern':
        return { path: e.instancePath, code: 'invalid-format' };
      case 'minItems':
      case 'minLength':
        return { path: e.instancePath, code: 'too-short' };
      case 'maxItems':
      case 'maxLength':
        return { path: e.instancePath, code: 'too-long' };
      case 'minimum':
      case 'maximum':
        return { path: e.instancePath, code: 'out-of-range' };
      case 'additionalProperties':
        return {
          path: `${e.instancePath}/${(e.params as { additionalProperty: string }).additionalProperty}`,
          code: 'unknown-field',
        };
      default:
        return { path: e.instancePath, code: 'invalid' };
    }
  });
}
