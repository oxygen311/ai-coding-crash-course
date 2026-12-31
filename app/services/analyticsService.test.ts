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
import { getCourseAnalytics, getInstructorAnalytics } from "./analyticsService";

// A Wednesday.
const NOW = new Date("2026-07-15T12:00:00.000Z");
const RECENT = "2026-07-10T09:00:00.000Z";

let sequence = 0;

function addUser(role = schema.UserRole.Student) {
  sequence += 1;
  return testDb
    .insert(schema.users)
    .values({
      name: `User ${sequence}`,
      email: `u${sequence}@example.com`,
      role,
    })
    .returning()
    .get();
}

function addCourse(
  instructorId: number,
  title: string,
  status = schema.CourseStatus.Published
) {
  sequence += 1;
  return testDb
    .insert(schema.courses)
    .values({
      title,
      slug: `course-${sequence}`,
      description: title,
      salesCopy: title,
      instructorId,
      categoryId: base.category.id,
      status,
    })
    .returning()
    .get();
}

function enrol(enrolledAt = RECENT, courseId = base.course.id) {
  testDb
    .insert(schema.enrollments)
    .values({ userId: addUser().id, courseId, enrolledAt })
    .run();
}

function buy(
  amountPaid: number,
  createdAt = RECENT,
  courseId = base.course.id
) {
  return testDb
    .insert(schema.purchases)
    .values({ userId: base.user.id, courseId, amountPaid, createdAt })
    .returning()
    .get();
}

/** One purchase for the whole team, with one coupon per seat. */
function buyTeamSeats(
  amountPaid: number,
  seats: { claimed: number; unclaimed: number },
  createdAt = RECENT,
  courseId = base.course.id
) {
  const purchase = buy(amountPaid, createdAt, courseId);
  const team = testDb.insert(schema.teams).values({}).returning().get();

  for (let seat = 0; seat < seats.claimed + seats.unclaimed; seat++) {
    sequence += 1;
    const claimed = seat < seats.claimed;
    testDb
      .insert(schema.coupons)
      .values({
        teamId: team.id,
        courseId,
        purchaseId: purchase.id,
        code: `CODE-${sequence}`,
        redeemedByUserId: claimed ? base.user.id : null,
        redeemedAt: claimed ? RECENT : null,
        createdAt,
      })
      .run();
    if (claimed) enrol(RECENT, courseId);
  }
}

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
});

describe("getCourseAnalytics", () => {
  it("counts a team purchase once, in full, and each redeemed seat as an enrolment", () => {
    buyTeamSeats(20000, { claimed: 2, unclaimed: 3 });

    expect(getCourseAnalytics(base.course.id, "30d", NOW)).toMatchObject({
      revenue: 20000,
      enrollments: 2,
      unclaimedSeats: 3,
    });
  });

  it("sums what was actually paid, including discounted and free purchases", () => {
    buy(4999);
    buy(2500);
    buy(0);

    expect(getCourseAnalytics(base.course.id, "30d", NOW).revenue).toBe(7499);
  });

  it("returns zeros for a course with no activity", () => {
    expect(getCourseAnalytics(base.course.id, "30d", NOW)).toMatchObject({
      revenue: 0,
      enrollments: 0,
      unclaimedSeats: 0,
    });
  });

  // First instant inside each range, and the last instant before it.
  it.each([
    ["30d", "2026-06-16T00:00:00.000Z", "2026-06-15T23:59:59.999Z"],
    ["90d", "2026-04-17T00:00:00.000Z", "2026-04-16T23:59:59.999Z"],
    ["12m", "2025-08-01T00:00:00.000Z", "2025-07-31T23:59:59.999Z"],
  ] as const)(
    "%s starts at %s UTC and leaves out anything earlier",
    (range, firstInside, lastOutside) => {
      buy(100, firstInside);
      buy(9000, lastOutside);
      enrol(firstInside);
      enrol(lastOutside);

      expect(getCourseAnalytics(base.course.id, range, NOW)).toMatchObject({
        revenue: 100,
        enrollments: 1,
      });
    }
  );

  it("includes activity at the current instant but not after it", () => {
    buy(100, NOW.toISOString());
    buy(9000, "2026-07-15T12:00:00.001Z");

    expect(getCourseAnalytics(base.course.id, "30d", NOW).revenue).toBe(100);
    expect(getCourseAnalytics(base.course.id, "all", NOW).revenue).toBe(100);
  });

  it("counts unclaimed seats from before the range", () => {
    buyTeamSeats(
      20000,
      { claimed: 0, unclaimed: 4 },
      "2024-01-01T00:00:00.000Z"
    );

    expect(getCourseAnalytics(base.course.id, "30d", NOW)).toMatchObject({
      revenue: 0,
      unclaimedSeats: 4,
    });
  });
});

