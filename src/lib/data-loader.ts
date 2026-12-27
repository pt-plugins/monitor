// src/lib/data-loader.ts
// Reads data/site.json and data/uptime/ files at Astro build time to compute site summaries

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type {
  CertificateReport,
  CertificateSite,
  DailyCheckCount,
  LatencyStats,
  MonitorRun,
  SiteCertificate,
  SiteDailyUptime,
  SiteDefinition,
  SiteResult,
  SiteSummary,
} from "./types";
// Plain ESM rather than a sibling .ts module: scripts/monitor.mjs decodes the
// same URLs and cannot import TypeScript on the Node version this package
// declares support for.
import { decodeUrl } from "./site-url.mjs";

const DATA_DIR = join(process.cwd(), "data");
const UPTIME_DIR = join(DATA_DIR, "uptime");
const SOURCE_FILE = join(DATA_DIR, "site.json");
const CERTIFICATES_FILE = join(DATA_DIR, "certificates.json");
const ICONS_DIR = join(process.cwd(), "public", "siteIcons");

/** Per-site history entries kept in the built pages. */
const HISTORY_LIMIT = 336;

function getLocalIconSet(): Map<string, string> {
  if (cachedIconSet) return cachedIconSet;
  const map = new Map<string, string>();
  if (!existsSync(ICONS_DIR)) {
    cachedIconSet = map;
    return map;
  }
  try {
    for (const f of readdirSync(ICONS_DIR)) {
      const match = f.match(/^(.+)\.(png|ico|svg|webp)$/i);
      if (match) map.set(match[1], `/monitor/siteIcons/${f}`);
    }
  } catch {}
  cachedIconSet = map;
  return map;
}

function resolveFaviconUrl(site: SiteDefinition, iconSet: Map<string, string>): string | null {
  const favicon = site.favicon?.trim();
  if (favicon && /^https?:\/\//i.test(favicon)) return favicon;
  if (favicon && favicon.startsWith("./")) {
    const base = favicon.replace(/^\.\//, "").replace(/\.[^.]+$/, "");
    for (const ext of ["png", "ico", "svg", "webp"]) {
      const key = `${base}.${ext}`;
      const url = `/monitor/siteIcons/${key}`;
      if (existsSync(join(ICONS_DIR, key))) return url;
    }
  }
  const found = iconSet.get(site.id);
  return found || null;
}

export function loadSiteDefinitions(): SiteDefinition[] {
  if (cachedSiteDefinitions) return cachedSiteDefinitions;
  try {
    cachedSiteDefinitions = JSON.parse(readFileSync(SOURCE_FILE, "utf-8")) as SiteDefinition[];
  } catch {
    cachedSiteDefinitions = [];
  }
  return cachedSiteDefinitions;
}

/*
 * Build-time caching.
 *
 * Astro renders every page in one Node process, so this module is evaluated
 * once but its helpers run once per page — 341 times for the site pages alone.
 * The parsed data, the site-level summaries and the certificate snapshot are
 * all derived purely from files that do not change during a build, so they are
 * computed once and reused. Nothing here mutates the cached values, but callers
 * must not either; treat what these functions return as read-only.
 *
 * `undefined` means "not computed yet" so a genuine empty result still caches.
 */
let cachedRuns: MonitorRun[] | undefined;
let cachedSiteDefinitions: SiteDefinition[] | undefined;
let cachedSummaries: SiteSummary[] | undefined;
let cachedLatestTimestamp: string | null | undefined;
let cachedDailyCheckCounts: DailyCheckCount[] | undefined;
let cachedIconSet: Map<string, string> | undefined;
let cachedCertificateReport: CertificateReport | null | undefined;

function parseJsonLines(content: string): MonitorRun[] {
  const runs: MonitorRun[] = [];
  for (const line of content.trim().split("\n").filter(Boolean)) {
    try { runs.push(JSON.parse(line) as MonitorRun); } catch {}
  }
  return runs;
}

export function loadAllMonitorRuns(): MonitorRun[] {
  if (cachedRuns) return cachedRuns;

  const runs: MonitorRun[] = [];
  if (!existsSync(UPTIME_DIR)) {
    cachedRuns = runs;
    return runs;
  }

  const years = readdirSync(UPTIME_DIR, { withFileTypes: true }).filter((e) => e.isDirectory());
  for (const year of years) {
    const yearPath = join(UPTIME_DIR, year.name);
    for (const f of readdirSync(yearPath)) {
      if (/^\d{2}\.jsonl$/.test(f)) {
        try { runs.push(...parseJsonLines(readFileSync(join(yearPath, f), "utf-8"))); } catch {}
      }
    }
    const months = readdirSync(yearPath, { withFileTypes: true }).filter((e) => e.isDirectory());
    for (const month of months) {
      const monthPath = join(yearPath, month.name);
      for (const f of readdirSync(monthPath)) {
        if (/^\d{2}\.jsonl$/.test(f)) {
          try { runs.push(...parseJsonLines(readFileSync(join(monthPath, f), "utf-8"))); } catch {}
        }
      }
      const days = readdirSync(monthPath, { withFileTypes: true }).filter((e) => e.isDirectory());
      for (const day of days) {
        const dayPath = join(monthPath, day.name);
        for (const f of readdirSync(dayPath)) {
          if (f.endsWith(".json")) {
            try { runs.push(JSON.parse(readFileSync(join(dayPath, f), "utf-8")) as MonitorRun); } catch {}
          }
        }
      }
    }
  }
  runs.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());
  cachedRuns = runs;
  return runs;
}

/*
 * Per-run lookups by site id.
 *
 * The computations below are run for every site, and each one walked the whole
 * run list calling `.find()` on the run's sites array — sites x runs probes,
 * about 400k of them, re-paid on every page. Indexing the runs by site id once
 * turns those scans into a map lookup.
 *
 * The index lives beside the cached runs and is rebuilt with them.
 */
let cachedIndex: Map<string, RunSiteEntry[]> | undefined;

interface RunSiteEntry {
  /** Position in the sorted runs array, so callers can keep run order. */
  index: number;
  timestamp: string;
  status: SiteResult["status"];
  latency: number | null;
}

function runsBySite(): Map<string, RunSiteEntry[]> {
  if (cachedIndex) return cachedIndex;
  const index = new Map<string, RunSiteEntry[]>();
  const runs = loadAllMonitorRuns();
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    for (const s of run.sites) {
      let list = index.get(s.id);
      if (!list) {
        list = [];
        index.set(s.id, list);
      }
      list.push({ index: i, timestamp: run.timestamp, status: s.status, latency: s.latency });
    }
  }
  cachedIndex = index;
  return index;
}

