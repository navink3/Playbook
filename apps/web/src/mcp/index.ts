/**
 * The MCP server (C9 MCP tools, WP-23). The route at app/mcp hands every request to
 * handleMcpRequest; each C9 tool calls exactly one REST operation through src/api.
 */
export { MCP_PATH, handleMcpRequest, type McpOptions } from './handler';
export {
  SERVER_INSTRUCTIONS,
  SERVER_NAME,
  SERVER_VERSION,
  callTool,
  createHubMcpServer,
  type McpSession,
} from './server';
export {
  contractTools,
  mcpTools,
  toolAllowed,
  toolInputSchema,
  toolRequest,
  type ContractTool,
  type McpTool,
} from './tools';
