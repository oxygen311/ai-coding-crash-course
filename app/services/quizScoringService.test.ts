import { describe, it, expect, beforeEach, vi } from "vitest";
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
import { computeResult } from "./quizScoringService";
import { getLatestAttempt } from "./quizService";

/** Submits a new attempt with `correct` of `total` questions right. */
function attempt(passingScore: number, correct: number, total: number) {
  const module = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  const lesson = testDb
    .insert(schema.lessons)
    .values({ moduleId: module.id, title: "Lesson", position: 1 })
    .returning()
    .get();
  const quiz = testDb
    .insert(schema.quizzes)
    .values({ lessonId: lesson.id, title: "Quiz", passingScore })
    .returning()
    .get();

  const answers: Record<number, number> = {};
  for (let position = 1; position <= total; position++) {
    const question = testDb
      .insert(schema.quizQuestions)
      .values({
        quizId: quiz.id,
        questionText: `Question ${position}`,
        questionType: schema.QuestionType.TrueFalse,
        position,
      })
      .returning()
      .get();
    const [right, wrong] = testDb
      .insert(schema.quizOptions)
      .values([
        { questionId: question.id, optionText: "True", isCorrect: true },
        { questionId: question.id, optionText: "False", isCorrect: false },
      ])
      .returning()
      .all();
    answers[question.id] = position <= correct ? right.id : wrong.id;
  }

  return {
    result: computeResult(base.user.id, quiz.id, answers),
    stored: getLatestAttempt(base.user.id, quiz.id),
  };
}

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
});

describe("computeResult", () => {
  it.each([
    ["passes", "equal to a 50% passing score", 0.5, 1, 2, true],
    ["passes", "equal to a 70% passing score", 0.7, 7, 10, true],
    ["passes", "above a 60% passing score", 0.6, 2, 3, true],
    ["fails", "of 75% against an 80% passing score", 0.8, 3, 4, false],
    ["fails", "just below a 60% passing score", 0.6, 5, 9, false],
  ])(
    "%s a score %s",
    (_verdict, _score, passingScore, correct, total, passed) => {
      const { result, stored } = attempt(passingScore, correct, total);

      expect(result).toMatchObject({
        totalCorrect: correct,
        totalQuestions: total,
        passed,
      });
      expect(stored).toMatchObject({ passed });
    }
  );
});
