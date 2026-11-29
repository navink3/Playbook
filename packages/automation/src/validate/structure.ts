/** Checking a spec against the JSON Schema, with every problem named by step and field. */
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { AUTOMATION_SPEC_SCHEMA_ID, ISSUE_CODES, type Step } from '@playbook/contracts';
import { loadSchemas } from '@playbook/contracts/data';
import { mapAjvErrors } from '@playbook/ontology';
import { IssueList, type SpecIssue } from './issues.js';
import { indexSteps } from './steps.js';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;

let validator: ValidateFunction | undefined;

function specValidator(): ValidateFunction {
  if (validator) return validator;
  const schemas = loadSchemas();
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, verbose: true });
  addFormats(ajv);
  ajv.addSchema(schemas.metamodel);
  ajv.addSchema(schemas.automationSpec);
  const compiled = ajv.getSchema(AUTOMATION_SPEC_SCHEMA_ID);
  if (!compiled) throw new Error('The automation spec schema could not be compiled.');
  validator = compiled;
  return validator;
}

/** Steps as far as they can be found in data that may not be a valid spec. */
function looseSteps(spec: unknown): Step[] {
  const steps = (spec as { steps?: unknown } | null)?.steps;
  if (!Array.isArray(steps)) return [];
  return steps.map((s: unknown) => {
    const step = (s && typeof s === 'object' ? s : {}) as Record<string, unknown>;
    const config = (step.config && typeof step.config === 'object' ? step.config : {}) as Record<
      string,
      unknown
    >;
    return {
      ...step,
      id: typeof step.id === 'string' ? step.id : '',
      label: typeof step.label === 'string' && step.label ? step.label : 'Untitled step',
      config: step.kind === 'for-each' ? { ...config, steps: looseSteps(config) } : config,
    } as unknown as Step;
  });
}

/**
 * Alternatives with no `kind` to tell them apart (a list of addresses or a formula, a literal or
 * `{ expr }`): when every alternative but one fails on the value's own type, only that one's
 * errors are worth reporting. Alternatives with a `kind` are left to the ontology's mapping.
 */
function narrowAlternatives(errors: readonly ErrorObject[]): ErrorObject[] {
  let out = [...errors];
  for (const error of errors) {
    if (error.keyword !== 'anyOf' && error.keyword !== 'oneOf') continue;
    const branchCount = Array.isArray(error.schema) ? error.schema.length : 0;
    const prefix = `${error.schemaPath}/`;
    const branchOf = (e: ErrorObject) =>
      e.schemaPath.startsWith(prefix)
        ? Number(e.schemaPath.slice(prefix.length).split('/')[0])
        : -1;
    const wrongType = new Set(
      out
        .filter(
          (e) => branchOf(e) >= 0 && e.instancePath === error.instancePath && e.keyword === 'type',
        )
        .map(branchOf),
    );
    if (branchCount === 0 || wrongType.size !== branchCount - 1) continue;
    out = out.filter((e) => e !== error && !wrongType.has(branchOf(e)));
  }
  return out;
}

/** Every way a value fails the JSON Schema, as spec issues. */
export function checkStructure(spec: unknown): SpecIssue[] {
  const validate = specValidator();
  if (validate(spec)) return [];
  const list = new IssueList(indexSteps(looseSteps(spec)));
  const mapped = mapAjvErrors(narrowAlternatives(validate.errors ?? []), spec, []);
  // A kind that is not one of the options is the problem; what that kind would need is not.
  const badKinds = new Set(
    mapped
      .filter((i) => i.field.endsWith('/kind') && i.code === 'not-an-option')
      .map((i) => i.field.slice(0, -'/kind'.length)),
  );
  const parentOf = (field: string) => field.slice(0, field.lastIndexOf('/'));
  const relevant = mapped.filter(
    (i) =>
      (!badKinds.has(parentOf(i.field)) && !(badKinds.has(i.field) && i.code === 'wrong-type')) ||
      (i.field.endsWith('/kind') && i.code === 'not-an-option'),
  );
  for (const issue of relevant) {
    const text = ISSUE_CODES[issue.code];
    const at = issue.message.indexOf(text);
    const hint = at >= 0 ? issue.message.slice(at + text.length).trim() : '';
    list.add('structure', issue.field, issue.code, hint || undefined);
  }
  return list.issues;
}
