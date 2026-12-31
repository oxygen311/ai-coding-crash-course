import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;
let base: ReturnType<typeof seedBaseData>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

// Import after mock so the module picks up our test db
import { backfillCourseCompletions } from "./completionService";
import { createCourse } from "./courseService";
import {
  enrollUser,
  findEnrollment,
  markEnrollmentComplete,
} from "./enrollmentService";
import {
  calculateProgress,
  getCompletedLessonCount,
  markLessonComplete,
  markLessonInProgress,
} from "./progressService";

// Adds a module holding `count` lessons to the base course.
function addLessons(count: number) {
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();

  return Array.from({ length: count }, (_, i) =>
    testDb
      .insert(schema.lessons)
      .values({ moduleId: mod.id, title: `Lesson ${i + 1}`, position: i + 1 })
      .returning()
      .get()
  );
}

function setMark(completionMark: number) {
  testDb
    .update(schema.courses)
    .set({ completionMark })
    .where(eq(schema.courses.id, base.course.id))
    .run();
}

function completionDate() {
  return findEnrollment(base.user.id, base.course.id)!.completedAt;
}

// Inserts a completed progress row directly, bypassing markLessonComplete, as if
// it was recorded before course completion existed.
function insertCompleted(lessonId: number, completedAt: string) {
  testDb
    .insert(schema.lessonProgress)
    .values({
      userId: base.user.id,
      lessonId,
      status: schema.LessonProgressStatus.Completed,
      completedAt,
    })
    .run();
}

