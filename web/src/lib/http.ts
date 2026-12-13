import { HttpError } from "./service";
export async function respond(fn: () => Promise<unknown>) {
  try {
    return Response.json(await fn());
  } catch (e) {
    if (e instanceof HttpError)
      return Response.json({ error: e.message }, { status: e.status });
    console.error(e);
    return Response.json(
      {
        error: "Operation failed. Check database connections or service logs.",
      },
      { status: 503 },
    );
  }
}
export function param(req: Request, key: string, defaultValue: string) {
  return new URL(req.url).searchParams.get(key) || defaultValue;
}
