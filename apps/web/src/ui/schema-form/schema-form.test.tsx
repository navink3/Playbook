// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  FIELD_KINDS,
  type EntryTypeDefinition,
  type FieldDefinition,
  type PlaybookErrorShape,
  type ValidationIssue,
} from '@playbook/contracts';
import {
  loadBaseTypes,
  loadIndustries,
  loadTypeExamples,
  loadUnits,
} from '@playbook/contracts/data';
import { SchemaForm, type RichTextEditorProps } from './schema-form';
import { locateField, tidyData } from './values';
import {
  EVERY_KIND_ERROR,
  EVERY_KIND_TYPE,
  EVERY_KIND_VALUE,
} from '../../app/dev/components/demo-data';

const units = loadUnits();
const industries = loadIndustries();
const baseTypes = loadBaseTypes();
const examples = loadTypeExamples();

afterEach(cleanup);

function kindsIn(fields: readonly FieldDefinition[], into = new Set<string>()): Set<string> {
  for (const f of fields) {
    into.add(f.kind);
    if (f.kind === 'group') kindsIn(f.fields, into);
  }
  return into;
}

async function renderAndSubmit(type: EntryTypeDefinition, value: Record<string, unknown>) {
  const onSubmit = vi.fn();
  const view = render(
    <SchemaForm
      type={type}
      units={units}
      industries={industries}
      defaultValue={value}
      onSubmit={onSubmit}
    />,
  );
  await userEvent.click(within(view.container).getByRole('button', { name: 'Save' }));
  expect(onSubmit).toHaveBeenCalledTimes(1);
  return { view, submitted: onSubmit.mock.calls[0]?.[0] as Record<string, unknown> };
}

/** The text of every element that describes this one. */
function descriptionOf(element: Element): string {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ');
}

