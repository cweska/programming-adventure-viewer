"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { mergeFeatures } from "../lib/game/state";
import { browserStorageFrozen } from "../lib/browser-freeze";
import {
  browserStorage,
  readSave,
  restoreSave,
  saveFrom,
  saveSignature,
  writeChangedSave,
  type PlaySave,
  type RestoredPlay,
} from "../lib/lesson/autosave";
import {
  classPlaceWins,
  floorMove,
  markedLessons,
  markTakenBack,
  positionFromSave,
  saveHasWork,
  shouldReport,
  teacherFloor,
  type CampaignPosition,
} from "../lib/lesson/position";
import { PASSED_PREFIX, PROMPTS_PREFIX } from "../lib/lesson/save-format";
import { emberkeepModule } from "../lib/lesson/emberkeep";
import { findModule } from "../lib/lesson/modules";
import {
  canGoBack,
  canGoForward,
  completeNavigation,
  createPartNavigation,
  earnedNavigation,
  earnedParts,
  goBack,
  goForward,
  navigationFromProgress,
  ownsShownPart,
  partLabel,
  recordEarnedPass,
  recordPass,
  setPartCode,
  type EarnedParts,
  type PartNavigation,
} from "../lib/lesson/navigation";
import {
  commitProgress,
  gradeRun,
  initialTheater,
  nextTheaterState,
  partStatus,
  showsContinue,
  starterFor,
  type FailedCheck,
} from "../lib/lesson/progression";
import {
  moduleSchema,
  passesOnGoal,
  requiresPass,
  showsEditor,
  type Beat,
  type Lesson,
  type Module,
  type SkillCheck,
} from "../lib/lesson/schema";
import { activitySetup, castCode, skillRollCode } from "../lib/lesson/setup";
import { formatForTrigger, type FormatTrigger } from "../lib/languages/python/format-policy";
import {
  joinClassroomInBrowser,
  saveProgressInBrowser,
} from "../lib/classroom/local-store";
import { pythonAdapter, PythonTimeoutError, whenPythonReady } from "../lib/languages/python";
import type { Explanation, LiveSession, RunResult } from "../lib/languages/types";
import { isStaticExport } from "../lib/site";
import { cloudEnabled } from "../lib/cloud/config";
import { beforeCloudFlush, flushCloudSaves, queueCampaign, savedCampaign, useCloud } from "../lib/cloud/session";
import { conversationEvents, gameEvents, stageMoves, type StageEvent, type TheaterState } from "../lib/stage/bridge";
import { ConsolePanel } from "./ConsolePanel";
import { ConversationScene, type ConversationScript } from "./ConversationScene";
import { GameBoard, type BoardScript } from "./game/GameBoard";
import { Instructions } from "./Instructions";
import { PartyPanelScene, type ManaEvent, type ManaScript } from "./PartyPanelScene";
import { PythonEditor } from "./PythonEditor";
import { SkillCheckScene, type RollOutcome } from "./SkillCheckScene";
import { SpellBookScene } from "./SpellBookScene";
import { Theater } from "./Theater";

const PREVIEW_STORAGE_KEY = "emberkeep-preview";
const STUDENT_STORAGE_KEY = "emberkeep-student";
/** How long a student works on a coding part before "Show solution" appears. */
export const SOLUTION_DELAY_MS = 5 * 60 * 1000;
const AUTOSAVE_DELAY_MS = 400;
const CODE_SYNC_DELAY_MS = 3000;
/** Signed out, or no class account: no teacher marks. */
const NO_CAMPAIGN_MARKS: Readonly<Record<string, unknown>> = Object.freeze({});

type SaveStatus = "idle" | "saved" | "failed";

type PendingCode = {
  key: string;
  index: number;
  signature: string;
  body: { studentId: string; moduleId: string; lessonId: string; beatId: string; code: string };
};

function codeSignature(studentId: string, lessonId: string, beatId: string, code: string): string {
  return [studentId, lessonId, beatId, code].join("\u0000");
}

type StudentSession = {
  id: string;
  displayName: string;
  joinCode: string;
  classroomId: string;
};

type StoredProgress = {
  moduleId: string;
  lessonId: string;
  beatId: string;
  latestCode: string;
  status: "in_progress" | "completed";
};

function lessonsFor(module: Module, preview: boolean) {
  return preview ? module.lessons : module.lessons.filter((lesson) => lesson.published);
}

