/** explain(spec): every step kind in plain language, with the standard words and none it avoids. */
import { describe, expect, it } from 'vitest';
import { STEP_KINDS, STEP_KIND_LABELS, findBannedTerms, type Step } from '@playbook/contracts';
import {
  explain,
  explanationForApi,
  type SpecExplanation,
  type StepExplanation,
} from '../src/index.js';
import { IDS, TOOLS, everyKindSpec, specWith, stepOf } from './specs.js';

function allSteps(steps: StepExplanation[]): StepExplanation[] {
  return steps.flatMap((s) => [s, ...allSteps(s.steps ?? [])]);
}

function allText(explanation: SpecExplanation): string[] {
  return [
    explanation.summary,
    explanation.trigger,
    explanation.limits,
    ...(explanation.onFailure ? [explanation.onFailure] : []),
    ...explanation.inputs.map((i) => i.text),
    ...allSteps(explanation.steps).flatMap((s) => [s.kindLabel, s.explanation]),
  ];
}

describe('explain', () => {
  it('Every step kind has an explanation', () => {
    const explanation = explain(everyKindSpec(), { tools: TOOLS });
    const byKind = new Map(allSteps(explanation.steps).map((s) => [s.kind, s]));
    for (const kind of STEP_KINDS) {
      const step = byKind.get(kind);
      expect(step, kind).toBeDefined();
      expect(step!.kindLabel, kind).toBe(STEP_KIND_LABELS[kind]);
      expect(step!.explanation.length, kind).toBeGreaterThan(20);
      expect(step!.explanation, kind).toMatch(/^[A-Z].*\.$/);
      expect(findBannedTerms(step!.explanation), `${kind}: ${step!.explanation}`).toEqual([]);
      // The internal kind name never appears.
      if (kind.includes('-')) expect(step!.explanation, kind).not.toContain(kind);
    }
  });

  it('says what each step does, naming inputs, steps, people and app actions', () => {
    const explanation = explain(everyKindSpec(), { tools: TOOLS });
    const text = new Map(allSteps(explanation.steps).map((s) => [s.stepId, s.explanation]));
    expect(text.get('read-data')).toBe(
      'Reads a dataset (its latest version). It keeps only the rows that meet a condition.',
    );
    expect(text.get('calculate')).toBe(
      'Works out a value from "Revenue", with a formula. The result is in GBP.',
    );
    expect(text.get('rule')).toContain('Applies 2 rules in order');
    expect(text.get('rule')).toContain('"Large customer"');
    expect(text.get('rule')).toContain('If none matches, the result is "small".');
    expect(text.get('branch')).toBe(
      'Chooses what happens next: if "Has revenue", it goes to step 12 ("Tell the team"). Otherwise it stops here.',
    );
    expect(text.get('ai-task')).toContain('Asks AI to help with: Summarise the month.');
    expect(text.get('ai-task')).toContain('Every answer must cite its sources.');
    expect(text.get('ai-task')).toContain('marked as suggested by AI');
    expect(text.get('approval')).toBe(
      'Waits for owners and approvers to approve. They see the message "Please approve." If nobody decides within 48 hours, it counts as rejected. If it is rejected, the run stops.',
    );
    expect(text.get('report')).toBe(
      'Saves a report, "Monthly summary", with 1 section ("Revenue") and the sources it used. It is shared with admins.',
    );
    expect(text.get('notify')).toBe('Sends an in-app message to admins.');
    expect(text.get('email')).toBe('Sends an email to owners.');
    expect(text.get('connector-tool')).toBe(
      'Uses "Tag an invoice" in Company bank. It changes data in the app.',
    );
    expect(text.get('for-each')).toBe(
      'Repeats the 1 step below for each item in "Invoice lines", up to 50 items. Each item is called "line".',
    );
    expect(text.get('for-each-inner')).toBe(
      'Works out a value from the current item, with a formula.',
    );
    const loop = explanation.steps.find((s) => s.kind === 'for-each');
    expect(loop?.steps?.map((s) => s.number)).toEqual(['10.1']);
  });

  it('explains approvals of consequential steps, jumps, retries and outside email', () => {
    const steps: Step[] = [
      {
        id: 'approve',
        kind: 'approval',
        label: 'Finance approves',
        config: {
          approvers: { roles: ['approver'], userIds: ['u1', 'u2'] },
          message: 'Pay the invoice?',
          covers: ['pay', 'email-customer'],
        },
      },
      {
        id: 'pay',
        kind: 'connector-tool',
        label: 'Pay the supplier',
        timeoutSeconds: 120,
        onError: { retry: { maxAttempts: 3, backoffSeconds: 60 }, then: { goto: 'end-step' } },
        config: {
          connectionId: IDS.connection,
          toolId: 'pay-supplier',
          input: { supplier: 'Acme', amount: 10 },
        },
      },
      {
        id: 'email-customer',
        kind: 'email',
        label: 'Email the customer',
        explanation: 'So they know it is paid.',
        next: 'end-step',
        config: { to: { addresses: ['customer@example.com'] }, subject: 'Paid', body: 'Paid.' },
      },
    ];
    const explanation = explain(specWith(steps), { tools: TOOLS });
    const [approve, pay, email] = explanation.steps;
    expect(approve!.explanation).toContain(
      'Waits for approvers and 2 named people to approve before step 2 ("Pay the supplier") and step 3 ("Email the customer") can go ahead.',
    );
    expect(pay!.risk).toBe('consequential');
    expect(pay!.explanation).toBe(
      'Uses "Pay a supplier" in Company bank. It has consequences outside Playbook, such as payments, messages or deletions, so it needs an approval before it. It may take up to 2 minutes. If it fails, it is tried up to 3 times in all, waiting 1 minute between tries. If it still fails, the run goes to step 4 ("Tell the team").',
    );
    expect(email!.risk).toBe('consequential');
    expect(email!.explanation).toBe(
      'Sends an email to 1 outside address. Email to outside addresses needs an approval before it. Then it goes to step 4 ("Tell the team").',
    );
    expect(email!.authorNote).toBe('So they know it is paid.');
  });

  it('describes app actions it cannot look up without naming anything it does not know', () => {
    const explanation = explain(specWith([stepOf('connector-tool')]));
    expect(explanation.steps[0]!.explanation).toBe(
      'Uses the action "tag-invoice" in a connected app. It has consequences outside Playbook, such as payments, messages or deletions, so it needs an approval before it.',
    );
  });

  it('explains the trigger, inputs, limits and who is told of failures', () => {
    const spec = specWith([stepOf('notify')], {
      trigger: { kind: 'schedule', cron: '0 9 * * 1', timezone: 'Europe/London' },
      limits: { maxDurationSeconds: 1800, maxAiCalls: 2 },
      onFailure: { notify: { roles: ['owner', 'admin'] } },
    });
    spec.inputs.push({
      key: 'costs',
      label: 'Costs',
      kind: 'quantity',
      unit: 'GBP',
      binding: { kind: 'requirement', entryId: IDS.requirement },
    });
    const explanation = explain(spec);
    expect(explanation.trigger).toBe('Runs every Monday, at 09:00 (Europe/London time).');
    expect(explanation.summary).toBe(
      'Closes the month. Runs every Monday, at 09:00 (Europe/London time). It has 2 steps.',
    );
    expect(explanation.inputs.map((i) => i.text)).toEqual([
      'Revenue comes from a value given by the person who starts the run. It is required.',
      'Invoice lines comes from a fixed value, a list of 0 items.',
      "Costs comes from data the playbook needs, linked to your company's data with a data link when the automation is set up. It is in GBP.",
    ]);
    expect(explanation.limits).toBe(
      'Each run may take up to 30 minutes, make up to 2 AI calls, cost up to $2 and use up to 100 app actions.',
    );
    expect(explanation.onFailure).toBe('If a run fails, owners and admins are told.');

    for (const [trigger, text] of [
      [{ kind: 'manual' }, 'Runs when someone starts it.'],
      [{ kind: 'event', event: 'dataset.updated' }, 'Runs when any dataset is updated.'],
      [{ kind: 'event', event: 'update.adopted' }, 'Runs when an update from source is adopted.'],
      [
        { kind: 'event', event: 'brain.entry-changed' },
        'Runs when an entry in the Company Brain changes.',
      ],
      [
        {
          kind: 'event',
          event: 'automation.run-succeeded',
          filter: { automationId: IDS.automation },
        },
        'Runs when a chosen automation completes a run.',
      ],
    ] as const)
      expect(explain(specWith([stepOf('notify')], { trigger })).trigger).toBe(text);
  });

  it('has the Explanation shape the API declares, steps inside a for-each in order', () => {
    const wire = explanationForApi(explain(everyKindSpec(), { tools: TOOLS }));
    expect(wire.trigger).toBe('Runs when someone starts it.');
    expect(wire.steps.map((s) => s.stepId).slice(8, 11)).toEqual([
      'connector-tool',
      'for-each',
      'for-each-inner',
    ]);
    for (const step of wire.steps)
      expect(Object.keys(step).sort()).toEqual(['explanation', 'label', 'risk', 'stepId']);
  });

  it('never writes a word the product avoids', () => {
    const texts = [
      ...allText(explain(everyKindSpec(), { tools: TOOLS })),
      ...allText(explain(everyKindSpec())),
    ];
    for (const text of texts) expect(findBannedTerms(text), text).toEqual([]);
  });
});
