"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type MouseEvent } from "react";
import type { TeacherMark } from "../../lib/course/marks";
import type { ProgressUnit } from "../../lib/course/progress";
import {
  createClassroom,
  listAdjustments,
  listClassrooms,
  listProgress,
  removeMark,
  setMarks,
  type AdjustmentsDoc,
  type Classroom,
  type ProgressDoc,
} from "../../lib/cloud/client";
import { cloudEnabled } from "../../lib/cloud/config";
import { importLines } from "../../lib/cloud/imports";
import {
  bulkConfirmText,
  bulkDoneText,
  bulkPartChoices,
  bulkTarget,
  bulkTaskChoices,
  bulkWhatChoices,
  markTree,
  markedByText,
  planBulkMark,
  type MarkNode,
} from "../../lib/cloud/mark-tree";
import {
  adjustmentsByUid,
  entriesWritten,
  loadTickets,
  markFailureText,
  teacherMark,
  withMarks,
  withoutMarks,
  type MarkEntry,
  type MarkTarget,
  type MarkingTeacher,
} from "../../lib/cloud/marking";
import {
  campaignCell,
  campaignCellText,
  reportCsv,
  reportRows,
  unitCellText,
  type ModuleOutline,
  type ReportRow,
} from "../../lib/cloud/report";
import { useCloud } from "../../lib/cloud/session";
import { download } from "../../lib/download";

function when(iso: string): string {
  if (!iso) return "Never";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** The marks documents, or null when they can't be read (for example, rules that don't have marks yet). */
async function fetchMarks(): Promise<Record<string, AdjustmentsDoc> | null> {
  try {
    return adjustmentsByUid(await listAdjustments());
  } catch {
    return null;
  }
}

const NO_DOCS: ProgressDoc[] = [];

