import { z } from "zod";

// ─── Analytics Ranges & Formatting ───
// Shared by the analytics service, routes and components, so keep it free of
// server-only imports.

export const ANALYTICS_RANGES = ["30d", "90d", "12m", "all"] as const;

export type AnalyticsRange = (typeof ANALYTICS_RANGES)[number];

export const ANALYTICS_RANGE_LABELS: Record<AnalyticsRange, string> = {
  "30d": "30 days",
  "90d": "90 days",
  "12m": "12 months",
  all: "All time",
};

/** How each range is divided up in charts. */
export const ANALYTICS_BUCKETS: Record<
  AnalyticsRange,
  "day" | "week" | "month"
> = {
  "30d": "day",
  "90d": "week",
  "12m": "month",
  all: "month",
};

/** The `range` search parameter. Missing or invalid values become 30 days. */
export function parseAnalyticsRange(value: string | null): AnalyticsRange {
  return z.enum(ANALYTICS_RANGES).catch("30d").parse(value);
}

const revenueFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

/** Cents as "$1,234.50". Unlike formatPrice, zero is "$0.00", not "Free". */
export function formatRevenue(cents: number): string {
  return revenueFormat.format(cents / 100);
}

const revenueAxisFormat = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  notation: "compact",
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** Cents shortened for a chart axis, e.g. "$1.5K". */
export function formatRevenueAxis(cents: number): string {
  return revenueAxisFormat.format(cents / 100);
}

const rateFormat = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 1,
});

/** A 0-1 rate as "66.7%", or "No data" when there was nothing to divide by. */
export function formatRate(rate: number | null): string {
  return rate === null ? "No data" : rateFormat.format(rate);
}

/** The raw count behind a rate, e.g. "4 of 12". */
export function formatCounts(part: number, whole: number): string {
  return `${part.toLocaleString("en-US")} of ${whole.toLocaleString("en-US")}`;
}

const averageFormat = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});

export function formatAverage(average: number | null): string {
  return average === null ? "No data" : averageFormat.format(average);
}

const dayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

const monthFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/** Label for the bucket starting on a YYYY-MM-DD day: "Jul 15" or "Jul 2026". */
export function formatBucket(start: string, range: AnalyticsRange): string {
  const format = ANALYTICS_BUCKETS[range] === "month" ? monthFormat : dayFormat;
  return format.format(new Date(start));
}
