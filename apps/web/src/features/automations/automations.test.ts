import { describe, expect, it } from 'vitest';
import {
  ORG_ROLES,
  PAUSED_REASONS,
  STEP_KINDS,
  STEP_KIND_LABELS,
  findBannedTerms,
  type AutomationSpec,
  type Step,
} from '@playbook/contracts';
import { END_ID, START_ID, layoutWorkflow } from './diagram-layout';
import {
  INVALIDATION_LABELS,
  PAUSED_REASON_LABELS,
  STATE_EXPLANATIONS,
  STEP_KIND_HINTS,
  STEP_KIND_ORDER,
  STEP_STATUS_LABELS,
  automationAllows,
  runTriggerText,
  stepKindLabel,
  valueText,
} from './labels';
import { runInputValue, runInputsFromForm, runTimeInputs } from './run-inputs';
import {
  allStepIds,
  coverableSteps,
  emptySpec,
  fromLiteral,
  fromValue,
  issuesForStep,
  moveItem,
  nameFromWords,
  newStep,
  setAt,
  tidySpec,
  toLiteral,
  toValue,
  uniqueName,
} from './spec-draft';

const calc = (id: string, label = `Work out ${id}`): Step => ({
  id,
  kind: 'calculate',
  label,
  config: { expression: '1 + 1' },
});

describe('automation screen words', () => {
  it('names every step kind with STEP_KIND_LABELS, never the internal kind, and explains each', () => {
    for (const kind of STEP_KINDS) {
      expect(stepKindLabel(kind)).toBe(STEP_KIND_LABELS[kind]);
      expect(STEP_KIND_HINTS[kind]).toMatch(/\.$/);
      if (kind.includes('-')) expect(STEP_KIND_HINTS[kind]).not.toContain(kind);
    }
    expect([...STEP_KIND_ORDER].sort()).toEqual([...STEP_KINDS].sort());
    expect(stepKindLabel('connector-tool')).toBe('App action');
  });

  it('has plain words for every state, pause reason, return to draft and step status, with no banned term', () => {
    const texts = [
      ...Object.values(STATE_EXPLANATIONS),
      ...Object.values(INVALIDATION_LABELS),
      ...Object.values(STEP_STATUS_LABELS),
      ...Object.values(STEP_KIND_HINTS),
      ...PAUSED_REASONS.map((r) => PAUSED_REASON_LABELS[r]),
    ];
    for (const text of texts) expect(findBannedTerms(text)).toEqual([]);
    expect(PAUSED_REASON_LABELS['organisation-paused']).toMatch(/organisation/);
  });

  it('offers each action by the permission matrix: approval to owners, admins and approvers, the pause switch to owners and admins', () => {
    const allowed = (action: Parameters<typeof automationAllows>[1]) =>
      ORG_ROLES.filter((role) => automationAllows(role, action));
    expect(allowed('approve')).toEqual(['owner', 'admin', 'approver']);
    expect(allowed('pauseAll')).toEqual(['owner', 'admin']);
    expect(allowed('run')).toEqual(['owner', 'admin', 'approver', 'editor']);
    expect(allowed('edit')).toEqual(['owner', 'admin', 'approver', 'editor']);
    expect(allowed('view')).toEqual([...ORG_ROLES]);
  });

  it('describes how a run started and what a step gave, in plain words', () => {
    expect(runTriggerText({ kind: 'manual' }, 'live')).toBe('Started by hand');
    expect(runTriggerText({ kind: 'test' }, 'test')).toBe('Test run');
    expect(runTriggerText({ kind: 'event', event: 'dataset.updated' }, 'live')).toBe(
      'When a dataset is updated',
    );
    expect(valueText(1500)).toBe('1,500');
    expect(valueText(true)).toBe('Yes');
    expect(valueText({ value: 12.5, unit: 'GBP' })).toBe('12.5 GBP');
    expect(valueText({ total: 3, _aiGenerated: {} })).toBe('total: 3');
    expect(valueText([1, 2, 3, 4, 5, 6, 7])).toBe('1; 2; 3; 4; 5; and 2 more');
    expect(valueText(null)).toBe('Nothing');
  });
});

