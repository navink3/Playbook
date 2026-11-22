/**
 * The C9 MCP tools (packages/contracts/api/mcp-tools.json), each calling exactly one REST
 * operation. A tool's input is the operation's path and query parameters, plus `body` for an
 * operation that takes a JSON body, all described from the OpenAPI document. Calling a tool sends
 * that request through the REST handler (src/api) with the caller's own access token, so it gets
 * the same sign-in, scopes, request limits, validation, mapping and core services as any program.
 */
import { readFileSync } from 'node:fs';
import { API_FILES } from '@hub/contracts/data';
import type { TokenScope } from '@hub/contracts';
import { MAPPED_OPERATIONS, apiDocument, operationById, type ApiOperation } from '../api';

/** One tool of the C9 list. */
export interface ContractTool {
  name: string;
  operationId: string;
  access: 'read' | 'write';
  description: string;
}

type Schema = Record<string, unknown>;

/** A tool as the server offers it: the contract's entry, its operation and its input schema. */
export interface McpTool extends ContractTool {
  operation: ApiOperation;
  inputSchema: Schema;
  /** Names of the path parameters, the query parameters and whether a body is taken. */
  pathParameters: string[];
  queryParameters: string[];
  takesBody: boolean;
}

let contractCache: ContractTool[] | undefined;

/** Every tool in the C9 list, as the contract file has them. */
export function contractTools(): ContractTool[] {
  contractCache ??= (
    JSON.parse(readFileSync(API_FILES.mcpTools, 'utf8')) as { tools: ContractTool[] }
  ).tools;
  return contractCache;
}

const COMPONENT_REF = /^#\/components\/schemas\/(.+)$/;

/**
 * A copy of a schema with its component references pointing at $defs, collecting every component
 * it needs (transitively) into `defs`.
 */
function localise(
  schema: unknown,
  defs: Record<string, Schema>,
  components: Record<string, Schema>,
): unknown {
  if (Array.isArray(schema)) return schema.map((s) => localise(s, defs, components));
  if (!schema || typeof schema !== 'object') return schema;
  const out: Schema = {};
  for (const [key, value] of Object.entries(schema as Schema)) {
    if (key === '$ref' && typeof value === 'string') {
      const name = COMPONENT_REF.exec(value)?.[1];
      if (name) {
        if (!(name in defs)) {
          defs[name] = {};
          defs[name] = localise(components[name] ?? {}, defs, components) as Schema;
        }
        out.$ref = `#/$defs/${name}`;
        continue;
      }
    }
    // OpenAPI-only keywords are not JSON Schema.
    if (key === 'example' || key === 'xml' || key === 'discriminator') continue;
    out[key] = localise(value, defs, components);
  }
  return out;
}

/** The OpenAPI document's component schemas, which tool schemas carry as $defs. */
function componentSchemas(): Record<string, Schema> {
  return apiDocument().document.components.schemas;
}

/** The JSON Schema a tool's arguments follow: the operation's parameters and body. */
export function toolInputSchema(
  operation: ApiOperation,
  components: Record<string, Schema> = componentSchemas(),
): Pick<McpTool, 'inputSchema' | 'pathParameters' | 'queryParameters' | 'takesBody'> {
  const defs: Record<string, Schema> = {};
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  const pathParameters: string[] = [];
  const queryParameters: string[] = [];
  for (const parameter of operation.parameters) {
    if (parameter.in !== 'path' && parameter.in !== 'query') continue;
    const description = (parameter as { description?: string }).description;
    properties[parameter.name] = {
      ...(localise(parameter.schema ?? { type: 'string' }, defs, components) as Schema),
      ...(description ? { description } : {}),
    };
    if (parameter.in === 'path') {
      pathParameters.push(parameter.name);
      required.push(parameter.name);
    } else {
      queryParameters.push(parameter.name);
      if (parameter.required) required.push(parameter.name);
    }
  }
  const takesBody = operation.body?.contentType === 'application/json';
  if (takesBody) {
    properties.body = {
      ...(localise(operation.body!.schema, defs, components) as Schema),
      description: 'The request body, as the REST API takes it.',
    };
    if (operation.body!.required) required.push('body');
  }
  return {
    inputSchema: {
      type: 'object',
      properties,
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false,
      ...(Object.keys(defs).length > 0 ? { $defs: defs } : {}),
    },
    pathParameters,
    queryParameters,
    takesBody,
  };
}

let toolsCache: McpTool[] | undefined;

/**
 * The tools the server offers: every C9 tool whose operation the REST API maps. Tools whose
 * service is not built yet join the list when their package adds its mapping.
 */
export function mcpTools(): McpTool[] {
  toolsCache ??= contractTools()
    .filter((tool) => tool.operationId in MAPPED_OPERATIONS)
    .map((tool) => {
      const operation = operationById(tool.operationId);
      return { ...tool, operation, ...toolInputSchema(operation) };
    });
  return toolsCache;
}

/** Whether a token with these scopes can use a tool at all. */
export function toolAllowed(tool: ContractTool, scopes: readonly TokenScope[]): boolean {
  return scopes.includes(tool.access === 'read' ? 'read' : 'write');
}

/** The REST request a tool call makes: method, path (below /api/v1, with its query) and body. */
export function toolRequest(
  tool: McpTool,
  args: Record<string, unknown>,
): { method: string; path: string; body?: unknown } {
  const path = tool.operation.path.replace(/\{([^}]+)\}/g, (_m, name: string) =>
    encodeURIComponent(String(args[name] ?? '')),
  );
  const query = new URLSearchParams();
  for (const name of tool.queryParameters) {
    const value = args[name];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) for (const item of value) query.append(name, String(item));
    else query.set(name, String(value));
  }
  const search = query.toString();
  return {
    method: tool.operation.method,
    path: `${path}${search ? `?${search}` : ''}`,
    ...(tool.takesBody && args.body !== undefined ? { body: args.body } : {}),
  };
}
