/**
 * WP-30: each built-in step executor on its own, with services that only record what they are
 * asked (no database). The database-backed tests, with the real services, are in steps.test.ts.
 */
import { describe, expect, it } from 'vitest';
import {
  HubError,
  STEP_KINDS,
  findBannedTerms,
  validationError,
  type StepResult,
} from '@hub/contracts';
import { AI_GENERATED_KEY as CORE_AI_GENERATED_KEY } from '@hub/core';
import {
  AI_GENERATED_KEY,
  BUILT_IN_STEP_EXECUTORS,
  RUNNER_STEP_KINDS,
  asText,
  builtInStepExecutors,
  failedStepResult,
} from '../src/index.js';
import { recordingServices, runStep, step } from './steps-helpers.js';

type Failed = Extract<StepResult, { status: 'failed' }>;
type Succeeded = Extract<StepResult, { status: 'succeeded' }>;
type Simulated = Extract<StepResult, { status: 'simulated' }>;

const sales = [
  { month: '2026-01', revenue: 1200 },
  { month: '2026-02', revenue: 900 },
  { month: '2026-03', revenue: 1500 },
];

/** One valid and one invalid case per step kind, each checked by the acceptance test. */
const CASES: Record<
  Exclude<(typeof STEP_KINDS)[number], 'approval'>,
  {
    valid: () => Promise<void>;
    invalid: () => Promise<void>;
  }
