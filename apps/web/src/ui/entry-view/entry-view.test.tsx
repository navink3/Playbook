// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { INACCESSIBLE_SOURCE_LABEL, STATUS_LABELS, type Actor } from '@playbook/contracts';
import { loadIndustries, loadUnits } from '@playbook/contracts/data';
import { EntryView } from './entry-view';
import {
  DEMO_AUTHORSHIP,
  DEMO_PEOPLE,
  DEMO_SOURCES,
  EVERY_KIND_TYPE,
  EVERY_KIND_VALUE,
} from '../../app/dev/components/demo-data';

const units = loadUnits();
const industries = loadIndustries();
afterEach(cleanup);

describe('EntryView', () => {
  it('shows the entry in plain language with its author, basis and sources', () => {
    render(
      <EntryView
        type={EVERY_KIND_TYPE}
        data={EVERY_KIND_VALUE}
        units={units}
        industries={industries}
        authorship={DEMO_AUTHORSHIP}
        actorName={(actor: Actor) => DEMO_PEOPLE[actor.id] ?? 'Someone'}
        basis="verified-fact"
        ai="ai-proposed"
        sources={DEMO_SOURCES}
        referenceLabel={() => 'Packaging cost per unit'}
        referenceHref={(v) => `/entries/${v.entryId}`}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Supplier concentration' })).toBeTruthy();
    expect(screen.getByText(STATUS_LABELS.basis['verified-fact'])).toBeTruthy();
    expect(screen.getByText(STATUS_LABELS.ai['ai-proposed'])).toBeTruthy();
    // Author and later contributors, including an AI agent and the person it worked for.
    expect(screen.getByText('Priya Shah')).toBeTruthy();
    expect(
      screen.getByText(/Also changed by Drafting assistant \(AI agent working for Tom Okafor\)/),
    ).toBeTruthy();
    // Values read as people expect.
    expect(screen.getByText('£12,500,000')).toBeTruthy();
    expect(screen.getByText('31 March 2027')).toBeTruthy();
    expect(screen.getByText('Crops')).toBeTruthy();
    expect(screen.getByText('High')).toBeTruthy();
    expect(screen.getByText('40%')).toBeTruthy();
    const links = screen.getAllByRole('link', { name: 'Packaging cost per unit' });
    expect(links.map((a) => a.getAttribute('href'))).toContain(
      '/entries/00000000-0000-4000-8000-000000000001',
    );
    expect(screen.getByText('Approval')).toBeTruthy();
    // Sources: accessible ones link and quote; inaccessible ones show only the standard label.
    const sources = screen.getByRole('region', { name: 'Sources' });
    expect(within(sources).getByRole('link', { name: 'Supplier review.pdf, page 3' })).toBeTruthy();
    expect(within(sources).getByText(/71% of packaging spend/)).toBeTruthy();
    expect(within(sources).getByText(INACCESSIBLE_SOURCE_LABEL)).toBeTruthy();
    expect(within(sources).queryByText('Hidden')).toBeNull();
  });
});
