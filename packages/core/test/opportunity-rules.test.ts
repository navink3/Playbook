/**
 * Change request 043: the scan's rules, with no database and no AI. How company data answers a
 * playbook's data requirements, what that makes of the playbook, and that adding company data
 * never lowers a fit.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type {
  Candidate,
  CompanyInventory,
  Need,
  PlaybookNeeds,
} from '../src/opportunities/model.js';
import { byFit, matchNeed, opportunityOf, wordsOf } from '../src/opportunities/match.js';

const DIMENSIONS: Record<string, string> = {
  GBP: 'currency',
  EUR: 'currency',
  hour: 'duration',
  day: 'duration',
};
const options = {
  dimensionOf: (u: string) => DIMENSIONS[u],
  industryLabel: (c: string) => ({ C10: 'Food manufacturing', G47: 'Retail' })[c] ?? c,
};

const need = (over: Partial<Need> & Pick<Need, 'entryId' | 'title' | 'dataKind'>): Need => ({
  description: '',
  essential: false,
  columns: [],
  typicalSources: [],
  ...over,
});

const column = (
  datasetId: string,
  name: string,
  label: string,
  kind: Candidate['dataKind'],
  unit?: string,
): Candidate => ({
  source: { kind: 'dataset-column', datasetId, column: label.toLowerCase().replace(/\W+/g, '_') },
  label: `${name}: ${label}`,
  dataKind: kind,
  ...(unit ? { unit } : {}),
  words: '',
  basis: 'verified-fact',
});

const table = (datasetId: string, name: string, columns: string[]): Candidate => ({
  source: { kind: 'dataset-column', datasetId, column: columns[0]!.toLowerCase() },
  label: name,
  dataKind: 'table',
  words: '',
  columns,
  basis: 'verified-fact',
});

const inventory = (over: Partial<CompanyInventory> = {}): CompanyInventory => ({
  industryCode: 'C10',
  industryLineage: ['C10', 'C'],
  candidates: [],
  systems: [],
  ...over,
});

const REVENUE = need({
  entryId: 'r1',
  title: 'Monthly revenue',
  dataKind: 'quantity',
  unit: 'GBP',
  essential: true,
});
const INVOICES = need({
  entryId: 'r2',
  title: 'Unpaid invoices',
  dataKind: 'table',
  essential: true,
  columns: ['Customer', 'Due date', 'Amount'],
  typicalSources: ['Accounting software such as Xero'],
});
const HEADCOUNT = need({ entryId: 'r3', title: 'Number of employees', dataKind: 'number' });

const playbook = (needs: Need[], industryCodes: string[] = ['C10']): PlaybookNeeds => ({
  repositoryId: 'p',
  name: 'Cash collection',
  industryCodes,
  creator: { id: 'o', name: 'Experts Ltd', slug: 'experts' },
  release: { id: 'rel', version: '1.0', commitId: 'c' },
  needs,
  conditions: [{ entryId: 'c1', title: 'Customers pay on account', effect: 'applies-when' }],
  recipes: [
    { entryId: 'k1', title: 'Chase overdue invoices', requires: ['r2'] },
    { entryId: 'k2', title: 'Forecast cash', requires: ['r1', 'r2'] },
  ],
});

describe('the scan’s rules', () => {
  it('reads wording the way people write it: plurals, and the same business word put another way', () => {
    expect([...wordsOf('Sales by customers')]).toEqual(['revenue', 'customer']);
    expect(wordsOf('Turnover').has('revenue')).toBe(true);
    expect(wordsOf('Accounting system').has('account')).toBe(true);
  });

  it('a column with the same name and unit meets a requirement; another kind of unit never does', () => {
    const sales = column('d1', 'Sales ledger', 'Monthly sales', 'quantity', 'GBP');
    expect(matchNeed(REVENUE, inventory({ candidates: [sales] }), options)).toMatchObject({
      status: 'met',
      candidate: { label: 'Sales ledger: Monthly sales' },
    });
    const hours = column('d2', 'Timesheets', 'Monthly revenue hours', 'quantity', 'hour');
    expect(matchNeed(REVENUE, inventory({ candidates: [hours] }), options).status).toBe('missing');
    const euros = column('d3', 'Sales ledger', 'Monthly revenue', 'quantity', 'EUR');
    const converted = matchNeed(REVENUE, inventory({ candidates: [euros] }), options);
    expect(converted.status).toBe('met');
    expect(converted.reasons.join(' ')).toContain('can be converted');
  });

  it('a table meets a table requirement by its columns, and says which it found', () => {
    const ledger = table('d4', 'Debtors', ['Customer name', 'Due date', 'Amount owed', 'Region']);
    const match = matchNeed(INVOICES, inventory({ candidates: [ledger] }), options);
    expect(match.status).toBe('met');
    expect(match.reasons).toContain('Has 3 of the 3 columns it needs: Customer, Due date, Amount.');
  });

  it('a system the company uses, where the playbook says the data usually is, makes it likely', () => {
    const match = matchNeed(
      INVOICES,
      inventory({ systems: [{ entryId: 's', name: 'Xero', systemKind: 'accounting' }] }),
      options,
    );
    expect(match).toMatchObject({ status: 'likely' });
    expect(match.candidate).toBeUndefined();
    expect(matchNeed(INVOICES, inventory(), options)).toMatchObject({
      status: 'missing',
      reasons: [
        'Nothing you have described or uploaded matches it.',
        'Companies usually find it in: Accounting software such as Xero.',
      ],
    });
  });

  it('strong when every essential requirement is met in the company’s industry; recipes ready when theirs are', () => {
    const data = inventory({
      candidates: [
        column('d1', 'Sales ledger', 'Monthly revenue', 'quantity', 'GBP'),
        table('d4', 'Unpaid invoices', ['Customer', 'Due date', 'Amount']),
      ],
    });
    const result = opportunityOf(playbook([REVENUE, INVOICES, HEADCOUNT]), data, options);
    expect(result.fit).toBe('strong');
    expect(result.needs).toEqual({ total: 3, met: 2, likely: 0, missing: 1, essentialMissing: 0 });
    expect(result.recipes).toEqual([
      { entryId: 'k1', title: 'Chase overdue invoices', ready: true, missing: [] },
      { entryId: 'k2', title: 'Forecast cash', ready: true, missing: [] },
    ]);
    expect(result.cautions).toEqual([
      { kind: 'condition', entryId: 'c1', text: 'It applies when: Customers pay on account.' },
    ]);
  });

  it('another industry is a caution and stops a strong fit; half met is partial; less is low', () => {
    const data = inventory({
      candidates: [
        column('d1', 'Sales ledger', 'Monthly revenue', 'quantity', 'GBP'),
        table('d4', 'Unpaid invoices', ['Customer', 'Due date', 'Amount']),
      ],
    });
    const retail = opportunityOf(playbook([REVENUE, INVOICES], ['G47']), data, options);
    expect(retail.fit).toBe('partial');
    expect(retail.cautions[0]).toEqual({
      kind: 'industry',
      text: 'It was written for Retail, not your industry. Check its advice still holds for you.',
    });
    const half = opportunityOf(
      playbook([REVENUE, INVOICES]),
      inventory({
        candidates: [column('d1', 'Sales ledger', 'Monthly revenue', 'quantity', 'GBP')],
      }),
      options,
    );
    expect(half.fit).toBe('partial');
    expect(half.recipes.find((r) => r.entryId === 'k2')).toMatchObject({
      ready: false,
      missing: ['Unpaid invoices'],
    });
    expect(opportunityOf(playbook([REVENUE, INVOICES, HEADCOUNT]), inventory(), options).fit).toBe(
      'low',
    );
  });

  it('ranks strong first, then by how much is met', () => {
    const rows = [
      { fit: 'low' as const, score: 0.9, repository: { name: 'A' } },
      { fit: 'strong' as const, score: 0.5, repository: { name: 'B' } },
      { fit: 'partial' as const, score: 0.7, repository: { name: 'C' } },
      { fit: 'partial' as const, score: 0.8, repository: { name: 'D' } },
    ];
    expect([...rows].sort(byFit).map((r) => r.repository.name)).toEqual(['B', 'D', 'C', 'A']);
  });

  it('randomised: adding company data never lowers a requirement, a playbook’s fit or its score', () => {
    const pool: Candidate[] = [
      column('d1', 'Sales ledger', 'Monthly revenue', 'quantity', 'GBP'),
      column('d2', 'Timesheets', 'Hours worked', 'quantity', 'hour'),
      column('d3', 'Payroll', 'Employees', 'number'),
      column('d5', 'Sales', 'Sales by month', 'quantity', 'EUR'),
      table('d4', 'Unpaid invoices', ['Customer', 'Due date', 'Amount']),
      table('d6', 'Customers', ['Name', 'Region']),
      { ...column('d7', 'Notes', 'Revenue notes', 'text'), basis: 'assumption' },
    ];
    const systems = [
      { entryId: 's1', name: 'Xero', systemKind: 'accounting' },
      { entryId: 's2', name: 'HiBob', systemKind: 'hr' },
    ];
    const rank = { missing: 0, likely: 1, met: 2 } as const;
    const fitRank = { low: 0, partial: 1, strong: 2 } as const;
    const book = playbook([REVENUE, INVOICES, HEADCOUNT]);
    fc.assert(
      fc.property(
        fc.subarray(pool),
        fc.subarray(pool),
        fc.subarray(systems),
        fc.subarray(systems),
        (some, more, someSystems, moreSystems) => {
          const before = inventory({ candidates: some, systems: someSystems });
          const after = inventory({
            candidates: [...some, ...more],
            systems: [...someSystems, ...moreSystems],
          });
          const a = opportunityOf(book, before, options);
          const b = opportunityOf(book, after, options);
          expect(fitRank[b.fit]).toBeGreaterThanOrEqual(fitRank[a.fit]);
          expect(b.score).toBeGreaterThanOrEqual(a.score);
          a.requirements.forEach((r, i) =>
            expect(rank[b.requirements[i]!.match.status]).toBeGreaterThanOrEqual(
              rank[r.match.status],
            ),
          );
        },
      ),
      { numRuns: 500 },
    );
  });
});