/** Entries for one site, oldest-first, matching the order of loadAllMonitorRuns. */
function entriesForSite(siteId: string): RunSiteEntry[] {
  return runsBySite().get(siteId) ?? [];
}

/**
 * Entries for one site since `hours` ago (or all of them when omitted).
 * Replaces the old "scan every run, .find() the site" pattern.
 */
function recentEntries(siteId: string, hours?: number): RunSiteEntry[] {
  const all = entriesForSite(siteId);
  if (hours === undefined) return all;
  const cutoff = new Date();
  cutoff.setHours(cutoff.getHours() - hours);
  // Entries are oldest-first, so the window is a suffix; scan back to find it.
  let start = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    if (new Date(all[i].timestamp) < cutoff) { start = i + 1; break; }
  }
  return all.slice(start);
}

function computeUptime(entries: RunSiteEntry[]): { uptime: number; total: number; up: number } {
  let up = 0, total = 0;
  for (const e of entries) {
    total++;
    // A blocked check is a check the site's WAF answered instead of the site;
    // the dashboard counts it as available, so a challenge on the monitor's own
    // probe does not read as an outage.
    if (e.status === "up" || e.status === "blocked") up++;
  }
  return { uptime: total > 0 ? Math.round((up / total) * 10000) / 100 : 100, total, up };
}

/**
 * Per-site counters for one rolling window, exposed for static exports.
 *
 * Unlike `computeUptime`, a window without any samples reports `uptime: null`
 * instead of pretending to be 100%. `up` and `blocked` are kept apart so a
 * consumer can tell confirmed availability from unobserved WAF challenges.
 */
export function getSiteWindowStats(siteId: string, hours: number) {
  const entries = recentEntries(siteId, hours);
  let up = 0, blocked = 0, down = 0, latencySamples = 0;
  for (const e of entries) {
    if (e.status === "up") up++;
    else if (e.status === "blocked") blocked++;
    else down++;
    if (e.latency !== null) latencySamples++;
  }
  const checks = entries.length;
  return {
    uptime: checks > 0 ? Math.round(((up + blocked) / checks) * 10000) / 100 : null,
    checks,
    up,
    blocked,
    down,
    latencySamples,
  };
}