describe('the step editor working copy', () => {
  it('makes names formulas can use, and keeps them unique', () => {
    expect(nameFromWords('Work out the VAT')).toBe('workOutTheVat');
    expect(nameFromWords('2024 totals')).toBe('totals');
    expect(nameFromWords('!!!', 'input')).toBe('input');
    expect(uniqueName('calculate', ['calculate', 'calculate2'])).toBe('calculate3');
  });

  it('makes a new step of every kind with its settings and a name no other step has', () => {
    const taken = ['calculate'];
    for (const kind of STEP_KINDS) {
      const step = newStep(kind, taken);
      expect(step.kind).toBe(kind);
      expect(taken).not.toContain(step.id);
      expect(step.id).toMatch(/^[a-z][a-zA-Z0-9-]*$/);
      expect(step.config).toBeTypeOf('object');
    }
  });

  it('finds steps at every level, and the later steps an approval may cover', () => {
    const spec: AutomationSpec = {
      ...emptySpec('Totals'),
      steps: [
        {
          id: 'ask',
          kind: 'approval',
          label: 'Ask',
          config: { approvers: { roles: ['owner'] }, message: 'Go?' },
        },
        {
          id: 'each',
          kind: 'for-each',
          label: 'Each invoice',
          config: {
            items: '[1,2]',
            maxItems: 10,
            as: 'invoice',
            steps: [calc('inner'), calc('inner2')],
          },
        },
        calc('last'),
      ],
    };
    expect(allStepIds(spec.steps)).toEqual(['ask', 'each', 'inner', 'inner2', 'last']);
    expect(coverableSteps(spec, [0]).map((s) => s.id)).toEqual(['each', 'inner', 'inner2', 'last']);
    expect(coverableSteps(spec, [1, 0]).map((s) => s.id)).toEqual(['inner2']);
  });

  it('types values as text or a formula, and fixed values as text, numbers or yes and no', () => {
    expect(fromValue('Hello')).toEqual({ mode: 'text', text: 'Hello' });
    expect(fromValue({ expr: 'steps.a.output' })).toEqual({
      mode: 'formula',
      text: 'steps.a.output',
    });
    expect(fromValue(5)).toEqual({ mode: 'formula', text: '5' });
    expect(toValue('formula', 'inputs.a')).toEqual({ expr: 'inputs.a' });
    expect(toValue('text', 'Hi')).toBe('Hi');
    expect(fromLiteral(3)).toEqual({ kind: 'number', text: '3' });
    expect(fromLiteral(false)).toEqual({ kind: 'boolean', text: 'no' });
    expect(fromLiteral({ a: 1 })).toBeUndefined();
    expect(toLiteral('number', '1,200')).toBe(1200);
    expect(toLiteral('number', 'lots')).toBe('lots');
    expect(toLiteral('boolean', 'yes')).toBe(true);
  });

  it('changes a copy, moves steps, and tidies optional text before saving', () => {
    const spec = { ...emptySpec('Old'), steps: [calc('a'), calc('b')] };
    const changed = setAt(spec, ['steps', 1, 'label'], 'Second');
    expect(changed.steps[1]!.label).toBe('Second');
    expect(spec.steps[1]!.label).toBe('Work out b');
    expect(moveItem(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(setAt({ a: 1, b: 2 }, ['b'], undefined)).toEqual({ a: 1 });
    const messy: AutomationSpec = {
      ...spec,
      description: ' ',
      inputs: [
        {
          key: 'x',
          label: 'X',
          kind: 'number',
          unit: '',
          required: false,
          binding: { kind: 'run-input' },
        },
      ],
      steps: [
        { ...calc('a'), explanation: '', next: undefined, onError: {} } as Step,
        {
          id: 'ask',
          kind: 'approval',
          label: 'Ask',
          config: { approvers: { roles: ['owner'] }, message: 'Go?', covers: [] },
        },
      ],
      onFailure: { notify: {} },
    };
    const tidy = tidySpec(messy, 'New name');
    expect(tidy.name).toBe('New name');
    expect(tidy).not.toHaveProperty('description');
    expect(tidy).not.toHaveProperty('onFailure');
    expect(tidy.inputs[0]).toEqual({
      key: 'x',
      label: 'X',
      kind: 'number',
      binding: { kind: 'run-input' },
    });
    expect(tidy.steps[0]).toEqual(calc('a'));
    expect(tidy.steps[1]!.config).not.toHaveProperty('covers');
  });

  it("shows core's problems beside the step they are in", () => {
    const error = {
      code: 'AUTOMATION_INVALID' as const,
      message: 'This automation is not valid.',
      details: {
        issues: [
          {
            field: '/steps/1/config/expression',
            code: 'invalid' as const,
            message: 'Step 2: bad formula',
            stepId: 'b',
          },
          { field: '/steps/0/label', code: 'required' as const, message: 'Step 1: needs a name' },
          { field: '/trigger', code: 'invalid' as const, message: 'Trigger problem' },
        ],
      },
    };
    expect(issuesForStep(error, 'b', '/steps/1')).toEqual(['Step 2: bad formula']);
    expect(issuesForStep(error, 'a', '/steps/0')).toEqual(['Step 1: needs a name']);
    expect(issuesForStep(undefined, 'a', '/steps/0')).toEqual([]);
  });
});

describe('the workflow diagram layout', () => {
  it('draws a start, every step in order, a for-each holding its steps, and an end', () => {
    const spec: AutomationSpec = {
      ...emptySpec('Invoices'),
      steps: [
        calc('total'),
        {
          id: 'each',
          kind: 'for-each',
          label: 'Each invoice',
          config: { items: '[1]', maxItems: 5, as: 'invoice', steps: [calc('inner')] },
        },
        calc('last'),
      ],
    };
    const diagram = layoutWorkflow(spec, { trigger: 'Runs when someone starts it.' });
    expect(diagram.nodes.map((n) => [n.id, n.kind, n.number ?? ''])).toEqual([
      [START_ID, 'start', ''],
      ['total', 'step', '1'],
      ['each', 'group', '2'],
      ['inner', 'step', '2.1'],
      ['last', 'step', '3'],
      [END_ID, 'end', ''],
    ]);
    expect(diagram.nodes.find((n) => n.id === 'inner')).toMatchObject({
      parentId: 'each',
      kindLabel: 'Calculate',
    });
    expect(diagram.nodes.find((n) => n.id === 'each')!.kindLabel).toBe('For each item');
    const ys = diagram.nodes.filter((n) => !n.parentId).map((n) => n.y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    expect(diagram.edges.map((e) => [e.source, e.target, e.kind])).toEqual([
      [START_ID, 'total', 'next'],
      ['total', 'each', 'next'],
      ['each', 'last', 'next'],
      ['last', END_ID, 'next'],
    ]);
  });

  it('draws the paths of a choose-a-path step, jumps, error paths and run statuses', () => {
    const spec: AutomationSpec = {
      ...emptySpec('Paths'),
      steps: [
        {
          id: 'choose',
          kind: 'branch',
          label: 'Big or small',
          config: {
            cases: [{ when: 'true', goto: 'big', label: 'Big order' }],
            otherwise: 'small',
          },
        },
        { ...calc('small'), next: 'end', onError: { then: { goto: 'big' } } },
        calc('big'),
      ],
    };
    const diagram = layoutWorkflow(spec, { statuses: { choose: 'succeeded', small: 'skipped' } });
    expect(diagram.edges.map((e) => [e.source, e.target, e.kind, e.label ?? ''])).toEqual([
      [START_ID, 'choose', 'next', ''],
      ['choose', 'big', 'path', 'Big order'],
      ['choose', 'small', 'path', 'Otherwise'],
      ['small', END_ID, 'jump', ''],
      ['small', 'big', 'error', 'If it fails'],
      ['big', END_ID, 'next', ''],
    ]);
    expect(diagram.nodes.find((n) => n.id === 'small')!.status).toBe('skipped');
    expect(layoutWorkflow(emptySpec('None')).edges).toEqual([
      expect.objectContaining({ source: START_ID, target: END_ID }),
    ]);
  });
});

describe('run-time inputs', () => {
  it('reads the values typed for a run in the kind each input declares', () => {
    const spec: AutomationSpec = {
      ...emptySpec('Run'),
      inputs: [
        { key: 'total', label: 'Total', kind: 'number', binding: { kind: 'run-input' } },
        { key: 'fixed', label: 'Fixed', kind: 'number', binding: { kind: 'constant', value: 1 } },
      ],
    };
    expect(runTimeInputs(spec).map((i) => i.key)).toEqual(['total']);
    expect(runInputValue('number', '1,500')).toBe(1500);
    expect(runInputValue('number', '')).toBeUndefined();
    expect(runInputValue('quantity', '12', 'GBP')).toEqual({ value: 12, unit: 'GBP' });
    expect(runInputValue('boolean', '')).toBe(false);
    expect(runInputValue('list', '[1, 2]')).toEqual([1, 2]);
    const form = new FormData();
    form.set('kind:total', 'number');
    form.set('input:total', '42');
    form.set('kind:note', 'text');
    form.set('input:note', '');
    form.set('kind:urgent', 'boolean');
    form.set('input:urgent', 'on');
    expect(runInputsFromForm(form)).toEqual({ total: 42, urgent: true });
  });
});
