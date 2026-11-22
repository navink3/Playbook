/**
 * The C9 OpenAPI document as the API reads it: its operations, how a request path matches one,
 * and the schemas of their parameters, bodies and responses. Read once from
 * packages/contracts/api/openapi.yaml (server side only).
 */
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { API_FILES } from '@hub/contracts/data';

export type Schema = Record<string, unknown>;

export interface OpenApiParameter {
  name: string;
  in: 'path' | 'query' | 'header' | 'cookie';
  required?: boolean;
  schema?: Schema;
}

export interface OpenApiDocument {
  openapi: string;
  info: { title: string; version: string };
  paths: Record<string, Record<string, unknown>>;
  components: { schemas: Record<string, Schema>; responses: Record<string, unknown> };
}

export interface ApiOperation {
  operationId: string;
  /** Upper-case HTTP method. */
  method: string;
  /** The path template, such as /repositories/{repositoryId}. */
  path: string;
  tag: string;
  parameters: OpenApiParameter[];
  /** The request body, when the operation takes one. */
  body?: { required: boolean; contentType: string; schema: Schema };
  /** The documented success status (the operation's 2xx response). */
  successStatus: number;
  /** The success response's content type and schema; absent for 204. */
  success?: { contentType: string; schema: Schema };
  /** True for operations with `security: []`: no sign-in needed. */
  public: boolean;
  /** Documented statuses, with the schema of each JSON body. */
  responses: Map<number, Schema | null>;
  pattern: RegExp;
  pathParameterNames: string[];
}

const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

let documentCache: { text: string; document: OpenApiDocument } | undefined;
let operationsCache: ApiOperation[] | undefined;

/** The OpenAPI document's YAML text and parsed form. */
export function apiDocument(): { text: string; document: OpenApiDocument } {
  if (!documentCache) {
    const text = readFileSync(API_FILES.openapi, 'utf8');
    documentCache = { text, document: parse(text) as OpenApiDocument };
  }
  return documentCache;
}

/** Follows a local $ref (#/components/...) to what it names. */
export function deref<T = Schema>(value: unknown): T {
  let current = value as { $ref?: string } | undefined;
  const document = apiDocument().document as unknown as Record<string, unknown>;
  for (let guard = 0; current && typeof current.$ref === 'string' && guard < 20; guard += 1) {
    const parts = current.$ref.replace(/^#\//, '').split('/');
    let node: unknown = document;
    for (const part of parts) node = (node as Record<string, unknown> | undefined)?.[part];
    current = node as { $ref?: string } | undefined;
  }
  return current as T;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function compile(path: string): { pattern: RegExp; names: string[] } {
  const names: string[] = [];
  const source = path
    .split('/')
    .map((segment) => {
      const m = /^\{(.+)\}$/.exec(segment);
      if (!m) return escapeRegExp(segment);
      names.push(m[1]!);
      return '([^/]+)';
    })
    .join('/');
  return { pattern: new RegExp(`^${source}$`), names };
}

function firstContent(content: unknown): { contentType: string; schema: Schema } | undefined {
  if (!content || typeof content !== 'object') return undefined;
  const [entry] = Object.entries(content as Record<string, { schema?: Schema }>);
  if (!entry) return undefined;
  return { contentType: entry[0], schema: entry[1].schema ?? {} };
}

/** Every operation in the document, literal paths before templated ones. */
export function apiOperations(): ApiOperation[] {
  if (operationsCache) return operationsCache;
  const { document } = apiDocument();
  const out: ApiOperation[] = [];
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method] as Record<string, unknown> | undefined;
      if (!operation) continue;
      const responses = new Map<number, Schema | null>();
      let successStatus = 200;
      let success: ApiOperation['success'];
      for (const [status, raw] of Object.entries(
        operation.responses as Record<string, unknown>,
      )) {
        const response = deref<{ content?: unknown }>(raw);
        const content = firstContent(response?.content);
        const code = Number(status);
        responses.set(code, content?.contentType === 'application/json' ? content.schema : null);
        if (code >= 200 && code < 300) {
          successStatus = code;
          success = content;
        }
      }
      const requestBody = operation.requestBody as
        | { required?: boolean; content?: unknown }
        | undefined;
      const bodyContent = firstContent(requestBody?.content);
      const { pattern, names } = compile(path);
      out.push({
        operationId: operation.operationId as string,
        method: method.toUpperCase(),
        path,
        tag: ((operation.tags as string[] | undefined) ?? [''])[0]!,
        parameters: ((operation.parameters as unknown[] | undefined) ?? []).map((p) =>
          deref<OpenApiParameter>(p),
        ),
        ...(bodyContent
          ? { body: { required: requestBody?.required === true, ...bodyContent } }
          : {}),
        successStatus,
        ...(success ? { success } : {}),
        public: Array.isArray(operation.security) && operation.security.length === 0,
        responses,
        pattern,
        pathParameterNames: names,
      });
    }
  }
  const literalSegments = (o: ApiOperation) => o.path.split('/').length - o.pathParameterNames.length;
  out.sort((a, b) => literalSegments(b) - literalSegments(a));
  operationsCache = out;
  return out;
}

/** The operation with this id. */
export function operationById(operationId: string): ApiOperation {
  const found = apiOperations().find((o) => o.operationId === operationId);
  if (!found) throw new Error(`No operation ${operationId} in the API document.`);
  return found;
}

export type PathMatch =
  | { operation: ApiOperation; pathParameters: Record<string, string> }
  | { operation: null; pathKnown: boolean };

/** The operation a method and path (below /api/v1) name, with its path parameters decoded. */
export function matchOperation(method: string, path: string): PathMatch {
  let pathKnown = false;
  for (const operation of apiOperations()) {
    const m = operation.pattern.exec(path);
    if (!m) continue;
    pathKnown = true;
    if (operation.method !== method) continue;
    const pathParameters: Record<string, string> = {};
    operation.pathParameterNames.forEach((name, i) => {
      const raw = m[i + 1]!;
      try {
        pathParameters[name] = decodeURIComponent(raw);
      } catch {
        pathParameters[name] = raw;
      }
    });
    return { operation, pathParameters };
  }
  return { operation: null, pathKnown };
}
