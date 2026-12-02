"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import type { UnitName } from "../../lib/course/progress-summary";
import { cloudEnabled, SCHOOL_DOMAIN } from "../../lib/cloud/config";
import {
  addProgressFile,
  answerClaim,
  downloadProgress,
  joinWithCode,
  provideOutlines,
  signInGoogle,
  signOut,
  useCloud,
  type CloudState,
} from "../../lib/cloud/session";
import type { CampaignModuleOutline } from "../../lib/lesson/position";

/** What the student sees about their class saves. */
function syncText(sync: CloudState["sync"], savedAt: number | undefined): string {
  switch (sync) {
    case "off":
      return "";
    case "saving":
      return "Saving…";
    case "failed":
      return "Not saved to your class yet. It will try again.";
    case "saved": {
      if (savedAt === undefined) return "Your work saves to your class every 40 seconds.";
      const time = new Date(savedAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      return `Saved to your class at ${time}.`;
    }
    default:
      return "Your work saves to your class every 40 seconds.";
  }
}

/** The question about saved work nobody has claimed, in a sentence. */
function claimSentence(claim: NonNullable<CloudState["claim"]>): string {
  return claim.kind === "local"
    ? `This computer has saved work from before you signed in: ${claim.text}. Is it yours?`
    : `Someone set aside saved work on this computer: ${claim.text}. Is it yours?`;
}

type Props = {
  /** The campaign's modules (published lessons, part ids only), for reading this browser's saves. */
  campaign: CampaignModuleOutline[];
  /** Intro to Python's units, for saying which units saved work is in. */
  units: UnitName[];
};

/**
 * The sign-in strip under the site header. On a site built without Firebase settings it is only a quiet button for
 * downloading a copy of this browser's progress.
 */
export function AccountBar({ campaign, units }: Props) {
  // The sign-in reads this browser's saves with these, and waits until they are here.
  provideOutlines(campaign, units);
  const cloud = useCloud();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** Sign out found work the class doesn't have yet: offer "Sign out anyway". */
  const [unsaved, setUnsaved] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  // The save got through after all, so the sign-out warning no longer holds.
  if (unsaved && cloud.sync === "saved") {
    setUnsaved(false);
    setError("");
  }

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError("");
    setUnsaved(false);
    let message = "";
    try {
      message = await action();
    } catch {
      // Most likely a part of the site that didn't download. The buttons must still work afterwards.
      message = "Something went wrong. Reload the page, then try again.";
    } finally {
      setBusy(false);
    }
    setError(message);
  }

  async function leave(anyway: boolean) {
    setBusy(true);
    setLeaving(true);
    setError("");
    setUnsaved(false);
    let result = { message: "Sign-out didn't work. Try again.", unsaved: false };
    try {
      result = await signOut(anyway);
    } finally {
      setBusy(false);
      setLeaving(false);
    }
    setError(result.message);
    setUnsaved(result.unsaved);
  }

  async function addFile(file: File) {
    let text: string;
    try {
      text = await file.text();
    } catch {
      setError("That file couldn't be read. Try again.");
      return;
    }
    await run(() => addProgressFile(text, (question) => window.confirm(question)));
  }

  const downloadButton = (label: string) => (
    <button
      type="button"
      className="account-quiet"
      disabled={busy}
      onClick={() => void run(downloadProgress)}
      data-testid="download-progress"
    >
      {label}
    </button>
  );

  if (!cloudEnabled || cloud.status === "off") {
    return (
      <section className="account-bar account-bar-local" aria-label="Your progress">
        <p className="account-line">{downloadButton("Download a copy of my progress")}</p>
        {error ? (
          <p className="join-error" role="alert">
            {error}
          </p>
        ) : null}
      </section>
    );
  }

  if (cloud.status === "loading") {
    return (
      <section className="account-bar" aria-label="Class account" data-testid="account-bar">
        <p className="account-line">Checking your sign-in…</p>
      </section>
    );
  }

  if (cloud.status === "signed-out") {
    return (
      <section className="account-bar" aria-label="Class account" data-testid="account-bar">
        <p className="account-line">
          <span>Sign in with your school Google account so your progress saves to your class.</span>
          <button type="button" disabled={busy} onClick={() => void run(signInGoogle)} data-testid="signin-google">
            Sign in with Google
          </button>
          {downloadButton("Download my progress")}
        </p>
        {error || cloud.notice ? (
          <p className="join-error" role="alert">
            {error || cloud.notice}
          </p>
        ) : null}
      </section>
    );
  }

  const identity = cloud.identity;
  const claim = cloud.status === "claim" ? cloud.claim : null;
  const saving = identity?.student && !claim ? syncText(cloud.sync, cloud.savedAt) : "";
  const student = identity?.student === true && cloud.status === "signed-in";
  // Only once this browser's saved work is known to be theirs: until then it may be someone else's.
  const ownWork = student && cloud.sync !== "off";

  return (
    <section className="account-bar" aria-label="Class account" data-testid="account-bar">
      <p className="account-line">
        <span data-testid="account-name">
          Signed in as <strong>{identity?.displayName}</strong>
          {cloud.placement.classroomName ? <> · {cloud.placement.classroomName}</> : null}
        </span>
        {saving ? (
          <span className="account-sync" role="status">
            {saving}
          </span>
        ) : null}
        {identity?.teacher ? <Link href="/teacher">Teacher view</Link> : null}
        <button
          type="button"
          className="account-quiet"
          disabled={busy}
          onClick={() => void leave(false)}
          data-testid="signout"
        >
          {leaving ? "Signing out…" : "Sign out"}
        </button>
      </p>
      {claim ? (
        <div
          className="account-claim"
          role="region"
          aria-label="Saved work on this computer"
          data-testid="claim-prompt"
        >
          <p>{claimSentence(claim)}</p>
          <p className="account-line">
            <button
              type="button"
              disabled={busy}
              onClick={() => void run(() => answerClaim(true))}
              data-testid="claim-yes"
            >
              Yes, add it to my account
            </button>
            <button
              type="button"
              className="account-quiet"
              disabled={busy}
              onClick={() => void run(() => answerClaim(false))}
              data-testid="claim-no"
            >
              No, it isn&apos;t mine
            </button>
          </p>
        </div>
      ) : null}
      {student && !cloud.placement.classroomId ? (
        <form
          className="account-join"
          onSubmit={(event) => {
            event.preventDefault();
            void run(() => joinWithCode(code));
          }}
        >
          <label>
            Class join code (from your teacher)
            <input aria-label="Class join code" value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
          <button type="submit" disabled={busy}>
            {busy && !leaving ? "Joining…" : "Join class"}
          </button>
        </form>
      ) : null}
      {ownWork ? (
        <details className="account-file" data-testid="progress-file">
          <summary>Your progress</summary>
          <p className="account-line">
            {downloadButton("Download my progress")}
            <button
              type="button"
              className="account-quiet"
              disabled={busy}
              onClick={() => fileInput.current?.click()}
              data-testid="upload-progress"
            >
              Add progress from a file
            </button>
            <input
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              hidden
              data-testid="upload-progress-input"
              onChange={(event) => {
                const file = event.target.files?.[0];
                // The same file can be picked again later.
                event.target.value = "";
                if (file) void addFile(file);
              }}
            />
          </p>
        </details>
      ) : null}
      {error || cloud.notice ? (
        <p className="join-error" role="alert">
          {error || cloud.notice}
          {unsaved && error ? (
            <>
              {" "}
              <button
                type="button"
                className="account-quiet"
                disabled={busy}
                onClick={() => void leave(true)}
                data-testid="signout-anyway"
              >
                Sign out anyway
              </button>
            </>
          ) : null}
        </p>
      ) : null}
      {identity && !identity.student && !identity.teacher && SCHOOL_DOMAIN ? (
        <p className="local-note">Use an account that ends in @{SCHOOL_DOMAIN}.</p>
      ) : null}
    </section>
  );
}
