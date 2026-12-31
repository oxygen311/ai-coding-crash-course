import { useId, type ReactNode } from "react";
import { isRouteErrorResponse, Link } from "react-router";
import { AlertTriangle, Users } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import {
  ANALYTICS_RANGE_LABELS,
  ANALYTICS_RANGES,
  formatBucket,
  formatRevenue,
  formatRevenueAxis,
  type AnalyticsRange,
} from "~/lib/analytics";
import { cn } from "~/lib/utils";

// Pieces shared by the instructor analytics overview and the course page.

interface TrendPoint {
  start: string;
  enrollments: number;
  revenue: number;
}

interface AnalyticsFiguresProps {
  range: AnalyticsRange;
  figures: {
    enrollments: number;
    revenue: number;
    unclaimedSeats: number;
    trend: TrendPoint[];
  };
}

export function RangePicker({ range }: { range: AnalyticsRange }) {
  return (
    <nav
      aria-label="Date range"
      className="inline-flex shrink-0 rounded-lg bg-muted p-1"
    >
      {ANALYTICS_RANGES.map((option) => (
        <Link
          key={option}
          to={`?range=${option}`}
          preventScrollReset
          aria-current={option === range ? "true" : undefined}
          className={cn(
            "rounded-md px-3 py-1 text-sm font-medium whitespace-nowrap transition-colors",
            option === range
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground"
          )}
        >
          {ANALYTICS_RANGE_LABELS[option]}
        </Link>
      ))}
    </nav>
  );
}

function StatCard({
  label,
  period,
  value,
}: {
  label: string;
  period: string;
  value: string;
}) {
  return (
    <Card>
      <CardContent>
        <p className="text-sm font-medium text-muted-foreground">{label}</p>
        <p className="mt-1 text-3xl font-bold tabular-nums">{value}</p>
        <p className="mt-1 text-xs text-muted-foreground">{period}</p>
      </CardContent>
    </Card>
  );
}

function TrendChart({
  title,
  range,
  trend,
  dataKey,
  color,
  formatValue,
  formatAxis,
  emptyMax,
}: {
  title: string;
  range: AnalyticsRange;
  trend: TrendPoint[];
  dataKey: "enrollments" | "revenue";
  color: string;
  formatValue: (value: number) => string;
  formatAxis: (value: number) => string;
  /** Top of the axis when every bucket is zero. */
  emptyMax: number;
}) {
  const titleId = useId();
  const isEmpty = trend.every((point) => point[dataKey] === 0);
  const interval = range === "30d" ? "day" : range === "90d" ? "week" : "month";
  const tick = { fill: "var(--muted-foreground)", fontSize: 12 };

  return (
    <Card>
      <CardHeader>
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <p className="text-sm text-muted-foreground">By {interval}, UTC</p>
      </CardHeader>
      <CardContent>
        <figure aria-labelledby={titleId} className="h-64">
          {/* Recharts draws in the browser only; the fixed height above keeps
              the page from jumping when it does. */}
          <ResponsiveContainer>
            <BarChart data={trend} margin={{ top: 8, right: 8 }}>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis
                dataKey="start"
                tickFormatter={(start: string) => formatBucket(start, range)}
                tick={tick}
                tickLine={false}
                axisLine={{ stroke: "var(--border)" }}
                minTickGap={24}
              />
              <YAxis
                domain={[0, isEmpty ? emptyMax : "auto"]}
                allowDecimals={false}
                tickFormatter={formatAxis}
                tick={tick}
                tickLine={false}
                axisLine={false}
                width={56}
              />
              <Tooltip
                separator=": "
                cursor={{ fill: "var(--muted)" }}
                contentStyle={{
                  backgroundColor: "var(--popover)",
                  borderColor: "var(--border)",
                  borderRadius: "var(--radius)",
                  color: "var(--popover-foreground)",
                  fontSize: 12,
                }}
                itemStyle={{ color: "var(--popover-foreground)" }}
                labelFormatter={(start) =>
                  range === "90d"
                    ? `Week from ${formatBucket(String(start), range)}`
                    : formatBucket(String(start), range)
                }
                formatter={(value) => [formatValue(Number(value)), title]}
              />
              <Bar
                dataKey={dataKey}
                fill={color}
                radius={[3, 3, 0, 0]}
                maxBarSize={40}
                isAnimationActive={false}
              />
            </BarChart>
          </ResponsiveContainer>
        </figure>
      </CardContent>
    </Card>
  );
}

/** Headline totals followed by the two trend charts. */
export function AnalyticsFigures({ range, figures }: AnalyticsFiguresProps) {
  const period =
    range === "all" ? "All time" : `Last ${ANALYTICS_RANGE_LABELS[range]}`;

  return (
    <div className="space-y-6">
      <div className="grid gap-6 sm:grid-cols-3">
        <StatCard
          label="Enrollments"
          period={period}
          value={figures.enrollments.toLocaleString("en-US")}
        />
        <StatCard
          label="Revenue"
          period={period}
          value={formatRevenue(figures.revenue)}
        />
        <StatCard
          label="Unclaimed seats"
          period="All time"
          value={figures.unclaimedSeats.toLocaleString("en-US")}
        />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <TrendChart
          title="Enrollments"
          range={range}
          trend={figures.trend}
          dataKey="enrollments"
          color="var(--chart-2)"
          formatValue={(value) => value.toLocaleString("en-US")}
          formatAxis={(value) => value.toLocaleString("en-US")}
          emptyMax={4}
        />
        <TrendChart
          title="Revenue"
          range={range}
          trend={figures.trend}
          dataKey="revenue"
          color="var(--chart-3)"
          formatValue={formatRevenue}
          formatAxis={formatRevenueAxis}
          emptyMax={10000}
        />
      </div>
    </div>
  );
}

/** Shown above the figures, which can still hold team revenue and seats. */
export function NoEnrollmentsNotice({ children }: { children: ReactNode }) {
  return (
    <Card className="mb-6">
      <CardContent className="text-center">
        <Users className="mx-auto mb-3 size-8 text-muted-foreground/50" />
        <h2 className="text-lg font-medium">No enrollments yet</h2>
        <p className="mt-1 text-sm text-muted-foreground">{children}</p>
      </CardContent>
    </Card>
  );
}

export function AnalyticsError({ error }: { error: unknown }) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading analytics.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
    } else if (error.status === 403) {
      title = "Access denied";
    } else if (error.status === 404) {
      title = "Course not found";
    } else {
      title = `Error ${error.status}`;
    }
    message = typeof error.data === "string" ? error.data : error.statusText;
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <div className="flex items-center justify-center gap-3">
          <Button variant="outline" asChild>
            <Link to="/courses">Browse Courses</Link>
          </Button>
          <Button asChild>
            <Link to="/">Go Home</Link>
          </Button>
        </div>
      </div>
    </div>
  );
}
