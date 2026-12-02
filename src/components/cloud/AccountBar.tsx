"use client";

import Link from "next/link";
import { useState } from "react";
import { cloudEnabled, SCHOOL_DOMAIN } from "../../lib/cloud/config";
import { joinWithCode, signInGoogle, signOut, useCloud } from "../../lib/cloud/session";

/** The sign-in strip under the site header. Renders nothing on a site built without Firebase settings. */
export function AccountBar() {
  const cloud = useCloud();
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!cloudEnabled || cloud.status === "off") return null;

  async function run(action: () => Promise<string>) {
    setBusy(true);
    setError("");
    const message = await action();
    setBusy(false);
    setError(message);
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
  const saving =
    cloud.sync === "saving"
      ? "Saving…"
      : cloud.sync === "failed"
        ? "Not saved to your class yet. It will try again."
        : cloud.sync === "saved"
          ? "Saved to your class."
          : "";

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
        <button type="button" className="account-quiet" onClick={() => void signOut()} data-testid="signout">
          Sign out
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
            {busy ? "Joining…" : "Join class"}
          </button>
        </form>
      ) : null}
      {error || cloud.notice ? (
        <p className="join-error" role="alert">
          {error || cloud.notice}
        </p>
      ) : null}
      {identity && !identity.student && !identity.teacher && SCHOOL_DOMAIN ? (
        <p className="local-note">Use an account that ends in @{SCHOOL_DOMAIN}.</p>
      ) : null}
    </section>
  );
}
