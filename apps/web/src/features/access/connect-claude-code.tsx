/**
 * "Connect Claude Code" on Settings, AI tools and access (WP-23): the Hub's MCP address and the
 * exact command that connects Claude Code to it with an access token made on the same screen.
 */

/** Where the MCP server is, at the app's own address (APP_URL). */
export function mcpAddress(appUrl = process.env.APP_URL ?? 'http://localhost:3000'): string {
  return `${appUrl.replace(/\/$/, '')}/mcp`;
}

/** The command that connects Claude Code, with a stand-in for the token. */
export function connectCommand(address: string, token = 'YOUR_TOKEN'): string {
  return `claude mcp add --transport http hub ${address} --header "Authorization: Bearer ${token}"`;
}

export function ConnectClaudeCode({ address }: { address: string }) {
  return (
    <div className="space-y-3 text-sm text-ink">
      <p>
        Create a token above that may read and, to suggest changes, write. Then run this in a
        terminal, with your token in place of <code className="font-mono">YOUR_TOKEN</code>:
      </p>
      <pre className="whitespace-pre-wrap break-all rounded-md border border-line bg-surface-muted p-3 font-mono text-sm">
        <code>{connectCommand(address)}</code>
      </pre>
      <p className="text-ink-muted">
        Claude Code then works at <code className="font-mono text-ink">{address}</code> with your
        permissions in this organisation. It can read, start drafts and propose changes; a person
        still reviews and accepts every change. Repositories whose author has turned off outside AI
        tools stay out of its reach.
      </p>
    </div>
  );
}
