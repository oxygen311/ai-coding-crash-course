import { Fragment, useId, type ReactNode } from "react";
import { isRouteErrorResponse, Link } from "react-router";
import { AlertTriangle, TrendingDown, Users } from "lucide-react";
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
  ANALYTICS_BUCKETS,
  ANALYTICS_RANGE_LABELS,
  ANALYTICS_RANGES,
  formatAverage,
  formatBucket,
  formatCounts,
  formatRate,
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
    finishRate: { completed: number; enrolled: number; rate: number | null };
    trend: TrendPoint[];
  };
}

interface QuizFigures {
  id: number;
  title: string;
  lessonTitle: string;
  passed: number;
  attempted: number;
  passRate: number | null;
  averageAttempts: number | null;
}

interface LessonFigures {
  id: number;
  title: string;
  moduleId: number;
  moduleTitle: string;
  completed: number;
  eligible: number;
  rate: number | null;
  previousRate: number | null;
  isLargestFall: boolean;
}

/** A rate with the count behind it, e.g. "50% (2 of 4)", or "No data". */
export function RateWithCounts({
  rate,
  part,
  whole,
}: {
  rate: number | null;
  part: number;
  whole: number;
}) {
  if (rate === null) {
    return (
      <span className="font-normal text-muted-foreground">
        {formatRate(rate)}
      </span>
    );
  }
  return (
    <>
      {formatRate(rate)}{" "}
      <span className="font-normal text-muted-foreground">
        ({formatCounts(part, whole)})
      </span>
    </>
  );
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
  const interval = ANALYTICS_BUCKETS[range];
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
                  interval === "week"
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
  const { finishRate } = figures;
  const period =
    range === "all" ? "All time" : `Last ${ANALYTICS_RANGE_LABELS[range]}`;

  return (
    <div className="space-y-6">
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-4">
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
          label="Finish rate"
          period={
            finishRate.rate === null
              ? "All time"
              : `${formatCounts(finishRate.completed, finishRate.enrolled)} · All time`
          }
          value={formatRate(finishRate.rate)}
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

/** Pass rate and average attempts for each quiz in a course. */
export function QuizResults({ quizzes }: { quizzes: QuizFigures[] }) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <h2 className="text-lg font-semibold">Quiz results</h2>
        <p className="text-sm text-muted-foreground">
          All time. Students who passed at least once, out of those who tried.
        </p>
      </CardHeader>
      <CardContent>
        {quizzes.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This course has no quizzes yet. Add one to a lesson and its results
            will show up here.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {quizzes.map((quiz) => (
              <li
                key={quiz.id}
                className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-2 py-3 first:pt-0 last:pb-0"
              >
                <div className="min-w-0">
                  <h3 className="text-sm font-medium">{quiz.title}</h3>
                  <p className="text-xs text-muted-foreground">
                    {quiz.lessonTitle}
                  </p>
                </div>
                {quiz.passRate === null ? (
                  <p className="text-sm text-muted-foreground">
                    No data, not attempted yet
                  </p>
                ) : (
                  <dl className="flex gap-6 text-sm tabular-nums">
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        Pass rate
                      </dt>
                      <dd className="font-medium">
                        <RateWithCounts
                          rate={quiz.passRate}
                          part={quiz.passed}
                          whole={quiz.attempted}
                        />
                      </dd>
                    </div>
                    <div>
                      <dt className="text-xs text-muted-foreground">
                        Avg. attempts per student
                      </dt>
                      <dd className="font-medium">
                        {formatAverage(quiz.averageAttempts)}
                      </dd>
                    </div>
                  </dl>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

/** Each lesson's completion share in course order, with the largest falls marked. */
export function LessonDropOff({ lessons }: { lessons: LessonFigures[] }) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <h2 className="text-lg font-semibold">Lesson drop-off</h2>
        <p className="text-sm text-muted-foreground">
          All time. Enrolled students who completed each lesson, leaving out
          those who finished the course before the lesson was added. Up to three
          of the largest falls from one lesson to the next are marked.
        </p>
      </CardHeader>
      <CardContent>
        {lessons.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            This course has no lessons yet. Add some and you&apos;ll see where
            students stop.
          </p>
        ) : (
          <ol className="space-y-3">
            {lessons.map((lesson, index) => (
              <Fragment key={lesson.id}>
                {lesson.moduleId !== lessons[index - 1]?.moduleId && (
                  <li className="pt-3 first:pt-0">
                    <h3 className="text-xs font-medium tracking-wider text-muted-foreground uppercase">
                      {lesson.moduleTitle}
                    </h3>
                  </li>
                )}
                <li>
                  <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm">
                    <span className="min-w-0 wrap-anywhere">
                      {lesson.title}
                    </span>
                    <span className="shrink-0 font-medium tabular-nums">
                      <RateWithCounts
                        rate={lesson.rate}
                        part={lesson.completed}
                        whole={lesson.eligible}
                      />
                    </span>
                  </div>
                  {lesson.rate !== null && (
                    <div
                      aria-hidden="true"
                      className="mt-1 h-2 overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className={cn(
                          "h-full rounded-full",
                          lesson.isLargestFall ? "bg-destructive" : "bg-chart-2"
                        )}
                        style={{ width: `${lesson.rate * 100}%` }}
                      />
                    </div>
                  )}
                  {lesson.isLargestFall && (
                    <p className="mt-1 flex items-center gap-1 text-xs font-medium text-destructive">
                      <TrendingDown
                        aria-hidden="true"
                        className="size-3.5 shrink-0"
                      />
                      Large drop, down from {formatRate(lesson.previousRate)}
                    </p>
                  )}
                </li>
              </Fragment>
            ))}
          </ol>
        )}
      </CardContent>
    </Card>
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
