import type { Metadata } from "next";
import { TeacherDashboard } from "../../components/cloud/TeacherDashboard";
import { publishedUnits, unitOutline } from "../../lib/course/registry";
import { studentModules } from "../../lib/lesson/modules";

export const metadata: Metadata = {
  title: "Teacher view · Emberkeep",
  description: "Each student's progress in Intro to Python and the campaign.",
};

export default function TeacherPage() {
  // Outlines only (titles, item kinds, exercise ids), so the page never ships lesson content or solutions.
  const units = publishedUnits().map(unitOutline);
  const modules = studentModules().map((module) => ({
    id: module.id,
    title: module.title,
    lessons: module.lessons
      .filter((lesson) => lesson.published)
      .map((lesson) => ({ id: lesson.id, title: lesson.title, parts: lesson.beats.length })),
  }));
  return <TeacherDashboard units={units} modules={modules} />;
}
