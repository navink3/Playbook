// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { findBannedTerms } from '@hub/contracts';
import { MATCHED_PARTS, type RepositoryDetails } from '@hub/core';
import {
  EMPTY_QUERY,
  forkText,
  isFiltered,
  libraryHref,
  matchedText,
  parseLibraryQuery,
  resultCountText,
  toSearchInput,
} from './labels';
import { RepositoryCard } from './repository-card';

afterEach(cleanup);

const REPOSITORY: RepositoryDetails = {
  id: '6f1b0d3e-3c1a-4b8e-9d2f-1a2b3c4d5e6f',
  orgId: 'org-1',
  kind: 'knowledge',
  slug: 'procurement',
  name: 'Procurement in ninety days',
  summary: 'How a retired chief executive cut supplier costs.',
  objective: 'Cut procurement costs by a tenth',
  industryCodes: ['manufacturing.automotive'],
  functions: ['Procurement', 'Finance'],
  useCases: ['Supplier consolidation'],
  licence: 'hub-standard',
  visibility: 'public',
  reviewRequired: false,
  acceptsContributions: false,
  allowExportAndAgents: true,
  containsPrivateClass: false,
  defaultBranch: 'main',
  forkOf: null,
  status: 'active',
  createdBy: 'user-1',
  createdAt: '2026-11-01T10:00:00.000Z',
  updatedAt: '2026-11-02T10:00:00.000Z',
  reviewPolicy: { requiredApprovals: 1, approverRoles: ['owner', 'admin', 'approver'] },
  latestRelease: {
    id: 'release-1',
    repositoryId: '6f1b0d3e-3c1a-4b8e-9d2f-1a2b3c4d5e6f',
    version: '1.2',
    commitId: 'a'.repeat(64),
    notes: '',
    createdBy: 'user-1',
    createdAt: '2026-11-03T10:00:00.000Z',
  },
} as RepositoryDetails;

describe('library screen helpers', () => {
  it('reads the address into a search and writes it back', () => {
    const query = parseLibraryQuery({
      q: '  procurement ',
      objective: 'costs',
      industry: 'manufacturing',
      function: 'Finance',
      creator: 'acme-ltd',
      useCase: ['a', 'b'],
      shared: '1',
      after: 'eyJvZmZzZXQiOjIwfQ',
    });
    expect(query).toEqual({
      q: 'procurement',
      objective: 'costs',
      industry: 'manufacturing',
      function: 'Finance',
      creator: 'acme-ltd',
      useCase: '',
      shared: true,
      after: 'eyJvZmZzZXQiOjIwfQ',
      sort: '',
    });
    expect(toSearchInput(query, 20)).toEqual({
      limit: 20,
      q: 'procurement',
      objective: 'costs',
      industry: 'manufacturing',
      function: 'Finance',
      creator: 'acme-ltd',
      sharedWithMe: true,
      cursor: 'eyJvZmZzZXQiOjIwfQ',
    });
    const href = libraryHref(query, { after: '' });
    expect(href).toBe(
      '/library?q=procurement&objective=costs&industry=manufacturing&function=Finance&creator=acme-ltd&shared=1',
    );
    expect(parseLibraryQuery(Object.fromEntries(new URL(href, 'http://x').searchParams))).toEqual({
      ...query,
      after: '',
    });
    expect(libraryHref(EMPTY_QUERY)).toBe('/library');
    // Highest rated first (change request 046) goes to the search and through the address.
    const rated = parseLibraryQuery({ sort: 'rating' });
    expect(rated.sort).toBe('rating');
    expect(toSearchInput(rated)).toMatchObject({ sort: 'rating' });
    expect(libraryHref(rated)).toBe('/library?sort=rating');
    expect(parseLibraryQuery({ sort: 'anything' }).sort).toBe('');
    expect(parseLibraryQuery({ after: 'not a cursor!' }).after).toBe('');
    expect(isFiltered(EMPTY_QUERY)).toBe(false);
    expect(isFiltered({ ...EMPTY_QUERY, shared: true })).toBe(false);
    expect(isFiltered({ ...EMPTY_QUERY, useCase: 'x' })).toBe(true);
  });

  it('says what matched and counts forks and results in plain words', () => {
    expect(matchedText([])).toBe('');
    expect(matchedText(['name'])).toBe('Matches its name');
    expect(matchedText(['name', 'contents'])).toBe('Matches its name and released contents');
    expect(matchedText(['summary', 'objective', 'use-cases'])).toBe(
      'Matches its summary, objective and use cases',
    );
    expect(forkText(0)).toBe('');
    expect(forkText(1)).toBe('1 fork');
    expect(forkText(4)).toBe('4 forks');
    expect(resultCountText(1, false)).toBe('1 repository');
    expect(resultCountText(3, true)).toBe('3 repositories shared with you');
    for (const part of MATCHED_PARTS) expect(findBannedTerms(matchedText([part]))).toEqual([]);
  });

  it('shows a repository card with its author, release, tags and what matched', async () => {
    render(
      <main>
        <h1>Library</h1>
        <h2>Results</h2>
        <RepositoryCard
          repository={REPOSITORY}
          creator={{ name: 'Acme Advisory', slug: 'acme-advisory' }}
          forkCount={3}
          matched={['name', 'contents']}
          industryLabels={new Map([['manufacturing.automotive', 'Automotive']])}
        />
      </main>,
    );
    const card = screen.getByRole('article', { name: 'Procurement in ninety days' });
    expect(screen.getByRole('link', { name: 'Procurement in ninety days' })).toHaveProperty(
      'href',
      expect.stringContaining(`/repositories/${REPOSITORY.id}`),
    );
    expect(screen.getByRole('link', { name: 'Acme Advisory' })).toHaveProperty(
      'href',
      expect.stringContaining('/creators/acme-advisory'),
    );
    const text = card.textContent ?? '';
    for (const expected of [
      'Release 1.2',
      'Public',
      'Cut procurement costs by a tenth',
      'Automotive',
      'Procurement and Finance',
      'Supplier consolidation',
      '3 forks',
      'Matches its name and released contents',
    ])
      expect(text).toContain(expected);
    expect(findBannedTerms(text)).toEqual([]);
    const result = await axe.run(document.body, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
