import { computeSiteSummaries, getSiteWindowStats } from "../../lib/data-loader";
import { renderSiteBadge } from "../../lib/badge";

export const prerender = true;

export function getStaticPaths() {
  // "overall" is the static overall badge route; a site with that id would
  // collide with it, so the collection supplies the site-level badges.
  return computeSiteSummaries()
    .filter((site) => site.id !== "overall")
    .map((site) => ({ params: { id: site.id } }));
}

export function GET({ params }: { params: { id?: string } }) {
  const site = computeSiteSummaries().find((candidate) => candidate.id === (params.id ?? ""));
  if (!site) {
    return new Response("Not found\n", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  const uptime24h = getSiteWindowStats(site.id, 24).uptime;
  return new Response(renderSiteBadge(site, uptime24h), {
    headers: { "Content-Type": "image/svg+xml; charset=utf-8" },
  });
}
