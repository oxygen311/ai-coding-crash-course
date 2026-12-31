import { data, Link } from "react-router";
import { ChartColumn, Plus } from "lucide-react";
import type { Route } from "./+types/instructor.analytics";
import {
  AnalyticsError,
  AnalyticsFigures,
  NoEnrollmentsNotice,
  RangePicker,
} from "~/components/analytics";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { CourseStatus, UserRole } from "~/db/schema";
import { requireInstructorOrAdmin } from "~/lib/access.server";
import {
  formatCounts,
  formatRate,
  formatRevenue,
  parseAnalyticsRange,
} from "~/lib/analytics";
import { cn } from "~/lib/utils";
import { getInstructorAnalytics } from "~/services/analyticsService";

export function meta() {
  return [
    { title: "Analytics — Cadence" },
    {
      name: "description",
      content: "Enrollments, revenue and finish rate for your courses",
    },
  ];
}

export async function loader({ request, url }: Route.LoaderArgs) {
  const { userId, user } = await requireInstructorOrAdmin(request);

  // Like the course list, this page is about your own courses. Admins open
  // each course's analytics instead.
  if (user.role !== UserRole.Instructor) {
    throw data("Only instructors can access this page.", { status: 403 });
  }

  const range = parseAnalyticsRange(url.searchParams.get("range"));
  return { range, analytics: getInstructorAnalytics(userId, range) };
}

const statusStyles: Record<CourseStatus, { label: string; className: string }> =
  {
    [CourseStatus.Published]: {
      label: "Published",
      className:
        "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400",
    },
    [CourseStatus.Draft]: {
      label: "Draft",
      className:
        "bg-yellow-100 text-yellow-800 dark:bg-yellow-900/30 dark:text-yellow-400",
    },
    [CourseStatus.Archived]: {
      label: "Archived",
      className:
        "bg-gray-100 text-gray-800 dark:bg-gray-900/30 dark:text-gray-400",
    },
  };

function StatusBadge({ status }: { status: CourseStatus }) {
  const { label, className } = statusStyles[status];
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-medium",
        className
      )}
    >
      {label}
    </span>
  );
}

const headerCell =
  "px-4 py-3 text-xs font-medium uppercase tracking-wider text-muted-foreground";
const numberCell = "px-4 py-3 text-right text-sm tabular-nums";

export default function InstructorAnalytics({
  loaderData,
}: Route.ComponentProps) {
  const { range, analytics } = loaderData;

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/instructor" className="hover:text-foreground">
          My Courses
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Analytics</span>
      </nav>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Analytics</h1>
          <p className="mt-1 text-muted-foreground">
            Enrollments, revenue and finish rate across all your courses
          </p>
        </div>
        {analytics.courses.length > 0 && <RangePicker range={range} />}
      </div>

      {analytics.courses.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-16 text-center">
          <ChartColumn className="mb-4 size-12 text-muted-foreground/50" />
          <h2 className="text-lg font-medium">No courses yet</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Create your first course and its enrollments and revenue will show
            up here.
          </p>
          <Button className="mt-4" asChild>
            <Link to="/instructor/new">
              <Plus className="mr-2 size-4" />
              Create Course
            </Link>
          </Button>
        </div>
      ) : (
        <>
          {!analytics.hasEnrollments && (
            <NoEnrollmentsNotice>
              Nobody has joined your courses so far. Check that they are
              published, then share their public pages.
            </NoEnrollmentsNotice>
          )}

          <AnalyticsFigures range={range} figures={analytics} />

          <Card className="mt-6 gap-0 pb-0">
            <CardHeader className="pb-4">
              <h2 className="text-lg font-semibold">Courses</h2>
            </CardHeader>
            <CardContent className="overflow-x-auto p-0">
              <table className="w-full">
                <thead>
                  <tr className="border-y border-border bg-muted/50">
                    <th className={cn(headerCell, "text-left")}>Course</th>
                    <th className={cn(headerCell, "text-left")}>Status</th>
                    <th className={cn(headerCell, "text-right")}>
                      Enrollments
                    </th>
                    <th className={cn(headerCell, "text-right")}>Revenue</th>
                    <th className={cn(headerCell, "text-right")}>
                      Finish rate (all time)
                    </th>
                    <th className={cn(headerCell, "text-right")}>
                      Unclaimed seats (all time)
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {analytics.courses.map((course) => (
                    <tr
                      key={course.id}
                      className="border-b border-border last:border-0"
                    >
                      <td className="px-4 py-3 text-sm font-medium">
                        <Link
                          to={`/instructor/${course.id}/analytics?range=${range}`}
                          className="underline-offset-4 hover:underline"
                        >
                          {course.title}
                        </Link>
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={course.status} />
                      </td>
                      <td className={numberCell}>
                        {course.enrollments.toLocaleString("en-US")}
                      </td>
                      <td className={numberCell}>
                        {formatRevenue(course.revenue)}
                      </td>
                      <td className={cn(numberCell, "whitespace-nowrap")}>
                        {formatRate(course.finishRate.rate)}
                        {course.finishRate.rate !== null && (
                          <span className="text-muted-foreground">
                            {" "}
                            (
                            {formatCounts(
                              course.finishRate.completed,
                              course.finishRate.enrolled
                            )}
                            )
                          </span>
                        )}
                      </td>
                      <td className={numberCell}>
                        {course.unclaimedSeats.toLocaleString("en-US")}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <AnalyticsError error={error} />;
}