describe("trend", () => {
  function trendFor(range: "30d" | "90d" | "12m" | "all", now = NOW) {
    return getCourseAnalytics(base.course.id, range, now).trend;
  }

  it("has one bucket per UTC day for 30 days, with quiet days at zero", () => {
    buy(4999, "2026-07-10T00:00:00.000Z");
    buy(1000, "2026-07-10T23:59:59.999Z");
    enrol("2026-07-11T00:00:00.000Z");

    const trend = trendFor("30d");

    expect(trend).toHaveLength(30);
    expect(trend[0]).toEqual({
      start: "2026-06-16",
      enrollments: 0,
      revenue: 0,
    });
    expect(trend.slice(23, 27)).toEqual([
      { start: "2026-07-09", enrollments: 0, revenue: 0 },
      { start: "2026-07-10", enrollments: 0, revenue: 5999 },
      { start: "2026-07-11", enrollments: 1, revenue: 0 },
      { start: "2026-07-12", enrollments: 0, revenue: 0 },
    ]);
    expect(trend[29].start).toBe("2026-07-15");
  });

  it("has Monday-to-Sunday weeks for 90 days, the first cut short at the range start", () => {
    // The range starts on Friday 17 April 2026.
    buy(1, "2026-04-16T23:59:59.999Z");
    buy(10, "2026-04-17T00:00:00.000Z");
    buy(100, "2026-04-19T23:59:59.999Z"); // Sunday
    buy(1000, "2026-04-20T00:00:00.000Z"); // Monday

    const trend = trendFor("90d");

    expect(trend.slice(0, 3)).toEqual([
      { start: "2026-04-17", enrollments: 0, revenue: 110 },
      { start: "2026-04-20", enrollments: 0, revenue: 1000 },
      { start: "2026-04-27", enrollments: 0, revenue: 0 },
    ]);
    expect(trend).toHaveLength(14);
    expect(trend[13].start).toBe("2026-07-13");
  });

  it("has one bucket per calendar month for 12 months, across the year end", () => {
    enrol("2025-12-31T23:59:59.999Z");
    enrol("2026-01-01T00:00:00.000Z");

    const trend = trendFor("12m");

    expect(trend.map((point) => [point.start, point.enrollments])).toEqual([
      ["2025-08-01", 0],
      ["2025-09-01", 0],
      ["2025-10-01", 0],
      ["2025-11-01", 0],
      ["2025-12-01", 1],
      ["2026-01-01", 1],
      ["2026-02-01", 0],
      ["2026-03-01", 0],
      ["2026-04-01", 0],
      ["2026-05-01", 0],
      ["2026-06-01", 0],
      ["2026-07-01", 0],
    ]);
  });

  it("starts all time at the month of the first enrolment or purchase", () => {
    enrol("2026-06-20T00:00:00.000Z");
    buy(500, "2026-04-30T00:00:00.000Z");

    expect(trendFor("all")).toEqual([
      { start: "2026-04-01", enrollments: 0, revenue: 500 },
      { start: "2026-05-01", enrollments: 0, revenue: 0 },
      { start: "2026-06-01", enrollments: 1, revenue: 0 },
      { start: "2026-07-01", enrollments: 0, revenue: 0 },
    ]);
  });

  it("shows only the current month for all time when nothing has happened", () => {
    expect(trendFor("all")).toEqual([
      { start: "2026-07-01", enrollments: 0, revenue: 0 },
    ]);
  });

  it.each([
    ["30d", 7, 3],
    ["90d", 77, 4],
    ["12m", 777, 5],
    ["all", 7777, 6],
  ] as const)(
    "adds up to the headline totals for %s",
    (range, revenue, enrollments) => {
      const activity: [number, string][] = [
        [3, "2026-07-15T12:00:00.000Z"],
        [2, "2026-07-01T00:00:00.000Z"],
        [2, "2026-06-16T00:00:00.000Z"],
        [70, "2026-04-17T00:00:00.000Z"],
        [700, "2025-08-01T00:00:00.000Z"],
        [7000, "2023-02-28T23:59:59.999Z"],
      ];
      for (const [amount, at] of activity) {
        buy(amount, at);
        enrol(at);
      }

      const result = getCourseAnalytics(base.course.id, range, NOW);

      expect(result).toMatchObject({ revenue, enrollments });
      expect(result.trend.reduce((sum, p) => sum + p.revenue, 0)).toBe(revenue);
      expect(result.trend.reduce((sum, p) => sum + p.enrollments, 0)).toBe(
        enrollments
      );
    }
  );
});

