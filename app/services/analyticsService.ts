import {
  and,
  asc,
  count,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  min,
  sql,
  sum,
  type SQL,
} from "drizzle-orm";
import { db } from "~/db";
import { coupons, courses, enrollments, purchases } from "~/db/schema";
import { ANALYTICS_BUCKETS, type AnalyticsRange } from "~/lib/analytics";

// ─── Analytics Service ───
// Enrolment and revenue figures for one course, or for all of an instructor's.
//
// - Enrolments are enrolment rows, dated by enrolledAt.
// - Revenue is the sum of purchases.amountPaid in cents, dated by createdAt. A
//   team purchase is one row holding the full total, so never join purchases to
//   coupons here: that would count it once per seat.
// - Unclaimed seats are unredeemed coupons. They ignore the date range.
//
// Timestamps are ISO-8601 UTC text, so they compare and slice as strings.
// Uses positional parameters (project convention).

type TimestampColumn =
  typeof enrollments.enrolledAt | typeof purchases.createdAt;

function utcDay(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month, day)).toISOString();
}

/**
 * The first instant of a range as an ISO string, or null for all time. Ranges
 * are whole UTC days or calendar months and include the current, partial one:
 * 30 days is today and the 29 days before it; 12 months is this month and the
 * 11 before it.
 */
function rangeStart(range: AnalyticsRange, now: Date): string | null {
  const [year, month, day] = [
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
  ];

  switch (range) {
    case "30d":
      return utcDay(year, month, day - 29);
    case "90d":
      return utcDay(year, month, day - 89);
    case "12m":
      return utcDay(year, month - 11, 1);
    case "all":
      return null;
  }
}

/**
 * The first UTC day of every bucket from `from` to now, as YYYY-MM-DD. Days for
 * 30d, Monday-to-Sunday weeks for 90d (the first starts with the range, so it
 * can be short), calendar months otherwise.
 */
function bucketStarts(
  range: AnalyticsRange,
  from: string,
  now: Date
): string[] {
  const bucket = ANALYTICS_BUCKETS[range];
  const starts: string[] = [];
  const cursor = new Date(from);

  while (cursor <= now) {
    starts.push(cursor.toISOString().slice(0, 10));
    if (bucket === "day") {
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    } else if (bucket === "week") {
      const daysSinceMonday = (cursor.getUTCDay() + 6) % 7;
      cursor.setUTCDate(cursor.getUTCDate() + 7 - daysSinceMonday);
    } else {
      cursor.setUTCMonth(cursor.getUTCMonth() + 1, 1);
    }
  }

  return starts;
}

/** SQL for the bucket a timestamp falls in, matching `bucketStarts`. */
function bucketOf(
  column: TimestampColumn,
  range: AnalyticsRange,
  from: string
) {
  switch (ANALYTICS_BUCKETS[range]) {
    case "day":
      return sql<string>`substr(${column}, 1, 10)`;
    case "week":
      // Forward to Sunday, then back to that week's Monday.
      return sql<string>`max(date(substr(${column}, 1, 10), 'weekday 0', '-6 days'), ${from.slice(0, 10)})`;
    case "month":
      return sql<string>`substr(${column}, 1, 7) || '-01'`;
  }
}

/** Figures for every course matching `courseFilter`, separately and combined. */
function analyticsFor(courseFilter: SQL, range: AnalyticsRange, now: Date) {
  const from = rangeStart(range, now);
  const inRange = (column: TimestampColumn) =>
    and(from ? gte(column, from) : undefined, lte(column, now.toISOString()));

  const courseIds = db
    .select({ id: courses.id })
    .from(courses)
    .where(courseFilter);
  const enrollmentsInRange = and(
    inArray(enrollments.courseId, courseIds),
    inRange(enrollments.enrolledAt)
  );
  const purchasesInRange = and(
    inArray(purchases.courseId, courseIds),
    inRange(purchases.createdAt)
  );
  const revenue = sum(purchases.amountPaid).mapWith(Number);

  // Per course
  const courseRows = db
    .select({ id: courses.id, title: courses.title, status: courses.status })
    .from(courses)
    .where(courseFilter)
    .orderBy(asc(courses.title), asc(courses.id))
    .all();
  const enrolledByCourse = db
    .select({
      courseId: enrollments.courseId,
      total: count(),
      first: min(enrollments.enrolledAt),
    })
    .from(enrollments)
    .where(enrollmentsInRange)
    .groupBy(enrollments.courseId)
    .all();
  const paidByCourse = db
    .select({
      courseId: purchases.courseId,
      total: revenue,
      first: min(purchases.createdAt),
    })
    .from(purchases)
    .where(purchasesInRange)
    .groupBy(purchases.courseId)
    .all();
  const unclaimedByCourse = db
    .select({ courseId: coupons.courseId, total: count() })
    .from(coupons)
    .where(
      and(
        inArray(coupons.courseId, courseIds),
        isNull(coupons.redeemedByUserId)
      )
    )
    .groupBy(coupons.courseId)
    .all();

  const totalFor = (
    rows: { courseId: number; total: number }[],
    courseId: number
  ) => rows.find((row) => row.courseId === courseId)?.total ?? 0;
  const totalOf = (rows: { total: number }[]) =>
    rows.reduce((total, row) => total + row.total, 0);

  // Trend. All time starts with the month of the first enrolment or purchase.
  const firstActivity =
    [...enrolledByCourse, ...paidByCourse]
      .flatMap((row) => row.first ?? [])
      .sort()[0] ?? now.toISOString();
  const trendFrom = from ?? `${firstActivity.slice(0, 7)}-01T00:00:00.000Z`;

  const enrolledByBucket = new Map(
    db
      .select({
        start: bucketOf(enrollments.enrolledAt, range, trendFrom),
        total: count(),
      })
      .from(enrollments)
      .where(enrollmentsInRange)
      .groupBy(sql`1`)
      .all()
      .map((row) => [row.start, row.total])
  );
  const paidByBucket = new Map(
    db
      .select({
        start: bucketOf(purchases.createdAt, range, trendFrom),
        total: revenue,
      })
      .from(purchases)
      .where(purchasesInRange)
      .groupBy(sql`1`)
      .all()
      .map((row) => [row.start, row.total])
  );

  const anyEnrollment = db
    .select({ id: enrollments.id })
    .from(enrollments)
    .where(inArray(enrollments.courseId, courseIds))
    .limit(1)
    .get();

  return {
    enrollments: totalOf(enrolledByCourse),
    revenue: totalOf(paidByCourse),
    unclaimedSeats: totalOf(unclaimedByCourse),
    /** Whether anyone has ever enrolled, regardless of the range. */
    hasEnrollments: anyEnrollment !== undefined,
    trend: bucketStarts(range, trendFrom, now).map((start) => ({
      start,
      enrollments: enrolledByBucket.get(start) ?? 0,
      revenue: paidByBucket.get(start) ?? 0,
    })),
    courses: courseRows.map((course) => ({
      ...course,
      enrollments: totalFor(enrolledByCourse, course.id),
      revenue: totalFor(paidByCourse, course.id),
      unclaimedSeats: totalFor(unclaimedByCourse, course.id),
    })),
  };
}

export function getInstructorAnalytics(
  instructorId: number,
  range: AnalyticsRange,
  now: Date = new Date()
) {
  return analyticsFor(eq(courses.instructorId, instructorId), range, now);
}

export function getCourseAnalytics(
  courseId: number,
  range: AnalyticsRange,
  now: Date = new Date()
) {
  const { courses: _courses, ...figures } = analyticsFor(
    eq(courses.id, courseId),
    range,
    now
  );
  return figures;
}
