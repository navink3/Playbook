/**
 * The automation spec validator, with app actions given in memory. The same checks as an actor,
 * against real connections and grants, are in validate-as-actor.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  AUTOMATION_RULES,
  PlaybookError,
  STEP_KINDS,
  findBannedTerms,
  type AutomationSpec,
  type Step,
} from '@playbook/contracts';
import {
  AUTOMATION_RULE_IDS,
  NO_TOOLS,
  checkSchedule,
  createToolAccess,
  describeSchedule,
  requireValidSpec,
  validateSpec,
  validationResultForApi,
  type SpecIssue,
  type SpecRule,
  type ToolAccess,
} from '../src/index.js';
import {
  IDS,
  PAYMENTS_APP,
  PAYMENTS_CONNECTION,
  TOOLS,
  everyKindSpec,
  specWith,
  stepOf,
  summarise,
} from './specs.js';

async function issuesOf(spec: unknown, tools: ToolAccess = TOOLS, automationId?: string) {
  const result = await validateSpec(spec, {
    mode: 'concrete',
    tools,
    ...(automationId ? { automationId } : {}),
  });
  return result.issues;
}

function only(issues: SpecIssue[], rule: SpecRule): SpecIssue[] {
  return issues.filter((i) => i.rule === rule);
}

const approval = (id: string, covers: string[], extra: Partial<Step> = {}): Step =>
  ({
    id,
    kind: 'approval',
    label: `Approve ${covers.join(' and ')}`,
    config: { approvers: { roles: ['approver'] }, message: 'Approve the payment?', covers },
    ...extra,
  }) as Step;

const pay = (id = 'pay'): Step => ({
  id,
  kind: 'connector-tool',
  label: 'Pay the supplier',
  config: {
    connectionId: IDS.connection,
    toolId: 'pay-supplier',
    input: { supplier: 'Acme', amount: { expr: 'inputs.revenue' } },
  },
});

const emailOutside = (id = 'email-customer'): Step => ({
  id,
  kind: 'email',
  label: 'Email the customer',
  config: {
    to: { addresses: ['customer@example.com'] },
    subject: 'Your invoice',
    body: 'Attached.',
  },
});

describe('validate: valid specs', () => {
  it('accepts a spec with every step kind, frozen, with what the checks found', async () => {
    const spec = everyKindSpec();
    const result = await validateSpec(spec, { mode: 'concrete', tools: TOOLS });
    expect(summarise(result.issues)).toEqual([]);
    const validated = requireValidSpec(result);
    expect(validated.mode).toBe('concrete');
    expect(Object.isFrozen(validated.spec)).toBe(true);
    expect(Object.isFrozen(validated.spec.steps[0]!.config)).toBe(true);
    expect(validated.spec).toEqual(spec);
    expect(new Set([...validated.steps.values()].map((s) => s.step.kind))).toEqual(
      new Set(STEP_KINDS),
    );
    expect(validated.steps.get('for-each-inner')).toMatchObject({
      number: '10.1',
      parentId: 'for-each',
      pointer: '/steps/9/config/steps/0',
    });
    expect(validated.steps.get('connector-tool')?.risk).toBe('write');
    expect(validated.consequentialStepIds).toEqual([]);
  });

  it('accepts a recipe template with requirement bindings and app actions it cannot check yet', async () => {
    const spec = specWith([approval('approve', ['pay']), pay()]);
    spec.inputs.push({
      key: 'costs',
      label: 'Costs',
      kind: 'number',
      binding: { kind: 'requirement', entryId: IDS.requirement },
    });
    const result = await validateSpec(spec, { mode: 'template' });
    expect(summarise(result.issues)).toEqual([]);
    // Unknown app actions count as consequential, so a template needs its approvals too.
    const unapproved = await validateSpec(specWith([pay()]), { mode: 'template' });
    expect(only(unapproved.issues, 'consequential-covered')).toHaveLength(1);
  });

  it('has the ValidationResult shape for the API', async () => {
    const good = validationResultForApi(
      await validateSpec(everyKindSpec(), { mode: 'concrete', tools: TOOLS }),
    );
    expect(good).toEqual({ valid: true, issues: [] });
    const bad = validationResultForApi(
      await validateSpec(specWith([pay()]), { mode: 'concrete', tools: TOOLS }),
    );
    expect(bad.valid).toBe(false);
    expect(bad.issues).toEqual([
      expect.objectContaining({
        rule: 'consequential-covered',
        stepId: 'pay',
        field: '/steps/0',
        code: 'required',
      }),
    ]);
  });

  it('requireValidSpec throws AUTOMATION_INVALID listing every issue', async () => {
    const spec = specWith([pay(), emailOutside()]);
    const result = await validateSpec(spec, { mode: 'concrete', tools: TOOLS });
    expect(() => requireValidSpec(result)).toThrow(PlaybookError);
    try {
      requireValidSpec(result);
    } catch (error) {
      expect(error).toMatchObject({ code: 'AUTOMATION_INVALID' });
      expect((error as PlaybookError).details?.issues).toHaveLength(2);
    }
  });
});

/** One invalid spec per kind of problem: the rule it breaks, the step it is in, the reason. */
const INVALID: {
  name: string;
  rule: SpecRule;
  stepId?: string;
  field?: string;
  reason: RegExp;
  spec: () => unknown;
  automationId?: string;
  tools?: ToolAccess;
}[] = [
  {
    name: 'a step of a kind that does not exist',
    rule: 'structure',
    stepId: 'run-code',
    field: '/steps/0/kind',
    reason: /not one of the options/,
    spec: () =>
      specWith([
        { id: 'run-code', kind: 'script', label: 'Run code', config: {} } as unknown as Step,
      ]),
  },
  {
    name: 'a step missing a setting it needs',
    rule: 'structure',
    stepId: 'approve',
    field: '/steps/0/config/approvers',
    reason: /Approvers: This is required/,
    spec: () => {
      const spec = specWith([approval('approve', [])]);
      delete (spec.steps[0]!.config as Record<string, unknown>).approvers;
      return spec;
    },
  },
  {
    name: 'a step with a setting it does not have',
    rule: 'structure',
    stepId: 'calculate',
    reason: /"code": This field is not part of this kind of entry/,
    spec: () => {
      const spec = specWith([stepOf('calculate')]);
      (spec.steps[0]!.config as Record<string, unknown>).code = 'process.exit()';
      return spec;
    },
  },
  {
    name: 'an outside address that is not an email address',
    rule: 'structure',
    stepId: 'email-customer',
    reason: /Outside addresses \(item 1\): This is not in the right format/,
    spec: () => {
      const spec = specWith([approval('approve', ['email-customer']), emailOutside()]);
      (spec.steps[1]!.config as { to: { addresses: string[] } }).to.addresses = ['not an address'];
      return spec;
    },
  },
  {
    name: 'two steps with the same identifier',
    rule: 'step-ids-unique',
    stepId: 'calculate',
    field: '/steps/1/id',
    reason: /Another step already uses the identifier "calculate"/,
    spec: () => specWith([stepOf('calculate'), stepOf('calculate')]),
  },
  {
    name: 'a step inside a for-each reusing an identifier',
    rule: 'step-ids-unique',
    stepId: 'notify',
    field: '/steps/1/config/steps/0/id',
    reason: /Another step already uses the identifier "notify"/,
    spec: () => {
      const loop = stepOf('for-each');
      (loop.config as { steps: Step[] }).steps = [stepOf('notify')];
      return specWith([stepOf('notify'), loop]);
    },
  },
  {
    name: 'a jump backwards',
    rule: 'forward-only',
    stepId: 'second',
    field: '/steps/1/next',
    reason: /can only go forward, to a later step/,
    spec: () =>
      specWith([stepOf('calculate', 'first'), { ...stepOf('calculate', 'second'), next: 'first' }]),
  },
  {
    name: 'a path back to an earlier step',
    rule: 'forward-only',
    stepId: 'choose',
    field: '/steps/1/config/cases/0/goto',
    reason: /can only go forward/,
    spec: () =>
      specWith([
        stepOf('calculate', 'first'),
        {
          ...stepOf('branch', 'choose'),
          config: { cases: [{ when: 'true', goto: 'first' }], otherwise: 'end' },
        } as Step,
      ]),
  },
  {
    name: 'a jump to a step that does not exist',
    rule: 'forward-only',
    stepId: 'first',
    field: '/steps/0/onError/then/goto',
    reason: /There is no step "nowhere"/,
    spec: () =>
      specWith([{ ...stepOf('calculate', 'first'), onError: { then: { goto: 'nowhere' } } }]),
  },
  {
    name: 'a jump out of a for-each',
    rule: 'forward-only',
    stepId: 'loop-inner',
    reason: /same list/,
    spec: () => {
      const loop = stepOf('for-each', 'loop');
      (loop.config as { steps: Step[] }).steps[0]!.next = 'end-step';
      return specWith([loop]);
    },
  },
  {
    name: 'a for-each inside a for-each',
    rule: 'no-nested-for-each',
    stepId: 'inner-loop',
    field: '/steps/0/config/steps/0/kind',
    reason: /cannot sit inside another one \(step 1 \("For each item step"\)\)/,
    spec: () => {
      const loop = stepOf('for-each', 'outer-loop');
      (loop.config as { steps: Step[] }).steps = [stepOf('for-each', 'inner-loop')];
      return specWith([loop]);
    },
  },
  {
    name: 'a formula using an input that is not declared',
    rule: 'inputs-resolve',
    stepId: 'calculate',
    field: '/steps/0/config/expression',
    reason: /uses the input "profit", which is not one of the automation's inputs/,
    spec: () =>
      specWith([{ ...stepOf('calculate'), config: { expression: 'inputs.profit * 2' } } as Step]),
  },
  {
    name: 'a formula using a later step',
    rule: 'inputs-resolve',
    stepId: 'first',
    reason: /uses the result of "second", which is not an earlier step/,
    spec: () =>
      specWith([
        {
          ...stepOf('calculate', 'first'),
          config: { expression: 'steps.second.output + 1' },
        } as Step,
        stepOf('calculate', 'second'),
      ]),
  },
  {
    name: 'a value using the current item outside a for-each',
    rule: 'inputs-resolve',
    stepId: 'notify',
    field: '/steps/0/config/message/expr',
    reason: /current item, which exists only inside "For each item"/,
    spec: () =>
      specWith([
        {
          ...stepOf('notify'),
          config: { recipients: { roles: ['admin'] }, message: { expr: 'item.name' } },
        } as Step,
      ]),
  },
  {
    name: 'an app action on a connection the organisation does not have',
    rule: 'tools-exist',
    stepId: 'tag',
    field: '/steps/0/config/connectionId',
    reason: /not one of your organisation's connected apps/,
    spec: () =>
      specWith([
        {
          ...stepOf('connector-tool', 'tag'),
          config: { connectionId: IDS.otherConnection, toolId: 'tag-invoice', input: { tag: 'x' } },
        } as Step,
      ]),
  },
  {
    name: 'an app action that does not exist',
    rule: 'tools-exist',
    stepId: 'tag',
    field: '/steps/0/config/toolId',
    reason: /"Company bank" has no action "delete-everything"/,
    spec: () =>
      specWith([
        {
          ...stepOf('connector-tool', 'tag'),
          config: { connectionId: IDS.connection, toolId: 'delete-everything', input: {} },
        } as Step,
      ]),
  },
  {
    name: 'an app action not allowed for automations',
    rule: 'tools-exist',
    stepId: 'tag',
    field: '/steps/0/config/toolId',
    reason: /"Tag an invoice" in "Company bank" has not been allowed for automations/,
    tools: createToolAccess([{ ...PAYMENTS_CONNECTION, grantedToolIds: [] }], [PAYMENTS_APP]),
    spec: () => specWith([stepOf('connector-tool', 'tag')]),
  },
  {
    name: 'an app action on a disconnected app',
    rule: 'tools-exist',
    stepId: 'tag',
    reason: /"Company bank" is not connected/,
    tools: createToolAccess([{ ...PAYMENTS_CONNECTION, status: 'disconnected' }], [PAYMENTS_APP]),
    spec: () => specWith([stepOf('connector-tool', 'tag')]),
  },
  {
    name: 'an app action missing an input it needs',
    rule: 'tools-exist',
    stepId: 'tag',
    field: '/steps/0/config/input/tag',
    reason: /"Tag an invoice" needs "Tag"/,
    spec: () =>
      specWith([
        {
          ...stepOf('connector-tool', 'tag'),
          config: { connectionId: IDS.connection, toolId: 'tag-invoice', input: {} },
        } as Step,
      ]),
  },
  {
    name: 'an input read with an app action that changes data',
    rule: 'tools-exist',
    field: '/inputs/2/binding/toolId',
    reason: /changes data in the app, so it cannot be used to read an input/,
    spec: () => {
      const spec = specWith([stepOf('notify')]);
      spec.inputs.push({
        key: 'tagged',
        label: 'Tagged',
        kind: 'record',
        binding: {
          kind: 'connector-tool',
          connectionId: IDS.connection,
          toolId: 'tag-invoice',
          input: { tag: 'x' },
        },
      });
      return spec;
    },
  },
  {
    name: 'a consequential app action with no approval before it',
    rule: 'consequential-covered',
    stepId: 'pay',
    field: '/steps/0',
    reason:
      /Step 1 \("Pay the supplier"\): It uses "Pay a supplier", which has consequences outside Playbook .* needs an approval before it on every path/,
    spec: () => specWith([pay()]),
  },
  {
    name: 'a company automation still pointing at a playbook requirement',
    rule: 'no-requirement-in-concrete',
    stepId: 'read',
    field: '/steps/0/config/source',
    reason: /still points at data the playbook needs/,
    spec: () =>
      specWith([
        {
          ...stepOf('read-data', 'read'),
          config: { source: { kind: 'requirement', entryId: IDS.requirement } },
        } as Step,
      ]),
  },
  {
    name: 'a schedule more often than once an hour',
    rule: 'schedule-interval',
    field: '/trigger/cron',
    reason:
      /When it runs › Schedule: This value is outside the allowed range. It would run more than once an hour/,
    spec: () =>
      specWith([stepOf('notify')], {
        trigger: { kind: 'schedule', cron: '*/15 * * * *', timezone: 'Europe/London' },
      }),
  },
  {
    name: 'a schedule that cannot be read',
    rule: 'schedule-interval',
    field: '/trigger/cron',
    reason: /The hour part "25" is outside 0 to 23/,
    spec: () =>
      specWith([stepOf('notify')], {
        trigger: { kind: 'schedule', cron: '0 25 * * *', timezone: 'Europe/London' },
      }),
  },
  {
    name: 'an automation set to follow itself',
    rule: 'no-self-trigger',
    field: '/trigger/filter/automationId',
    reason: /An automation cannot start itself/,
    automationId: IDS.automation,
    spec: () =>
      specWith([stepOf('notify')], {
        trigger: {
          kind: 'event',
          event: 'automation.run-succeeded',
          filter: { automationId: IDS.automation },
        },
      }),
  },
  {
    name: 'an automation following every automation, itself included',
    rule: 'no-self-trigger',
    field: '/trigger/filter/automationId',
    reason: /Choose which automation this one follows/,
    spec: () =>
      specWith([stepOf('notify')], {
        trigger: { kind: 'event', event: 'automation.run-succeeded' },
      }),
  },
  {
    name: 'a formula that is not written correctly',
    rule: 'formulas-parse',
    stepId: 'calculate',
    field: '/steps/0/config/expression',
    reason:
      /Step 1 \("Calculate step"\) › Settings › Formula: This formula is not written correctly near character/,
    spec: () =>
      specWith([{ ...stepOf('calculate'), config: { expression: 'inputs.revenue * (2' } } as Step]),
  },
  {
    name: 'a formula using a function formulas cannot use',
    rule: 'formulas-parse',
    stepId: 'rule',
    field: '/steps/0/config/rules/1/when',
    reason: /Settings › Rules \(item 2\) › Condition: This formula uses \$eval/,
    spec: () => {
      const step = stepOf('rule');
      (step.config as { rules: { when: string }[] }).rules[1]!.when = '$eval("true")';
      return specWith([step]);
    },
  },
  {
    name: 'an AI task whose answer fields are not valid fields',
    rule: 'ai-output-typed',
    stepId: 'ai-task',
    field: '/steps/0/config/output/fields/1',
    reason: /Result fields \(item 2\): This is not valid. Duplicate field key/,
    spec: () => {
      const step = stepOf('ai-task');
      const fields = (step.config as { output: { fields: unknown[] } }).output.fields;
      fields.push({ key: 'summary', label: 'Summary again', kind: 'text' });
      return specWith([step]);
    },
  },
  {
    name: 'an AI task answer with a field kind the metamodel does not have',
    rule: 'structure',
    stepId: 'ai-task',
    reason: /Result fields \(item 1\)/,
    spec: () => {
      const step = stepOf('ai-task');
      (step.config as { output: { fields: unknown[] } }).output.fields = [
        { key: 'x', label: 'X', kind: 'code' },
      ];
      return specWith([step]);
    },
  },
  {
    name: 'an approval that lists a step before it',
    rule: 'approval-covers',
    stepId: 'approve',
    field: '/steps/1/config/covers/0',
    reason: /can only approve steps that come after it/,
    spec: () => specWith([stepOf('calculate'), approval('approve', ['calculate'])]),
  },
  {
    name: 'two inputs with the same key',
    rule: 'input-keys-unique',
    field: '/inputs/1/key',
    reason: /Another input already uses the key "revenue"/,
    spec: () => {
      const spec = specWith([stepOf('notify')]);
      spec.inputs[1]!.key = 'revenue';
      return spec;
    },
  },
];

