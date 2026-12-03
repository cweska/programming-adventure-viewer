"use client";

import type { ItemPageProps } from "../../lib/course/contracts";
import { itemMark, useCourseMarks } from "../../lib/course/marks";
import { itemStatus, unitReadiness, useCourseProgress } from "../../lib/course/progress";
import { ownWorkNote, readinessPlan } from "../../lib/course/readiness";
import { ArticleView } from "./ArticleView";
import { CheatsheetView } from "./CheatsheetView";
import { Breadcrumbs, unitLabel } from "./CourseBits";
import { COURSE_HREF, unitHref } from "./course-links";
import { CourseSettings } from "./CourseSettings";
import { LessonPlayer } from "./LessonPlayer";
import { QuizPlayer } from "./QuizPlayer";

function ItemBody(props: ItemPageProps) {
  const { item } = props;
  switch (item.kind) {
    case "lesson":
    case "project":
    case "challenge":
    case "testout":
      return <LessonPlayer {...props} />;
    case "quiz":
      return <QuizPlayer {...props} item={item} />;
    case "article":
      return <ArticleView {...props} item={item} />;
    case "cheatsheet":
      return <CheatsheetView {...props} item={item} />;
    default:
      return <p className="course-empty">This page is not ready yet.</p>;
  }
}

/**
 * The teacher marked this item complete (or its whole unit), and the student hasn't done it themselves. The players
 * below keep showing the student's own work (best score, "Mark as read"): this one note says it counts. In a
 * readiness unit, the items only the student's own work can finish say so (readiness.ts ownWorkNote).
 */
function TeacherMarkNote({ unit, item }: Pick<ItemPageProps, "unit" | "item">) {
  const progress = useCourseProgress();
  const marks = useCourseMarks();
  if (!itemMark(marks, unit.id, item)) return null;
  // The full item knows a lesson's exercises; a readiness unit's status also needs the unit's other items.
  const earned = itemStatus(unit.id, item, progress, unitReadiness(unit.items) ? unit.items : undefined);
  if (earned === "done" || earned === "tested-out") return null;
  const ownWork = ownWorkNote(readinessPlan(unit.items), item.id);
  return (
    <p className="teacher-mark-note" data-testid="teacher-mark-note" role="note">
      Marked complete by your teacher. {ownWork ?? "You can still do it for practice."}
    </p>
  );
}

/** One course item: breadcrumbs and help options, then the player for its kind. */
export function ItemPage(props: ItemPageProps) {
  const { unit, item } = props;
  return (
    <main className={`course-page course-item-page kind-page-${item.kind}`} data-testid="item-page" data-kind={item.kind}>
      <div className="course-topbar no-print">
        <Breadcrumbs
          crumbs={[
            { href: COURSE_HREF, label: "Intro to Python" },
            { href: unitHref(unit.id), label: unitLabel(unit) },
            { label: item.title },
          ]}
        />
        <CourseSettings />
      </div>
      <TeacherMarkNote unit={unit} item={item} />
      <ItemBody {...props} />
    </main>
  );
}