describe("completionService", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("completion mark", () => {
    it("defaults to 80 for a new course", () => {
      const course = createCourse(
        "New Course",
        "new-course",
        "A new course",
        "Sales copy.",
        base.instructor.id,
        base.category.id,
        null
      );

      expect(course.completionMark).toBe(80);
    });
  });

  describe("reaching the mark", () => {
    beforeEach(() => {
      enrollUser(base.user.id, base.course.id, false, false);
    });

    it("completes the course on the lesson that lands exactly on the mark", () => {
      const lessons = addLessons(5);

      for (const lesson of lessons.slice(0, 3)) {
        markLessonComplete(base.user.id, lesson.id);
      }
      expect(completionDate()).toBeNull();

      const fourth = markLessonComplete(base.user.id, lessons[3].id);
      expect(completionDate()).toBe(fourth.completedAt);
    });

    it("does not complete the course just below the mark, even when progress rounds up to it", () => {
      const lessons = addLessons(44);

      for (const lesson of lessons.slice(0, 35)) {
        markLessonComplete(base.user.id, lesson.id);
      }
      expect(
        calculateProgress(base.user.id, base.course.id, false, false)
      ).toBe(80);
      expect(completionDate()).toBeNull();

      markLessonComplete(base.user.id, lessons[35].id);
      expect(completionDate()).not.toBeNull();
    });

    it("completes the course when a lesson takes the student above the mark", () => {
      const lessons = addLessons(3);

      markLessonComplete(base.user.id, lessons[0].id);
      markLessonComplete(base.user.id, lessons[1].id);
      expect(completionDate()).toBeNull();

      markLessonComplete(base.user.id, lessons[2].id);
      expect(completionDate()).not.toBeNull();
    });

    it("uses the course's own mark", () => {
      setMark(50);
      const lessons = addLessons(4);

      markLessonComplete(base.user.id, lessons[0].id);
      expect(completionDate()).toBeNull();

      markLessonComplete(base.user.id, lessons[1].id);
      expect(completionDate()).not.toBeNull();
    });

    it("keeps the first completion date when more lessons are completed or added", () => {
      vi.useFakeTimers();
      const lessons = addLessons(5);

      vi.setSystemTime("2026-01-01T00:00:00.000Z");
      for (const lesson of lessons.slice(0, 4)) {
        markLessonComplete(base.user.id, lesson.id);
      }
      expect(completionDate()).toBe("2026-01-01T00:00:00.000Z");

      vi.setSystemTime("2026-02-01T00:00:00.000Z");
      markLessonComplete(base.user.id, lessons[4].id);
      expect(completionDate()).toBe("2026-01-01T00:00:00.000Z");

      // 6 of 15 lessons is well below the mark again.
      const added = addLessons(10);
      markLessonComplete(base.user.id, added[0].id);
      expect(completionDate()).toBe("2026-01-01T00:00:00.000Z");
    });

    it("counts duplicate progress rows for a lesson once", () => {
      const lessons = addLessons(5);
      insertCompleted(lessons[0].id, "2026-01-01T00:00:00.000Z");
      insertCompleted(lessons[0].id, "2026-01-02T00:00:00.000Z");
      markLessonComplete(base.user.id, lessons[1].id);
      markLessonComplete(base.user.id, lessons[2].id);

      expect(completionDate()).toBeNull();
      expect(getCompletedLessonCount(base.user.id, base.course.id)).toBe(3);
      expect(
        calculateProgress(base.user.id, base.course.id, false, false)
      ).toBe(60);
    });
  });

  describe("backfillCourseCompletions", () => {
    beforeEach(() => {
      enrollUser(base.user.id, base.course.id, false, false);
    });

    it("dates a completion by the lesson that took the student to the mark", () => {
      const lessons = addLessons(5);
      // Completed out of order: the fourth completion in time is lessons[0].
      insertCompleted(lessons[4].id, "2026-01-01T00:00:00.000Z");
      insertCompleted(lessons[3].id, "2026-01-02T00:00:00.000Z");
      insertCompleted(lessons[2].id, "2026-01-03T00:00:00.000Z");
      insertCompleted(lessons[0].id, "2026-01-04T00:00:00.000Z");
      insertCompleted(lessons[1].id, "2026-01-05T00:00:00.000Z");

      expect(backfillCourseCompletions()).toBe(1);
      expect(completionDate()).toBe("2026-01-04T00:00:00.000Z");
    });

    it("uses the earliest date of a lesson with duplicate progress rows", () => {
      const lessons = addLessons(5);
      insertCompleted(lessons[0].id, "2026-01-01T00:00:00.000Z");
      insertCompleted(lessons[1].id, "2026-01-02T00:00:00.000Z");
      insertCompleted(lessons[2].id, "2026-01-03T00:00:00.000Z");
      insertCompleted(lessons[3].id, "2026-01-09T00:00:00.000Z");
      insertCompleted(lessons[3].id, "2026-01-04T00:00:00.000Z");

      backfillCourseCompletions();
      expect(completionDate()).toBe("2026-01-04T00:00:00.000Z");
    });

    it("leaves students below the mark unfinished", () => {
      const lessons = addLessons(5);
      insertCompleted(lessons[0].id, "2026-01-01T00:00:00.000Z");
      insertCompleted(lessons[1].id, "2026-01-02T00:00:00.000Z");
      insertCompleted(lessons[2].id, "2026-01-03T00:00:00.000Z");
      insertCompleted(lessons[2].id, "2026-01-04T00:00:00.000Z");
      markLessonInProgress(base.user.id, lessons[3].id);

      expect(backfillCourseCompletions()).toBe(0);
      expect(completionDate()).toBeNull();
    });

    it("does not complete a course with no lessons", () => {
      expect(backfillCourseCompletions()).toBe(0);
      expect(completionDate()).toBeNull();
    });

    it("keeps an existing completion date", () => {
      const lessons = addLessons(1);
      insertCompleted(lessons[0].id, "2026-01-01T00:00:00.000Z");
      markEnrollmentComplete(
        base.user.id,
        base.course.id,
        "2025-06-01T00:00:00.000Z"
      );

      expect(backfillCourseCompletions()).toBe(0);
      expect(completionDate()).toBe("2025-06-01T00:00:00.000Z");
    });

    it("changes nothing when run again", () => {
      const lessons = addLessons(1);
      insertCompleted(lessons[0].id, "2026-01-01T00:00:00.000Z");

      expect(backfillCourseCompletions()).toBe(1);
      expect(backfillCourseCompletions()).toBe(0);
      expect(completionDate()).toBe("2026-01-01T00:00:00.000Z");
    });
  });
});
