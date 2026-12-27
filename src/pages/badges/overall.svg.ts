import { buildOverallSummary } from "../../lib/static-api";
import { renderOverallBadge } from "../../lib/badge";

export const prerender = true;

export function GET() {
  return new Response(renderOverallBadge(buildOverallSummary()), {
    headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
  });
}
