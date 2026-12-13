import { search, edit, HttpError } from '../../../lib/service';
import { respond, param } from '../../../lib/http';
export const dynamic = 'force-dynamic';
// Read search mode, query and page, then delegate to the common database service.
export function GET(req: Request) { return respond(async () => { const page = Number(param(req, 'page', '1')); const q = param(req, 'q', ''); if (!Number.isInteger(page) || page < 1 || page > 10000 || q.length > 500)
    throw new HttpError(400, 'Invalid page or search'); return search(param(req, 'mode', 'all'), q, page, 30); }); }
// Send the edited fields, transaction ID, placement and expected version to edit().
export function PATCH(req: Request) { return respond(async () => { const body = await req.json().catch(() => { throw new HttpError(400, 'Invalid JSON'); }); if (!body || typeof body.id !== 'string')
    throw new HttpError(400, 'Missing ID'); return edit(body.id, body.version, body.patch, body.placement); }); }