> = {
  'read-data': {
    async valid() {
      const s = recordingServices();
      const r = (await runStep(
        step('read', 'read-data', {
          source: { kind: 'constant', value: sales },
          filter: 'row.revenue >= 1000',
          as: 'table',
        }),
        s,
      )) as Succeeded;
      expect(r.status).toBe('succeeded');
      expect(r.output).toEqual([sales[0], sales[2]]);
    },
    async invalid() {
      const r = (await runStep(
        step('read', 'read-data', {
          source: { kind: 'constant', value: 1200 },
          filter: 'row.revenue >= 1000',
        }),
        recordingServices(),
      )) as Failed;
      expect(r).toMatchObject({ status: 'failed', retryable: false });
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.message).toContain('A filter needs a table or list');
    },
  },
  calculate: {
    async valid() {
      const r = (await runStep(
        step('profit', 'calculate', {
          expression: 'inputs.revenue - inputs.costs',
          outputKind: 'quantity',
          unit: 'GBP',
        }),
        recordingServices(),
        { inputs: { revenue: 1200, costs: 800 } },
      )) as Succeeded;
      expect(r).toMatchObject({ status: 'succeeded', output: { value: 400, unit: 'GBP' } });
    },
    async invalid() {
      const r = (await runStep(
        step('profit', 'calculate', { expression: 'inputs.revenue', outputKind: 'text' }),
        recordingServices(),
        { inputs: { revenue: 1200 } },
      )) as Failed;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.message).toContain('should give text, but it gave the number 1200');
    },
  },
  rule: {
    async valid() {
      const r = (await runStep(
        step('band', 'rule', {
          rules: [
            { when: 'inputs.margin < 0.2', output: 'act now', label: 'Low margin' },
            { when: 'inputs.margin < 0.35', output: 'watch', label: 'Thin margin' },
          ],
          default: 'healthy',
        }),
        recordingServices(),
        { inputs: { margin: 0.3 } },
      )) as Succeeded;
      expect(r.output).toBe('watch');
      expect(r.decision).toEqual({
        matched: 'Rule 2 ("Thin margin")',
        explanation:
          'Rule 2 ("Thin margin") applied, the first of 2 to do so, so the result is the text "watch".',
      });
    },
    async invalid() {
      const r = (await runStep(
        step('band', 'rule', { rules: [{ when: 'inputs.margin < 0.2', output: 'act now' }] }),
        recordingServices(),
        { inputs: { margin: 0.5 } },
      )) as Failed;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.message).toContain(
        'None of the 1 rules applied, and this step has no default',
      );
    },
  },
  branch: {
    async valid() {
      const r = (await runStep(
        step('route', 'branch', {
          cases: [{ when: 'inputs.revenue > 1000', goto: 'celebrate', label: 'Big month' }],
          otherwise: 'end',
        }),
        recordingServices(),
        { inputs: { revenue: 1500 } },
      )) as Succeeded;
      expect(r).toMatchObject({ status: 'succeeded', next: 'celebrate' });
      expect(r.decision?.explanation).toBe(
        'Path 1 ("Big month") applied, so the run goes on to step "celebrate".',
      );
    },
    async invalid() {
      const r = (await runStep(
        step('route', 'branch', {
          cases: [{ when: 'inputs.revenue', goto: 'celebrate' }],
          otherwise: 'end',
        }),
        recordingServices(),
        { inputs: { revenue: 1500 } },
      )) as Failed;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.message).toContain('must give yes or no, but it gave the number 1500');
    },
  },
  'ai-task': {
    async valid() {
      const s = recordingServices();
      const r = (await runStep(
        step('summarise', 'ai-task', {
          purpose: 'Summarise the month',
          instructions: 'Say in one sentence how the month went.',
          inputs: { revenue: { expr: 'inputs.revenue' } },
          output: { fields: [{ key: 'summary', label: 'Summary', kind: 'text', required: true }] },
          modelTier: 'fast',
        }),
        s,
        { inputs: { revenue: 1500 } },
      )) as Succeeded;
      expect(s.recorded.ai[0]).toMatchObject({
        inputs: { revenue: 1500 },
        requireCitations: false,
        modelTier: 'fast',
      });
      expect(r).toMatchObject({ status: 'succeeded', aiCallId: 'ai-call-1' });
      expect(r.output).toEqual({
        summary: 'Margins are healthy.',
        [AI_GENERATED_KEY]: {
          aiCallId: 'ai-call-1',
          purpose: 'Summarise the month',
          stepId: 'summarise',
        },
      });
    },
    async invalid() {
      const s = recordingServices();
      const r = (await runStep(
        step('summarise', 'ai-task', {
          purpose: 'Summarise',
          instructions: 'Summarise.',
          inputs: { revenue: { expr: '$eval("1 + 1")' } },
          output: { fields: [{ key: 'summary', label: 'Summary', kind: 'text' }] },
        }),
        s,
      )) as Failed;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(s.recorded.ai).toHaveLength(0);
    },
  },
  report: {
    async valid() {
      const s = recordingServices();
      const r = (await runStep(
        step('report', 'report', {
          title: 'Monthly margin review',
          sections: [
            { heading: 'Revenue', body: { expr: 'inputs.revenue' } },
            { heading: 'Note', body: 'Prepared by the automation.' },
          ],
        }),
        s,
        { inputs: { revenue: 1500 } },
      )) as Succeeded;
      expect(r).toMatchObject({
        status: 'succeeded',
        output: { reportId: 'report-1', title: 'Monthly margin review' },
      });
      expect(s.recorded.reports[0]).toEqual({
        title: 'Monthly margin review',
        sections: [
          { heading: 'Revenue', body: 1500 },
          { heading: 'Note', body: 'Prepared by the automation.' },
        ],
        sources: [],
      });
    },
    async invalid() {
      const s = recordingServices();
      const r = (await runStep(
        step('report', 'report', {
          title: 'Monthly margin review',
          sections: [{ heading: 'Revenue', body: { expr: 'inputs.missing' } }],
        }),
        s,
      )) as Failed;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.message).toContain('The section "Revenue" has nothing in it');
      expect(s.sideEffects()).toBe(0);
    },
  },
  notify: {
    async valid() {
      const s = recordingServices();
      const r = await runStep(
        step('tell', 'notify', {
          recipients: { roles: ['owner'] },
          message: { expr: '"Revenue was " & $string(inputs.revenue)' },
        }),
        s,
        { inputs: { revenue: 1500 } },
      );
      expect(r.status).toBe('succeeded');
      expect(s.recorded.notifications).toEqual([
        { recipients: { roles: ['owner'] }, message: 'Revenue was 1500' },
      ]);
    },
    async invalid() {
      const s = recordingServices();
      const r = (await runStep(
        step('tell', 'notify', { recipients: { roles: ['owner'] }, message: { expr: 'inputs.x' } }),
        s,
      )) as Failed;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.message).toContain('The message is empty');
      expect(s.sideEffects()).toBe(0);
    },
  },
  email: {
    async valid() {
      const s = recordingServices();
      const r = await runStep(
        step('mail', 'email', {
          to: {
            userIds: ['00000000-0000-4000-8000-00000000000a'],
            addresses: ['finance@example.test'],
          },
          subject: 'Monthly margin review',
          body: { expr: '"Revenue was " & $string(inputs.revenue) & "."' },
        }),
        s,
        { inputs: { revenue: 1500 } },
      );
      expect(r.status).toBe('succeeded');
      expect(s.recorded.emails).toEqual([
        {
          to: {
            userIds: ['00000000-0000-4000-8000-00000000000a'],
            addresses: ['finance@example.test'],
          },
          subject: 'Monthly margin review',
          body: 'Revenue was 1500.',
        },
      ]);
    },
    async invalid() {
      const s = recordingServices();
      const r = (await runStep(
        step('mail', 'email', {
          to: { addresses: ['finance@example.test', 'not an address'] },
          subject: 'Monthly margin review',
          body: 'Hello',
        }),
        s,
      )) as Failed;
      expect(r.error.code).toBe('VALIDATION_FAILED');
      expect(r.error.message).toContain('"not an address" is not an email address.');
      expect(s.sideEffects()).toBe(0);
    },
  },
  'connector-tool': {
    async valid() {
      const s = recordingServices();
      const r = await runStep(
        step('record', 'connector-tool', {
          connectionId: 'c1',
          toolId: 'create-record',
          input: { title: { expr: '"Rent for " & inputs.month' } },
        }),
        s,
        { inputs: { month: 'March' } },
      );
      expect(r).toMatchObject({ status: 'succeeded', output: { id: 'record-1' } });
      expect(s.recorded.tools).toEqual([
        { connectionId: 'c1', toolId: 'create-record', input: { title: 'Rent for March' } },
      ]);
    },
    async invalid() {
      // The connector runtime refuses invalid input before it reaches the app (tested for real in
      // steps.test.ts); the step reports every problem and does not ask to be tried again.
      const s = recordingServices({
        callTool: async () => {
          throw validationError([
            { field: '/title', code: 'required', message: 'Title: This is required.' },
          ]);
        },
      });
      const r = (await runStep(
        step('record', 'connector-tool', {
          connectionId: 'c1',
          toolId: 'create-record',
          input: {},
        }),
        s,
      )) as Failed;
      expect(r).toMatchObject({ status: 'failed', retryable: false });
      expect(r.error).toEqual({
        code: 'VALIDATION_FAILED',
        message: 'Some information is missing or not valid. Title: This is required.',
      });
    },
  },
  'for-each': {
    async valid() {
      const r = (await runStep(
        step('each', 'for-each', {
          items: 'inputs.months',
          maxItems: 3,
          as: 'month',
          steps: [],
        }),
        recordingServices(),
        { inputs: { months: ['January', 'February'] } },
      )) as Succeeded;
      expect(r.output).toEqual(['January', 'February']);
    },
    async invalid() {
      const r = (await runStep(
        step('each', 'for-each', { items: 'inputs.months', maxItems: 1, as: 'month', steps: [] }),
        recordingServices(),
        { inputs: { months: ['January', 'February'] } },
      )) as Failed;
      expect(r.error).toEqual({
        code: 'LIMIT_REACHED',
        message: 'There are 2 items, more than the 1 this step allows. Nothing was repeated.',
      });
    },
  },
};

