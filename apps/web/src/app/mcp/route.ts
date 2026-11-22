/** The MCP server (C9). Every request to /mcp goes to one handler; nothing is decided here. */
import { handleMcpRequest } from '../../mcp';

export const dynamic = 'force-dynamic';

function handle(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export const GET = handle;
export const POST = handle;
export const DELETE = handle;
