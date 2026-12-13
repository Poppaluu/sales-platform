import { correctCustomerName } from "../../../../lib/customer-name";
import { respond } from "../../../../lib/http";
import { HttpError } from "../../../../lib/service";
export const dynamic = "force-dynamic";
export function PATCH(req: Request) {
  return respond(async () => {
    const body = await req.json().catch(() => {
      throw new HttpError(400, "Invalid JSON");
    });
    if (
      !body ||
      typeof body !== "object" ||
      Array.isArray(body) ||
      Object.keys(body).some((k) => k !== "customerId" && k !== "customerName")
    )
      throw new HttpError(400, "Expected customerId and customerName only");
    return correctCustomerName(body.customerId, body.customerName);
  });
}
