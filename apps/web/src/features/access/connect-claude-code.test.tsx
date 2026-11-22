// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { findBannedTerms } from '@hub/contracts';
import { ConnectClaudeCode, connectCommand, mcpAddress } from './connect-claude-code';

afterEach(cleanup);

const AXE_RULES = {
  rules: {
    'color-contrast': { enabled: false },
    'document-title': { enabled: false },
    'html-has-lang': { enabled: false },
    region: { enabled: false },
  },
};

describe('Connect Claude Code', () => {
  it('shows the exact command for the app’s own address, in plain words', async () => {
    expect(mcpAddress('https://hub.example.com/')).toBe('https://hub.example.com/mcp');
    expect(connectCommand('https://hub.example.com/mcp', 'hub_abc')).toBe(
      'claude mcp add --transport http hub https://hub.example.com/mcp --header "Authorization: Bearer hub_abc"',
    );
    render(<ConnectClaudeCode address="https://hub.example.com/mcp" />);
    expect(
      screen.getByText(
        'claude mcp add --transport http hub https://hub.example.com/mcp --header "Authorization: Bearer YOUR_TOKEN"',
      ),
    ).toBeTruthy();
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
    const result = await axe.run(document, AXE_RULES);
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
