import { backfillCourseCompletions } from "../app/services/completionService";

// Records course completions for students who reached the completion mark before
// completions were recorded. Safe to run more than once.
const recorded = backfillCourseCompletions();
console.log(`Recorded ${recorded} course completions.`);
