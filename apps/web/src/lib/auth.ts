import { setStaffSessionGuard } from "@harly/auth/session-guard";

import { evaluateSessionPolicy } from "@/server/security/session-policy";

// The second place the workspace policy is applied, inside the auth endpoints;
// proxy.ts is the first.
setStaffSessionGuard(({ policy, ...input }) =>
  evaluateSessionPolicy({
    ...input,
    waiveSetup: policy === "setup",
    everyWorkspace: policy === "every-workspace",
  }),
);

export { auth } from "@harly/auth/server";
