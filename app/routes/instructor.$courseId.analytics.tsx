import { data, Link } from "react-router";
import { ArrowLeft } from "lucide-react";
import { z } from "zod";
import type { Route } from "./+types/instructor.$courseId.analytics";
import {
  AnalyticsError,
  AnalyticsFigures,
  LessonDropOff,
  NoEnrollmentsNotice,
  QuizResults,
  RangePicker,
} from "~/components/analytics";
import { requireStaff } from "~/lib/access.server";
import { parseAnalyticsRange } from "~/lib/analytics";
import { parseParams } from "~/lib/validation";
import { getCourseAnalytics } from "~/services/analyticsService";
import { getCourseById } from "~/services/courseService";

const paramsSchema = z.object({
  courseId: z.coerce.number().int().positive(),
});

export function meta({ loaderData }: Route.MetaArgs) {
  const title = loaderData?.course.title ?? "Course";
  return [
    { title: `Analytics: ${title} — Cadence` },
    {
      name: "description",
      content: `How ${title} sells and how students do in it`,
    },
  ];
}

export async function loader({ params, request, url }: Route.LoaderArgs) {
  const { courseId } = parseParams(params, paramsSchema);
  const { isAdmin } = await requireStaff(request, courseId);

  const course = getCourseById(courseId);
  if (!course) {
    throw data("Course not found.", { status: 404 });
  }

  const range = parseAnalyticsRange(url.searchParams.get("range"));
  return {
    range,
    course: { id: course.id, title: course.title },
    analytics: getCourseAnalytics(courseId, range),
    // The overview rejects admins, so don't send them there.
    canOpenOverview: !isAdmin,
  };
}

export default function CourseAnalytics({ loaderData }: Route.ComponentProps) {
  const { range, course, analytics, canOpenOverview } = loaderData;

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        {canOpenOverview && (
          <>
            <Link
              to={`/instructor/analytics?range=${range}`}
              className="hover:text-foreground"
            >
              Analytics
            </Link>
            <span className="mx-2">/</span>
          </>
        )}
        <span className="text-foreground">{course.title}</span>
      </nav>

      <Link
        to={`/instructor/${course.id}`}
        className="mb-4 inline-flex items-center text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="mr-1 size-4" />
        Back to Course Editor
      </Link>

      <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold">Course Analytics</h1>
          <p className="mt-1 text-muted-foreground">
            How {course.title} sells and how students do in it
          </p>
        </div>
        <RangePicker range={range} />
      </div>

      {!analytics.hasEnrollments && (
        <NoEnrollmentsNotice>
          Nobody has joined this course so far. Check that it is published, then
          share its public page.
        </NoEnrollmentsNotice>
      )}

      <AnalyticsFigures range={range} figures={analytics} />

      <div className="mt-6 grid grid-cols-1 items-start gap-6 lg:grid-cols-2">
        <LessonDropOff lessons={analytics.lessons} />
        <QuizResults quizzes={analytics.quizzes} />
      </div>
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <AnalyticsError error={error} />;
}
