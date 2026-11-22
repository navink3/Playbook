/**
 * Steps that read and work things out (C5 risk "read"): read data, calculate, rule, choose a
 * path and for each. None of them changes anything, so a test run runs them as a live run does.
 * For choose-a-path and for-each the executor gives the decision or the items, and the runner
 * follows them (WP-29).
 */
import {
  HubError,
  validationError,
  type SourceRef,
  type StepExecutor,
  type StepResult,
} from '@hub/contracts';
import { extended } from './extended.js';
import { guarded } from './results.js';
import { describeValue, holds, requireKind, scopeOf } from './values.js';

/** Read data: reads its source, keeps the rows its filter allows, and checks the kind it gives. */
export const readDataStep: StepExecutor<'read-data'> = {
  kind: 'read-data',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const services = extended(ctx.services);
      let value: unknown;
      let sources: SourceRef[] = [];
      if (services)
        ({ value, sources } = await services.readBindingWithSources(step.config.source));
      else value = await ctx.services.readBinding(step.config.source);

      const filter = step.config.filter;
      if (filter !== undefined) {
        if (!Array.isArray(value))
          throw validationError([
            {
              field: '/config/filter',
              code: 'wrong-type',
              message: `A filter needs a table or list to filter, but this source gave ${describeValue(value)}.`,
            },
          ]);
        const kept: unknown[] = [];
        // The filter is worked out once per row, with `row` the row being checked (WP-26).
        for (const row of value) {
          if (ctx.signal.aborted) throw new HubError('LIMIT_REACHED');
          if (holds(await ctx.services.evaluate(filter, scopeOf(ctx, { row })), '/config/filter'))
            kept.push(row);
        }
        value = kept;
      }
      if (step.config.as) requireKind(value, step.config.as, '/config/as');
      return {
        status: 'succeeded',
        output: value,
        ...(sources.length > 0 ? { sources } : {}),
      } satisfies StepResult;
    }),
};

/** Calculate: works out its formula; a number with a unit becomes a quantity in that unit. */
export const calculateStep: StepExecutor<'calculate'> = {
  kind: 'calculate',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      let value = await ctx.services.evaluate(step.config.expression, scopeOf(ctx));
      const unit = step.config.unit;
      if (unit !== undefined && typeof value === 'number') value = { value, unit };
      else if (
        unit !== undefined &&
        value !== null &&
        typeof value === 'object' &&
        'unit' in value &&
        (value as { unit: unknown }).unit !== unit
      )
        throw validationError([
          {
            field: '/config/unit',
            code: 'unit-mismatch',
            message: `This formula gives an amount in ${String((value as { unit: unknown }).unit)}, not in ${unit}.`,
          },
        ]);
      if (step.config.outputKind) requireKind(value, step.config.outputKind, '/config/outputKind');
      if (value === undefined)
        throw validationError([
          {
            field: '/config/expression',
            code: 'invalid',
            message:
              'This formula gave no result. Check that the inputs and steps it uses have values.',
          },
        ]);
      return { status: 'succeeded', output: value };
    }),
};

const named = (label: string | undefined, fallback: string) =>
  label ? `${fallback} ("${label}")` : fallback;

/** Rule: the first rule whose condition holds gives the result; otherwise the default. */
export const ruleStep: StepExecutor<'rule'> = {
  kind: 'rule',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const services = extended(ctx.services);
      const ruleEntry = step.config.decisionRuleEntryId;
      const source = ruleEntry && services ? services.entrySource(ruleEntry) : null;
      const sources = source ? { sources: [source] } : {};
      for (const [i, rule] of step.config.rules.entries()) {
        const value = await ctx.services.evaluate(rule.when, scopeOf(ctx));
        if (!holds(value, `/config/rules/${i}/when`)) continue;
        const which = named(rule.label, `Rule ${i + 1}`);
        return {
          status: 'succeeded',
          output: rule.output,
          decision: {
            matched: which,
            explanation: `${which} applied, the first of ${step.config.rules.length} to do so, so the result is ${describeValue(rule.output)}.`,
          },
          ...sources,
        };
      }
      if (step.config.default !== undefined)
        return {
          status: 'succeeded',
          output: step.config.default,
          decision: {
            matched: 'Default',
            explanation: `None of the ${step.config.rules.length} rules applied, so the default result was used: ${describeValue(step.config.default)}.`,
          },
          ...sources,
        };
      throw validationError([
        {
          field: '/config/rules',
          code: 'invalid',
          message: `None of the ${step.config.rules.length} rules applied, and this step has no default result.`,
        },
      ]);
    }),
};

/** Choose a path: the first case whose condition holds says where the run goes next. */
export const branchStep: StepExecutor<'branch'> = {
  kind: 'branch',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      for (const [i, c] of step.config.cases.entries()) {
        const value = await ctx.services.evaluate(c.when, scopeOf(ctx));
        if (!holds(value, `/config/cases/${i}/when`)) continue;
        const which = named(c.label, `Path ${i + 1}`);
        return {
          status: 'succeeded',
          output: { path: c.goto, case: i + 1, ...(c.label ? { label: c.label } : {}) },
          next: c.goto,
          decision: {
            matched: which,
            explanation:
              c.goto === 'end'
                ? `${which} applied, so the run ends here.`
                : `${which} applied, so the run goes on to step "${c.goto}".`,
          },
        };
      }
      const otherwise = step.config.otherwise;
      return {
        status: 'succeeded',
        output: { path: otherwise, case: null },
        next: otherwise,
        decision: {
          matched: 'Otherwise',
          explanation:
            otherwise === 'end'
              ? 'No path applied, so the run ends here.'
              : `No path applied, so the run goes on to step "${otherwise}".`,
        },
      };
    }),
};

/** For each: works out the items (at most maxItems); the runner runs the inner steps for each. */
export const forEachStep: StepExecutor<'for-each'> = {
  kind: 'for-each',
  execute: (step, ctx) =>
    guarded(ctx, async () => {
      const items = await ctx.services.evaluate(step.config.items, scopeOf(ctx));
      const list = items === undefined || items === null ? [] : items;
      if (!Array.isArray(list))
        throw validationError([
          {
            field: '/config/items',
            code: 'wrong-type',
            message: `This step repeats for each item in a list, but its items gave ${describeValue(items)}.`,
          },
        ]);
      if (list.length > step.config.maxItems)
        throw new HubError('LIMIT_REACHED', {
          message: `There are ${list.length} items, more than the ${step.config.maxItems} this step allows. Nothing was repeated.`,
          details: { items: list.length, maxItems: step.config.maxItems },
        });
      return {
        status: 'succeeded',
        output: list,
        decision: {
          matched: `${list.length} ${list.length === 1 ? 'item' : 'items'}`,
          explanation:
            list.length === 0
              ? 'There were no items, so the steps inside were not run.'
              : `The steps inside run once for each of ${list.length} ${list.length === 1 ? 'item' : 'items'}.`,
        },
      };
    }),
};
