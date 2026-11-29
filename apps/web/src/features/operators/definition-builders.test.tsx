// @vitest-environment jsdom
/**
 * The operator console's form builders: an entry type and an app built with forms make the same
 * definitions an operator would write as structured text, start from the latest published
 * version, and show the problems core reports beside the part of the form they belong to.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { findBannedTerms } from '@playbook/contracts';
import type { FormState } from '../identity/form-state';

const sent: Record<string, unknown>[] = [];
const sentTools: (string | null)[] = [];
let answer: FormState = {};
const record = (form: FormData) => {
  sent.push(JSON.parse(String(form.get('definition'))) as Record<string, unknown>);
  sentTools.push(form.has('tools') ? String(form.get('tools')) : null);
  return Promise.resolve(answer);
};
vi.mock('./actions', () => ({
  publishEntryTypeAction: vi.fn((_previous: FormState, form: FormData) => record(form)),
  publishConnectorAction: vi.fn((_previous: FormState, form: FormData) => record(form)),
}));

const { AppBuilder, EntryTypeBuilder } = await import('./definition-builders');
const { appDefinition, emptyApp, emptyType, nextVersionDraft, typeDefinition } =
  await import('./definition-drafts');

afterEach(() => {
  cleanup();
  sent.length = 0;
  sentTools.length = 0;
  answer = {};
});

const AXE_RULES = {
  rules: {
    'color-contrast': { enabled: false },
    'document-title': { enabled: false },
    'html-has-lang': { enabled: false },
    region: { enabled: false },
    'landmark-one-main': { enabled: false },
    'page-has-heading-one': { enabled: false },
  },
};

const TIER = {
  id: 'acme.service-tier',
  version: 1,
  label: 'Service tier',
  pluralLabel: 'Service tiers',
  description: 'A level of service and what it costs.',
  category: 'knowledge',
  sharingClass: 'knowledge',
  allowedIn: ['knowledge'],
  titleField: 'name',
  fields: [
    { key: 'name', label: 'Tier name', kind: 'text', required: true },
    { key: 'price', label: 'Monthly price', kind: 'quantity', dimension: 'currency', minimum: 0 },
    {
      key: 'support',
      label: 'Support',
      kind: 'choice',
      options: [
        { value: 'email', label: 'Email' },
        { value: 'phone', label: 'Phone' },
      ],
    },
    {
      key: 'limits',
      label: 'Limits',
      kind: 'group',
      many: true,
      maxItems: 5,
      fields: [{ key: 'seats', label: 'Seats', kind: 'number', integer: true }],
    },
  ],
};

describe('the definitions the builders make', () => {
  it('a type taken back into the form makes the same definition, one version higher', () => {
    expect(typeDefinition(nextVersionDraft(TIER))).toEqual({ ...TIER, version: 2 });
  });

  it('leaves out what is empty, and what a kind does not take', () => {
    const draft = emptyType();
    draft.fields[0] = {
      ...draft.fields[0]!,
      key: 'name',
      label: ' Name ',
      kind: 'date',
      multiline: true,
      maxLength: '20',
    };
    expect(typeDefinition(draft).fields).toEqual([
      { key: 'name', label: 'Name', kind: 'date', required: true },
    ]);
    expect(
      appDefinition({ ...emptyApp(), id: 'acme', name: 'Acme', description: 'Invoices.' }),
    ).toEqual({
      id: 'acme',
      version: 1,
      name: 'Acme',
      category: 'other',
      description: 'Invoices.',
      status: 'not-yet-available',
      tools: [],
    });
  });
});

describe('the entry type builder', () => {
  it('builds a type field by field and sends its definition', async () => {
    const user = userEvent.setup();
    const { container } = render(
      <EntryTypeBuilder types={[]} dimensions={[{ id: 'currency', label: 'Money' }]} />,
    );
    const form = screen.getByRole('form', { name: 'Build an entry type' });
    await user.type(within(form).getByLabelText(/^Name\W*$/), 'Service tier');
    await user.type(within(form).getByLabelText(/^Name for several/), 'Service tiers');
    await user.type(within(form).getByLabelText(/^Identifier/), 'acme.service-tier');
    await user.type(within(form).getByLabelText(/^Description/), 'A level of service.');
    const first = within(form).getByRole('group', { name: 'Field 1' });
    await user.type(within(first).getByLabelText(/^Label/), 'Tier name');
    await user.type(within(first).getByLabelText(/^Key/), 'name');
    await user.click(within(form).getByRole('button', { name: 'Add a field' }));
    const second = within(form).getByRole('group', { name: 'Field 2' });
    await user.type(within(second).getByLabelText(/^Label/), 'Monthly price');
    await user.type(within(second).getByLabelText(/^Key/), 'price');
    await user.selectOptions(within(second).getByLabelText(/^Kind/), 'quantity');
    await user.selectOptions(within(second).getByLabelText('Measured in'), 'currency');
    await user.selectOptions(within(form).getByLabelText(/^Title field/), 'name');
    expect(findBannedTerms(container.textContent ?? '')).toEqual([]);
    expect((await axe.run(container, AXE_RULES)).violations.map((v) => v.id)).toEqual([]);

    await user.click(within(form).getByRole('button', { name: 'Publish entry type' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      id: 'acme.service-tier',
      version: 1,
      label: 'Service tier',
      pluralLabel: 'Service tiers',
      description: 'A level of service.',
      category: 'knowledge',
      sharingClass: 'knowledge',
      allowedIn: ['knowledge'],
      titleField: 'name',
      fields: [
        { key: 'name', label: 'Tier name', kind: 'text', required: true },
        { key: 'price', label: 'Monthly price', kind: 'quantity', dimension: 'currency' },
      ],
    });
  });

  it('starts from the latest version, and shows each problem beside its part', async () => {
    const user = userEvent.setup();
    answer = {
      error: {
        code: 'VALIDATION_FAILED',
        message: 'Some details need attention.',
        details: {
          issues: [
            { field: '/version', code: 'invalid', message: 'Publish a higher version.' },
            { field: '/fields/1/dimension', code: 'invalid', message: 'No such kind of unit.' },
            { field: '/fields/3/fields/0/key', code: 'invalid', message: 'Use another key.' },
          ],
        },
      },
    };
    render(
      <EntryTypeBuilder
        types={[{ id: TIER.id, label: TIER.label, definition: TIER }]}
        dimensions={[{ id: 'currency', label: 'Money' }]}
      />,
    );
    const form = screen.getByRole('form', { name: 'Build an entry type' });
    await user.selectOptions(within(form).getByLabelText(/^Start from/), TIER.id);
    expect(within(form).getByLabelText(/^Version/)).toHaveProperty('value', '2');
    expect(within(form).getByLabelText(/^Identifier/)).toHaveProperty('disabled', true);
    const limits = within(form).getByRole('group', { name: 'Field 4: Limits' });
    expect(within(limits).getByRole('group', { name: 'Field 1: Seats' })).toBeTruthy();
    await user.click(within(form).getByRole('button', { name: 'Publish entry type' }));
    await waitFor(() => expect(screen.getByText('Publish a higher version.')).toBeTruthy());
    const price = within(form).getByRole('group', { name: 'Field 2: Monthly price' });
    expect(within(price).getByText('No such kind of unit.')).toBeTruthy();
    expect(
      within(within(limits).getByRole('group', { name: 'Field 1: Seats' })).getByText(
        'Use another key.',
      ),
    ).toBeTruthy();
    // Each problem once: beside its part, not again in the summary.
    expect(screen.getAllByText('Publish a higher version.')).toHaveLength(1);
  });
});

describe('the app builder', () => {
  it('builds an app’s listing and sign-in, with its tools as text', async () => {
    const user = userEvent.setup();
    const { container } = render(<AppBuilder apps={[]} />);
    const form = screen.getByRole('form', { name: 'Build an app' });
    await user.type(within(form).getByLabelText(/^Name\W*$/), 'Acme Ledger');
    await user.selectOptions(within(form).getByLabelText(/^Category/), 'accounting');
    await user.type(within(form).getByLabelText(/^Identifier/), 'acme-ledger');
    await user.type(within(form).getByLabelText(/^Description/), 'Invoices and payments.');
    await user.selectOptions(within(form).getByLabelText('Sign-in'), 'api-key');
    await user.type(within(form).getByLabelText('Sent in the header'), 'Authorization');
    await user.type(within(form).getByLabelText('Using the detail with key'), 'apiKey');
    expect(findBannedTerms(container.textContent ?? '')).toEqual([]);
    expect((await axe.run(container, AXE_RULES)).violations.map((v) => v.id)).toEqual([]);
    await user.click(within(form).getByRole('button', { name: 'Publish app' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      id: 'acme-ledger',
      version: 1,
      name: 'Acme Ledger',
      category: 'accounting',
      description: 'Invoices and payments.',
      status: 'not-yet-available',
      auth: {
        kind: 'api-key',
        fields: [{ key: 'apiKey', label: 'API key', secret: true }],
        header: { name: 'Authorization', field: 'apiKey' },
      },
      tools: [],
    });
    expect(sentTools).toEqual(['']);
  });

  it('keeps the settings the form does not show when an app’s next version is built', async () => {
    const user = userEvent.setup();
    const definition = {
      id: 'ledger-cloud',
      version: 2,
      name: 'Ledger Cloud',
      category: 'accounting',
      description: 'Invoices.',
      status: 'not-yet-available',
      auth: {
        kind: 'oauth2',
        authorizeUrl: 'https://auth.ledger.example/authorize',
        tokenUrl: 'https://auth.ledger.example/token',
        scopes: ['read'],
        clientIdSetting: 'CONNECTOR_LEDGER_CLOUD_CLIENT_ID',
        clientSecretSetting: 'CONNECTOR_LEDGER_CLOUD_CLIENT_SECRET',
        clientAuth: 'basic',
        authorizeParams: { access_type: 'offline' },
      },
      account: { fields: [{ key: 'shop', label: 'Company address', from: 'person' }] },
      baseUrlTemplate: 'https://{account.shop}.ledger.example',
      baseUrlHosts: ['.ledger.example'],
      headers: { 'X-Api-Version': '2' },
    };
    render(
      <AppBuilder
        apps={[{ id: definition.id, name: definition.name, definition, toolsText: '' }]}
      />,
    );
    const form = screen.getByRole('form', { name: 'Build an app' });
    await user.selectOptions(within(form).getByLabelText(/^Start from/), definition.id);
    expect(within(form).getByRole('note').textContent).toContain('account details');
    await user.click(within(form).getByRole('button', { name: 'Publish app' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ ...definition, version: 3, tools: [] });
  });

  it('starts from the latest version with its tools', async () => {
    const user = userEvent.setup();
    render(
      <AppBuilder
        apps={[
          {
            id: 'acme-ledger',
            name: 'Acme Ledger',
            definition: {
              id: 'acme-ledger',
              version: 3,
              name: 'Acme Ledger',
              category: 'accounting',
              description: 'Invoices.',
              status: 'not-yet-available',
            },
            toolsText: '[{"id": "list-invoices"}]',
          },
        ]}
      />,
    );
    const form = screen.getByRole('form', { name: 'Build an app' });
    await user.selectOptions(within(form).getByLabelText(/^Start from/), 'acme-ledger');
    expect(within(form).getByLabelText(/^Version/)).toHaveProperty('value', '4');
    expect(within(form).getByLabelText(/^Tools/)).toHaveProperty(
      'value',
      '[{"id": "list-invoices"}]',
    );
  });
});
