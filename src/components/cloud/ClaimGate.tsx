"use client";

import type { ReactNode } from "react";
import { useCloud } from "../../lib/cloud/session";

/**
 * The page under the account strip. While a student hasn't said whether this computer's saved work is theirs, the
 * page waits for the answer. Work done in the meantime would be saved in with that work, and "No, it isn't mine"
 * would then set the student's own new work aside with it.
 */
export function ClaimGate({ children }: { children: ReactNode }) {
  const cloud = useCloud();
  return (
    <div className="claim-gate" inert={cloud.status === "claim"} data-testid="claim-gate">
      {children}
    </div>
  );
}