describe('SchemaForm', () => {
  it("SchemaForm renders every metamodel field kind and round-trips values for every base type's valid example", async () => {
    // Every field kind is covered by the demonstration type, and each field is drawn.
    expect([...kindsIn(EVERY_KIND_TYPE.fields)].sort()).toEqual([...FIELD_KINDS].sort());
    const { view, submitted } = await renderAndSubmit(EVERY_KIND_TYPE, EVERY_KIND_VALUE);
    const labels = (fields: readonly FieldDefinition[]): string[] =>
      fields.flatMap((f) => [f.label, ...(f.kind === 'group' ? labels(f.fields) : [])]);
    for (const label of labels(EVERY_KIND_TYPE.fields))
      expect(within(view.container).getAllByText(label).length, label).toBeGreaterThan(0);
    expect(submitted).toEqual(EVERY_KIND_VALUE);
    cleanup();

    // Every valid example of every base type comes back exactly as it went in.
    let checked = 0;
    for (const type of baseTypes) {
      const set = examples.find((e) => e.typeId === type.id);
      expect(set, type.id).toBeDefined();
      for (const example of set?.valid ?? []) {
        const { submitted: out } = await renderAndSubmit(type, example);
        expect(out, type.id).toEqual(example);
        cleanup();
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThanOrEqual(baseTypes.length);
  });

  it('edits flow through to the saved value, with empty values left out', async () => {
    const onChange = vi.fn();
    const onSubmit = vi.fn();
    render(
      <SchemaForm
        type={EVERY_KIND_TYPE}
        units={units}
        industries={industries}
        defaultValue={EVERY_KIND_VALUE}
        onChange={onChange}
        onSubmit={onSubmit}
      />,
    );
    const user = userEvent.setup();
    const name = screen.getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'Packaging suppliers');
    const headcount = screen.getByRole('spinbutton', { name: 'Headcount' });
    await user.clear(headcount);
    await user.type(headcount, '57');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Priority' }), 'low');
    await user.click(
      within(screen.getByRole('group', { name: 'Critical to the business' })).getByLabelText('No'),
    );
    const revenue = screen.getByRole('group', { name: 'Annual revenue' });
    await user.selectOptions(within(revenue).getByRole('combobox', { name: 'Unit' }), 'EUR');
    // Only currencies are offered for a money field.
    expect(within(revenue).queryByRole('option', { name: /Kilograms/ })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Americas' }));
    await user.clear(screen.getByRole('textbox', { name: 'Summary' }));
    await user.click(screen.getByRole('button', { name: 'Remove Tags, item 1' }));
    await user.click(screen.getByRole('button', { name: 'Add to Tags' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const saved = onSubmit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved.name).toBe('Packaging suppliers');
    expect(saved.headcount).toBe(57);
    expect(saved.priority).toBe('low');
    expect(saved.critical).toBe(false);
    expect(saved.revenue).toEqual({ value: 12500000, unit: 'EUR' });
    expect(saved.regions).toEqual(['uk', 'europe', 'americas']);
    expect('summary' in saved).toBe(false);
    expect(saved.tags).toEqual(['risk']);
    expect(onChange).toHaveBeenLastCalledWith(saved);
  });

  it('references and data sources are chosen through picker callbacks', async () => {
    const reference = vi.fn(async () => ({ entryId: '00000000-0000-4000-8000-000000000099' }));
    const dataSource = vi.fn(async () => ({
      kind: 'brain-entry' as const,
      entryId: '00000000-0000-4000-8000-000000000098',
    }));
    const onSubmit = vi.fn();
    render(
      <SchemaForm
        type={EVERY_KIND_TYPE}
        units={units}
        industries={industries}
        defaultValue={{ name: 'Test' }}
        pickers={{ reference, dataSource }}
        labels={{ reference: () => 'Chosen entry' }}
        onSubmit={onSubmit}
      />,
    );
    const user = userEvent.setup();
    await user.click(
      within(screen.getByRole('group', { name: 'Related entry' })).getByRole('button', {
        name: 'Choose entry',
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Add to Supporting entries' }));
    await user.click(
      within(screen.getByRole('group', { name: 'Where the figure comes from' })).getByRole(
        'button',
        { name: 'Link data' },
      ),
    );
    expect(screen.getAllByText('Chosen entry')).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const saved = onSubmit.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(saved.related).toEqual({ entryId: '00000000-0000-4000-8000-000000000099' });
    expect(saved.relatedMany).toEqual([{ entryId: '00000000-0000-4000-8000-000000000099' }]);
    expect(saved.source).toEqual({
      kind: 'brain-entry',
      entryId: '00000000-0000-4000-8000-000000000098',
    });
    expect(reference).toHaveBeenCalledTimes(2);
  });

  it('a picker that fails says so beside the field', async () => {
    render(
      <SchemaForm
        type={EVERY_KIND_TYPE}
        units={units}
        industries={industries}
        pickers={{
          reference: async () => {
            throw new Error('offline');
          },
        }}
      />,
    );
    const group = screen.getByRole('group', { name: 'Related entry' });
    await userEvent.click(within(group).getByRole('button', { name: 'Choose entry' }));
    expect(within(group).getByText('That could not be chosen. Try again.')).toBeTruthy();
  });

  it('A VALIDATION_FAILED error shows each issue beside the field it names', () => {
    const issues = EVERY_KIND_ERROR.details?.issues ?? [];
    expect(issues.length).toBeGreaterThan(5);
    const { container } = render(
      <SchemaForm
        type={EVERY_KIND_TYPE}
        units={units}
        industries={industries}
        defaultValue={EVERY_KIND_VALUE}
        error={EVERY_KIND_ERROR}
      />,
    );
    const summary = screen.getByRole('alert');
    expect(summary.textContent).toContain('Some information is missing or not valid.');

    for (const issue of issues) {
      const { label } = locateField(EVERY_KIND_TYPE.fields, EVERY_KIND_VALUE, issue.field);
      expect(label, issue.field).toBeDefined();
      // The summary names the field and links to it.
      const link = within(summary).getByRole('link', { name: `${label}: ${issue.message}` });
      const target = container.querySelector(`[id="${link.getAttribute('href')?.slice(1)}"]`);
      expect(target, issue.field).not.toBeNull();
      if (!target) continue;
      // The field itself carries the message, read out with it and shown right next to it.
      expect(descriptionOf(target), issue.field).toContain(issue.message);
      const shown = document.getElementById(`${target.id}-issues`);
      expect(shown?.textContent, issue.field).toContain(issue.message);
      expect(shown?.parentElement?.contains(target), issue.field).toBe(true);
    }
  });

  it('issues for fields the type does not have are listed in the summary', () => {
    const error: PlaybookErrorShape = {
      code: 'VALIDATION_FAILED',
      message: 'Some information is missing or not valid.',
      details: {
        issues: [
          {
            field: '/notAField',
            code: 'unknown-field',
            message: 'This field is not part of this kind of entry.',
          },
        ],
      },
    };
    render(
      <SchemaForm type={EVERY_KIND_TYPE} units={units} industries={industries} error={error} />,
    );
    expect(screen.getByRole('alert').textContent).toContain(
      'This field is not part of this kind of entry.',
    );
  });

  it('tidyData leaves out empty values and keeps everything else', () => {
    expect(
      tidyData(EVERY_KIND_TYPE.fields, {
        name: '',
        tags: ['', 'a', undefined],
        headcount: 0,
        critical: false,
        revenue: { value: undefined, unit: '' },
        owner: { role: '' },
        extra: 'kept',
      }),
    ).toEqual({ tags: ['a'], headcount: 0, critical: false, extra: 'kept' });
  });
});

describe('SchemaForm rich-text editor slot', () => {
  const NOTE: EntryTypeDefinition = {
    id: 'test.note',
    version: 1,
    label: 'Note',
    pluralLabel: 'Notes',
    description: 'A note.',
    category: 'knowledge',
    sharingClass: 'knowledge',
    allowedIn: ['knowledge'],
    titleField: 'title',
    fields: [
      { key: 'title', label: 'Title', kind: 'text', required: true },
      { key: 'body', label: 'Body', kind: 'richText', description: 'What it says.' },
      { key: 'points', label: 'Points', kind: 'richText', many: true },
    ],
  };
  const issues: ValidationIssue[] = [{ field: '/body', code: 'invalid', message: 'Say more.' }];

  it('without the slot, rich-text fields are a Markdown text area with the formatting hint', () => {
    render(
      <SchemaForm
        type={NOTE}
        units={units}
        industries={industries}
        defaultValue={{ body: '**Hello**' }}
        issues={issues}
      />,
    );
    const body = screen.getByRole('textbox', { name: 'Body' });
    expect(body.tagName).toBe('TEXTAREA');
    expect((body as HTMLTextAreaElement).value).toBe('**Hello**');
    expect(body.getAttribute('aria-invalid')).toBe('true');
    expect(descriptionOf(body)).toContain('What it says.');
    expect(descriptionOf(body)).toContain('Say more.');
  });

  it('with the slot, the editor gets the field id, Markdown, description, state and list label, and its changes are saved', async () => {
    const seen: RichTextEditorProps[] = [];
    function FakeEditor(props: RichTextEditorProps) {
      seen.push(props);
      return (
        <input
          id={props.id}
          data-fake-editor
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          disabled={props.disabled}
          aria-invalid={props.invalid || undefined}
          aria-describedby={props['aria-describedby']}
          aria-label={props['aria-label']}
        />
      );
    }
    const onSubmit = vi.fn();
    const { container } = render(
      <SchemaForm
        type={NOTE}
        units={units}
        industries={industries}
        defaultValue={{ title: 'A', body: 'Old', points: ['One'] }}
        issues={issues}
        onSubmit={onSubmit}
        richTextEditor={FakeEditor}
      />,
    );
    expect(container.querySelectorAll('textarea')).toHaveLength(0);
    expect(container.querySelectorAll('[data-fake-editor]')).toHaveLength(2);
    const body = screen.getByRole('textbox', { name: 'Body' });
    expect(body.hasAttribute('data-fake-editor')).toBe(true);
    const bodyProps = seen.findLast((p) => p.id === body.id)!;
    expect(bodyProps).toMatchObject({ value: 'Old', invalid: true, disabled: false });
    expect(bodyProps['aria-label']).toBeUndefined();
    expect(descriptionOf(body)).toContain('What it says.');
    expect(descriptionOf(body)).toContain('Say more.');
    const item = seen.findLast((p) => p.id !== body.id)!;
    expect(item['aria-label']).toBe('Points, item 1');
    expect(item.invalid).toBe(false);

    await userEvent.clear(body);
    await userEvent.type(body, 'New text');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSubmit).toHaveBeenCalledWith({ title: 'A', body: 'New text', points: ['One'] });
  });
});
