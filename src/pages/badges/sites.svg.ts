import { renderStatBadge } from "../../lib/badge";
import { buildOverallSummary } from "../../lib/static-api";

export const prerender = true;

export function GET() {
  return new Response(renderStatBadge("sites", buildOverallSummary()), {
    headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
  });
}
