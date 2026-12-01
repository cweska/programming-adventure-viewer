"use client";

import Link from "next/link";
import { useState } from "react";
import { cloudConfig, cloudEnabled } from "../../lib/cloud/config";
import { joinWithCode, signInGoogle, signInUsername, signOut, useCloud } from "../../lib/cloud/session";

/** The sign-in strip under the site header. Renders nothing on a site built without Firebase settings. */
export function AccountBar() {
  const cloud = useCloud();
  const [open, setOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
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
    if (!message) {
      setOpen(false);
      setPassword("");
    }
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
        {open ? (
          <div className="account-signin">
            <button type="button" disabled={busy} onClick={() => void run(signInGoogle)} data-testid="signin-google">
              Sign in with your school Google account
            </button>
            <p className="account-or">or use the username and password from your teacher</p>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void run(() => signInUsername(username, password));
              }}
            >
              <label>
                Username
                <input
                  aria-label="Username"
                  autoComplete="username"
                  autoCapitalize="none"
                  value={username}
                  onChange={(event) => setUsername(event.target.value)}
                />
              </label>
              <label>
                Password
                <input
                  aria-label="Password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
              </label>
              <button type="submit" disabled={busy}>
                {busy ? "Signing in…" : "Sign in"}
              </button>
              <button type="button" className="account-quiet" onClick={() => setOpen(false)}>
                Not now
              </button>
            </form>
          </div>
        ) : (
          <p className="account-line">
            <span>Sign in so your progress saves to your class.</span>
            <button type="button" onClick={() => setOpen(true)} data-testid="signin-open">
              Sign in
            </button>
          </p>
        )}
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
      {identity && !identity.student && !identity.teacher && cloudConfig?.schoolDomain ? (
        <p className="local-note">Use an account that ends in @{cloudConfig.schoolDomain}.</p>
      ) : null}
    </section>
  );
}