export function Player({ moduleId, draft = false }: { moduleId?: string; draft?: boolean }) {
  const startModule = (moduleId ? findModule(moduleId) : undefined) ?? emberkeepModule;
  const initialLesson = startModule.lessons[0];
  const initialNav = createPartNavigation(initialLesson.beats);
  const [preview, setPreview] = useState(draft);
  const [lessonModule, setLessonModule] = useState<Module>(startModule);
  const [lessonIndex, setLessonIndex] = useState(0);
  const [nav, setNav] = useState<PartNavigation>(initialNav);
  const [code, setCode] = useState(initialNav.code[0] ?? "");
  const [theater, setTheater] = useState<TheaterState>(initialTheater(initialLesson.beats[0]));
  const [output, setOutput] = useState("");
  const [explainer, setExplainer] = useState<Explanation | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [failedChecks, setFailedChecks] = useState<FailedCheck[]>([]);
  const [lessonCompleted, setLessonCompleted] = useState(false);
  const [pythonReady, setPythonReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [confirmingSolution, setConfirmingSolution] = useState(false);
  const [solutionReady, setSolutionReady] = useState<Record<string, boolean>>({});
  const [student, setStudent] = useState<StudentSession | null>(null);
  const [displayName, setDisplayName] = useState("");
  const [joinCode, setJoinCode] = useState("");
  const [joinError, setJoinError] = useState("");
  const [joining, setJoining] = useState(false);
  const [script, setScript] = useState<BoardScript | null>(null);
  const [conversationScript, setConversationScript] = useState<ConversationScript | null>(null);
  const [checksPassed, setChecksPassed] = useState<Record<string, boolean>>({});
  const [prompts, setPrompts] = useState<Record<string, string>>({});
  const [manaScript, setManaScript] = useState<ManaScript | null>(null);
  const [autosaveReady, setAutosaveReady] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [resumed, setResumed] = useState(false);
  /** The furthest lesson the teacher's marks count as done (class accounts only). */
  const [floorLessonId, setFloorLessonId] = useState<string | null>(null);
  /** Bumped when what this browser should save changes without anything on screen changing. */
  const [saveTick, setSaveTick] = useState(0);
  const cloud = useCloud();

  const navRef = useRef(nav);
  const completedRef = useRef(false);
  const restoredFromSaveRef = useRef(false);
  const pendingSaveRef = useRef<PlaySave | null>(null);
  const pendingCodeRef = useRef<PendingCode | null>(null);
  const lastCodeSyncRef = useRef("");
  const typedRef = useRef(false);
  const indexRef = useRef(0);
  const codeRef = useRef(initialNav.code[0] ?? "");
  const lessonIdRef = useRef(initialLesson.id);
  const frontierRef = useRef(0);
  const previewRef = useRef(draft);
  const studentRef = useRef<StudentSession | null>(null);
  const moduleRef = useRef(lessonModule);
  const passedCodeRef = useRef<Record<string, string>>({});
  const liveRef = useRef<{ key: string; session: LiveSession } | null>(null);
  const timeOnPartRef = useRef<Record<string, number>>({});
  // Teacher marks open lessons up on screen, but this browser saves only what the student did (see playSave).
  // While a mark has opened the lesson on screen: what the student passed and opened in it themselves.
  const earnedRef = useRef<{ lessonId: string; parts: EarnedParts } | null>(null);
  // While a mark has moved the student on to a later lesson: the save of the place they got to themselves (kept
  // until they do something in the new lesson), and the marked lesson that let them past.
  const heldRef = useRef<{ save: PlaySave; markedLessonId: string } | null>(null);
  // The save this tab last wrote or opened (saveSignature). A mark coming or going changes the screen, not the save,
  // so the tab then leaves the browser's save alone: another tab may have saved newer work since.
  const lastWrittenRef = useRef("");

  const lessons = useMemo(() => lessonsFor(lessonModule, preview), [lessonModule, preview]);
  const lesson = lessons[lessonIndex];
  const beat = lesson?.beats[nav.index];
  const atEnd = Boolean(lesson) && nav.index >= lesson.beats.length - 1;
  const partPassed = nav.passed[nav.index] === true;
  const floorIndex = floorLessonId ? lessons.findIndex((item) => item.id === floorLessonId) : -1;
  // The teacher's marks count the lesson on screen as done: it is marked, or a later lesson is.
  const markedOnScreen = !preview && floorIndex >= 0 && floorIndex >= lessonIndex;
  const shownCompleted = lessonCompleted || markedOnScreen;
  const endOfModule = atEnd && lessonIndex === lessons.length - 1;
  // Only the end of the LAST lesson has nothing to continue to. A marked one still lets the student finish it.
  const continueUnlocked = showsContinue({
    part: beat,
    partPassed,
    endOfModule,
    finished: lessonCompleted,
    marked: markedOnScreen,
    ownsPart: endOfModule && markedOnScreen && lesson ? canContinueOnOwn(lesson) : true,
  });
  const partKey = lesson && beat ? `${lesson.id}/${beat.id}` : "";
  const unlocked = partPassed || checksPassed[partKey] === true;
  const partFeatures = beat
    ? mergeFeatures(beat.board?.features ?? [], unlocked ? (beat.activity?.unlocks ?? []) : [])
    : [];

  function writeNavigation(next: PartNavigation) {
    navRef.current = next;
    setNav(next);
  }

  function writeCompleted(value: boolean) {
    completedRef.current = value;
    setLessonCompleted(value);
  }

  function openIndex(next: PartNavigation, beats: Beat[], lessonId: string) {
    const part = beats[next.index];
    if (!part) return;
    setResumed(false);
    typedRef.current = false;
    lessonIdRef.current = lessonId;
    indexRef.current = next.index;
    const source = next.code[next.index] ?? "";
    codeRef.current = source;
    writeNavigation(next);
    setCode(source);
    setTheater(initialTheater(part));
    setOutput("");
    setExplainer(null);
    setFeedback(null);
    setFailedChecks([]);
    setScript(null);
    setConversationScript(null);
    setManaScript(null);
    setConfirmingReset(false);
    setConfirmingSolution(false);
    endLiveSession();
    void formatPart("load", next.index, source, lessonId);
  }

  function endLiveSession() {
    liveRef.current?.session.end();
    liveRef.current = null;
  }

  function rememberPassedCode(beatId: string, source: string) {
    passedCodeRef.current = { ...passedCodeRef.current, [beatId]: source };
    // The page is reloading after this browser's saves were cleared: this belongs to the student who left.
    if (browserStorageFrozen()) return;
    try {
      localStorage.setItem(`${PASSED_PREFIX}${moduleRef.current.id}`, JSON.stringify(passedCodeRef.current));
    } catch {
      // Without storage, later parts fall back to the answer key that ships with them.
    }
  }

  function explainFailure(error: unknown) {
    if (error instanceof PythonTimeoutError) {
      liveRef.current = null;
      setExplainer({
        title: "Time limit",
        hint: "The program ran too long and was stopped. Check for an infinite loop.",
        raw: "",
      });
      setPythonReady(false);
      whenPythonReady()
        .then(() => setPythonReady(true))
        .catch(() => setPythonReady(false));
      return;
    }
    setExplainer({
      title: "Python could not start",
      hint: "The player could not run this program. Try again in a moment.",
      raw: error instanceof Error ? error.message : String(error),
    });
  }

  async function startLiveSession(key: string, setup: string, source: string) {
    try {
      const { session, result } = await pythonAdapter.startSession({ setup, code: source });
      const currentLesson = lessons[lessonIndex];
      const currentPart = currentLesson?.beats[navRef.current.index];
      const stillHere = currentLesson && currentPart && `${currentLesson.id}/${currentPart.id}` === key;
      if (!result.ok || !stillHere) {
        session.end();
        return;
      }
      liveRef.current?.session.end();
      liveRef.current = { key, session };
    } catch (error) {
      explainFailure(error);
    }
  }

  async function callLive(code: string): Promise<RunResult | "no-session" | "error"> {
    const live = liveRef.current;
    if (!live || live.key !== partKey) return "no-session";
    try {
      const result = await live.session.call(code);
      const printed = [result.stdout, result.stderr].filter((chunk) => chunk.trim().length > 0).join("");
      if (printed) setOutput((previous) => previous + printed);
      if (!result.ok) {
        setExplainer(pythonAdapter.explain(result.traceback));
        return "error";
      }
      return result;
    } catch (error) {
      explainFailure(error);
      return "error";
    }
  }

  async function rollSkill(option: SkillCheck["options"][number]): Promise<RollOutcome> {
    const result = await callLive(skillRollCode(option));
    if (result === "no-session") return { kind: "no-session" };
    if (result === "error") return { kind: "error" };
    const roll = result.stageEvents.find((event) => event.type === "roll");
    return roll?.type === "roll"
      ? { kind: "roll", roll: { roll: roll.roll, success: roll.success, required: roll.required } }
      : { kind: "error" };
  }

  async function castFor(index: number, spell: string): Promise<StageEvent[] | null> {
    const result = await callLive(castCode(index, spell));
    if (result === "no-session") return null;
    if (result === "error") return [];
    return result.stageEvents;
  }

  async function formatPart(trigger: FormatTrigger, index: number, source: string, lessonId: string): Promise<string> {
    const snapshot = source;
    let formatted = source;
    try {
      formatted = await formatForTrigger(trigger, source, (value) => pythonAdapter.format(value));
    } catch {
      formatted = source;
    }
    if (lessonIdRef.current !== lessonId) return formatted;
    if (indexRef.current === index && codeRef.current !== snapshot) return codeRef.current;
    // The part's code changed while formatting (for example, a saved lesson was restored), so keep the newer code.
    if (navRef.current.code[index] !== snapshot) return formatted;
    writeNavigation(setPartCode(navRef.current, index, formatted));
    if (indexRef.current === index) {
      codeRef.current = formatted;
      setCode(formatted);
    }
    return formatted;
  }

  function onCodeChange(value: string) {
    typedRef.current = true;
    if (reachedOnOwn(lessonIdRef.current, indexRef.current)) ownWorkIn(lessonIdRef.current);
    codeRef.current = value;
    setCode(value);
    writeNavigation(setPartCode(navRef.current, indexRef.current, value));
  }

  function replaceCode(pick: (part: Beat) => string | undefined) {
    const currentLesson = lessons[lessonIndex];
    const index = navRef.current.index;
    const part = currentLesson?.beats[index];
    setConfirmingReset(false);
    setConfirmingSolution(false);
    if (!currentLesson || !part || running) return;
    const source = pick(part);
    if (source === undefined) return;
    onCodeChange(source);
    setOutput("");
    setExplainer(null);
    setFeedback(null);
    setFailedChecks([]);
    void formatPart("load", index, source, currentLesson.id);
  }

  function resetCode() {
    replaceCode((part) => starterFor(part));
  }

  function showSolution() {
    replaceCode((part) => part.activity?.solution);
  }

  const hasSolution = Boolean(beat?.activity?.solution);
  const solutionShown = solutionReady[partKey] === true;
  useEffect(() => {
    if (!partKey || !hasSolution || solutionShown) return;
    // Count only the time spent on this part, so leaving and coming back picks up where it left off.
    const entered = Date.now();
    const spent = timeOnPartRef.current[partKey] ?? 0;
    const timer = window.setTimeout(
      () => setSolutionReady((previous) => ({ ...previous, [partKey]: true })),
      Math.max(0, SOLUTION_DELAY_MS - spent),
    );
    return () => {
      window.clearTimeout(timer);
      timeOnPartRef.current[partKey] = spent + (Date.now() - entered);
    };
  }, [partKey, hasSolution, solutionShown]);

  function onEditorBlur() {
    void formatPart("blur", indexRef.current, codeRef.current, lessonIdRef.current);
  }

  useEffect(() => {
    let cancelled = false;
    whenPythonReady()
      .then(() => {
        if (!cancelled) setPythonReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setExplainer({
            title: "Python could not start",
            hint: "The player could not load Python in this browser. Refresh the page and try again.",
            raw: "",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    void formatPart("load", 0, codeRef.current, lessonIdRef.current);
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(`${PROMPTS_PREFIX}${moduleRef.current.id}`);
      if (saved) setPrompts(JSON.parse(saved) as Record<string, string>);
    } catch {
      // Remembered prompts are a convenience; the scene works without them.
    }
    try {
      const passed = localStorage.getItem(`${PASSED_PREFIX}${moduleRef.current.id}`);
      if (passed) passedCodeRef.current = JSON.parse(passed) as Record<string, string>;
    } catch {
      passedCodeRef.current = {};
    }
    return () => {
      liveRef.current?.session.end();
      liveRef.current = null;
    };
  }, []);

  function rememberPrompt(beatId: string, text: string) {
    setPrompts((previous) => {
      const next = { ...previous, [beatId]: text };
      if (browserStorageFrozen()) return next;
      try {
        localStorage.setItem(`${PROMPTS_PREFIX}${moduleRef.current.id}`, JSON.stringify(next));
      } catch {
        // Storage can be unavailable; the prompt still shows for this visit.
      }
      return next;
    });
  }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const isPreview = draft || params.get("preview") === "1";
    previewRef.current = isPreview;
    if (isPreview) {
      setPreview(true);
      if (!draft) return;
      const raw = sessionStorage.getItem(PREVIEW_STORAGE_KEY);
      if (!raw) return;
      try {
        const parsed = moduleSchema.safeParse(JSON.parse(raw));
        if (!parsed.success || !parsed.data.lessons[0]) return;
        const beats = parsed.data.lessons[0].beats;
        setLessonModule(parsed.data);
        moduleRef.current = parsed.data;
        setLessonIndex(0);
        writeCompleted(false);
        frontierRef.current = 0;
        openIndex(createPartNavigation(beats), beats, parsed.data.lessons[0].id);
      } catch {
        setJoinError("The preview draft could not be read.");
      }
      return;
    }

    restoreLocalSave(moduleRef.current);
    // Saving starts only after the restore, so the fresh first render never overwrites a save.
    setAutosaveReady(true);

    // With class accounts, the signed-in student is the student (the effect below); the old join is not used.
    if (cloudEnabled) return;
    const saved = localStorage.getItem(STUDENT_STORAGE_KEY);
    if (!saved) return;
    try {
      const record = JSON.parse(saved) as { displayName?: string; joinCode?: string };
      if (record.displayName && record.joinCode) {
        void joinClass(record.displayName, record.joinCode, moduleRef.current, false);
      }
    } catch {
      localStorage.removeItem(STUDENT_STORAGE_KEY);
    }
  }, []);

  function applyProgress(progress: StoredProgress, module: Module, isPreview: boolean) {
    if (progress.moduleId !== module.id) return;
    const visible = lessonsFor(module, isPreview);
    const nextLesson = visible.findIndex((item) => item.id === progress.lessonId);
    if (nextLesson < 0) return;
    const beats = visible[nextLesson].beats;
    const nextIndex = beats.findIndex((item) => item.id === progress.beatId);
    if (nextIndex < 0) return;
    const completed = progress.status === "completed";
    const next = navigationFromProgress(beats, nextIndex, progress.latestCode, completed);
    // The class's place is the student's own: nothing on screen comes from a mark any more (they go back on after).
    earnedRef.current = null;
    heldRef.current = null;
    setLessonIndex(nextLesson);
    writeCompleted(completed);
    frontierRef.current = nextIndex;
    openIndex(next, beats, visible[nextLesson].id);
    setResumed(true);
  }

  // Opens a save: the lesson, the part, each part's code and passes. Null when its lesson or part is gone.
  function restorePlay(save: PlaySave, module: Module): RestoredPlay | null {
    const visible = lessonsFor(module, false);
    const restored = restoreSave(save, visible);
    if (!restored) return null;
    earnedRef.current = null;
    heldRef.current = null;
    const restoredLesson = visible[restored.lessonIndex];
    setLessonIndex(restored.lessonIndex);
    writeCompleted(restored.completed);
    frontierRef.current = restored.frontier;
    openIndex(restored.nav, restoredLesson.beats, restoredLesson.id);
    return restored;
  }

  function restoreLocalSave(module: Module) {
    const storage = browserStorage();
    const save = storage ? readSave(storage, module.id) : null;
    if (!save) return;
    const restored = restorePlay(save, module);
    if (!restored) return;
    restoredFromSaveRef.current = true;
    // Opening the save changes nothing in it, so it isn't written again: its time stays when the student last did
    // something (the class sign-out compares it with the class's copy).
    lastWrittenRef.current = saveSignature(save);
    const pastStart =
      restored.lessonIndex > 0 || restored.nav.index > 0 || restored.completed || save.passed.length > 0;
    if (pastStart) setResumed(true);
  }

  // What this browser saves for the module: the student's own play, never what only a teacher's mark gave them
  // (the parts it opened, the lesson counted as done, a later lesson it moved them to). The class reads this save
  // at sign-in and sign-out, so a mark saved here would come back as the student's own work, and Undo could never
  // take it away. While a mark has moved the student on, the save stays where they got to until they do something.
  function playSave(module: Module, current: Lesson): PlaySave {
    const held = heldRef.current;
    if (held) return held.save;
    const earned = earnedRef.current;
    const nav =
      earned && earned.lessonId === current.id
        ? earnedNavigation(navRef.current, earned.parts, frontierRef.current, current.beats)
        : navRef.current;
    return saveFrom({
      moduleId: module.id,
      lesson: current,
      nav,
      completed: completedRef.current,
      frontier: frontierRef.current,
    });
  }

  // The furthest part this student reached themselves. It is worked out from what the autosave keeps, the same way
  // the class sign-in reads a save (positionFromSave), so both always agree.
  function localPosition(module: Module, isPreview: boolean): CampaignPosition | null {
    const visible = lessonsFor(module, isPreview);
    const current = visible.find((item) => item.id === lessonIdRef.current);
    if (!current) return null;
    return positionFromSave(playSave(module, current), visible);
  }

  // Tells the class how far this browser got, for play saved here before the student joined.
  function reportLocalProgress(module: Module, isPreview: boolean) {
    const local = localPosition(module, isPreview);
    if (!local) return;
    const current = lessonsFor(module, isPreview).find((item) => item.id === local.lessonId);
    const index = current ? current.beats.findIndex((item) => item.id === local.beatId) : -1;
    if (index < 0) return;
    void persist({ ...local, index });
  }

  // The class now knows this student: show the class's saved place, or tell the class where this browser got to.
  function adoptStudent(session: StudentSession, progress: StoredProgress | null, module: Module, isPreview: boolean) {
    // Compared and told from the student's own place. A lesson opened in place already saves and tells only that
    // (playSave, reachedOnOwn), and stays open. A mark that moved the student on to another lesson is undone first,
    // so the place compared is in the lesson on screen; it goes back on afterwards (the teacher marks effect).
    if (heldRef.current) undoTeacherFloor(module);
    studentRef.current = session;
    setStudent(session);
    const visible = lessonsFor(module, isPreview);
    const local = localPosition(module, isPreview);
    // The student's own play on screen wins a tie: a save restored in this browser, or what they did on this page
    // before signing in (the sign-in has just sent that same place to the class). It has every part's code.
    const current = visible.find((item) => item.id === lessonIdRef.current);
    const played = current !== undefined && saveHasWork(playSave(module, current), visible);
    if (progress && classPlaceWins(local, progress, visible, restoredFromSaveRef.current || played)) {
      applyProgress(progress, module, isPreview);
    } else if (shouldReport(local, progress, visible)) {
      // Played here before joining: bring the class report up to where the student is.
      reportLocalProgress(module, isPreview);
    }
  }

  // Class accounts: the signed-in student saves to their class. Waits for this browser's save to be restored first.
  useEffect(() => {
    if (!cloudEnabled || preview || !autosaveReady) return;
    const identity = cloud.identity;
    if (cloud.status !== "signed-in" || !identity?.student) {
      if (cloud.status === "signed-out" && studentRef.current) {
        studentRef.current = null;
        setStudent(null);
      }
      return;
    }
    const current = studentRef.current;
    if (current?.id === identity.uid && current.classroomId === cloud.placement.classroomId) return;
    const module = moduleRef.current;
    const row = savedCampaign(module.id);
    adoptStudent(
      {
        id: identity.uid,
        displayName: identity.displayName,
        classroomId: cloud.placement.classroomId,
        joinCode: cloud.placement.joinCode,
      },
      row ? { moduleId: module.id, ...row } : null,
      module,
      false,
    );
    // adoptStudent reads refs, so it is not a dependency.
  }, [cloud.status, cloud.identity, cloud.placement, autosaveReady, preview]);

  // Moves the student on to a later lesson because their teacher marked the lessons before it (or, at `atEnd`, the
  // last lesson itself) complete. Nothing goes to the class, and this browser keeps the student's own place until
  // they do something in the new lesson (playSave).
  function moveOnByMark(module: Module, target: number, atEnd: boolean, markedLessonId: string) {
    const visible = lessonsFor(module, false);
    const next = visible[target];
    const current = visible.find((item) => item.id === lessonIdRef.current);
    if (!next || !current) return;
    const own = heldRef.current?.save ?? playSave(module, current);
    heldRef.current = { save: own, markedLessonId };
    const fresh = createPartNavigation(next.beats);
    // The marked last lesson opens at its end, finished. None of it is the student's own yet.
    const shown = atEnd ? completeNavigation({ ...fresh, index: next.beats.length - 1 }, next.beats) : fresh;
    earnedRef.current = atEnd ? { lessonId: next.id, parts: earnedParts(fresh) } : null;
    setLessonIndex(target);
    writeCompleted(false);
    frontierRef.current = 0;
    openIndex(shown, next.beats, next.id);
  }

  // Locks the lesson on screen back to what the student passed and opened themselves (its mark was taken back).
  function closeMarkedLesson(module: Module) {
    const earned = earnedRef.current;
    earnedRef.current = null;
    const current = lessonsFor(module, false).find((item) => item.id === earned?.lessonId);
    if (!earned || !current || current.id !== lessonIdRef.current) return;
    const own = earnedNavigation(navRef.current, earned.parts, frontierRef.current, current.beats);
    if (own.index === navRef.current.index) writeNavigation(own);
    else openIndex(own, current.beats, current.id);
  }

  // The screen goes back to what the student did themselves: a mark was taken back (Undo), or the class's place is
  // about to be compared with this browser's. That is what this browser saved, so nothing of theirs is lost.
  function undoTeacherFloor(module: Module) {
    const held = heldRef.current;
    if (!held) {
      closeMarkedLesson(module);
      return;
    }
    if (!restorePlay(held.save, module)) {
      heldRef.current = null;
      earnedRef.current = null;
    }
  }

  // Lets the student past what their teacher marked complete, on screen only. Marks never go into this browser's
  // save or the class's copy: the class view adds them itself, so the teacher's Undo always takes them away.
  function applyTeacherFloor(module: Module, marks: Readonly<Record<string, unknown>>) {
    const visible = lessonsFor(module, false);
    const { lessonIds, moduleMarked } = markedLessons(module.id, marks);
    const floor = teacherFloor(visible, lessonIds, moduleMarked);
    setFloorLessonId(floor?.lessonId ?? null);
    // A mark taken back first gives the screen back to the student's own place, then any marks still there apply.
    const takenBack = markTakenBack(visible, floor, {
      heldBy: heldRef.current?.markedLessonId,
      openedLessonId: earnedRef.current?.lessonId,
    });
    if (takenBack === "restore") undoTeacherFloor(module);
    else if (takenBack === "close") closeMarkedLesson(module);
    const move = floorMove(visible, floor, lessonIdRef.current, completedRef.current);
    if (move.kind === "complete") {
      // Already open, from an earlier look at the marks.
      if (earnedRef.current?.lessonId === lessonIdRef.current) return;
      const current = visible.find((item) => item.id === lessonIdRef.current);
      if (!current) return;
      earnedRef.current = { lessonId: current.id, parts: earnedParts(navRef.current) };
      writeNavigation(completeNavigation(navRef.current, current.beats));
    } else if (move.kind === "open" && floor) {
      moveOnByMark(module, move.lessonIndex, move.atEnd, floor.lessonId);
    }
  }

  // Teacher marks, live: after the class's place is shown (the effect above). Never in preview.
  useEffect(() => {
    if (!cloudEnabled || preview || !autosaveReady) return;
    const signedIn = cloud.status === "signed-in" && student !== null && cloud.identity?.uid === student.id;
    applyTeacherFloor(moduleRef.current, signedIn ? cloud.marks.campaign : NO_CAMPAIGN_MARKS);
    // applyTeacherFloor reads refs, so it is not a dependency.
  }, [cloud.marks, cloud.status, cloud.identity, student, autosaveReady, preview]);

  // The student did something in a lesson a mark moved them to: from now on that lesson is what this browser saves.
  function ownWorkIn(lessonId: string) {
    if (!heldRef.current || lessonId !== lessonIdRef.current) return;
    heldRef.current = null;
    setSaveTick((tick) => tick + 1);
  }

  // The student passed the part on screen. A part only a mark opened becomes theirs too.
  function passPart(beats: Beat[]) {
    const current = navRef.current;
    const earned = earnedRef.current;
    if (earned && earned.lessonId === lessonIdRef.current) {
      earnedRef.current = { lessonId: earned.lessonId, parts: recordEarnedPass(earned.parts, current.index, beats) };
    }
    writeNavigation(recordPass(current, beats));
  }

  // The lesson on screen as the student got through it themselves, while a mark has opened it (else null).
  function ownNavigation(lessonId: string): { nav: PartNavigation; beats: Beat[] } | null {
    const earned = earnedRef.current;
    if (!earned || earned.lessonId !== lessonId || lessonId !== lessonIdRef.current) return null;
    const current = lessonsFor(moduleRef.current, false).find((item) => item.id === lessonId);
    if (!current) return null;
    const nav = earnedNavigation(navRef.current, earned.parts, frontierRef.current, current.beats);
    return { nav, beats: current.beats };
  }

  // Whether the student got to this part themselves. A part only a mark opened isn't their place until they pass
  // it: running or typing code there isn't sent to the class.
  function reachedOnOwn(lessonId: string, index: number): boolean {
    const own = ownNavigation(lessonId);
    return !own || index <= own.nav.unlocked;
  }

  // Whether the student passed this part themselves (a mark counts every part as passed on screen).
  function passedByStudent(index: number): boolean {
    const own = ownNavigation(lessonIdRef.current);
    return (own ? own.nav : navRef.current).passed[index] === true;
  }

  // Whether the student can move on from the part on screen without the mark: Continue then tells the class.
  function canContinueOnOwn(current: Lesson): boolean {
    const earned = earnedRef.current;
    const opened = earned && earned.lessonId === current.id && current.id === lessonIdRef.current;
    return ownsShownPart(navRef.current, opened ? earned.parts : null, frontierRef.current, current.beats);
  }

  async function joinClass(name: string, codeValue: string, module: Module, isPreview: boolean) {
    setJoining(true);
    setJoinError("");
    try {
      const body = isStaticExport
        ? joinClassroomInBrowser(name, codeValue, module.id)
        : await (async () => {
            const response = await fetch("/api/classroom/join", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ displayName: name, joinCode: codeValue, moduleId: module.id }),
            });
            const payload = (await response.json()) as {
              error?: string;
              student?: { id: string; displayName: string; classroomId: string };
              progress?: StoredProgress | null;
            };
            if (!response.ok) {
              return { error: payload.error ?? "Could not join that classroom." };
            }
            return payload;
          })();
      if (!body.student) {
        setJoinError(body.error ?? "Could not join that classroom.");
        return;
      }
      const session = {
        id: body.student.id,
        displayName: body.student.displayName,
        classroomId: body.student.classroomId,
        joinCode: codeValue.trim(),
      };
      if (!browserStorageFrozen()) {
        localStorage.setItem(
          STUDENT_STORAGE_KEY,
          JSON.stringify({ displayName: session.displayName, joinCode: session.joinCode }),
        );
      }
      adoptStudent(session, body.progress ?? null, module, isPreview);
    } catch {
      setJoinError("Could not join that classroom.");
    } finally {
      setJoining(false);
    }
  }

  async function persist(args: {
    status: "in_progress" | "completed";
    lessonId: string;
    beatId: string;
    latestCode: string;
    index: number;
  }) {
    // Not the student's own place (only a teacher's mark opened this part): the class isn't told.
    if (!reachedOnOwn(args.lessonId, args.index)) return;
    if (args.status !== "completed" && args.index < frontierRef.current) return;
    // The frontier moves for guests too, so it is in their save if they join a class later.
    frontierRef.current = Math.max(frontierRef.current, args.index);
    const currentStudent = studentRef.current;
    if (!currentStudent) return;
    ownWorkIn(args.lessonId);
    // A finished lesson stays finished: running its last part again must not tell the class it's back in progress.
    const { status, again } = partStatus(args.status, completedRef.current && args.lessonId === lessonIdRef.current);
    const signature = codeSignature(currentStudent.id, args.lessonId, args.beatId, args.latestCode);
    const committed = await commitProgress(previewRef.current, async () => {
      if (cloudEnabled) {
        // Queued, not sent: the class gets it with the next save, so Continue and Run never wait on the internet.
        queueCampaign(moduleRef.current.id, {
          lessonId: args.lessonId,
          beatId: args.beatId,
          status,
          latestCode: args.latestCode,
        });
        return;
      }
      if (isStaticExport) {
        saveProgressInBrowser({
          studentId: currentStudent.id,
          moduleId: moduleRef.current.id,
          lessonId: args.lessonId,
          beatId: args.beatId,
          status,
          latestCode: args.latestCode,
        });
        return;
      }
      if (again) {
        // The code route keeps the lesson finished. Saving "completed" again would email the teacher again.
        await fetch("/api/progress/code", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            studentId: currentStudent.id,
            moduleId: moduleRef.current.id,
            lessonId: args.lessonId,
            beatId: args.beatId,
            code: args.latestCode,
          }),
        });
        return;
      }
      await fetch("/api/progress", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          studentId: currentStudent.id,
          moduleId: moduleRef.current.id,
          lessonId: args.lessonId,
          beatId: args.beatId,
          status,
          latestCode: args.latestCode,
          preview: previewRef.current,
        }),
      });
    });
    if (committed) lastCodeSyncRef.current = signature;
  }

  function flushSave() {
    const save = pendingSaveRef.current;
    if (!save) return;
    pendingSaveRef.current = null;
    // The page is reloading after this browser's saves were cleared or moved: writing now would put them back.
    if (browserStorageFrozen()) return;
    // When nothing the student did changed since this tab's last write or the save it opened (a teacher's mark came
    // or went, or the page was just reloaded), the save is not written again, but it is still saved.
    const written = writeChangedSave(browserStorage(), save, lastWrittenRef.current);
    if (written !== null) lastWrittenRef.current = written;
    setSaveStatus(written !== null ? "saved" : "failed");
  }

  function flushCode() {
    const pending = pendingCodeRef.current;
    if (!pending) return;
    pendingCodeRef.current = null;
    // The class keeps code for one part per lesson: the furthest. Code from a part left behind would move it back.
    if (pending.index < frontierRef.current) return;
    if (!reachedOnOwn(pending.body.lessonId, pending.index)) return;
    lastCodeSyncRef.current = pending.signature;
    if (cloudEnabled) {
      const { moduleId, lessonId, beatId, code: latestCode } = pending.body;
      const known = savedCampaign(moduleId);
      // Keep a finished lesson finished: this only updates the code the teacher sees.
      const status = known?.lessonId === lessonId && known.status === "completed" ? "completed" : "in_progress";
      queueCampaign(moduleId, { lessonId, beatId, status, latestCode });
      return;
    }
    fetch("/api/progress/code", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(pending.body),
      keepalive: true,
    }).catch(() => {
      if (lastCodeSyncRef.current === pending.signature) lastCodeSyncRef.current = "";
    });
  }

  useEffect(() => {
    if (!autosaveReady || preview || !lesson) return;
    // Built from the refs that `nav` and `lessonCompleted` mirror, without what teacher marks opened (playSave).
    pendingSaveRef.current = playSave(lessonModule, lesson);
    const timer = window.setTimeout(flushSave, AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [autosaveReady, preview, lessonModule, lesson, nav, lessonCompleted, saveTick]);

  useEffect(() => {
    const key = lesson && beat ? `${lesson.id}/${beat.id}` : "";
    if (pendingCodeRef.current && pendingCodeRef.current.key !== key) flushCode();
    if ((isStaticExport && !cloudEnabled) || preview || !student || !lesson || !beat) return;
    // Only the student's own edits are sent; the class already has the part's starting code. Not in a part only a
    // teacher's mark opened, either.
    if (!typedRef.current || nav.index < frontierRef.current || !reachedOnOwn(lesson.id, nav.index)) return;
    const signature = codeSignature(student.id, lesson.id, beat.id, code);
    if (signature === lastCodeSyncRef.current) {
      pendingCodeRef.current = null;
      return;
    }
    pendingCodeRef.current = {
      key,
      index: nav.index,
      signature,
      body: { studentId: student.id, moduleId: lessonModule.id, lessonId: lesson.id, beatId: beat.id, code },
    };
    const timer = window.setTimeout(flushCode, CODE_SYNC_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [preview, student, lessonModule, lesson, beat, nav.index, code]);

  useEffect(() => {
    // Write anything still waiting when the tab closes, the student switches away, or the player unmounts.
    function flushLocal() {
      flushSave();
      flushCode();
    }
    function flushAll() {
      flushLocal();
      // The tab is going away: send the class save now too, with the code just queued in it.
      if (cloudEnabled) void flushCloudSaves();
    }
    function onVisibility() {
      if (document.visibilityState === "hidden") flushAll();
    }
    // When the session sends saves at once (tab hidden, sign-out), the typed code goes too, whichever runs first.
    const stopHook = cloudEnabled ? beforeCloudFlush(flushCode) : () => undefined;
    window.addEventListener("pagehide", flushAll);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stopHook();
      window.removeEventListener("pagehide", flushAll);
      document.removeEventListener("visibilitychange", onVisibility);
      // Leaving for another page of the site: the code is queued and goes with the next timed save.
      flushLocal();
    };
  }, []);

  async function onRun() {
    const currentLesson = lessons[lessonIndex];
    const current = navRef.current;
    const part = currentLesson?.beats[current.index];
    if (!currentLesson || !part || running) return;
    // The screen can move while the code runs (Back or Forward, or a teacher's mark opening or closing parts). The
    // result belongs to the part it ran on: it isn't shown, passed or saved on another one.
    const stillOnPart = () => lessonIdRef.current === currentLesson.id && navRef.current.index === current.index;
    setRunning(true);
    setExplainer(null);
    setFeedback(null);
    setFailedChecks([]);
    const source = await formatPart("run", current.index, codeRef.current, currentLesson.id);
    if (!stillOnPart()) {
      setRunning(false);
      return;
    }
    endLiveSession();
    const setup = activitySetup(part.activity, passedCodeRef.current);
    try {
      const result = await pythonAdapter.run({
        code: source,
        checks: part.activity?.checks ?? [],
        setup,
      });
      if (!stillOnPart()) return;
      const printed = [result.stdout, result.stderr].filter((chunk) => chunk.trim().length > 0).join("");
      setOutput(printed);
      if (!result.ok) setExplainer(pythonAdapter.explain(result.traceback));
      const grade = gradeRun(part, result);
      setFeedback(grade.feedback);
      setFailedChecks(grade.failedChecks);
      const key = `${currentLesson.id}/${part.id}`;
      if (part.activity && grade.canContinue) {
        rememberPassedCode(part.id, source);
        if (passesOnGoal(part)) {
          setChecksPassed((previous) => ({ ...previous, [key]: true }));
        } else {
          passPart(currentLesson.beats);
        }
        if (part.skillCheck || part.board?.casting) await startLiveSession(key, setup, source);
        if (part.board?.casting) {
          // A fresh session starts everyone at full starting mana, so the board starts over too.
          setScript((previous) => ({ token: (previous?.token ?? 0) + 1, moves: [] }));
        }
      }
      if (part.partyPanel) {
        const mana = gameEvents(result.stageEvents).filter((event): event is ManaEvent => event.type === "mana");
        setManaScript((previous) => ({ token: (previous?.token ?? 0) + 1, events: mana }));
      }
      setTheater((previous) => {
        const next = nextTheaterState(part, result.stageEvents);
        return { ...next, flareToken: previous.flareToken + next.flareToken };
      });
      const moves = stageMoves(result.stageEvents);
      if (part.board && moves.length > 0) {
        setScript((previous) => ({ token: (previous?.token ?? 0) + 1, moves }));
      }
      const spoken = conversationEvents(result.stageEvents);
      if (part.conversation && spoken.length > 0) {
        setConversationScript((previous) => ({ token: (previous?.token ?? 0) + 1, events: spoken }));
        const lastPrompt = spoken.filter((event) => event.type === "prompt").at(-1);
        if (lastPrompt?.type === "prompt") rememberPrompt(part.id, lastPrompt.text);
      }
      if (!stillOnPart()) return;
      await persist({
        status: "in_progress",
        lessonId: currentLesson.id,
        beatId: part.id,
        latestCode: source,
        index: current.index,
      });
    } catch (error) {
      explainFailure(error);
    } finally {
      setRunning(false);
    }
  }

  function onPartGoal() {
    const currentLesson = lessons[lessonIndex];
    const current = navRef.current;
    const part = currentLesson?.beats[current.index];
    // A part a mark counts as passed still passes for the student when they reach the goal themselves.
    if (!currentLesson || !part || !passesOnGoal(part) || passedByStudent(current.index)) return;
    // The mark opens what the part's code would (the board's unlocks): a goal reached only with those isn't a pass.
    const openedByMark = ownNavigation(currentLesson.id) !== null;
    if (openedByMark && part.activity && checksPassed[`${currentLesson.id}/${part.id}`] !== true) return;
    passPart(currentLesson.beats);
    void persist({
      status: "in_progress",
      lessonId: currentLesson.id,
      beatId: part.id,
      latestCode: codeRef.current,
      index: current.index,
    });
  }

  function onBack() {
    if (!lesson) return;
    const next = goBack(navRef.current);
    if (next === navRef.current) return;
    openIndex(next, lesson.beats, lesson.id);
  }

  function onForward() {
    if (!lesson) return;
    const next = goForward(navRef.current, lesson.beats);
    if (next === navRef.current) return;
    openIndex(next, lesson.beats, lesson.id);
  }

  async function onContinue() {
    if (!lesson || !beat) return;
    if (requiresPass(beat) && navRef.current.passed[navRef.current.index] !== true) return;
    // Moving on from a part only the teacher's mark opened is like going Forward: the class isn't told.
    const own = canContinueOnOwn(lesson);
    const nextIndex = navRef.current.index + 1;
    if (nextIndex < lesson.beats.length) {
      const next = goForward(navRef.current, lesson.beats);
      const latestCode = next.code[next.index] ?? "";
      if (own) {
        await persist({
          status: "in_progress",
          lessonId: lesson.id,
          beatId: lesson.beats[next.index].id,
          latestCode,
          index: next.index,
        });
      }
      openIndex(next, lesson.beats, lesson.id);
      return;
    }
    if (!own) {
      // The end of a lesson that only the mark finished: the next lesson opens, as the student's own from its start.
      if (lessonIndex + 1 < lessons.length) moveOnByMark(lessonModule, lessonIndex + 1, false, lesson.id);
      return;
    }
    // A lesson the student already finished: the class knows. Saving "completed" again would email the teacher again.
    if (!completedRef.current) {
      writeCompleted(true);
      await persist({
        status: "completed",
        lessonId: lesson.id,
        beatId: beat.id,
        latestCode: codeRef.current,
        index: navRef.current.index,
      });
    }
    const nextLessonIndex = lessonIndex + 1;
    if (nextLessonIndex < lessons.length) {
      const nextLesson = lessons[nextLessonIndex];
      earnedRef.current = null;
      setLessonIndex(nextLessonIndex);
      writeCompleted(false);
      frontierRef.current = 0;
      openIndex(createPartNavigation(nextLesson.beats), nextLesson.beats, nextLesson.id);
      await persist({
        status: "in_progress",
        lessonId: nextLesson.id,
        beatId: nextLesson.beats[0].id,
        latestCode: navRef.current.code[0] ?? "",
        index: 0,
      });
    }
  }

  if (!lesson || !beat) {
    return (
      <main className="column">
        <p>This module has no published lesson yet.</p>
      </main>
    );
  }

  return (
    <main className="column">
      {preview ? (
        <p className="banner" data-testid="preview-banner">
          Preview. This pass is not saved to a classroom.
        </p>
      ) : null}
      {shownCompleted && atEnd ? (
        <p className="banner" data-testid="lesson-complete">
          The lesson is complete.
        </p>
      ) : null}
      {markedOnScreen && !lessonCompleted ? (
        <p className="banner" data-testid="teacher-marked" role="note">
          Marked complete by your teacher. You can still do it for practice.
        </p>
      ) : null}
      {resumed && !preview ? (
        <p className="banner" data-testid="resumed">
          Welcome back! You are right where you left off.
        </p>
      ) : null}
      <section className="join-bar" aria-label="Classroom">
        {isStaticExport && !cloudEnabled ? (
          <p className="local-note">This class stays in this browser. It does not sync to other computers.</p>
        ) : null}
        {cloudEnabled ? (
          <p data-testid="join-status">
            {student
              ? student.classroomId
                ? `Saving to your class as ${student.displayName}.`
                : `Signed in as ${student.displayName}. Enter your class join code at the top of the page.`
              : "Sign in at the top of the page so your progress saves to your class."}
          </p>
        ) : student ? (
          <p data-testid="join-status">Joined as {student.displayName}</p>
        ) : (
          <form
            data-testid="join-form"
            onSubmit={(event) => {
              event.preventDefault();
              previewRef.current = preview;
              void joinClass(displayName, joinCode, lessonModule, preview);
            }}
          >
            <label>
              Display name
              <input
                aria-label="Display name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
              />
            </label>
            <label>
              Join code
              <input
                aria-label="Join code"
                value={joinCode}
                onChange={(event) => setJoinCode(event.target.value)}
              />
            </label>
            <button type="submit" disabled={joining}>
              {joining ? "Joining…" : "Join class"}
            </button>
          </form>
        )}
        {joinError ? (
          <p className="join-error" data-testid="join-error" role="alert">
            {joinError}
          </p>
        ) : null}
        {preview ? null : (
          <p className="local-note autosave-status" data-testid="autosave-status" role="status">
            {saveStatus === "failed"
              ? "This browser would not save your progress. Keep this tab open until you finish."
              : saveStatus === "saved"
                ? "Progress saved on this computer."
                : "Your progress saves automatically."}
          </p>
        )}
      </section>

      <Theater
        scene={beat.scene}
        caption={theater.caption}
        flareToken={theater.flareToken}
        focusedImageId={theater.focusedImageId}
        stage={
          beat.board ? (
            <GameBoard
              key={`${lesson.id}/${beat.id}`}
              board={beat.board}
              features={partFeatures}
              script={script}
              autoFocus={!showsEditor(beat)}
              compact={showsEditor(beat)}
              lockedHint={
                beat.activity?.unlocks
                  ? { features: beat.activity.unlocks, text: "Finish the code below and press Run." }
                  : null
              }
              onGoal={onPartGoal}
              onCast={
                beat.board.casting
                  ? (index) => castFor(index, beat.board?.casting?.spell ?? "")
                  : undefined
              }
            />
          ) : beat.conversation ? (
            <ConversationScene
              key={`${lesson.id}/${beat.id}`}
              images={beat.scene.images}
              conversation={beat.conversation}
              prompt={prompts[beat.conversation.promptFrom ?? beat.id] ?? ""}
              script={conversationScript}
              canChoose={partFeatures.includes("dialogue")}
            />
          ) : beat.skillCheck ? (
            <SkillCheckScene
              key={`${lesson.id}/${beat.id}`}
              image={beat.scene.images[0]}
              skillCheck={beat.skillCheck}
              canRoll={unlocked}
              opened={partPassed}
              onRoll={rollSkill}
              onOpened={onPartGoal}
            />
          ) : beat.spellBook ? (
            <SpellBookScene
              key={`${lesson.id}/${beat.id}`}
              image={beat.scene.images[0]}
              spellBook={beat.spellBook}
              inked={partPassed}
            />
          ) : beat.partyPanel ? (
            <PartyPanelScene
              key={`${lesson.id}/${beat.id}`}
              image={beat.scene.images[0]}
              panel={beat.partyPanel}
              script={manaScript}
              passed={partPassed}
            />
          ) : undefined
        }
      />

      <section className="instructions" data-testid="instructions">
        <h1>{lesson.title}</h1>
        <div className="part-nav">
          <button type="button" data-testid="back" onClick={onBack} disabled={!canGoBack(nav)}>
            Back
          </button>
          <p className="part-count" data-testid="part-label">
            {partLabel(nav.index, lesson.beats.length)}
          </p>
          <button
            type="button"
            data-testid="forward"
            onClick={onForward}
            disabled={!canGoForward(nav, lesson.beats.length)}
          >
            Forward
          </button>
        </div>
        <Instructions text={beat.instructions} />
      </section>

      {showsEditor(beat) ? (
        <section className="code-panel">
          <ConsolePanel
            output={output}
            explainer={explainer}
            feedback={feedback}
            failedChecks={failedChecks}
          />
          <div className="toolbar">
            <button
              type="button"
              data-testid="run"
              onClick={() => void onRun()}
              disabled={!pythonReady || running}
            >
              {running ? "Running…" : pythonReady ? "Run" : "Loading Python…"}
            </button>
            <span data-testid="python-status" className="python-status">
              {pythonReady ? "Python is ready" : "Python is loading"}
            </span>
            {solutionShown ? (
              <button
                type="button"
                className="show-solution"
                data-testid="show-solution"
                onClick={() => {
                  setConfirmingReset(false);
                  setConfirmingSolution(true);
                }}
                disabled={running}
              >
                Show solution
              </button>
            ) : null}
            <button
              type="button"
              className="reset-code"
              data-testid="reset-code"
              onClick={() => {
                setConfirmingSolution(false);
                setConfirmingReset(true);
              }}
              disabled={running}
            >
              Reset code
            </button>
          </div>
          {confirmingReset ? (
            <div className="reset-confirm" role="alertdialog" aria-label="Reset code">
              <p>Replace your code with this part&apos;s starting code?</p>
              <button type="button" data-testid="reset-confirm" onClick={resetCode}>
                Yes, reset
              </button>
              <button
                type="button"
                className="reset-cancel"
                data-testid="reset-cancel"
                onClick={() => setConfirmingReset(false)}
              >
                Cancel
              </button>
            </div>
          ) : null}
          {confirmingSolution ? (
            <div className="reset-confirm" role="alertdialog" aria-label="Show solution">
              <p>Replace your code with a finished solution? You can read it, then press Run.</p>
              <button type="button" data-testid="solution-confirm" onClick={showSolution}>
                Yes, show it
              </button>
              <button
                type="button"
                className="reset-cancel"
                data-testid="solution-cancel"
                onClick={() => setConfirmingSolution(false)}
              >
                Cancel
              </button>
            </div>
          ) : null}
          <PythonEditor code={code} onChange={onCodeChange} onBlur={onEditorBlur} />
        </section>
      ) : null}

      {continueUnlocked ? (
        <button type="button" className="continue" data-testid="continue" onClick={() => void onContinue()}>
          Continue
        </button>
      ) : null}
    </main>
  );
}
