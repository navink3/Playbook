// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import {
  STEP_KINDS,
  STEP_KIND_LABELS,
  findBannedTerms,
  type AutomationSpec,
} from '@playbook/contracts';
import type { EditorChoices } from './server';

vi.mock('./actions', () => ({
  saveAutomationAction: vi.fn(),
  testRunAction: vi.fn(),
  runNowAction: vi.fn(),
  lifecycleAction: vi.fn(),
  cancelRunAction: vi.fn(),
  decideApprovalAction: vi.fn(),
  pauseSwitchAction: vi.fn(),
  saveDetailsAction: vi.fn(),
}));

const { AutomationEditor } = await import('./step-editor');
const { DecideApprovalForm, PauseSwitchForm, RunForm } = await import('./forms');

afterEach(cleanup);

/** Rules for a whole page (title, language, landmarks) do not apply to one form. */
const AXE_RULES = {
  rules: {
    'color-contrast': { enabled: false },
    'document-title': { enabled: false },
    'html-has-lang': { enabled: false },
    region: { enabled: false },
  },
};

const CHOICES: EditorChoices = {
  homes: [
    { id: '00000000-0000-4000-8000-000000000001', name: 'Finance playbook', kind: 'knowledge' },
  ],
  hasBrain: false,
  datasets: [{ id: '00000000-0000-4000-8000-000000000002', name: 'Invoices' }],
  brainEntries: [],
  entries: [],
  connections: [
    {
      id: '00000000-0000-4000-8000-000000000003',
      name: 'Test app',
      tools: [
        {
          id: 'create-record',
          name: 'Create a record',
          description: 'Adds a record.',
          risk: 'write',
          fields: [{ key: 'title', label: 'Title', required: true }],
        },
      ],
    },
  ],
  people: [{ id: 'user-1', name: 'Ada Approver' }],
  automations: [],
};

function productText(container: HTMLElement): string {
  const clone = container.cloneNode(true) as HTMLElement;
  for (const n of clone.querySelectorAll('[data-user-content]')) n.remove();
  return clone.textContent ?? '';
}

describe('the step editor', () => {
  it('builds a workflow with a form for every kind of step, named in screen words', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <AutomationEditor
        spec={{ specVersion: 1, name: '', trigger: { kind: 'manual' }, inputs: [], steps: [] }}
        choices={CHOICES}
        cancelHref="/automations"
      />,
    );
    expect(screen.getByLabelText(/Keep it in/)).toHaveProperty('value', 'brain');
    for (const kind of STEP_KINDS) {
      await user.selectOptions(screen.getByLabelText('Kind of step'), STEP_KIND_LABELS[kind]);
      await user.click(screen.getByRole('button', { name: 'Add the step' }));
    }
    const steps = screen.getByRole('list', { name: 'Steps' });
    STEP_KINDS.forEach((kind, i) =>
      expect(
        within(steps).getByRole('group', { name: `Step ${i + 1}: ${STEP_KIND_LABELS[kind]}` }),
      ).toBeTruthy(),
    );
    const text = productText(container);
    for (const kind of STEP_KINDS) if (kind.includes('-')) expect(text).not.toContain(kind);
    expect(findBannedTerms(text)).toEqual([]);

    // The workflow sent on saving holds every step, in order.
    const sent = JSON.parse(
      (container.querySelector('input[name="spec"]') as HTMLInputElement).value,
    ) as AutomationSpec;
    expect(sent.steps.map((s) => s.kind)).toEqual([...STEP_KINDS]);

    // An app action offers the connected app's tools and their inputs.
    const app = within(steps).getByRole('group', { name: 'Step 10: App action' });
    await user.selectOptions(within(app).getByLabelText(/^Connected app/), 'Test app');
    await user.selectOptions(within(app).getByLabelText(/^Tool/), 'Create a record');
    expect(within(app).getByRole('textbox', { name: /^Title/ })).toBeTruthy();
    expect(within(app).getByRole('combobox', { name: 'Title is' })).toBeTruthy();

    // An approval offers the later steps to cover.
    const approval = within(steps).getByRole('group', { name: 'Step 6: Approval' });
    await user.click(within(approval).getByRole('checkbox', { name: /Use a connected app/ }));
    const after = JSON.parse(
      (container.querySelector('input[name="spec"]') as HTMLInputElement).value,
    ) as AutomationSpec;
    const ask = after.steps[5]!;
    expect(ask.kind === 'approval' && ask.config.covers).toEqual([after.steps[9]!.id]);

    const results = await axe.run(container, AXE_RULES);
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });

  it('moves and removes steps, and keeps a name in formulas for each input', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <AutomationEditor
        spec={{
          specVersion: 1,
          name: 'Totals',
          trigger: { kind: 'manual' },
          inputs: [],
          steps: [],
        }}
        choices={CHOICES}
        cancelHref="/automations"
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Add an input' }));
    await user.type(screen.getByRole('textbox', { name: /^Name\s*\*?$/ }), 'Invoice total');
    expect(screen.getByLabelText(/^Name in formulas/)).toHaveProperty('value', 'invoiceTotal');
    await user.click(screen.getByRole('button', { name: 'Add the step' }));
    await user.selectOptions(screen.getByLabelText('Kind of step'), 'Notify');
    await user.click(screen.getByRole('button', { name: 'Add the step' }));
    await user.click(screen.getByRole('button', { name: 'Move step 2 up' }));
    const spec = () =>
      JSON.parse(
        (container.querySelector('input[name="spec"]') as HTMLInputElement).value,
      ) as AutomationSpec;
    expect(spec().steps.map((s) => s.kind)).toEqual(['notify', 'calculate']);
    expect(spec().inputs[0]).toMatchObject({
      key: 'invoiceTotal',
      label: 'Invoice total',
      binding: { kind: 'run-input' },
    });
    await user.click(screen.getByRole('button', { name: 'Remove step 1' }));
    expect(spec().steps.map((s) => s.kind)).toEqual(['calculate']);
  });

  it('shows the run, approval and pause-switch forms with labelled controls', async () => {
    const { container } = render(
      <>
        <RunForm
          automationId="a"
          mode="live"
          inputs={[
            {
              key: 'total',
              label: 'Invoice total',
              kind: 'number',
              binding: { kind: 'run-input' },
            },
          ]}
        />
        <DecideApprovalForm approvalId="p" automationId="a" name="Supplier payments" />
        <PauseSwitchForm paused={false} />
      </>,
    );
    expect(screen.getByLabelText(/Invoice total/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Run now' })).toBeTruthy();
    expect(screen.getByLabelText(/Comment on Supplier payments/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reject' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Pause all automations' })).toBeTruthy();
    expect(findBannedTerms(productText(container))).toEqual([]);
    const results = await axe.run(container, AXE_RULES);
    expect(results.violations.map((v) => v.id)).toEqual([]);
  });
});
