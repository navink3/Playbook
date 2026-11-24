// @vitest-environment jsdom
/**
 * Review after Wave 9, finding 8: the Hub's own pages for an unexpected fault and for an address
 * it does not have. Before, the framework's bare pages were shown.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ERROR_CODES, findBannedTerms } from '@hub/contracts';
import ScreenError from './error';
import GlobalError from './global-error';
import NotFound from './not-found';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('review finding 8: error and not-found pages', () => {
  it('a failed screen says so plainly, offers to try again, and never shows the fault’s own text', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const retry = vi.fn();
    const fault = Object.assign(new Error('relation "secret_table" does not exist'), {
      digest: '4182771934',
    });
    render(<ScreenError error={fault} retry={retry} />);
    expect(screen.getByText('This page could not be shown')).toBeTruthy();
    expect(screen.getByText(ERROR_CODES.INTERNAL.message)).toBeTruthy();
    expect(screen.getByText('4182771934')).toBeTruthy();
    expect(document.body.textContent).not.toContain('secret_table');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
  });

  it('when the shell itself fails, a whole page of its own is shown, with the same offer', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const retry = vi.fn();
    // The page brings its own <html> and <body>; inside a test document React reports that as
    // misplaced nesting on console.error, which is silenced above.
    render(<GlobalError error={new Error('connection refused 10.0.0.5:5432')} retry={retry} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'The Hub could not be shown',
    );
    expect(document.body.textContent).toContain('Something went wrong on our side');
    expect(document.body.textContent).not.toContain('10.0.0.5');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
  });

  it('an unknown address is answered in the Hub’s own words, with the way back to Home', () => {
    render(<NotFound />);
    expect(screen.getByText(ERROR_CODES.NOT_FOUND.message)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Go to Home' }).getAttribute('href')).toBe('/');
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
  });
});
