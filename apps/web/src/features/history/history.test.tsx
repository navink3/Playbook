// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import axe from 'axe-core';
import {
  PlaybookError,
  findBannedTerms,
  validationError,
  type Comparison,
} from '@playbook/contracts';
import { loadBaseTypes, loadIndustries, loadUnits } from '@playbook/contracts/data';
import { EVERY_KIND_TYPE, EVERY_KIND_VALUE } from '../../app/dev/components/demo-data';
import { ComparisonView, countSentence, orderChanges, type EntrySnapshot } from './comparison-view';
import { FieldValue } from './field-value';
import {
  actorNamer,
  byFieldOrder,
  fieldKeyOf,
  fieldLabel,
  keyInWords,
  shorten,
  typeIndex,
  versionBadgeLabel,
} from './labels';
import { isNotFound } from './not-found';

const units = loadUnits();
const industries = loadIndustries();
const types = typeIndex(loadBaseTypes());
afterEach(cleanup);

const PRINCIPLE: EntrySnapshot = {
  id: 'principle-1',
  typeId: 'hub.principle',
  title: 'Cash before profit',
  data: { name: 'Cash before profit', statement: 'Fix the cash cycle before chasing margin.' },
};
const METRIC: EntrySnapshot = {
  id: 'metric-1',
  typeId: 'hub.metric',
  title: 'Days sales outstanding',
  data: {
    name: 'Days sales outstanding',
    definition: 'Average days to collect payment.',
    direction: 'lower',
    target: { value: 45, unit: 'day' },
  },
};
const PROCESS: EntrySnapshot = {
  id: 'process-1',
  typeId: 'hub.process',
  title: 'Monthly cash review',
  data: {
    name: 'Monthly cash review',
    objective: 'Agree the cash actions for the month.',
    frequency: 'monthly',
    inputs: [{ entryId: 'principle-1' }],
  },
};

const COMPARISON: Comparison = {
  from: 'a'.repeat(64),
  to: 'b'.repeat(64),
  changes: [
    {
      entryId: 'metric-1',
      typeId: 'hub.metric',
      title: METRIC.title,
      change: 'removed',
      fields: [],
    },
    {
      entryId: 'principle-1',
      typeId: 'hub.principle',
      title: PRINCIPLE.title,
      change: 'changed',
      fields: [
        { path: '/rationale', after: 'Cash runs out before profit arrives.' },
        {
          path: '/statement',
          before: 'Fix the cash cycle before chasing margin.',
          after: 'Fix the cash cycle first.',
        },
        { path: '/legacyCode', before: 'P-7' },
      ],
      typeVersionChanged: { from: 1, to: 2 },
    },
    {
      entryId: 'process-1',
      typeId: 'hub.process',
      title: PROCESS.title,
      change: 'added',
      fields: [],
    },
    { entryId: 'mystery-1', typeId: 'acme.unknown', title: '', change: 'added', fields: [] },
  ],
  summary: [
    'Added "Monthly cash review" (Process).',
    'Added an untitled entry (Entry).',
    'Changed "Cash before profit" (Principle): Principle; Why it holds; Legacy code.',
    'Removed "Days sales outstanding" (Metric).',
  ],
};

function renderComparison(comparison: Comparison = COMPARISON) {
  const mystery: EntrySnapshot = {
    id: 'mystery-1',
    typeId: 'acme.unknown',
    title: '',
    data: { regionCode: 'North', score: 3, flags: { urgent: true } },
  };
  return render(
    <ComparisonView
      comparison={comparison}
      types={types}
      fromEntries={new Map([PRINCIPLE, METRIC].map((e) => [e.id, e]))}
      toEntries={
        new Map(
          [
            { ...PRINCIPLE, data: { ...PRINCIPLE.data, statement: 'Fix the cash cycle first.' } },
            PROCESS,
            mystery,
          ].map((e) => [e.id, e]),
        )
      }
      ctx={{ units, industries }}
      entryHistoryHref={(id) => `/repositories/r/entries/${id}/history`}
    />,
    { wrapper: ({ children }) => <main>{children}</main> },
  );
}

