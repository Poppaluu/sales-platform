import { analytics } from "../../../lib/service";
import { respond, param } from "../../../lib/http";
export const dynamic = "force-dynamic";
export function GET(req: Request) {
  return respond(() =>
    analytics(param(req, "mode", "all"), param(req, "group", "category")),
  );
}
