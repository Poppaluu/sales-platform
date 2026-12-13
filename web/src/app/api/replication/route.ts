import { replicationStatus } from '../../../lib/service';
import { respond } from '../../../lib/http';
export const dynamic = 'force-dynamic';
// Return the outbox status and heartbeat to the dashboard. This endpoint does not perform replication.
export function GET() { return respond(replicationStatus); }