describe('validate: invalid specs', () => {
  it('Each kind of invalid spec is rejected with the step and the reason', async () => {
    for (const kind of INVALID) {
      const issues = await issuesOf(kind.spec(), kind.tools, kind.automationId);
      const matching = issues.filter(
        (i) =>
          i.rule === kind.rule &&
          (kind.stepId === undefined || i.stepId === kind.stepId) &&
          (kind.field === undefined || i.field === kind.field) &&
          kind.reason.test(i.message),
      );
      expect(matching, `${kind.name}:\n${summarise(issues).join('\n')}`).toHaveLength(1);
      const issue = matching[0]!;
      if (kind.stepId) expect(issue.message, kind.name).toMatch(/^Step \d+(\.\d+)? \("[^"]+"\)/);
      expect(findBannedTerms(issue.message), `${kind.name}: ${issue.message}`).toEqual([]);
    }
  });

  it('has an invalid spec for every rule in AUTOMATION_RULES', () => {
    expect(AUTOMATION_RULE_IDS).toHaveLength(AUTOMATION_RULES.length);
    const covered = new Set(INVALID.map((k) => k.rule));
    for (const rule of AUTOMATION_RULE_IDS) expect(covered.has(rule), rule).toBe(true);
  });

  for (const rule of AUTOMATION_RULE_IDS)
    it(`rule ${rule}: ${AUTOMATION_RULES.find((r) => r.startsWith(`${rule}:`))!.slice(rule.length + 2)}`, async () => {
      for (const kind of INVALID.filter((k) => k.rule === rule)) {
        const issues = await issuesOf(kind.spec(), kind.tools, kind.automationId);
        expect(only(issues, rule).length, kind.name).toBeGreaterThan(0);
        // Nothing but this problem: the cases are otherwise valid specs.
        expect(
          issues.filter((i) => i.rule !== rule && i.rule !== 'consequential-covered'),
          `${kind.name}:\n${summarise(issues).join('\n')}`,
        ).toEqual([]);
      }
    });

  it('lists every problem at once', async () => {
    const spec = specWith([
      stepOf('calculate', 'twice'),
      { ...stepOf('calculate', 'twice'), config: { expression: 'inputs.nothing' } } as Step,
      pay(),
    ]);
    const issues = await issuesOf(spec);
    expect(new Set(issues.map((i) => i.rule))).toEqual(
      new Set(['step-ids-unique', 'inputs-resolve', 'consequential-covered']),
    );
  });

  it('refuses data that is not a spec at all, with plain messages', async () => {
    for (const value of [null, 'a spec', [], { specVersion: 2 }]) {
      const issues = await issuesOf(value);
      expect(issues.length).toBeGreaterThan(0);
      for (const issue of issues) {
        expect(issue.rule).toBe('structure');
        expect(findBannedTerms(issue.message), issue.message).toEqual([]);
      }
    }
  });

  it('checks every app action against no connections at all', async () => {
    const issues = await issuesOf(everyKindSpec(), NO_TOOLS);
    expect(only(issues, 'tools-exist').map((i) => i.stepId)).toEqual(['connector-tool']);
  });

  it('checks that entries and datasets exist when asked to', async () => {
    const spec = specWith([stepOf('read-data', 'read')]);
    spec.inputs.push({
      key: 'target',
      label: 'Target',
      kind: 'number',
      binding: { kind: 'brain-entry', entryId: IDS.brainEntry, field: 'value' },
    });
    const seen: string[] = [];
    const result = await validateSpec(spec, {
      mode: 'concrete',
      tools: TOOLS,
      resolveBinding: async (binding) => {
        seen.push(binding.kind);
        return binding.kind !== 'dataset';
      },
    });
    expect(seen.sort()).toEqual(['brain-entry', 'dataset']);
    expect(summarise(only(result.issues, 'references-exist'))).toEqual([
      'references-exist read /steps/0/config/source: Step 1 ("Read data step") › Settings › Source: This points at something that does not exist or cannot be used here.',
    ]);
  });
});

describe('validate: approvals before consequential steps', () => {
  async function covered(steps: Step[]) {
    const issues = await issuesOf(specWith(steps));
    return only(issues, 'consequential-covered').map((i) => i.stepId);
  }

  it('A consequential action with no approval before it is rejected', async () => {
    // A payment and an email to an outside address, with no approval at all.
    expect(await covered([pay(), emailOutside()])).toEqual(['pay', 'email-customer']);
    // An approval that does not list them.
    expect(await covered([approval('approve', []), pay()])).toEqual(['pay']);
    // An approval after them.
    const after = await issuesOf(specWith([pay(), approval('approve', ['pay'])]));
    expect(only(after, 'consequential-covered').map((i) => i.stepId)).toEqual(['pay']);
    // Approved on one path but not on the other.
    const onePath = await issuesOf(
      specWith([
        {
          id: 'choose',
          kind: 'branch',
          label: 'Large payment?',
          config: { cases: [{ when: 'inputs.revenue > 1000', goto: 'approve' }], otherwise: 'pay' },
        },
        approval('approve', ['pay']),
        pay(),
      ]),
    );
    const message = only(onePath, 'consequential-covered')[0]?.message ?? '';
    expect(message).toMatch(
      /step 2 \("Approve pay"\) approves it, but some paths reach it without that approval/,
    );
    // A failed approval that lets the run carry on approves nothing.
    expect(
      await covered([approval('approve', ['pay'], { onError: { then: 'continue' } }), pay()]),
    ).toEqual(['pay']);
    // An approval inside a for-each does not approve anything after it: there may be no items.
    const loop = stepOf('for-each', 'loop');
    (loop.config as { steps: Step[] }).steps = [approval('approve', ['pay'])];
    expect(await covered([loop, pay()])).toEqual(['pay']);
    // A step that skips the approval with a jump.
    expect(
      await covered([
        { ...stepOf('calculate', 'calc'), next: 'pay' },
        approval('approve', ['pay']),
        pay(),
      ]),
    ).toEqual(['pay']);
  });

  it('accepts consequential steps approved on every path', async () => {
    expect(
      await covered([approval('approve', ['pay', 'email-customer']), pay(), emailOutside()]),
    ).toEqual([]);
    // On both paths, by different approvals.
    expect(
      await covered([
        {
          id: 'choose',
          kind: 'branch',
          label: 'Which approver?',
          config: {
            cases: [{ when: 'inputs.revenue > 1000', goto: 'board' }],
            otherwise: 'finance',
          },
        },
        { ...approval('board', ['pay']), next: 'pay' },
        approval('finance', ['pay']),
        pay(),
      ]),
    ).toEqual([]);
    // Before a for-each, for the steps inside it; and inside it, for each item.
    const loop = stepOf('for-each', 'loop');
    (loop.config as { steps: Step[] }).steps = [pay('pay-each')];
    expect(await covered([approval('approve', ['pay-each']), loop])).toEqual([]);
    const inner = stepOf('for-each', 'loop');
    (inner.config as { steps: Step[] }).steps = [
      approval('approve', ['pay-each']),
      pay('pay-each'),
    ];
    expect(await covered([inner])).toEqual([]);
    // Email to members only is a write, not consequential.
    expect(await covered([stepOf('email')])).toEqual([]);
  });

  it('records which steps are consequential and which approvals cover them', async () => {
    const result = await validateSpec(specWith([approval('approve', ['pay']), pay()]), {
      mode: 'concrete',
      tools: TOOLS,
    });
    const validated = requireValidSpec(result);
    expect(validated.consequentialStepIds).toEqual(['pay']);
    expect(validated.steps.get('pay')).toMatchObject({
      risk: 'consequential',
      approvedBy: ['approve'],
    });
  });
});

describe('validate: schedules', () => {
  it('allows at most one run an hour, and reads names, ranges and steps', () => {
    expect(checkSchedule('0 * * * *', 'Europe/London')).toEqual([]);
    expect(checkSchedule('30 9 * * MON-FRI', 'Europe/London')).toEqual([]);
    expect(checkSchedule('0 0,23 1 JAN,jul *', 'UTC')).toEqual([]);
    expect(checkSchedule('0,30 9 * * *', 'UTC')[0]).toMatchObject({ code: 'out-of-range' });
    expect(checkSchedule('* * * * *', 'UTC')[0]).toMatchObject({ code: 'out-of-range' });
    expect(checkSchedule('0 9 * *', 'UTC')[0]).toMatchObject({ code: 'invalid-format' });
    expect(checkSchedule('0 9 * * 8', 'UTC')[0]).toMatchObject({ code: 'invalid-format' });
    expect(checkSchedule('0 9 * * *', 'Mars/Olympus')[0]).toMatchObject({ part: 'timezone' });
  });

  it('describes schedules in plain language', () => {
    expect(describeSchedule('0 9 * * 1', 'Europe/London')).toBe(
      'every Monday, at 09:00 (Europe/London time)',
    );
    expect(describeSchedule('15 * * * *', 'UTC')).toBe(
      'every day, every hour at 15 minutes past (UTC time)',
    );
    expect(describeSchedule('0 8,17 1 */3 *', 'UTC')).toBe(
      'on the 1st of the month in January, April, July and October, at 08:00 and 17:00 (UTC time)',
    );
  });
});

describe('validate: messages', () => {
  it('never uses words the product avoids', async () => {
    const spec = everyKindSpec() as AutomationSpec & Record<string, unknown>;
    spec.extra = true;
    const all: SpecIssue[] = [...(await issuesOf(spec))];
    for (const kind of INVALID)
      all.push(...(await issuesOf(kind.spec(), kind.tools, kind.automationId)));
    for (const issue of all) expect(findBannedTerms(issue.message), issue.message).toEqual([]);
  });
});
