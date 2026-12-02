/**
 * How much Intro to Python work a copy of the progress holds, in a few numbers and one short line a student can
 * read ("Intro to Python: Units 1–3, 14 tasks done"). Used when this computer has saved work nobody has claimed,
 * and to count what an import added.
 *
 * Opening a page already writes things (time on a task, cheatsheets marked read, the placement answer), so only
 * real work counts: a task finished, passed, run or typed in, a quiz taken, or a unit tested out.
 */
import type { CourseProgress, ExerciseProgress, QuizProgress } from "./contracts";
import { joinAnd } from "./readiness";

/** A unit's id, number and name (what the layout sends to every page). */
export type UnitName = { id: string; order: number; title: string };

export type CourseWorkSummary = {
  hasWork: boolean;
  /** Tasks finished (every task counts, even in a unit this site no longer has). */
  tasksDone: number;
  quizzesTaken: number;
  /** The numbers of the known units with any work, smallest first. */
  unitOrders: number[];
  /** The numbers of the known units tested out of, smallest first. */
  testedOut: number[];
};

function exerciseIsWork(exercise: ExerciseProgress): boolean {
  return exercise.done || exercise.passed.length > 0 || exercise.failedRuns > 0 || exercise.code !== undefined;
}

function quizIsWork(quiz: QuizProgress): boolean {
  return quiz.attempts > 0 || (quiz.right?.length ?? 0) > 0;
}

/** True when the progress holds work a student did, not just pages opened. */
export function courseHasWork(progress: CourseProgress): boolean {
  return (
    Object.values(progress.exercises).some(exerciseIsWork) ||
    Object.values(progress.quizzes).some(quizIsWork) ||
    Object.keys(progress.testedOut).length > 0
  );
}

export function courseWorkSummary(progress: CourseProgress, units: readonly UnitName[]): CourseWorkSummary {
  const orderOf = new Map(units.map((unit) => [unit.id, unit.order]));
  const worked = new Set<number>();
  const note = (key: string) => {
    const order = orderOf.get(key.split("/")[0]);
    if (order !== undefined) worked.add(order);
  };
  let tasksDone = 0;
  let quizzesTaken = 0;
  for (const [key, exercise] of Object.entries(progress.exercises)) {
    if (!exerciseIsWork(exercise)) continue;
    if (exercise.done) tasksDone += 1;
    note(key);
  }
  for (const [key, quiz] of Object.entries(progress.quizzes)) {
    if (!quizIsWork(quiz)) continue;
    quizzesTaken += 1;
    note(key);
  }
  const testedOut = new Set<number>();
  for (const unitId of Object.keys(progress.testedOut)) {
    note(unitId);
    const order = orderOf.get(unitId);
    if (order !== undefined) testedOut.add(order);
  }
  const sorted = (orders: Set<number>) => [...orders].sort((left, right) => left - right);
  return {
    hasWork: courseHasWork(progress),
    tasksDone,
    quizzesTaken,
    unitOrders: sorted(worked),
    testedOut: sorted(testedOut),
  };
}

/** "Unit 4", "Units 1–3", "Units 1, 2 and 5", "Units 1–3 and 6". Three or more in a row become a range. */
export function unitsText(orders: readonly number[]): string {
  if (orders.length === 0) return "";
  const parts: string[] = [];
  let start = 0;
  for (let index = 1; index <= orders.length; index += 1) {
    if (index < orders.length && orders[index] === orders[index - 1] + 1) continue;
    const run = orders.slice(start, index);
    if (run.length >= 3) parts.push(`${run[0]}–${run[run.length - 1]}`);
    else parts.push(...run.map(String));
    start = index;
  }
  return `${orders.length === 1 ? "Unit" : "Units"} ${joinAnd(parts)}`;
}

function count(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/**
 * One line about the work, e.g. "Intro to Python: Units 1–3, 14 tasks done", "Intro to Python: Unit 4, 1 task
 * done, 2 quizzes", "Intro to Python: work started in Unit 2". Empty when there is no work.
 */
export function courseWorkText(summary: CourseWorkSummary): string {
  if (!summary.hasWork) return "";
  const units = unitsText(summary.unitOrders);
  const parts: string[] = [];
  if (summary.tasksDone === 0 && summary.quizzesTaken === 0 && summary.testedOut.length === 0) {
    parts.push(units ? `work started in ${units}` : "work started");
  } else {
    if (units) parts.push(units);
    if (summary.tasksDone > 0) parts.push(`${count(summary.tasksDone, "task", "tasks")} done`);
    if (summary.quizzesTaken > 0) parts.push(count(summary.quizzesTaken, "quiz", "quizzes"));
    if (summary.testedOut.length > 0) parts.push(`tested out of ${unitsText(summary.testedOut)}`);
  }
  return `Intro to Python: ${parts.join(", ")}`;
}
