// @vitest-environment jsdom
import { useState } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { findBannedTerms } from '@playbook/contracts';
import { loadBaseTypes, loadIndustries, loadUnits } from '@playbook/contracts/data';
import { EntryFields, FieldChanges, OverlapSide } from './entry-fields';
import { FORM_NAMES } from './labels';
import { OverlapChoice, answered, type OverlapAnswer, type OverlapView } from './overlap-choice';

afterEach(cleanup);

const ctx = { units: loadUnits(), industries: loadIndustries() };
const principle = loadBaseTypes().find((t) => t.id === 'hub.principle')!;

const OVERLAP: OverlapView = {
  id: 'principle-1/statement',
  entryId: 'principle-1',
  where: 'Cash before profit: Statement',
  ours: <OverlapSide type={principle} fieldPath="/statement" value="Ours." ctx={ctx} />,
  theirs: <OverlapSide type={principle} fieldPath="/statement" value="Theirs." ctx={ctx} />,
  editable: true,
  editDefault: 'Ours.',
};

function Harness() {
  const [answer, setAnswer] = useState<OverlapAnswer>({});
  return (
    <main>
      <h1>Overlap</h1>
      <form aria-label="Overlap form">
        <OverlapChoice
          overlap={OVERLAP}
          index="0"
          oursLabel="Your version"
          theirsLabel="In release 1.1"
          keepOursLabel="Keep your version"
          takeTheirsLabel="Take the version in release 1.1"
          answer={answer}
          onChange={setAnswer}
        />
      </form>
      <p data-testid="answered">{answered(answer) ? 'yes' : 'no'}</p>
    </main>
  );
}

async function violations() {
  const result = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return result.violations.map((v) => v.id);
}

describe('overlapping changes on screen', () => {
  it('shows both versions, chooses nothing in advance, and offers a hand-written version', async () => {
    const user = userEvent.setup();
    const { container } = render(<Harness />);
    expect(screen.getByText('Ours.')).toBeTruthy();
    expect(screen.getByText('Theirs.')).toBeTruthy();
    const radios = screen.getAllByRole('radio') as HTMLInputElement[];
    expect(radios.map((r) => r.checked)).toEqual([false, false, false]);
    expect(screen.getByTestId('answered').textContent).toBe('no');
    expect(await violations()).toEqual([]);

    await user.click(screen.getByRole('radio', { name: 'Write your own version' }));
    const own = screen.getByLabelText('Your version', {
      selector: 'textarea',
    }) as HTMLTextAreaElement;
    expect(own.value).toBe('Ours.');
    expect(own.name).toBe(FORM_NAMES.edited(OVERLAP.id));
    await user.clear(own);
    expect(screen.getByTestId('answered').textContent).toBe('no');
    await user.type(own, 'Both, in our words.');
    expect(screen.getByTestId('answered').textContent).toBe('yes');
    const hidden = container.querySelector<HTMLInputElement>(
      `input[name="${FORM_NAMES.conflictEntry(OVERLAP.id)}"]`,
    );
    expect(hidden?.value).toBe('principle-1');
    expect(await violations()).toEqual([]);

    const clone = container.cloneNode(true) as HTMLElement;
    for (const n of clone.querySelectorAll('[data-user-content]')) n.remove();
    expect(findBannedTerms(clone.textContent ?? '')).toEqual([]);
  });

  it('lays out a whole entry, a removed entry and field changes in words', () => {
    render(
      <main>
        <EntryFields
          type={principle}
          data={{ name: 'Cash before profit', statement: 'Fix the cash cycle.' }}
          ctx={ctx}
        />
        <OverlapSide type={principle} fieldPath={undefined} value={undefined} ctx={ctx} />
        <FieldChanges
          type={principle}
          fields={[{ path: '/statement', before: 'Before.', after: 'After.' }]}
          beforeLabel="In release 1.0"
          afterLabel="In release 1.1"
          before={ctx}
          after={ctx}
        />
      </main>,
    );
    expect(screen.getByText('Fix the cash cycle.')).toBeTruthy();
    expect(screen.queryByText('Cash before profit')).toBeNull();
    expect(screen.getByText('Removed')).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'In release 1.1' })).toBeTruthy();
    expect(screen.getByText('Before.')).toBeTruthy();
    expect(screen.getByText('After.')).toBeTruthy();
  });
});
