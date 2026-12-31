import {
  and,
  asc,
  count,
  countDistinct,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  min,
  or,
  sql,
  sum,
  type SQL,
} from "drizzle-orm";
import { db } from "~/db";
import {
  coupons,
  courses,
  enrollments,
  lessonProgress,
  LessonProgressStatus,
  lessons,
  modules,
  purchases,
  quizAttempts,
  quizzes,
} from "~/db/schema";
import { ANALYTICS_BUCKETS, type AnalyticsRange } from "~/lib/analytics";

// ─── Analytics Service ───
// Enrolment and revenue figures for one course, or for all of an instructor's.
//
// - Enrolments are enrolment rows, dated by enrolledAt.
// - Revenue is the sum of purchases.amountPaid in cents, dated by createdAt. A
//   team purchase is one row holding the full total, so never join purchases to
//   coupons here: that would count it once per seat.
// - Unclaimed seats are unredeemed coupons.
// - Finish rate is students who completed the course ÷ enrolled students. Across
//   courses it pools: someone in two courses counts once in each.
// - Quiz pass rate is students with a passing attempt ÷ students with any
//   attempt, going by the result stored with each attempt.
// - Drop-off is the share of enrolled students who completed each lesson,
//   leaving out those who completed the course before the lesson was created.
//
// Only enrolments and revenue follow the date range. Everything else is all time.
// A rate with nothing to divide by is null, never 0. Nothing in the schema stops
// duplicate enrolment or progress rows, so rates count distinct students.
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

/** The order students meet lessons in. Ids settle equal positions. */
const courseOrder = [
  asc(modules.position),
  asc(modules.id),
  asc(lessons.position),
  asc(lessons.id),
];

function ratioOf(part: number, whole: number): number | null {
  return whole > 0 ? part / whole : null;
}

/**
 * One row per student and course, however many enrolment rows they have, with
 * the date they first completed it.
 */
function enrolledStudents(courseFilter: SQL) {
  return db
    .select({
      courseId: enrollments.courseId,
      userId: enrollments.userId,
      completedAt: min(enrollments.completedAt).as("student_completed_at"),
    })
    .from(enrollments)
    .innerJoin(courses, eq(enrollments.courseId, courses.id))
    .where(courseFilter)
    .groupBy(enrollments.courseId, enrollments.userId)
    .as("enrolled_students");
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
  const students = enrolledStudents(courseFilter);
  const finishedByCourse = db
    .select({
      courseId: students.courseId,
      enrolled: count(),
      completed: count(students.completedAt),
    })
    .from(students)
    .groupBy(students.courseId)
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

  const finishRateOf = (rows: typeof finishedByCourse) => {
    const completed = rows.reduce((total, row) => total + row.completed, 0);
    const enrolled = rows.reduce((total, row) => total + row.enrolled, 0);
    return { completed, enrolled, rate: ratioOf(completed, enrolled) };
  };

  return {
    enrollments: totalOf(enrolledByCourse),
    revenue: totalOf(paidByCourse),
    unclaimedSeats: totalOf(unclaimedByCourse),
    /** Whether anyone has ever enrolled, regardless of the range. */
    hasEnrollments: finishedByCourse.length > 0,
    finishRate: finishRateOf(finishedByCourse),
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
      finishRate: finishRateOf(
        finishedByCourse.filter((row) => row.courseId === course.id)
      ),
    })),
  };
}

/** Pass rate and average attempts for each of a course's quizzes, in order. */
function quizFigures(courseId: number) {
  return db
    .select({
      id: quizzes.id,
      title: quizzes.title,
      lessonTitle: lessons.title,
      passed: sql<number>`count(distinct case when ${quizAttempts.passed} then ${quizAttempts.userId} end)`,
      attempted: countDistinct(quizAttempts.userId),
      attempts: count(quizAttempts.id),
    })
    .from(quizzes)
    .innerJoin(lessons, eq(quizzes.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .leftJoin(quizAttempts, eq(quizAttempts.quizId, quizzes.id))
    .where(eq(modules.courseId, courseId))
    .groupBy(quizzes.id)
    .orderBy(...courseOrder, asc(quizzes.id))
    .all()
    .map(({ attempts, ...quiz }) => ({
      ...quiz,
      passRate: ratioOf(quiz.passed, quiz.attempted),
      averageAttempts: ratioOf(attempts, quiz.attempted),
    }));
}

const HIGHLIGHTED_FALLS = 3;

/**
 * Compares each lesson with the nearest earlier one that has a rate, across
 * module boundaries, and marks the three largest falls. Equal falls go to the
 * earlier lesson. The first lesson, rises and unchanged rates are never marked.
 */
function markLargestFalls<T extends { id: number; rate: number | null }>(
  lessonRows: T[]
) {
  let lastRate: number | null = null;
  const compared = lessonRows.map((lesson) => {
    const previousRate = lastRate;
    lastRate = lesson.rate ?? lastRate;
    // Rounded so that floating point noise can't separate equal falls.
    const fall =
      previousRate === null || lesson.rate === null
        ? 0
        : Number((previousRate - lesson.rate).toFixed(9));
    return { lesson, previousRate, fall };
  });
  const largest = new Set(
    compared
      .filter(({ fall }) => fall > 0)
      .sort((a, b) => b.fall - a.fall)
      .slice(0, HIGHLIGHTED_FALLS)
      .map(({ lesson }) => lesson.id)
  );

  return compared.map(({ lesson, previousRate }) => ({
    ...lesson,
    previousRate,
    isLargestFall: largest.has(lesson.id),
  }));
}

/** The share of enrolled students who completed each lesson, in course order. */
function lessonFigures(courseId: number) {
  const students = enrolledStudents(eq(courses.id, courseId));
  const completions = db
    .selectDistinct({
      userId: lessonProgress.userId,
      lessonId: lessonProgress.lessonId,
    })
    .from(lessonProgress)
    .where(eq(lessonProgress.status, LessonProgressStatus.Completed))
    .as("completions");

  const lessonRows = db
    .select({
      id: lessons.id,
      title: lessons.title,
      moduleId: modules.id,
      moduleTitle: modules.title,
      completed: count(completions.userId),
      eligible: count(students.userId),
    })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .leftJoin(
      students,
      and(
        eq(students.courseId, modules.courseId),
        // Early finishers never had this lesson to do.
        or(
          isNull(students.completedAt),
          gte(students.completedAt, lessons.createdAt)
        )
      )
    )
    .leftJoin(
      completions,
      and(
        eq(completions.lessonId, lessons.id),
        eq(completions.userId, students.userId)
      )
    )
    .where(eq(modules.courseId, courseId))
    .groupBy(lessons.id)
    .orderBy(...courseOrder)
    .all()
    .map((lesson) => ({
      ...lesson,
      rate: ratioOf(lesson.completed, lesson.eligible),
    }));

  return markLargestFalls(lessonRows);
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
  return {
    ...figures,
    quizzes: quizFigures(courseId),
    lessons: lessonFigures(courseId),
  };
}
