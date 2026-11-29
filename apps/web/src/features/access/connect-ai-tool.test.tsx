// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import axe from 'axe-core';
import { findBannedTerms } from '@playbook/contracts';
import { ConnectAiTool, authorisationHeader, connectCommand, mcpAddress } from './connect-ai-tool';

afterEach(cleanup);

const AXE_RULES = {
  rules: {
    'color-contrast': { enabled: false },
    'document-title': { enabled: false },
    'html-has-lang': { enabled: false },
    region: { enabled: false },
  },
};

describe('Connect an AI tool', () => {
  it('shows the address, the header and an example command for the app’s own address', async () => {
    expect(mcpAddress('https://hub.example.com/')).toBe('https://hub.example.com/mcp');
    expect(connectCommand('https://hub.example.com/mcp', 'hub_abc')).toBe(
      'claude mcp add --transport http playbook https://hub.example.com/mcp --header "Authorization: Bearer hub_abc"',
    );
    expect(authorisationHeader('hub_abc')).toBe('Authorization: Bearer hub_abc');
    render(<ConnectAiTool address="https://hub.example.com/mcp" />);
    expect(screen.getByText('https://hub.example.com/mcp', { selector: 'dd code' })).toBeTruthy();
    expect(screen.getByText('Authorization: Bearer YOUR_TOKEN')).toBeTruthy();
    expect(
      screen.getByText(
        'claude mcp add --transport http playbook https://hub.example.com/mcp --header "Authorization: Bearer YOUR_TOKEN"',
      ),
    ).toBeTruthy();
    expect(findBannedTerms(document.body.textContent ?? '')).toEqual([]);
    const result = await axe.run(document, AXE_RULES);
    expect(result.violations.map((v) => v.id)).toEqual([]);
  });
});
