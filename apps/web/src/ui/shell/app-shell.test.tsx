// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { AppShell } from './app-shell';
import { HiddenNavSections } from './hidden-sections';
import { ErrorMessage, toHubErrorShape } from '../primitives/error-message';

afterEach(cleanup);

const organisations = [{ id: 'one', name: 'Northwind Holdings' }];

describe('AppShell', () => {
  it('shows navigation for shipped packages only', () => {
    render(
      <AppShell
        organisations={organisations}
        currentOrganisationId="one"
        pathname="/settings/members"
        shippedPackages={['WP-04', 'WP-07']}
      >
        <p>Content</p>
      </AppShell>,
    );
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(
      within(nav)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['Home', 'Organisation', 'People', 'Portfolios']);
    expect(within(nav).getByRole('link', { name: 'People' }).getAttribute('aria-current')).toBe(
      'page',
    );
    expect(within(nav).queryByRole('link', { name: 'Library' })).toBeNull();
    expect(screen.getByRole('main').textContent).toContain('Content');
  });

  it('shows the Operators link only when the layout does not hide it (change request 035)', () => {
    const shell = (
      <AppShell
        organisations={organisations}
        currentOrganisationId="one"
        pathname="/"
        shippedPackages={['WP-04', 'WP-35']}
      >
        <p>Content</p>
      </AppShell>
    );
    // Someone outside an operator organisation: the root layout hides the section.
    const { unmount } = render(
      <HiddenNavSections sections={['operators']}>{shell}</HiddenNavSections>,
    );
    let nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Operator console' })).toBeNull();
    expect(within(nav).queryByText('Operators')).toBeNull();
    unmount();

    // An operator: nothing hidden.
    render(<HiddenNavSections sections={[]}>{shell}</HiddenNavSections>);
    nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Operator console' }).getAttribute('href')).toBe(
      '/operators',
    );
    cleanup();

    // A shell given its own hidden sections uses them.
    render(
      <AppShell
        organisations={organisations}
        currentOrganisationId="one"
        pathname="/"
        shippedPackages={['WP-04', 'WP-35']}
        hiddenSections={['operators']}
      >
        <p>Content</p>
      </AppShell>,
    );
    nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Operator console' })).toBeNull();
  });

  it('shows the audit log link only when the frame says the person may read it (D-01)', () => {
    const shell = (hiddenScreens?: readonly string[]) => (
      <AppShell
        organisations={organisations}
        currentOrganisationId="one"
        pathname="/settings"
        shippedPackages={['WP-04', 'WP-07']}
        {...(hiddenScreens ? { hiddenScreens } : {})}
      >
        <p>Content</p>
      </AppShell>
    );
    // By default, as for a viewer: left out.
    const { unmount } = render(shell());
    let nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Audit log' })).toBeNull();
    unmount();
    // An owner or admin: shown.
    render(shell([]));
    nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Audit log' }).getAttribute('href')).toBe(
      '/settings/audit',
    );
  });

  it('gives signed-out screens a plain frame without navigation', () => {
    render(
      <AppShell organisations={organisations} currentOrganisationId="one" pathname="/sign-in">
        <p>Sign in form</p>
      </AppShell>,
    );
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getByRole('main').textContent).toContain('Sign in form');
  });
});

describe('ErrorMessage', () => {
  it('shows a plain-language message and next step, never the code', () => {
    render(<ErrorMessage error={{ code: 'CONFLICT_STALE', message: '' }} />);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain('Someone else changed this while you were working.');
    expect(alert.textContent).toContain('Reload, then make them again.');
    expect(alert.textContent).not.toContain('CONFLICT_STALE');
  });

  it('shows AI not being connected calmly, as information', () => {
    render(
      <ErrorMessage
        error={{
          code: 'AI_NOT_CONNECTED',
          message: 'AI is not connected yet. You can continue without it.',
        }}
      />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('AI is not connected yet.');
  });

  it('turns unknown failures into the standard internal error', () => {
    expect(toHubErrorShape(new Error('socket hang up'))).toEqual({
      code: 'INTERNAL',
      message: 'Something went wrong on our side. Nothing was changed.',
    });
    expect(toHubErrorShape({ code: 'NOT_FOUND', message: 'We could not find that.' }).code).toBe(
      'NOT_FOUND',
    );
  });
});