/**
 * The latency figures for one window, from the checks in it that answered.
 *
 * Percentiles are nearest-rank: the value at `ceil(p/100 * n)` of the sorted
 * samples, so P90 is a latency the monitor actually recorded rather than one
 * interpolated between two readings — with whole-millisecond readings and a
 * few dozen samples per site, being able to point at the check that produced
 * the number is worth more than the smoothing an interpolating definition buys.
 *
 * The sort is a copy: the entries belong to the cached index and must not be
 * reordered.
 */
function computeLatencyStats(entries: RunSiteEntry[]): LatencyStats {
  const values: number[] = [];
  for (const e of entries) {
    if (e.latency !== null) values.push(e.latency);
  }
  if (values.length === 0) return { avg: null, p90: null, p95: null, p99: null };

  let total = 0;
  for (const v of values) total += v;
  const sorted = [...values].sort((a, b) => a - b);

  const rank = (p: number) => sorted[Math.min(Math.ceil((p / 100) * sorted.length), sorted.length) - 1];
  return {
    avg: Math.round(total / sorted.length),
    p90: rank(90),
    p95: rank(95),
    p99: rank(99),
  };
}

function buildHistory(entries: RunSiteEntry[], limit: number): SiteSummary["history"] {
  // Entries are oldest-first; the history contract is also oldest-first, so
  // take the newest `limit` and keep their order.
  const start = Math.max(0, entries.length - limit);
  return entries.slice(start).map((e) => ({ timestamp: e.timestamp, status: e.status, latency: e.latency }));
}

// Per-day status for the last 7 days (oldest first), plus whether any of those
// checks was the site's own answer. A blocked check counts as available in the
// uptime share, but a day made only of blocked checks stays "blocked" so the
// card's strip can show that the origin was never observed that day. A week
// built only from blocked checks is not a week the site was seen working.
function computeWeekStatus(entries: RunSiteEntry[]): {
  dailyStatus: SiteSummary["dailyStatus"];
  hasRealUp: boolean;
} {
  const result: SiteSummary["dailyStatus"] = [];
  // Bucket this site's entries by UTC date once, instead of rescanning the
  // whole run list for each of the 7 days.
  const byDay = new Map<string, { up: number; blocked: number; down: number }>();
  for (const e of entries) {
    const ds = e.timestamp.slice(0, 10);
    let b = byDay.get(ds);
    if (!b) { b = { up: 0, blocked: 0, down: 0 }; byDay.set(ds, b); }
    if (e.status === "up") b.up++;
    else if (e.status === "blocked") b.blocked++;
    else b.down++;
  }
  let hasRealUp = false;
  for (let d = 6; d >= 0; d--) {
    const date = new Date();
    date.setDate(date.getDate() - d);
    const ds = date.toISOString().slice(0, 10);
    const b = byDay.get(ds);
    const up = b?.up ?? 0, blocked = b?.blocked ?? 0, down = b?.down ?? 0;
    const answered = up + blocked;
    if (answered === 0 && down === 0) result.push("nodata");
    else if (down === 0 && up === 0) result.push("blocked");
    else if (down === 0) result.push("up");
    else if (answered === 0) result.push("down");
    else result.push("mixed");
    // Only days inside the window count; a real up older than that says
    // nothing about the strip the card draws.
    if (up > 0) hasRealUp = true;
  }
  return { dailyStatus: result, hasRealUp };
}

export function getLatestTimestamp(): string | null {
  if (cachedLatestTimestamp !== undefined) return cachedLatestTimestamp;
  const runs = loadAllMonitorRuns();
  cachedLatestTimestamp = runs.length > 0 ? runs[runs.length - 1].timestamp : null;
  return cachedLatestTimestamp;
}

/** The following UTC calendar day. */
function nextDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Monitor runs per UTC calendar day, oldest first and contiguous, for the
 * dashboard heatmap.
 *
 * Days are bucketed on the date part of the run timestamp — the same UTC day
 * boundary computeDailyStatus and DISPLAY_TIME_ZONE use — so "a day" means the
 * same span everywhere on the page.
 *
 * A day with no run is kept as 0 rather than dropped: on a monitor dashboard a
 * silent day is the finding, not an absence to hide. The series is extended to
 * today even when monitoring stopped earlier, so a lapse shows as trailing
 * empty days instead of the window quietly shrinking to the last run.
 */
