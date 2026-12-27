import {
  computeSiteDailyUptime,
  computeSiteSummaries,
  getLatestTimestamp,
  getSiteWindowStats,
} from "./data-loader";
import type { SiteSummary } from "./types";

export const EXPORT_SCHEMA_VERSION = 1;

/**
 * One timestamp for every file produced by the same build. Kept at module
 * scope because all static endpoints run in the same build process.
 */
const GENERATED_AT = new Date().toISOString();

const UPTIME_WINDOWS = [
  ["24h", 24],
  ["7d", 7 * 24],
  ["30d", 30 * 24],
] as const;

type UptimeWindowKey = (typeof UPTIME_WINDOWS)[number][0];

export interface UptimeWindowValue {
  /** `up + blocked` over all checks; null when the window holds no checks. */
  uptime: number | null;
  checks: number;
  up: number;
  blocked: number;
  down: number;
  latencySamples: number;
}

export interface OverallSummary {
  total: number;
  up: number;
  blocked: number;
  down: number;
  dead: number;
  /** Integer percentage of non-dead sites classed up or blocked. */
  uptimePct: number | null;
}

function latestCheck(site: SiteSummary) {
  const entry = site.history[site.history.length - 1];
  if (!entry) return null;
  return { timestamp: entry.timestamp, status: entry.status, latencyMs: entry.latency };
}

function windowValues(site: SiteSummary): Record<UptimeWindowKey, UptimeWindowValue> {
  const values = {} as Record<UptimeWindowKey, UptimeWindowValue>;
  for (const [key, hours] of UPTIME_WINDOWS) {
    values[key] = getSiteWindowStats(site.id, hours);
  }
  return values;
}

const METHODOLOGY = {
  timeZone: "UTC",
  uptime:
    "Share of checks in a rolling window that were up or blocked. A blocked check is a WAF response that prevented observing the origin; it counts as available and is reported separately in per-site JSON. A window with no checks is null.",
  status:
    "Dashboard classification over the last 7 UTC days; latestCheck is the newest individual probe for the site.",
  checksHistoryLimitPerSite: 336,
} as const;

/**
 * Overall counts shown above the site cards. A site is counted in exactly one
 * of the four status buckets; `uptimePct` counts `up + blocked` against the
 * non-dead total, the same way the dashboard's Uptime tile does.
 */
export function buildOverallSummary(sites: SiteSummary[] = computeSiteSummaries()): OverallSummary {
  const summary: OverallSummary = {
    total: sites.length,
    up: 0,
    blocked: 0,
    down: 0,
    dead: 0,
    uptimePct: null,
  };
  for (const site of sites) summary[site.currentStatus]++;
  const active = summary.up + summary.blocked + summary.down;
  summary.uptimePct = active > 0 ? Math.round(((summary.up + summary.blocked) / active) * 100) : null;
  return summary;
}

/**
 * The lightweight collection-wide snapshot at /status.json. It deliberately
 * carries no site URLs, descriptions, favicon paths or override headers.
 */
export function buildStatusPayload() {
  const sites = computeSiteSummaries();
  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    latestRun: getLatestTimestamp(),
    methodology: METHODOLOGY,
    summary: buildOverallSummary(sites),
    sites: sites.map((site) => {
      const windows = windowValues(site);
      const latest = latestCheck(site);
      return {
        id: site.id,
        name: site.name,
        type: site.type,
        status: site.currentStatus,
        latencyMs: site.currentLatency,
        checkedAt: latest?.timestamp ?? null,
        latestCheck: latest,
        uptime: {
          "24h": windows["24h"].uptime,
          "7d": windows["7d"].uptime,
          "30d": windows["30d"].uptime,
        },
      };
    }),
  };
}

/**
 * One site's detailed export at /sites/<id>.json. The `checks` array is the
 * same newest-336 slice the built page embeds; `daily` covers the whole record
 * available to the build and keeps null for days with no checks.
 */
export function buildSitePayload(siteId: string) {
  const site = computeSiteSummaries().find((candidate) => candidate.id === siteId);
  if (!site) return null;

  const windows = windowValues(site);
  const checks = site.history.map((entry) => ({
    timestamp: entry.timestamp,
    status: entry.status,
    latencyMs: entry.latency,
  }));
  const latest = checks.length > 0 ? checks[checks.length - 1] : null;

  return {
    schemaVersion: EXPORT_SCHEMA_VERSION,
    generatedAt: GENERATED_AT,
    latestRun: getLatestTimestamp(),
    methodology: METHODOLOGY,
    id: site.id,
    name: site.name,
    type: site.type,
    status: site.currentStatus,
    latestCheck: latest,
    uptime: windows,
    latency7d: {
      samples: windows["7d"].latencySamples,
      avgMs: site.latency7d.avg,
      p90Ms: site.latency7d.p90,
      p95Ms: site.latency7d.p95,
      p99Ms: site.latency7d.p99,
    },
    daily: computeSiteDailyUptime(site.id).map((day) => ({
      date: day.date,
      uptime: day.uptime,
      checks: day.checks,
      up: day.up,
    })),
    checks,
    certificate: site.certificate,
  };
}