describe("getInstructorAnalytics", () => {
  it("totals and compares all of the instructor's courses, whatever their status", () => {
    const draft = addCourse(
      base.instructor.id,
      "A Draft",
      schema.CourseStatus.Draft
    );
    const archived = addCourse(
      base.instructor.id,
      "An Archived",
      schema.CourseStatus.Archived
    );
    buyTeamSeats(20000, { claimed: 1, unclaimed: 2 });
    buy(4999, RECENT, archived.id);
    enrol(RECENT, archived.id);
    buyTeamSeats(300, { claimed: 0, unclaimed: 1 }, RECENT, archived.id);

    const result = getInstructorAnalytics(base.instructor.id, "30d", NOW);

    expect(result).toMatchObject({
      enrollments: 2,
      revenue: 25299,
      unclaimedSeats: 3,
    });
    expect(result.courses).toEqual([
      {
        id: draft.id,
        title: "A Draft",
        status: "draft",
        enrollments: 0,
        revenue: 0,
        unclaimedSeats: 0,
      },
      {
        id: archived.id,
        title: "An Archived",
        status: "archived",
        enrollments: 1,
        revenue: 5299,
        unclaimedSeats: 1,
      },
      {
        id: base.course.id,
        title: "Test Course",
        status: "published",
        enrollments: 1,
        revenue: 20000,
        unclaimedSeats: 2,
      },
    ]);
    expect(result.trend.find((p) => p.start === "2026-07-10")).toEqual({
      start: "2026-07-10",
      enrollments: 2,
      revenue: 25299,
    });
  });

  it("applies the range to each course's figures", () => {
    buy(100);
    buy(9000, "2026-01-01T00:00:00.000Z");
    enrol("2026-01-01T00:00:00.000Z");

    const { courses } = getInstructorAnalytics(base.instructor.id, "30d", NOW);

    expect(courses).toMatchObject([{ revenue: 100, enrollments: 0 }]);
  });

  it("never includes another instructor's courses or activity", () => {
    const other = addUser(schema.UserRole.Instructor);
    const otherCourse = addCourse(other.id, "Someone Else's");
    buyTeamSeats(
      70000,
      { claimed: 2, unclaimed: 5 },
      "2024-01-01T00:00:00.000Z",
      otherCourse.id
    );
    buy(100);

    const mine = getInstructorAnalytics(base.instructor.id, "all", NOW);

    expect(mine).toMatchObject({
      revenue: 100,
      enrollments: 0,
      unclaimedSeats: 0,
      hasEnrollments: false,
    });
    expect(mine.courses.map((course) => course.id)).toEqual([base.course.id]);
    // Their older sale must not stretch this instructor's all-time chart.
    expect(mine.trend).toEqual([
      { start: "2026-07-01", enrollments: 0, revenue: 100 },
    ]);
    expect(getCourseAnalytics(base.course.id, "all", NOW)).toMatchObject({
      revenue: 100,
      enrollments: 0,
      unclaimedSeats: 0,
    });
  });

  it("returns no courses and zero totals for an instructor without courses", () => {
    const newcomer = addUser(schema.UserRole.Instructor);

    expect(getInstructorAnalytics(newcomer.id, "30d", NOW)).toMatchObject({
      courses: [],
      enrollments: 0,
      revenue: 0,
      unclaimedSeats: 0,
    });
  });
});

describe("hasEnrollments", () => {
  it("tells a course nobody has joined from one that is quiet in this range", () => {
    expect(getCourseAnalytics(base.course.id, "30d", NOW).hasEnrollments).toBe(
      false
    );

    enrol("2024-01-01T00:00:00.000Z");

    expect(getCourseAnalytics(base.course.id, "30d", NOW)).toMatchObject({
      enrollments: 0,
      hasEnrollments: true,
    });
    expect(
      getInstructorAnalytics(base.instructor.id, "30d", NOW).hasEnrollments
    ).toBe(true);
  });
});
