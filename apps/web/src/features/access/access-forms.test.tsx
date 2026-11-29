// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { findBannedTerms } from '@playbook/contracts';

vi.mock('./actions', () => ({
  createTokenAction: vi.fn(),
  revokeTokenAction: vi.fn(),
  createAgentAction: vi.fn(),
  disableAgentAction: vi.fn(),
}));

const { CreateAgentForm, CreateTokenForm } = await import('./access-forms');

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

describe('access forms', () => {
  it('the token form offers the person and each AI agent; an agent cannot be given admin', async () => {
    const user = userEvent.setup();
    render(
      <CreateTokenForm
        agents={[{ id: 'agent-1', name: 'Coding assistant' }]}
        apiAddress="http://localhost:3000/api/v1"
      />,
    );
    expect(screen.getByRole('textbox', { name: /^Name/ })).toBeTruthy();
    const admin = screen.getByRole('checkbox', { name: /Admin/ }) as HTMLInputElement;
    const read = screen.getByRole('checkbox', { name: /Read/ }) as HTMLInputElement;
    expect(read.checked).toBe(true);
    await user.click(admin);
    expect(admin.checked).toBe(true);
    await user.click(
      screen.getByRole('radio', { name: 'Coding assistant, an AI agent working for you' }),
    );
    expect(admin.disabled).toBe(true);
    expect(admin.checked).toBe(false);
    await user.click(screen.getByRole('radio', { name: 'You' }));
    expect(admin.disabled).toBe(false);
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
    const result = await axe.run(document, AXE_RULES);
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });

  it('the AI agent form asks for a name and a highest role of editor or viewer', async () => {
    render(<CreateAgentForm />);
    expect(screen.getByRole('textbox', { name: /^Name/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Editor/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /Viewer/ })).toBeTruthy();
    expect(screen.queryByRole('radio', { name: /Admin|Owner/ })).toBeNull();
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
    const result = await axe.run(document, AXE_RULES);
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