/** Accessibility problems on the page, as the screen sits inside the app's main area. */
async function violations(): Promise<string[]> {
  document.documentElement.lang = 'en-GB';
  document.title = 'Compare';
  const result = await axe.run(document, { rules: { 'color-contrast': { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.help}`);
}

/** Product text: what the screen writes, without what people wrote. */
function productText(): string {
  const clone = document.body.cloneNode(true) as HTMLElement;
  clone.querySelectorAll('[data-user-content]').forEach((n) => n.remove());
  return clone.textContent ?? '';
}

describe('ComparisonView', () => {
  it('shows the plain-language summary, then every change entry by entry', async () => {
    renderComparison();
    const summary = screen.getByRole('list', { name: 'Summary of changes' });
    expect(
      within(summary)
        .getAllByRole('listitem')
        .map((li) => li.textContent),
    ).toEqual(COMPARISON.summary);
    expect(screen.getByText('4 entries changed: 2 added, 1 changed and 1 removed.')).toBeTruthy();

    const items = within(screen.getByRole('list', { name: 'Changes, entry by entry' }))
      .getAllByRole('listitem')
      .filter((li) => li.parentElement?.getAttribute('aria-label') === 'Changes, entry by entry');
    // Added, changed, removed; then by type label and title, as the summary orders them.
    expect(items.map((li) => li.querySelector('h3')?.textContent)).toEqual([
      'Untitled entry',
      'Monthly cash review',
      'Cash before profit',
      'Days sales outstanding',
    ]);

    // An added entry in full, with choices, references and unknown types in words.
    const added = within(items[1]!);
    expect(added.getByText('Added')).toBeTruthy();
    expect(added.getByText('Agree the cash actions for the month.')).toBeTruthy();
    expect(added.getByText('Monthly')).toBeTruthy();
    expect(added.getByText('Cash before profit')).toBeTruthy();
    const unknown = within(items[0]!);
    expect(unknown.getByText('Region code')).toBeTruthy();
    expect(unknown.getByText('North')).toBeTruthy();
    expect(unknown.getByText('Yes')).toBeTruthy();

    // A changed entry: each field before and after, in the type's order, unknown fields last.
    const changed = within(items[2]!);
    expect(
      changed.getByText(/It now uses version 2 of the Principle type, instead of version 1/),
    ).toBeTruthy();
    const rows = changed.getAllByRole('row').slice(1);
    expect(rows.map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent))).toEqual([
      ['Principle', 'Fix the cash cycle before chasing margin.', 'Fix the cash cycle first.'],
      ['Why it holds', 'Not filled in', 'Cash runs out before profit arrives.'],
      ['Legacy code', 'P-7', 'Not filled in'],
    ]);

    // A removed entry as it was, with a quantity in words.
    const removed = within(items[3]!);
    expect(removed.getByText('Removed')).toBeTruthy();
    expect(removed.getByText('Lower')).toBeTruthy();
    expect(removed.getByText('45 days')).toBeTruthy();
    expect(removed.getByRole('link', { name: 'History of this entry' }).getAttribute('href')).toBe(
      '/repositories/r/entries/metric-1/history',
    );

    expect(findBannedTerms(productText())).toEqual([]);
    expect(await violations()).toEqual([]);
  });

  it('says so when nothing changed', () => {
    renderComparison({ ...COMPARISON, changes: [], summary: [] });
    expect(screen.getByText('No changes')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Summary of changes' })).toBeNull();
  });
});

describe('FieldValue', () => {
  it('shows every field kind in words, never as raw data', () => {
    render(
      <dl>
        {EVERY_KIND_TYPE.fields.map((field) => (
          <div key={field.key}>
            <dt>{field.label}</dt>
            <dd>
              <FieldValue
                field={field}
                value={EVERY_KIND_VALUE[field.key]}
                ctx={{ units, industries, entryTitle: (id) => `Entry ${id.slice(-1)}` }}
              />
            </dd>
          </div>
        ))}
      </dl>,
    );
    const text = document.body.textContent ?? '';
    expect(text).not.toContain('[object Object]');
    expect(text).not.toContain('{');
    for (const words of [
      '£12,500,000',
      'United Kingdom',
      'Europe',
      'High',
      'Crops',
      'Supplier review.pdf',
      'The "Spend" column of a dataset',
      'Head of Procurement',
      '40%',
      '31 March 2027',
      'Entry 1',
      'Monthly supplier check',
    ])
      expect(text, words).toContain(words);
  });

  it('shows a value with no field definition plainly, and an empty one as not filled in', () => {
    render(
      <>
        <FieldValue field={undefined} value={['North', 2, false]} ctx={{ units, industries }} />
        <FieldValue field={undefined} value="" ctx={{ units, industries }} />
      </>,
    );
    expect(screen.getByText('North')).toBeTruthy();
    expect(screen.getByText('2')).toBeTruthy();
    expect(screen.getByText('No')).toBeTruthy();
    expect(screen.getByText('Not filled in')).toBeTruthy();
  });
});

describe('history labels', () => {
  it('reads field paths and labels fields', () => {
    expect(fieldKeyOf('/steps')).toBe('steps');
    expect(fieldKeyOf('/a~1b~0c/0')).toBe('a/b~c');
    expect(keyInWords('ownerRole')).toBe('Owner role');
    expect(keyInWords('legacy_code')).toBe('Legacy code');
    const process = types.get('hub.process');
    expect(fieldLabel(process, 'ownerRole')).toBe('Owner (role)');
    expect(fieldLabel(process, 'oldField')).toBe('Old field');
    expect(
      byFieldOrder(process, [{ path: '/zeta' }, { path: '/steps' }, { path: '/name' }]).map(
        (c) => c.path,
      ),
    ).toEqual(['/name', '/steps', '/zeta']);
  });

  it('names people by what the reader may know', () => {
    const names = new Map([['u1', 'Priya Shah']]);
    const inside = actorNamer(names, { insider: true });
    const outside = actorNamer(new Map(), { insider: false });
    expect(inside({ kind: 'user', id: 'u1', orgId: 'o' })).toBe('Priya Shah');
    expect(inside({ kind: 'user', id: 'gone', orgId: 'o' })).toBe('A former member');
    expect(inside({ kind: 'agent', id: 'a1', orgId: 'o', onBehalfOf: 'u1' })).toBe(
      'AI agent working for Priya Shah',
    );
    expect(inside({ kind: 'system', id: 's', orgId: 'o' })).toBe('Playbook');
    expect(outside({ kind: 'user', id: 'u1', orgId: 'o' })).toBe(
      'A member of the publishing organisation',
    );
  });

  it('labels versions, counts changes and shortens text', () => {
    expect(versionBadgeLabel({ kind: 'edit', releaseVersion: '1.2' })).toBe('Release 1.2');
    expect(versionBadgeLabel({ kind: 'merge' })).toBe('Changes accepted');
    expect(versionBadgeLabel({ kind: 'update-from-source' })).toBe('Update from source');
    expect(countSentence([])).toBe('Nothing changed.');
    expect(countSentence(COMPARISON.changes.slice(0, 1))).toBe('1 entry changed: 1 removed.');
    expect(orderChanges(types, COMPARISON.changes).map((c) => c.change)).toEqual([
      'added',
      'added',
      'changed',
      'removed',
    ]);
    expect(shorten('A short note')).toBe('A short note');
    expect(shorten('one two three four five six', 12)).toBe('one two…');
  });

  it('treats NOT_FOUND and malformed route ids as not found, and nothing else', () => {
    expect(isNotFound(new PlaybookError('NOT_FOUND'))).toBe(true);
    expect(
      isNotFound(
        validationError([{ field: '/repositoryId', code: 'invalid-format', message: 'x' }]),
      ),
    ).toBe(true);
    expect(
      isNotFound(validationError([{ field: '/from', code: 'invalid-format', message: 'x' }])),
    ).toBe(false);
    expect(isNotFound(new PlaybookError('FORBIDDEN'))).toBe(false);
    expect(isNotFound(new Error('boom'))).toBe(false);
  });
});
