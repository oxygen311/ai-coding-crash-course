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

export const INVALID_COMPLETION_MARK =
  "Completion mark must be a whole number from 1 to 100.";

export function isValidCompletionMark(mark: number) {
  return Number.isInteger(mark) && mark >= 1 && mark <= 100;
}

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

/** Counts the students that changing the mark to this value would complete. */
export function countStudentsNewMarkCompletes(
  courseId: number,
  completionMark: number
) {
  // Only lowering the mark completes students.
  const course = getCourseMark(courseId);
  if (!course || completionMark >= course.completionMark) return 0;
  return findUnfinishedStudentsAtMark(courseId, completionMark).length;
}

/**
 * Changes a course's completion mark. Lowering it completes the unfinished
 * students who reach the new mark, dated now. Completions are permanent, so
 * nothing is saved unless the caller confirms exactly how many there will be.
 */
export function updateCompletionMark(
  courseId: number,
  completionMark: number,
  confirmedStudentCount: number | null
) {
  if (!isValidCompletionMark(completionMark)) {
    throw new Error(INVALID_COMPLETION_MARK);
  }

  return db.transaction(() => {
    const studentCount = countStudentsNewMarkCompletes(
      courseId,
      completionMark
    );
    if (studentCount > 0 && studentCount !== confirmedStudentCount) {
      return { saved: false, studentCount };
    }

    db.update(courses)
      .set({ completionMark, updatedAt: new Date().toISOString() })
      .where(eq(courses.id, courseId))
      .run();
    if (studentCount > 0) completeStudentsAtMark(courseId);

    return { saved: true, studentCount };
  });
}

/**
 * Completes the course's unfinished students who reach its mark, dated now.
 * Call it after a change that lets students qualify without completing a
 * lesson, inside the same transaction.
 */
export function completeStudentsAtMark(courseId: number) {
  const course = getCourseMark(courseId);
  if (!course) return;

  const completedAt = new Date().toISOString();
  const students = findUnfinishedStudentsAtMark(
    courseId,
    course.completionMark
  );
  for (const { userId } of students) {
    markEnrollmentComplete(userId, courseId, completedAt);
  }
}

// One row per student, however many enrollment or progress rows they have.
function findUnfinishedStudentsAtMark(
  courseId: number,
  completionMark: number
) {
  const course = getCourseMark(courseId);
  if (!course) return [];

  return db
    .select({
      userId: enrollments.userId,
      completedLessons: sql<number>`count(distinct ${lessonProgress.lessonId})`,
    })
    .from(enrollments)
    .innerJoin(modules, eq(modules.courseId, enrollments.courseId))
    .innerJoin(lessons, eq(lessons.moduleId, modules.id))
    .innerJoin(
      lessonProgress,
      and(
        eq(lessonProgress.lessonId, lessons.id),
        eq(lessonProgress.userId, enrollments.userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed)
      )
    )
    .where(eq(enrollments.courseId, courseId))
    .groupBy(enrollments.userId)
    .having(sql`count(${enrollments.completedAt}) = 0`)
    .all()
    .filter((student) =>
      reachesMark(student.completedLessons, course.totalLessons, completionMark)
    );
}
