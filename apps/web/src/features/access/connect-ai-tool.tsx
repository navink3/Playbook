/**
 * "Connect an AI tool" on Settings, AI tools and access: the MCP address, the header any MCP
 * tool signs in with, and one example command, using an access token made on the same screen.
 */

/** Where the MCP server is, at the app's own address (APP_URL). */
export function mcpAddress(appUrl = process.env.APP_URL ?? 'http://localhost:3000'): string {
  return `${appUrl.replace(/\/$/, '')}/mcp`;
}

/** The header an MCP tool sends, with a stand-in for the token. */
export function authorisationHeader(token = 'YOUR_TOKEN'): string {
  return `Authorization: Bearer ${token}`;
}

/** An example command that adds the server to Claude Code, with a stand-in for the token. */
export function connectCommand(address: string, token = 'YOUR_TOKEN'): string {
  return `claude mcp add --transport http playbook ${address} --header "${authorisationHeader(token)}"`;
}

export function ConnectAiTool({ address }: { address: string }) {
  return (
    <div className="space-y-3 text-sm text-ink">
      <p>
        Create a token above that may read and, to suggest changes, write. Then add this server to
        your AI tool, with your token in place of <code className="font-mono">YOUR_TOKEN</code>:
      </p>
      <dl className="space-y-2">
        <div>
          <dt className="text-ink-muted">Address (streamable HTTP)</dt>
          <dd>
            <code className="font-mono">{address}</code>
          </dd>
        </div>
        <div>
          <dt className="text-ink-muted">Header</dt>
          <dd>
            <code className="font-mono">{authorisationHeader()}</code>
          </dd>
        </div>
      </dl>
      <p className="text-ink-muted">For example, in Claude Code, run this in a terminal:</p>
      <pre className="whitespace-pre-wrap break-all rounded-md border border-line bg-surface-muted p-3 font-mono text-sm">
        <code>{connectCommand(address)}</code>
      </pre>
      <p className="text-ink-muted">
        The tool then works at <code className="font-mono text-ink">{address}</code> with your
        permissions in this organisation. It can read, start drafts and propose changes; a person
        still reviews and accepts every change. Repositories whose author has turned off outside AI
        tools stay out of its reach.
      </p>
    </div>
  );
}