function subscribeOnline(onChange: () => void): () => void {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

/** False while the browser has no internet connection. */
function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

type Marking = {
  /** Marks loaded, and this account can write them. */
  can: boolean;
  /**
   * A mark or Undo is on its way (one at a time, so a failure can be put right from the class's copy), or the table is
   * loading: marks go only to the students of the class picked, once its own rows are on screen.
   */
  busy: boolean;
  onMark: (uid: string, target: MarkTarget) => void;
  onUndo: (uid: string, target: MarkTarget, mark: TeacherMark) => void;
};

export function TeacherDashboard({ units, modules }: { units: ProgressUnit[]; modules: ModuleOutline[] }) {
  const cloud = useCloud();
  // A teacher on the school's domain is a student too, and may be answering the question about saved work.
  const signedIn = cloud.status === "signed-in" || cloud.status === "claim";
  const teacher = signedIn && cloud.identity?.teacher === true;
  const [classrooms, setClassrooms] = useState<Classroom[]>([]);
  const [selected, setSelected] = useState<string>("all");
  const [docs, setDocs] = useState<ProgressDoc[]>([]);
  // Which choice in Show the docs are for: null before the first load and after a failed one.
  const [docsFor, setDocsFor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [created, setCreated] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [adjustments, setAdjustments] = useState<Record<string, AdjustmentsDoc>>({});
  const [marksLoad, setMarksLoad] = useState<"loading" | "ready" | "failed">("loading");
  const [markBusy, setMarkBusy] = useState(false);
  const [markError, setMarkError] = useState("");
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const [startLoad] = useState(loadTickets);
  const online = useOnline();

  // A mark on its way is only in this page until Firestore has it: closing the page then would lose it.
  useEffect(() => {
    if (!markBusy) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [markBusy]);

  const refresh = useCallback(async () => {
    // Only the newest load's answers are used: picking another class while one loads must never show (and mark) the
    // older class's students under the new name.
    const newest = startLoad();
    setLoading(true);
    setError("");
    // The marks load on their own, so rules that don't have marks yet can't stop the progress table.
    const marks = fetchMarks();
    try {
      const [rooms, rows] = await Promise.all([listClassrooms(), listProgress(selected)]);
      if (!newest()) return;
      setClassrooms(rooms);
      setDocs(rows);
      setDocsFor(selected);
    } catch {
      if (!newest()) return;
      // No rows from before stay on screen to be marked.
      setDocs([]);
      setDocsFor(null);
      setError("Could not load the class. Check that this account is in the admins list, then refresh.");
    }
    const loaded = await marks;
    if (!newest()) return;
    // Marks that didn't load drop out of the table too, so it matches the note that it shows only the students' work.
    setAdjustments(loaded ?? {});
    setMarksLoad(loaded ? "ready" : "failed");
    setLoading(false);
  }, [selected, startLoad]);

  useEffect(() => {
    if (teacher) void refresh();
  }, [teacher, refresh]);

  // Another class's rows never show under the class picked in Show, not even while it loads.
  const shownDocs = docsFor === selected ? docs : NO_DOCS;
  const rows = useMemo(
    () => reportRows(shownDocs, units, modules, adjustments),
    [shownDocs, units, modules, adjustments],
  );
  const tableReady = !loading && docsFor === selected;
  const ticked = useMemo(() => rows.filter((row) => picked.has(row.uid)), [rows, picked]);
  const allTicked = rows.length > 0 && ticked.length === rows.length;

  const identity = cloud.identity;
  const markingTeacher: MarkingTeacher | null = identity
    ? { email: identity.email, displayName: identity.displayName }
    : null;

  /**
   * Marks the entries complete: the table shows them at once, then the writes go out in batches. When one fails, the
   * class's copy is read again to show which went through; if it can't be read, the marks that didn't go are taken
   * back here.
   */
  async function addMarks(entries: MarkEntry[], onBatch?: (written: number, total: number) => void): Promise<void> {
    if (!markingTeacher || entries.length === 0) return;
    const at = new Date().toISOString();
    let written = 0;
    setMarkBusy(true);
    setAdjustments((current) => withMarks(current, entries, teacherMark(markingTeacher, at)));
    try {
      await setMarks(entries, markingTeacher, {
        at,
        onBatch: (done, total) => {
          written = done;
          onBatch?.(done, total);
        },
      });
    } catch (problem) {
      const loaded = await fetchMarks();
      const saved = new Set(entriesWritten(entries, written));
      const unsaved = entries.filter((entry) => !saved.has(entry));
      setAdjustments((current) => loaded ?? withoutMarks(current, unsaved, at));
      throw problem;
    } finally {
      setMarkBusy(false);
    }
  }

  async function onMark(uid: string, target: MarkTarget) {
    setMarkError("");
    try {
      await addMarks([{ uid, ...target }]);
    } catch (problem) {
      setMarkError(markFailureText(problem, { kind: "mark" }));
    }
  }

  async function onUndo(uid: string, target: MarkTarget, mark: TeacherMark) {
    if (!markingTeacher) return;
    setMarkError("");
    setMarkBusy(true);
    const entry = { uid, ...target };
    setAdjustments((current) => withoutMarks(current, [entry]));
    try {
      await removeMark(uid, target.area, target.key, markingTeacher);
    } catch (problem) {
      const loaded = await fetchMarks();
      setAdjustments((current) => loaded ?? withMarks(current, [entry], mark));
      setMarkError(markFailureText(problem, { kind: "undo" }));
    } finally {
      setMarkBusy(false);
    }
  }

  const marking: Marking = {
    can: marksLoad === "ready" && markingTeacher !== null,
    busy: markBusy || !tableReady,
    onMark: (uid, target) => void onMark(uid, target),
    onUndo: (uid, target, mark) => void onUndo(uid, target, mark),
  };

  function togglePick(uid: string) {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  }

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
        {marksLoad === "failed" ? (
          <p className="teacher-muted" data-testid="marks-unavailable">
            Teacher marks couldn&apos;t load, so the table shows only the students&apos; own work, and marking is off.
            If the rules were deployed before marks existed, deploy them again (docs/firebase-setup.md, step 6), then
            press Refresh.
          </p>
        ) : null}
        <p className="teacher-muted">
          {rows.length} {rows.length === 1 ? "student" : "students"}. Unit cells show core items done out of the
          unit&apos;s total, and how many of those a teacher marked complete. Click a name to mark work complete for
          that student, and to see their latest campaign code and any work they brought in from before they signed in
          or from a progress file.
        </p>
        {marking.can ? (
          <BulkMarkPanel
            rows={rows}
            ticked={ticked}
            units={units}
            modules={modules}
            busy={marking.busy}
            onMark={addMarks}
          />
        ) : null}
        {markBusy && !online ? (
          <p role="status" data-testid="mark-waiting">
            No internet connection. The marks will finish saving once it is back, so keep this page open until then.
          </p>
        ) : null}
        {markError ? (
          <p className="join-error" role="alert" data-testid="mark-error">
            {markError}
          </p>
        ) : null}
        <div className="teacher-table-wrap">
          <table className="teacher-table" data-testid="teacher-table">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    data-testid="pick-all"
                    aria-label="Tick every student shown"
                    checked={allTicked}
                    disabled={rows.length === 0}
                    onChange={() => setPicked(allTicked ? new Set() : new Set(rows.map((row) => row.uid)))}
                  />
                </th>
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
                  picked={picked.has(row.uid)}
                  onPick={() => togglePick(row.uid)}
                  marking={marking}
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
  picked,
  onPick,
  marking,
}: {
  row: ReportRow;
  units: ProgressUnit[];
  modules: ModuleOutline[];
  open: boolean;
  onToggle: () => void;
  picked: boolean;
  onPick: () => void;
  marking: Marking;
}) {
  const imports = importLines(row.doc.imports);
  return (
    <>
      <tr>
        <td>
          <input
            type="checkbox"
            data-testid={`pick-${row.uid}`}
            aria-label={`Tick ${row.name}`}
            checked={picked}
            onChange={onPick}
          />
        </td>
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
              {unitCellText(cell)}
            </td>
          );
        })}
        {modules.map((module) => {
          const cell = row.campaign[module.id];
          const tone = cell.state === "done" ? "teacher-cell-done" : cell.state === "started" ? "teacher-cell-started" : "teacher-muted";
          return (
            <td key={module.id} className={tone}>
              {campaignCellText(cell)}
            </td>
          );
        })}
      </tr>
      {open ? (
        <tr>
          <td className="teacher-detail" colSpan={4 + units.length + modules.length}>
            {modules.map((module) => {
              const cell = row.campaign[module.id];
              if (!cell.row) return null;
              // The student's own place goes with their own save time and code; the marks' place is in the table.
              return (
                <div key={module.id}>
                  <p>
                    <strong>{module.title}</strong>: {campaignCell(module, cell.row).label}, saved{" "}
                    {when(cell.row.updatedAt)}
                    {cell.marked ? <span className="teacher-muted"> (with marks: {cell.label})</span> : null}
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
            <StudentMarks row={row} units={units} modules={modules} marking={marking} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/**
 * Next to a campaign Undo. Once the student's browser opened the marked lesson, the student may have gone on from it,
 * and that is their own work now: Undo can't take it back.
 */
const CAMPAIGN_UNDO_NOTE = "Undo removes the mark. Work the student did after the mark opened the lesson stays.";

function StudentMarks({
  row,
  units,
  modules,
  marking,
}: {
  row: ReportRow;
  units: ProgressUnit[];
  modules: ModuleOutline[];
  marking: Marking;
}) {
  const tree = useMemo(() => markTree(row, units, modules), [row, units, modules]);
  const line = (node: MarkNode) => (
    <MarkLine
      node={node}
      marking={marking}
      onMark={(target) => marking.onMark(row.uid, target)}
      onUndo={(target, mark) => marking.onUndo(row.uid, target, mark)}
    />
  );
  return (
    <div className="mark-tree" data-testid={`mark-tree-${row.uid}`}>
      <h3>Mark work complete</h3>
      <p className="teacher-muted">
        For work the student did another way, like on paper or with you. A mark counts it as done for them; it never
        changes what they did themselves, and Undo takes it away. Work they did themselves says Done.
      </p>
      <h4>Intro to Python</h4>
      {tree.course.map((unit) => (
        <details key={unit.target.key} className="mark-group">
          <summary>{line(unit)}</summary>
          <ul className="mark-list">
            {unit.children.map((item) => (
              <li key={item.target.key}>
                {line(item)}
                {item.children.length > 0 ? (
                  <ul className="mark-list">
                    {item.children.map((task) => (
                      <li key={task.target.key}>{line(task)}</li>
                    ))}
                  </ul>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ))}
      {tree.campaign.length > 0 ? <h4>Campaign</h4> : null}
      {tree.campaign.map((module) => (
        <details key={module.target.key} className="mark-group">
          <summary>{line(module)}</summary>
          <ul className="mark-list">
            {module.children.map((lesson) => (
              <li key={lesson.target.key}>{line(lesson)}</li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  );
}

function markButtonText(node: MarkNode): string {
  if (node.level === "unit") return "Mark unit complete";
  if (node.level === "module") return "Mark module complete";
  return "Mark complete";
}

function MarkLine({
  node,
  marking,
  onMark,
  onUndo,
}: {
  node: MarkNode;
  marking: Marking;
  onMark: (target: MarkTarget) => void;
  onUndo: (target: MarkTarget, mark: TeacherMark) => void;
}) {
  const { area, key } = node.target;
  const state = node.state;
  // The unit and module lines sit in a <summary>: a press on their button must not open or close the list too.
  const press = (action: () => void) => (event: MouseEvent) => {
    event.preventDefault();
    action();
  };
  return (
    <span className="mark-line" data-testid={`mark-line-${area}-${key}`} data-state={state.kind}>
      <span className="mark-name">
        {node.label}
        {node.optional ? <span className="teacher-muted"> (optional)</span> : null}
      </span>
      {state.kind === "earned" ? <span className="teacher-cell-done">{state.text}</span> : null}
      {state.kind === "covered" ? <span className="teacher-cell-started">{state.text}</span> : null}
      {state.kind === "open" ? <span className="teacher-muted">{state.text}</span> : null}
      {state.kind === "marked" ? <span className="teacher-cell-started">{markedByText(state.mark)}</span> : null}
      {state.kind === "open" && marking.can ? (
        <button
          type="button"
          className="account-quiet mark-button"
          data-testid={`mark-${area}-${key}`}
          disabled={marking.busy}
          onClick={press(() => onMark(node.target))}
        >
          {markButtonText(node)}
        </button>
      ) : null}
      {state.kind === "marked" && marking.can ? (
        <>
          <button
            type="button"
            className="account-quiet mark-button"
            data-testid={`undo-${area}-${key}`}
            disabled={marking.busy}
            onClick={press(() => onUndo(node.target, state.mark))}
          >
            Undo
          </button>
          {area === "campaign" ? <span className="teacher-muted mark-note">{CAMPAIGN_UNDO_NOTE}</span> : null}
        </>
      ) : null}
    </span>
  );
}

function BulkMarkPanel({
  rows,
  ticked,
  units,
  modules,
  busy,
  onMark,
}: {
  rows: ReportRow[];
  ticked: ReportRow[];
  units: ProgressUnit[];
  modules: ModuleOutline[];
  busy: boolean;
  onMark: (entries: MarkEntry[], onBatch: (written: number, total: number) => void) => Promise<void>;
}) {
  const [what, setWhat] = useState("");
  const [part, setPart] = useState("");
  const [task, setTask] = useState("");
  const [who, setWho] = useState<"shown" | "ticked">("shown");
  const [reviewing, setReviewing] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const whatChoices = useMemo(() => bulkWhatChoices(units, modules), [units, modules]);
  const partChoices = useMemo(() => bulkPartChoices(what, units, modules), [what, units, modules]);
  const taskChoices = useMemo(() => bulkTaskChoices(what, part, units), [what, part, units]);
  const target = useMemo(() => bulkTarget(what, part, task), [what, part, task]);
  const group = who === "shown" ? rows : ticked;
  // Worked out again whenever the table changes, so the line the teacher confirms is always the current one.
  const plan = useMemo(
    () => (target ? planBulkMark(target, group, units, modules) : null),
    [target, group, units, modules],
  );

  function changed() {
    setReviewing(false);
    setStatus("");
    setError("");
  }

  function review() {
    changed();
    if (!plan) return;
    if (plan.entries.length === 0) setStatus(bulkDoneText(0, plan.had));
    else setReviewing(true);
  }

  async function confirm() {
    if (!plan || plan.entries.length === 0) return;
    const { entries, had } = plan;
    setReviewing(false);
    setError("");
    let written = 0;
    setStatus(`Saving marks… 0 of ${entries.length}`);
    try {
      await onMark(entries, (done, total) => {
        written = done;
        setStatus(`Saving marks… ${done} of ${total}`);
      });
      setStatus(bulkDoneText(entries.length, had));
    } catch (problem) {
      setStatus("");
      setError(markFailureText(problem, { kind: "bulk", written, total: entries.length }));
    }
  }

  return (
    <div className="teacher-bulk" data-testid="bulk-mark">
      <h3>Mark complete for many students</h3>
      <div className="teacher-tools">
        <label>
          What
          <select
            data-testid="bulk-what"
            value={what}
            onChange={(event) => {
              setWhat(event.target.value);
              setPart("");
              setTask("");
              changed();
            }}
          >
            <option value="">Pick a unit or module</option>
            <optgroup label="Intro to Python">
              {whatChoices.course.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </optgroup>
            {whatChoices.campaign.length > 0 ? (
              <optgroup label="Campaign">
                {whatChoices.campaign.map((choice) => (
                  <option key={choice.value} value={choice.value}>
                    {choice.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </label>
        {partChoices.length > 0 ? (
          <label>
            Which part
            <select
              data-testid="bulk-part"
              value={part}
              onChange={(event) => {
                setPart(event.target.value);
                setTask("");
                changed();
              }}
            >
              {partChoices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {taskChoices.length > 0 ? (
          <label>
            Which task
            <select
              data-testid="bulk-task"
              value={task}
              onChange={(event) => {
                setTask(event.target.value);
                changed();
              }}
            >
              {taskChoices.map((choice) => (
                <option key={choice.value} value={choice.value}>
                  {choice.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <fieldset className="teacher-who">
        <legend>For</legend>
        <label>
          <input
            type="radio"
            name="bulk-who"
            data-testid="bulk-who-shown"
            checked={who === "shown"}
            onChange={() => {
              setWho("shown");
              changed();
            }}
          />
          Everyone shown ({rows.length})
        </label>
        <label>
          <input
            type="radio"
            name="bulk-who"
            data-testid="bulk-who-ticked"
            checked={who === "ticked"}
            onChange={() => {
              setWho("ticked");
              changed();
            }}
          />
          Ticked students ({ticked.length})
        </label>
      </fieldset>
      <div className="teacher-tools">
        <button
          type="button"
          data-testid="bulk-review"
          disabled={!plan || group.length === 0 || busy}
          onClick={review}
        >
          Mark complete…
        </button>
      </div>
      {reviewing && plan && plan.entries.length > 0 ? (
        <div className="teacher-tools">
          <p data-testid="bulk-summary">{bulkConfirmText(plan)}</p>
          <button type="button" data-testid="bulk-confirm" disabled={busy} onClick={() => void confirm()}>
            Mark for {plan.entries.length} {plan.entries.length === 1 ? "student" : "students"}
          </button>
          <button type="button" className="account-quiet" data-testid="bulk-cancel" onClick={changed}>
            Cancel
          </button>
        </div>
      ) : null}
      {status ? (
        <p role="status" data-testid="bulk-status">
          {status}
        </p>
      ) : null}
      {error ? (
        <p className="join-error" role="alert" data-testid="bulk-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
