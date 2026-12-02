"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ProgressUnit } from "../../lib/course/progress";
import { createClassroom, listClassrooms, listProgress, type Classroom, type ProgressDoc } from "../../lib/cloud/client";
import { cloudEnabled } from "../../lib/cloud/config";
import { importLines } from "../../lib/cloud/imports";
import { reportCsv, reportRows, type ModuleOutline, type ReportRow } from "../../lib/cloud/report";
import { useCloud } from "../../lib/cloud/session";
import { download } from "../../lib/download";

function when(iso: string): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

export function TeacherDashboard({ units, modules }: { units: ProgressUnit[]; modules: ModuleOutline[] }) {
  const cloud = useCloud();
  // A teacher on the school's domain is a student too, and may be answering the question about saved work.
  const signedIn = cloud.status === "signed-in" || cloud.status === "claim";
  const teacher = signedIn && cloud.identity?.teacher === true;
  const [classrooms, setClassrooms] = useState<Classroom[]>([]);
  const [selected, setSelected] = useState<string>("all");
  const [docs, setDocs] = useState<ProgressDoc[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [created, setCreated] = useState("");
  const [open, setOpen] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [rooms, rows] = await Promise.all([listClassrooms(), listProgress(selected)]);
      setClassrooms(rooms);
      setDocs(rows);
    } catch {
      setError("Could not load the class. Check that this account is in the admins list, then refresh.");
    } finally {
      setLoading(false);
    }
  }, [selected]);

  useEffect(() => {
    if (teacher) void refresh();
  }, [teacher, refresh]);

  const rows = useMemo(() => reportRows(docs, units, modules), [docs, units, modules]);

  if (!cloudEnabled) {
    return (
      <main className="column teacher-page">
        <h1>Teacher view</h1>
        <p>Class accounts aren&apos;t set up on this site yet. The setup steps are in docs/firebase-setup.md.</p>
      </main>
    );
  }
  if (cloud.status === "loading") {
    return (
      <main className="column teacher-page">
        <h1>Teacher view</h1>
        <p>Checking your sign-in…</p>
      </main>
    );
  }
  if (!teacher) {
    return (
      <main className="column teacher-page">
        <h1>Teacher view</h1>
        <p>
          {signedIn
            ? "This account isn't on the teacher list. Sign out, then sign in with the teacher's Google account."
            : "Sign in at the top of the page with the teacher's Google account."}
        </p>
      </main>
    );
  }

  async function onCreate() {
    setError("");
    setCreated("");
    try {
      const room = await createClassroom(name, code, cloud.identity?.email ?? "");
      setCreated(`Made ${room.name}. Students join with the code ${room.joinCode}.`);
      setName("");
      setCode("");
      await refresh();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not make the class.");
    }
  }

  return (
    <main className="column teacher-page">
      <h1>Teacher view</h1>

      <section className="teacher-panel" aria-label="Classes">
        <h2>Classes</h2>
        {classrooms.length === 0 ? (
          <p className="teacher-muted">No classes yet. Make one, then give students its join code.</p>
        ) : (
          <ul>
            {classrooms.map((room) => (
              <li key={room.id}>
                {room.name}: join code <strong>{room.joinCode}</strong>
              </li>
            ))}
          </ul>
        )}
        <form
          className="teacher-form"
          onSubmit={(event) => {
            event.preventDefault();
            void onCreate();
          }}
        >
          <label>
            Class name
            <input aria-label="Class name" value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <label>
            Join code
            <input aria-label="New join code" value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
          <button type="submit">Make class</button>
        </form>
        {created ? <p role="status">{created}</p> : null}
      </section>

      <section className="teacher-panel" aria-label="Progress">
        <h2>Progress</h2>
        <div className="teacher-tools">
          <label>
            Show
            <select aria-label="Show class" value={selected} onChange={(event) => setSelected(event.target.value)}>
              <option value="all">Every student</option>
              {classrooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
              <option value="none">Signed in, not in a class</option>
            </select>
          </label>
          <button type="button" onClick={() => void refresh()} disabled={loading}>
            {loading ? "Loading…" : "Refresh"}
          </button>
          <button
            type="button"
            className="account-quiet"
            disabled={rows.length === 0}
            onClick={() =>
              download("emberkeep-progress.csv", reportCsv(rows, units, modules), "text/csv;charset=utf-8")
            }
          >
            Download CSV
          </button>
        </div>
        {error ? (
          <p className="join-error" role="alert">
            {error}
          </p>
        ) : null}
        <p className="teacher-muted">
          {rows.length} {rows.length === 1 ? "student" : "students"}. Unit cells show core items done out of the
          unit&apos;s total. Click a name to see their latest campaign code, and any work they brought in from
          before they signed in or from a progress file.
        </p>
        <div className="teacher-table-wrap">
          <table className="teacher-table" data-testid="teacher-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>Class</th>
                <th>Last active</th>
                {units.map((unit) => (
                  <th key={unit.id}>{unit.title}</th>
                ))}
                {modules.map((module) => (
                  <th key={module.id}>{module.title}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <StudentRow
                  key={row.uid}
                  row={row}
                  units={units}
                  modules={modules}
                  open={open === row.uid}
                  onToggle={() => setOpen(open === row.uid ? null : row.uid)}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

function StudentRow({
  row,
  units,
  modules,
  open,
  onToggle,
}: {
  row: ReportRow;
  units: ProgressUnit[];
  modules: ModuleOutline[];
  open: boolean;
  onToggle: () => void;
}) {
  const imports = importLines(row.doc.imports);
  return (
    <>
      <tr>
        <td>
          <button type="button" className="account-quiet" onClick={onToggle} aria-expanded={open}>
            {row.name}
          </button>
          <div className="teacher-muted">{row.account}</div>
          {imports.length > 0 ? (
            <span
              className="teacher-tag"
              title="Some of this work was brought in from outside the account. Click the name for details."
              data-testid={`imported-${row.uid}`}
            >
              Imported
            </span>
          ) : null}
        </td>
        <td>{row.className}</td>
        <td>{when(row.lastActive)}</td>
        {units.map((unit) => {
          const cell = row.units[unit.id];
          const tone = cell.complete ? "teacher-cell-done" : cell.started ? "teacher-cell-started" : "teacher-muted";
          return (
            <td key={unit.id} className={tone}>
              {cell.testedOut ? "Tested out" : `${cell.done}/${cell.total}`}
            </td>
          );
        })}
        {modules.map((module) => {
          const cell = row.campaign[module.id];
          const tone = cell.state === "done" ? "teacher-cell-done" : cell.state === "started" ? "teacher-cell-started" : "teacher-muted";
          return (
            <td key={module.id} className={tone}>
              {cell.label}
            </td>
          );
        })}
      </tr>
      {open ? (
        <tr>
          <td colSpan={3 + units.length + modules.length}>
            {modules.map((module) => {
              const cell = row.campaign[module.id];
              if (!cell.row) return null;
              return (
                <div key={module.id}>
                  <p>
                    <strong>{module.title}</strong>: {cell.label}, saved {when(cell.row.updatedAt)}
                  </p>
                  <pre className="teacher-code">{cell.row.latestCode || "(no code typed yet)"}</pre>
                </div>
              );
            })}
            {row.doc.courseSummary ? (
              <p>
                Intro to Python: {row.doc.courseSummary.exercisesDone} exercises done of{" "}
                {row.doc.courseSummary.exercisesStarted} opened, {row.doc.courseSummary.quizzesTaken} quizzes taken,
                about {row.doc.courseSummary.activeMinutes} minutes of active work.
              </p>
            ) : (
              <p className="teacher-muted">No Intro to Python progress saved yet.</p>
            )}
            {imports.length > 0 ? (
              <div data-testid={`imports-${row.uid}`}>
                <p>
                  <strong>Brought in</strong> (what each one added to the class copy):
                </p>
                <ul>
                  {imports.map((line) => (
                    <li key={line.id}>{line.text}</li>
                  ))}
                </ul>
              </div>
            ) : null}
          </td>
        </tr>
      ) : null}
    </>
  );
}
