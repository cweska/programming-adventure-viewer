"use client";

import Link from "next/link";
import { useState } from "react";
import { cloudEnabled, SCHOOL_DOMAIN } from "../../lib/cloud/config";
import { joinWithCode, signInGoogle, signOut, useCloud, type CloudState } from "../../lib/cloud/session";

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

/** The sign-in strip under the site header. Renders nothing on a site built without Firebase settings. */
export function AccountBar() {
  const cloud = useCloud();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [leaving, setLeaving] = useState(false);
  /** Sign out found work the class doesn't have yet: offer "Sign out anyway". */
  const [unsaved, setUnsaved] = useState(false);

  // The save got through after all, so the sign-out warning no longer holds.
  if (unsaved && cloud.sync === "saved") {
    setUnsaved(false);
    setError("");
  }

  if (!cloudEnabled || cloud.status === "off") return null;

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError("");
    setUnsaved(false);
    const message = await action();
    setBusy(false);
    setError(message);
  }

  async function leave(anyway: boolean) {
    setBusy(true);
    setLeaving(true);
    setError("");
    setUnsaved(false);
    const result = await signOut(anyway);
    setBusy(false);
    setLeaving(false);
    setError(result.message);
    setUnsaved(result.unsaved);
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
  const saving = identity?.student ? syncText(cloud.sync, cloud.savedAt) : "";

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
      {identity?.student && !cloud.placement.classroomId ? (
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