export function computeDailyCheckCounts(): DailyCheckCount[] {
  if (cachedDailyCheckCounts) return cachedDailyCheckCounts;

  const byDay = new Map<string, number>();
  for (const run of loadAllMonitorRuns()) {
    const day = run.timestamp.slice(0, 10);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }

  const days = [...byDay.keys()].sort();
  const series: DailyCheckCount[] = [];
  if (days.length > 0) {
    const today = new Date().toISOString().slice(0, 10);
    const newest = days[days.length - 1];
    // ISO dates compare correctly as plain strings.
    const end = newest > today ? newest : today;
    for (let day = days[0]; day <= end; day = nextDay(day)) {
      series.push({ date: day, count: byDay.get(day) ?? 0 });
    }
  }

  cachedDailyCheckCounts = series;
  return series;
}

/**
 * One site's checks per UTC calendar day, oldest first and contiguous through
 * today, for the heatmap on its page.
 *
 * Contiguous for the same reason computeDailyCheckCounts is: a day with no
 * check is a fact about the record, and dropping it would close the gap rather
 * than show it. Such a day carries `uptime: null`, which the page draws as an
 * outline — "not measured" and "measured, and down" are different answers.
 *
 * The window starts at the site's own first check rather than the monitor's, so
 * a site added later does not open with a run of empty weeks.
 */
export function computeSiteDailyUptime(siteId: string): SiteDailyUptime[] {
  const byDay = new Map<string, { up: number; checks: number }>();
  for (const entry of entriesForSite(siteId)) {
    const day = entry.timestamp.slice(0, 10);
    const bucket = byDay.get(day) ?? { up: 0, checks: 0 };
    bucket.checks++;
    if (entry.status === "up" || entry.status === "blocked") bucket.up++;
    byDay.set(day, bucket);
  }

  const recorded = [...byDay.keys()].sort();
  if (recorded.length === 0) return [];

  const series: SiteDailyUptime[] = [];
  const today = new Date().toISOString().slice(0, 10);
  const newest = recorded[recorded.length - 1];
  const end = newest > today ? newest : today;
  for (let day = recorded[0]; day <= end; day = nextDay(day)) {
    const bucket = byDay.get(day);
    series.push({
      date: day,
      uptime: bucket ? Math.round((bucket.up / bucket.checks) * 100) : null,
      checks: bucket?.checks ?? 0,
      up: bucket?.up ?? 0,
    });
  }
  return series;
}

/**
 * The certificate and domain-expiry snapshot, or null when it has never been
 * collected.
 *
 * Unlike the uptime history this is a single file holding a single run, so
 * there is nothing to merge and no index to walk — see scripts/certificates.mjs.
 */
export function loadCertificateReport(): CertificateReport | null {
  if (cachedCertificateReport !== undefined) return cachedCertificateReport;
  try {
    const parsed = JSON.parse(readFileSync(CERTIFICATES_FILE, "utf-8")) as CertificateReport;
    const sites = parsed?.sites;
    // Keyed by site id, so anything that is not an object — an array included —
    // reads as "never collected" rather than as a report with no sites in it.
    cachedCertificateReport = sites && typeof sites === "object" && !Array.isArray(sites) ? parsed : null;
  } catch {
    cachedCertificateReport = null;
  }
  return cachedCertificateReport;
}

/**
 * Whole days from now until an ISO instant; negative once it has passed.
 *
 * Computed at build time rather than stored, so the count stays honest for the
 * days between two collection runs.
 */
function daysUntil(iso: string | null): number | null {
  if (!iso) return null;
  const time = new Date(iso).getTime();
  if (Number.isNaN(time)) return null;
  return Math.floor((time - Date.now()) / 86_400_000);
}

/** One snapshot entry reshaped for the page, with the days left worked out. */
function buildCertificate(entry: CertificateSite | undefined, updatedAt: string): SiteCertificate | null {
  if (!entry) return null;
  return {
    updatedAt,
    ssl: {
      notAfter: entry.ssl?.notAfter ?? null,
      issuer: entry.ssl?.issuer ?? null,
      trustError: entry.ssl?.trustError ?? null,
      error: entry.ssl?.error ?? null,
      checkedAt: entry.ssl?.checkedAt ?? null,
      daysRemaining: daysUntil(entry.ssl?.notAfter ?? null),
    },
    domain: {
      expiresAt: entry.domain?.expiresAt ?? null,
      registrar: entry.domain?.registrar ?? null,
      error: entry.domain?.error ?? null,
      checkedAt: entry.domain?.checkedAt ?? null,
      daysRemaining: daysUntil(entry.domain?.expiresAt ?? null),
    },
  };
}

