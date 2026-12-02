import type { Metadata } from "next";
import { TeacherDashboard } from "../../components/cloud/TeacherDashboard";
import { publishedUnits, teacherUnitOutline } from "../../lib/course/registry";
import { campaignOutline } from "../../lib/lesson/modules";

export const metadata: Metadata = {
  title: "Teacher view · Emberkeep",
  description: "Each student's progress in Intro to Python and the campaign.",
};

export default function TeacherPage() {
  // Outlines only (titles, item kinds, task ids and titles, part ids), so the page never ships lesson content or
  // solutions. The task titles let a teacher mark one task of a lesson complete by its name.
  const units = publishedUnits().map(teacherUnitOutline);
  const modules = campaignOutline();
  return <TeacherDashboard units={units} modules={modules} />;
}
