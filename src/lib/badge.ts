import type { SiteSummary } from "./types";

const FONT_FAMILY = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const HEIGHT = 20;
const FONT_SIZE = 11;
const PADDING_X = 7;
const RADIUS = 3;
const LABEL_BACKGROUND = "#4b5563";

const STATUS_COLORS: Record<SiteSummary["currentStatus"], string> = {
  up: "#2da44e",
  blocked: "#795548",
  down: "#cf222e",
  dead: "#6c757d",
};

const STATUS_TEXT: Record<SiteSummary["currentStatus"], string> = {
  up: "UP",
  blocked: "BLOCKED",
  down: "DOWN",
  dead: "DEAD",
};

export interface BadgeOptions {
  label: string;
  value: string;
  color: string;
  title?: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Approximate advance width in ems for a sans-serif pill. The estimate only
 * sizes the background; text is centred, so slightly generous values simply
 * give a badge a little more breathing room rather than clipping.
 */
function charUnits(char: string): number {
  const code = char.codePointAt(0) ?? 0;
  if (code >= 0x2e80) return 1;
  if (/\s/.test(char)) return 0.32;
  if (/[iIl1.,:;'|!]/.test(char)) return 0.32;
  if (/[mwMW@]/.test(char)) return 0.85;
  if (/[A-Z]/.test(char)) return 0.66;
  if (/[0-9%]/.test(char)) return 0.62;
  return 0.55;
}

function textUnits(text: string): number {
  let units = 0;
  for (const char of Array.from(text)) units += charUnits(char);
  return units;
}

function truncateToUnits(text: string, maxUnits: number): string {
  let units = 0;
  let result = "";
  const chars = Array.from(text);
  for (const char of chars) {
    const next = charUnits(char);
    if (units + next > maxUnits) return result.trimEnd() + "…";
    result += char;
    units += next;
  }
  return result;
}

function formatPercent(value: number | null | undefined): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const rounded = Math.round(value * 10) / 10;
  return `${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

export function renderBadge({ label, value, color, title = `${label}: ${value}` }: BadgeOptions): string {
  const labelWidth = Math.ceil(textUnits(label) * FONT_SIZE) + PADDING_X * 2;
  const valueWidth = Math.ceil(textUnits(value) * FONT_SIZE) + PADDING_X * 2;
  const width = labelWidth + valueWidth;
  const escapedLabel = escapeXml(label);
  const escapedValue = escapeXml(value);
  const escapedTitle = escapeXml(title);
  const labelX = (labelWidth / 2).toFixed(1);
  const valueX = (labelWidth + valueWidth / 2).toFixed(1);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${HEIGHT}" viewBox="0 0 ${width} ${HEIGHT}" role="img" aria-label="${escapedTitle}">`,
    `  <title>${escapedTitle}</title>`,
    `  <clipPath id="badge-clip"><rect width="${width}" height="${HEIGHT}" rx="${RADIUS}"/></clipPath>`,
    `  <g clip-path="url(#badge-clip)">`,
    `    <rect width="${labelWidth}" height="${HEIGHT}" fill="${LABEL_BACKGROUND}"/>`,
    `    <rect x="${labelWidth}" width="${valueWidth}" height="${HEIGHT}" fill="${color}"/>`,
    `  </g>`,
    `  <g fill="#ffffff" font-family="${FONT_FAMILY}" font-size="${FONT_SIZE}" font-weight="600" text-anchor="middle">`,
    `    <text x="${labelX}" y="14">${escapedLabel}</text>`,
    `    <text x="${valueX}" y="14">${escapedValue}</text>`,
    `  </g>`,
    `</svg>`,
    "",
  ].join("\n");
}

/** Per-site badge: site name on the left, current status (+ 24h uptime when UP) on the right. */
export function renderSiteBadge(site: SiteSummary, uptime24h: number | null): string {
  const rawName = site.name?.trim() || site.id;
  const label = truncateToUnits(rawName, 24);
  let value = STATUS_TEXT[site.currentStatus];
  if (site.currentStatus === "up") {
    const percent = formatPercent(uptime24h);
    if (percent) value = `UP ${percent}`;
  }
  return renderBadge({
    label,
    value,
    color: STATUS_COLORS[site.currentStatus],
    title: `${rawName}: ${value}`,
  });
}

/** Overall badge: the share of non-dead sites currently classed up or blocked. */
export function renderOverallBadge(summary: {
  total: number;
  up: number;
  blocked: number;
  down: number;
  dead: number;
  uptimePct: number | null;
}): string {
  const percent = formatPercent(summary.uptimePct);
  const value = percent ?? "N/A";
  const color =
    summary.uptimePct === null
      ? "#6c757d"
      : summary.uptimePct >= 99
        ? "#2da44e"
        : summary.uptimePct >= 95
          ? "#bf8700"
          : "#cf222e";
  return renderBadge({
    label: "Tracker Site Status",
    value,
    color,
    title: `Tracker Site Status: ${value} uptime (${summary.up} up, ${summary.blocked} blocked, ${summary.down} down, ${summary.dead} dead)`,
  });
}

export type StatBadgeName = "sites" | "up" | "down" | "dead";

const STAT_BADGES: Record<StatBadgeName, { label: string; color: string }> = {
  sites: { label: "Sites", color: "#0d6efd" },
  up: { label: "Up (+Blocked)", color: "#2da44e" },
  down: { label: "Down", color: "#cf222e" },
  dead: { label: "Dead", color: "#6c757d" },
};

/** Summary counters from the dashboard as individual static badges. */
export function renderStatBadge(
  name: StatBadgeName,
  summary: {
    total: number;
    up: number;
    blocked: number;
    down: number;
    dead: number;
  },
): string {
  const meta = STAT_BADGES[name];
  const value =
    name === "sites"
      ? String(summary.total)
      : name === "up"
        ? `${summary.up} (+${summary.blocked})`
        : name === "down"
          ? String(summary.down)
          : String(summary.dead);
  return renderBadge({
    label: meta.label,
    value,
    color: meta.color,
    title: `${meta.label}: ${value}`,
  });
}