export function computeSiteSummaries(): SiteSummary[] {
  if (cachedSummaries) return cachedSummaries;

  const sites = loadSiteDefinitions();
  const allRuns = loadAllMonitorRuns();
  const iconSet = getLocalIconSet();
  const certificateReport = loadCertificateReport();

  // The current status comes from the newest run that actually contains the
  // site, so look that up per site rather than assuming it is the last run.
  const latestRun = allRuns.length > 0 ? allRuns[allRuns.length - 1] : null;
  const latestRunIndex = allRuns.length - 1;

  const summaries: SiteSummary[] = sites.map((site) => {
    const entries = entriesForSite(site.id);
    // Newest entry, when it belongs to the newest run overall.
    const newest = entries.length > 0 ? entries[entries.length - 1] : undefined;
    const csr = newest && newest.index === latestRunIndex && latestRun ? { latency: newest.latency } : undefined;
    const u24 = computeUptime(recentEntries(site.id, 24));
    // One window, read once: the uptime share and the latency figures on the
    // page are both the last 7 days, and the chart below them draws the same
    // window.
    const e7d = recentEntries(site.id, 7 * 24);
    const u7d = computeUptime(e7d);
    const u30d = computeUptime(recentEntries(site.id, 30 * 24));
    const history = buildHistory(entries, HISTORY_LIMIT);
    const { dailyStatus, hasRealUp } = computeWeekStatus(entries);
    // The card's green left edge is a claim about the week, so it is only made
    // when every measured day is up (a blocked-only day counts as available,
    // as it does in the uptime share) and at least one of those checks was the
    // site's own answer. An unmeasured day — the strip reaching back past the
    // site's own record, or a run the site was skipped in — is skipped rather
    // than counted against it: silence is not an outage. A week with no real up
    // at all still fails, because then nothing was seen working.
    const weekHealthy = hasRealUp && dailyStatus.every((s) => s === "up" || s === "blocked" || s === "nodata");

    let currentStatus: SiteSummary["currentStatus"];
    let currentLatency: number | null = null;
    if (site.isDead) {
      currentStatus = "dead";
    } else {
      const dataDays = dailyStatus.filter((s) => s !== "nodata");
      if (dataDays.length > 0 && dataDays.every((s) => s === "down")) {
        currentStatus = "down";
      } else if (dataDays.length > 0 && dataDays.every((s) => s === "blocked")) {
        // A whole week of WAF challenges is neither an outage nor a confirmed
        // success: keep it apart from up sites so the dashboard can say so.
        currentStatus = "blocked";
      } else {
        currentStatus = "up";
      }
      if (csr) {
        currentLatency = csr.latency;
      }
    }

    return {
      id: site.id, name: site.name, type: site.type,
      description: site.description, urls: site.urls,
      favicon: site.favicon, faviconUrl: resolveFaviconUrl(site, iconSet),
      isDead: site.isDead,
      currentStatus, currentLatency,
      // Decoded here, once per site: the definition stores these ROT13-encoded.
      primaryUrl: site.urls.length > 0 ? decodeUrl(site.urls[0]) : null,
      uptime24h: u24.uptime, uptime7d: u7d.uptime, uptime30d: u30d.uptime,
      latency7d: computeLatencyStats(e7d),
      dailyStatus,
      weekHealthy,
      history,
      // A site added since the last collection has no entry of its own, which
      // reads as "not checked yet" rather than as a failure.
      certificate: certificateReport
        ? buildCertificate(certificateReport.sites[site.id], certificateReport.timestamp)
        : null,
    };
  });

  summaries.sort((a, b) => {
    const order = { up: 0, blocked: 1, down: 2, dead: 3 };
    const d = (order[a.currentStatus] ?? 4) - (order[b.currentStatus] ?? 4);
    return d !== 0 ? d : a.name.localeCompare(b.name);
  });
  cachedSummaries = summaries;
  return summaries;
}
