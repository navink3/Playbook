/**
 * The REST API (C9, WP-21). The route under app/api/v1 hands every request to handleApiRequest;
 * the mapping files under areas/ connect each OpenAPI operation to one core service.
 */
export { API_BASE_PATH, errorResponse, handleApiRequest, type ApiOptions } from './handler';
export { MAPPED_OPERATIONS } from './areas';
export { apiDocument, apiOperations, matchOperation, operationById } from './openapi';
export type { ApiOperation } from './openapi';
export { responseIssues } from './validation';
export type { ApiCaller, ApiContext, OperationHandler, OperationMap } from './types';
