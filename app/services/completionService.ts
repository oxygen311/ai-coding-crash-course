import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  courses,
  enrollments,
  lessonProgress,
  lessons,
  modules,
  LessonProgressStatus,
} from "~/db/schema";
import { markEnrollmentComplete } from "./enrollmentService";

// ─── Completion Service ───
// Decides when a student has completed a course: when they reach the course's
// completion mark, the percentage of its lessons they must complete.
// Uses positional parameters (project convention).

// Compares exact values. calculateProgress rounds, so it can't be used here.
function reachesMark(
  completedLessons: number,
  totalLessons: number,
  completionMark: number
) {
  return (
    totalLessons > 0 && completedLessons * 100 >= totalLessons * completionMark
  );
}

function getCourseMark(courseId: number) {
  return db
    .select({
      completionMark: courses.completionMark,
      totalLessons: sql<number>`count(${lessons.id})`,
    })
    .from(courses)
    .leftJoin(modules, eq(modules.courseId, courses.id))
    .leftJoin(lessons, eq(lessons.moduleId, modules.id))
    .where(eq(courses.id, courseId))
    .groupBy(courses.id)
    .get();
}

/**
 * Records the student as having completed the course containing `lessonId`, if
 * they have reached its completion mark. Does nothing otherwise.
 */
export function recordCompletionIfReached(
  userId: number,
  lessonId: number,
  completedAt: string
) {
  const lesson = db
    .select({ courseId: modules.courseId })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(lessons.id, lessonId))
    .get();
  if (!lesson) return;

  const course = getCourseMark(lesson.courseId);
  if (!course) return;

  const completed = db
    .select({ count: sql<number>`count(distinct ${lessonProgress.lessonId})` })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(
      and(
        eq(modules.courseId, lesson.courseId),
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .get();

  if (
    reachesMark(
      completed?.count ?? 0,
      course.totalLessons,
      course.completionMark
    )
  ) {
    markEnrollmentComplete(userId, lesson.courseId, completedAt);
  }
}

/**
 * Records completions for enrollments that reached the mark before completions
 * were recorded, dating each by the lesson completion that reached it.
 * Existing completion dates are kept, so it is safe to run repeatedly.
 * Returns how many students were newly recorded as completed.
 */
export function backfillCourseCompletions() {
  return db.transaction(() => {
    const unfinished = db
      .selectDistinct({
        userId: enrollments.userId,
        courseId: enrollments.courseId,
      })
      .from(enrollments)
      .where(isNull(enrollments.completedAt))
      .all();

    let recorded = 0;
    for (const { userId, courseId } of unfinished) {
      const completedAt = findDateMarkWasReached(userId, courseId);
      if (
        completedAt &&
        markEnrollmentComplete(userId, courseId, completedAt)
      ) {
        recorded++;
      }
    }
    return recorded;
  });
}

function findDateMarkWasReached(userId: number, courseId: number) {
  const course = getCourseMark(courseId);
  if (!course) return null;

  // One row per lesson: progress can hold duplicates, so take the earliest.
  const firstCompletedAt = sql<string>`min(${lessonProgress.completedAt})`;
  const completions = db
    .select({ completedAt: firstCompletedAt })
    .from(lessonProgress)
    .innerJoin(lessons, eq(lessonProgress.lessonId, lessons.id))
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(
      and(
        eq(modules.courseId, courseId),
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .groupBy(lessonProgress.lessonId)
    .orderBy(firstCompletedAt)
    .all();

  const reachedBy = completions.find((_, index) =>
    reachesMark(index + 1, course.totalLessons, course.completionMark)
  );
  return reachedBy?.completedAt ?? null;
}
