import { buildStatusPayload } from "../lib/static-api";

export const prerender = true;

export function GET() {
  return new Response(JSON.stringify(buildStatusPayload(), null, 2) + "\n", {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
