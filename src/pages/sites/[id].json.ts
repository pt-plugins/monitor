import { computeSiteSummaries } from "../../lib/data-loader";
import { buildSitePayload } from "../../lib/static-api";

export const prerender = true;

export function getStaticPaths() {
  return computeSiteSummaries().map((site) => ({ params: { id: site.id } }));
}

export function GET({ params }: { params: { id?: string } }) {
  const payload = buildSitePayload(params.id ?? "");
  if (!payload) {
    return new Response("Not found\n", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return new Response(JSON.stringify(payload, null, 2) + "\n", {
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