describe('built-in step executors', () => {
  it('1. Each step passes its own tests with valid and invalid input', async () => {
    // Every step kind has an executor, except approval, which the runner carries out itself.
    expect(Object.keys(BUILT_IN_STEP_EXECUTORS).sort()).toEqual(
      STEP_KINDS.filter((k) => !(RUNNER_STEP_KINDS as readonly string[]).includes(k)).sort(),
    );
    expect(builtInStepExecutors().map((e) => e.kind)).toEqual(Object.keys(BUILT_IN_STEP_EXECUTORS));
    for (const [kind, executor] of Object.entries(BUILT_IN_STEP_EXECUTORS))
      expect(executor.kind).toBe(kind);
    // And every one of them passes with valid input and fails clearly with invalid input.
    expect(Object.keys(CASES).sort()).toEqual(Object.keys(BUILT_IN_STEP_EXECUTORS).sort());
    for (const [kind, c] of Object.entries(CASES)) {
      await expect(c.valid(), `${kind}: valid`).resolves.toBeUndefined();
      await expect(c.invalid(), `${kind}: invalid`).resolves.toBeUndefined();
    }
  });

  it('in a test run, report, notify and email work out what they would do, say so, and do nothing', async () => {
    const s = recordingServices();
    const steps = [
      step('report', 'report', {
        title: 'Monthly margin review',
        sections: [{ heading: 'Revenue', body: { expr: 'inputs.revenue' } }],
        shareWith: { roles: ['admin'] },
      }),
      step('tell', 'notify', {
        recipients: { roles: ['owner'], userIds: ['u1'] },
        message: 'Done',
      }),
      step('mail', 'email', {
        to: { roles: ['approver'], addresses: { expr: 'inputs.auditors' } },
        subject: 'Margin review',
        body: 'See the report.',
      }),
    ];
    const results: Simulated[] = [];
    for (const st of steps)
      results.push(
        (await runStep(st, s, {
          mode: 'test',
          inputs: { revenue: 1500, auditors: ['audit@example.test'] },
        })) as Simulated,
      );
    expect(s.sideEffects()).toBe(0);
    expect(results.map((r) => r.status)).toEqual(['simulated', 'simulated', 'simulated']);
    expect(results.map((r) => r.description)).toEqual([
      `Test run: would save the report "Monthly margin review" with 1 section and its sources, and tell the organisation's admins about it. Nothing was saved.`,
      `Test run: would send the organisation's owners, 1 named person the message "Done". Nothing was sent.`,
      `Test run: would email the organisation's approvers, 1 outside address (audit@example.test) with the subject "Margin review". Nothing was sent.`,
    ]);
    expect(results[0]!.output).toMatchObject({
      title: 'Monthly margin review',
      sections: [{ heading: 'Revenue', body: 1500 }],
    });
    for (const r of results) expect(findBannedTerms(r.description)).toEqual([]);
  });

  it('a simulated app call is reported as simulated, with what it would have sent', async () => {
    const s = recordingServices({
      callTool: async (_c, toolId, input) => ({
        output: { simulated: true, toolId, risk: 'write', input },
        sources: [],
      }),
    });
    const r = (await runStep(
      step(
        'record',
        'connector-tool',
        { connectionId: 'c1', toolId: 'create-record', input: { title: 'Rent' } },
        { label: 'Record the rent' },
      ),
      s,
      { mode: 'test' },
    )) as Simulated;
    expect(r).toMatchObject({
      status: 'simulated',
      output: { simulated: true, input: { title: 'Rent' } },
    });
    expect(r.description).toBe(
      'Test run: would use the app action "Record the rent" (create-record, which changes data in the app) with title. The app was not called.',
    );
  });

  it('read and work-out steps run as usual in a test run', async () => {
    const s = recordingServices();
    const r = await runStep(step('profit', 'calculate', { expression: 'inputs.revenue * 2' }), s, {
      mode: 'test',
      inputs: { revenue: 2 },
    });
    expect(r).toMatchObject({ status: 'succeeded', output: 4 });
  });

  it('marks what AI wrote wherever it goes: in a report section and in an email', async () => {
    const aiOutput = {
      summary: 'Margins are healthy.',
      [AI_GENERATED_KEY]: { aiCallId: 'ai-call-1', purpose: 'Summarise', stepId: 'summarise' },
    };
    const steps = { summarise: { output: aiOutput } };
    const s = recordingServices();
    await runStep(
      step('report', 'report', {
        title: 'Review',
        sections: [
          { heading: 'Summary', body: { expr: 'steps.summarise.output.summary' } },
          { heading: 'Everything', body: { expr: 'steps.summarise.output' } },
          { heading: 'Plain', body: 'Written by a person.' },
        ],
      }),
      s,
      { steps, runId: 'run-1' },
    );
    const saved = s.recorded.reports[0]!;
    expect(saved.sections).toEqual([
      {
        heading: 'Summary',
        body: { value: 'Margins are healthy.', [AI_GENERATED_KEY]: aiOutput[AI_GENERATED_KEY] },
      },
      { heading: 'Everything', body: aiOutput },
      { heading: 'Plain', body: 'Written by a person.' },
    ]);
    // The AI step is among the report's sources.
    expect(saved.sources).toEqual([{ kind: 'run', runId: 'run-1', stepId: 'summarise' }]);

    await runStep(
      step('mail', 'email', {
        to: { addresses: ['a@example.test'] },
        subject: 'Review',
        body: { expr: 'steps.summarise.output' },
      }),
      s,
      { steps },
    );
    expect(s.recorded.emails[0]!.body).toBe(
      'summary: Margins are healthy.\n\nParts of this email were written by AI.',
    );
    // The same key as core/reports reads.
    expect(AI_GENERATED_KEY).toBe(CORE_AI_GENERATED_KEY);
  });

  it('read data checks the kind it gives, and filters with the row in scope', async () => {
    const s = recordingServices();
    const ok = (await runStep(
      step('read', 'read-data', {
        source: { kind: 'constant', value: sales },
        filter: 'row.revenue > inputs.threshold',
        as: 'list',
      }),
      s,
      { inputs: { threshold: 1300 } },
    )) as Succeeded;
    expect(ok.output).toEqual([sales[2]]);
    const wrong = (await runStep(
      step('read', 'read-data', { source: { kind: 'constant', value: 'text' }, as: 'number' }),
      s,
    )) as Failed;
    expect(wrong.error.message).toContain('should give a number, but it gave the text "text"');
  });

  it('rule and branch steps fall back to their default and otherwise, with the decision recorded', async () => {
    const s = recordingServices();
    const rule = (await runStep(
      step('band', 'rule', {
        rules: [{ when: 'inputs.margin < 0.2', output: 'act now' }],
        default: 'healthy',
      }),
      s,
      { inputs: { margin: 0.5 } },
    )) as Succeeded;
    expect(rule).toMatchObject({ output: 'healthy', decision: { matched: 'Default' } });
    // A missing value is no, not an error.
    const branch = (await runStep(
      step('route', 'branch', {
        cases: [{ when: 'inputs.missing > 1', goto: 'other' }],
        otherwise: 'end',
      }),
      s,
    )) as Succeeded;
    expect(branch).toMatchObject({
      next: 'end',
      output: { path: 'end', case: null },
      decision: { matched: 'Otherwise', explanation: 'No path applied, so the run ends here.' },
    });
  });

  it('calculate refuses an amount in another unit and a formula with no result', async () => {
    const s = recordingServices();
    const unit = (await runStep(
      step('x', 'calculate', { expression: 'inputs.amount', unit: 'GBP' }),
      s,
      { inputs: { amount: { value: 3, unit: 'EUR' } } },
    )) as Failed;
    expect(unit.error.message).toContain('This formula gives an amount in EUR, not in GBP.');
    const nothing = (await runStep(
      step('x', 'calculate', { expression: 'inputs.nothing' }),
      s,
    )) as Failed;
    expect(nothing.error.message).toContain('This formula gave no result.');
  });

  it('for each with no items gives an empty list', async () => {
    const r = (await runStep(
      step('each', 'for-each', { items: 'inputs.none', maxItems: 5, as: 'x', steps: [] }),
      recordingServices(),
    )) as Succeeded;
    expect(r.output).toEqual([]);
  });

  it('email needs somebody to send to and a subject and text', async () => {
    const s = recordingServices();
    const empty = (await runStep(
      step('mail', 'email', { to: {}, subject: 'Hello', body: 'Text' }),
      s,
    )) as Failed;
    expect(empty.error.message).toContain('This email has nobody to go to.');
    const noSubject = (await runStep(
      step('mail', 'email', { to: { addresses: ['a@example.test'] }, subject: '', body: '' }),
      s,
    )) as Failed;
    expect(noSubject.error.message).toContain('The subject is empty. The email has no text.');
    expect(s.sideEffects()).toBe(0);
    // C5 1.1.0 (change request 028 B): roles go to the services, which find who holds them.
    const roles = await runStep(
      step('mail', 'email', { to: { roles: ['owner'] }, subject: 'Hello', body: 'Text' }),
      s,
    );
    expect(roles).toMatchObject({
      status: 'succeeded',
      output: { to: { roles: ['owner'], addresses: [] } },
    });
    expect(s.recorded.emails).toEqual([
      { to: { roles: ['owner'], addresses: [] }, subject: 'Hello', body: 'Text' },
    ]);
  });

  it('failures say whether trying again could help', () => {
    expect(failedStepResult(new HubError('AI_NOT_CONNECTED')).retryable).toBe(false);
    expect(failedStepResult(new HubError('CONNECTION_FAILED')).retryable).toBe(true);
    expect(failedStepResult(new HubError('TOOL_NOT_PERMITTED')).retryable).toBe(false);
    const unexpected = failedStepResult(new Error('boom'));
    expect(unexpected).toEqual({
      status: 'failed',
      error: {
        code: 'INTERNAL',
        message: 'Something went wrong on our side. Nothing was changed.',
      },
      retryable: true,
    });
  });

  it('a stopped step reports that it was stopped and does nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    const s = recordingServices();
    const r = (await runStep(
      step('tell', 'notify', { recipients: { roles: ['owner'] }, message: 'Hi' }),
      s,
      { signal: controller.signal },
    )) as Failed;
    expect(r.error.code).toBe('LIMIT_REACHED');
    expect(s.sideEffects()).toBe(0);
  });

  it('values read as text plainly', () => {
    expect(asText({ value: 1200, unit: 'GBP' })).toBe('1200 GBP');
    expect(asText(['a', 'b'])).toBe('a, b');
    expect(asText({ total: 3, done: true })).toBe('total: 3\ndone: true');
    expect(asText(null)).toBe('');
  });

  it('a saved report stays saved when telling people about it fails, and says so', async () => {
    const s = recordingServices({
      notify: async () => {
        throw new HubError('VALIDATION_FAILED', { message: 'Nobody holds these roles.' });
      },
    });
    const r = (await runStep(
      step('report', 'report', {
        title: 'Review',
        sections: [{ heading: 'Note', body: 'Done.' }],
        shareWith: { roles: ['admin'] },
      }),
      s,
    )) as Succeeded;
    expect(r).toMatchObject({
      status: 'succeeded',
      output: {
        reportId: 'report-1',
        shared: { told: false, problem: 'Nobody holds these roles.' },
      },
    });
    expect(s.recorded.reports).toHaveLength(1);
  });
});
