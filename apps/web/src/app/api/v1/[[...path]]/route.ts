/** The REST API (C9). Every request under /api/v1 goes to one handler; nothing is decided here. */
import { handleApiRequest } from '../../../../api';

export const dynamic = 'force-dynamic';

function handle(request: Request): Promise<Response> {
  return handleApiRequest(request);
}

export const GET = handle;
export const POST = handle;
export const PUT = handle;
export const PATCH = handle;
export const DELETE = handle;
