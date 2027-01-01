import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { staffSessionPolicy, STAFF_OR_PORTAL_PATHS } from "@/lib/proxy-routes";

/**
 * Every route handler and how it knows who is calling. A new route fails this
 * test until it is listed here; anything not under "staff" must also be named
 * in lib/proxy-routes, or the workspace security policy applies to it.
 */
const INVENTORY = {
  // Acts with the staff session: the full workspace security policy.
  staff: `
    (dashboard)/dashboard/candidates/import/[runId]/results.csv
    (fullscreen)/dashboard/review/card
    api/ai/chat
    api/applications/resume/presign
    api/candidates/[candidateId]/access-export
    api/documents/[documentId]
    api/documents/[documentId]/evidence
    api/documents/[documentId]/evidence/[artifactId]
    api/documents/[documentId]/versions/[versionNumber]
    api/documents/presign
    api/health/integrations
    api/inbound-email/attachments/[messageId]/[index]
    api/integrations/google/callback
    api/integrations/google/install
    api/integrations/openrouter/callback
    api/integrations/openrouter/install
    api/integrations/outlook/callback
    api/integrations/outlook/install
    api/integrations/slack/callback
    api/integrations/slack/install
    api/integrations/zoom/callback
    api/integrations/zoom/install
    api/logo/convert
    api/mailbox/attachments/[attachmentId]
    api/notifications
    api/offers/[offerId]/letter
    api/realtime
    api/reports/advanced
    api/reports/schedules
    api/security/audit-logs/export
    api/security/consent-report
    api/storage/image/normalize
    api/storage/presign
    oauth/consent/decision
    uploads/[...key]
  `,
  // Staff or candidate portal session.
  staffOrPortal: `
    api/storage/file
  `,
  // Staff session, to satisfy the setup rules: IP, domain and session rules only.
  staffSetup: `
    api/passkey/authenticate
    api/passkey/register
  `,
  // Sign-in, sign-out, account recovery and first-run setup. Workspace
  // administration under api/auth is covered by path.
  account: `
    api/auth/[...all]
    api/auth/session
    api/demo/enter
    api/passkey/login
    api/setup/claim
    api/setup/complete
    api/workspaces/check-slug
  `,
  portal: `
    api/portal/auth
    api/portal/auth/callback/github
    api/portal/auth/callback/google
    api/portal/auth/callback/linkedin
    api/portal/auth/magic
    api/portal/documents/presign
    api/portal/offers/[offerId]/evidence
    api/portal/offers/[offerId]/fields
    api/portal/offers/[offerId]/letter
    api/portal/passkey/login
    api/portal/passkey/register
    api/portal/privacy/export
    api/portal/storage/presign
    api/portal/storage/resume
  `,
  // REST API key.
  apiKey: `
    api/v1/activity-events
    api/v1/api-keys
    api/v1/api-keys/[id]
    api/v1/api-keys/[id]/rotate
    api/v1/applications
    api/v1/applications/[id]
    api/v1/applications/[id]/answers
    api/v1/applications/[id]/candidate-email/cancel
    api/v1/applications/[id]/follow-up
    api/v1/applications/[id]/hire
    api/v1/applications/[id]/move
    api/v1/applications/[id]/reject
    api/v1/applications/bulk
    api/v1/automations
    api/v1/automations/[id]
    api/v1/automations/[id]/dry-run
    api/v1/automations/[id]/duplicate
    api/v1/automations/[id]/export
    api/v1/automations/[id]/owner
    api/v1/automations/[id]/runs
    api/v1/automations/[id]/runs/[runId]
    api/v1/automations/[id]/runs/[runId]/cancel
    api/v1/automations/[id]/runs/[runId]/retry
    api/v1/automations/[id]/versions
    api/v1/automations/[id]/versions/compare
    api/v1/automations/[id]/why-not
    api/v1/automations/import
    api/v1/automations/runs
    api/v1/automations/runs/acknowledge
    api/v1/automations/runs/retry
    api/v1/candidate-requests
    api/v1/candidate-requests/[id]/decision
    api/v1/candidate-survey/summary
    api/v1/candidates
    api/v1/candidates/[id]
    api/v1/candidates/[id]/communications
    api/v1/candidates/[id]/files
    api/v1/candidates/[id]/files/[fileId]/content
    api/v1/candidates/[id]/notes
    api/v1/candidates/[id]/tags
    api/v1/candidates/[id]/tags/[tagId]
    api/v1/file-downloads
    api/v1/interview-invitations
    api/v1/interview-invitations/[id]
    api/v1/interview-invitations/[id]/extend
    api/v1/interview-invitations/[id]/resend
    api/v1/interview-invitations/[id]/revoke
    api/v1/interview-slots
    api/v1/imports
    api/v1/imports/[id]
    api/v1/applications/[id]/evaluation
    api/v1/feedback-requests/[id]/remind
    api/v1/feedback-requests
    api/v1/applications/[id]/decisions
    api/v1/interview-templates
    api/v1/interview-templates/[id]
    api/v1/interviews
    api/v1/interviews/[id]
    api/v1/interviews/[id]/cancel
    api/v1/interviews/[id]/complete
    api/v1/jobs
    api/v1/jobs/[id]
    api/v1/jobs/[id]/close
    api/v1/jobs/[id]/criteria
    api/v1/jobs/[id]/criteria/draft
    api/v1/jobs/[id]/criteria/publish
    api/v1/jobs/[id]/email-policy
    api/v1/jobs/[id]/hiring-team
    api/v1/jobs/[id]/hiring-team/[userId]
    api/v1/jobs/[id]/publish
    api/v1/jobs/[id]/stages
    api/v1/jobs/[id]/stages/[stageId]
    api/v1/jobs/[id]/stages/[stageId]/archive
    api/v1/jobs/[id]/stages/[stageId]/email-policy
    api/v1/jobs/[id]/stages/[stageId]/team-notice
    api/v1/jobs/[id]/stages/reorder
    api/v1/jobs/[id]/team-notices
    api/v1/me
    api/v1/members
    api/v1/offers
    api/v1/offers/[id]
    api/v1/offers/[id]/approval
    api/v1/offers/[id]/approval/decision
    api/v1/offers/[id]/deadline
    api/v1/offers/[id]/decision
    api/v1/offers/[id]/send
    api/v1/offers/[id]/withdraw
    api/v1/openapi.json
    api/v1/pool-entries
    api/v1/pool-entries/[id]
    api/v1/pool-entries/[id]/assign
    api/v1/rejection-reasons
    api/v1/scorecards
    api/v1/tasks
    api/v1/tasks/[id]
    api/v1/webhooks
    api/v1/webhooks/[id]
    api/v1/webhooks/[id]/deliveries
    api/v1/webhooks/[id]/deliveries/[deliveryId]/attempts
    api/v1/webhooks/[id]/deliveries/[deliveryId]/replay
    api/v1/webhooks/[id]/replay
    api/v1/webhooks/[id]/test
    api/v1/webhooks/events
  `,
  // A bearer token of its own: MCP and OAuth clients, SCIM, updater, metrics.
  bearer: `
    api/metrics
    api/scim/v2.0/[workspaceId]/ResourceTypes
    api/scim/v2.0/[workspaceId]/Schemas
    api/scim/v2.0/[workspaceId]/ServiceProviderConfig
    api/scim/v2.0/[workspaceId]/Users
    api/scim/v2.0/[workspaceId]/Users/[userId]
    api/updater/claim
    api/updater/report
    mcp
    oauth/register
    oauth/revoke
    oauth/token
  `,
  // A signed or single-purpose link.
  signedLink: `
    api/native-sign/[token]
    api/native-sign/[token]/copy
    api/native-sign/[token]/decline
    api/native-sign/[token]/document
    api/native-sign/[token]/fields
    api/native-sign/[token]/submit
    api/portal/auth/link
    api/public/job-alerts/unsubscribe
    api/storage/upload
  `,
  // Signature or secret of a provider.
  webhook: `
    api/integrations/docuseal/webhook
    api/webhooks/automations/[endpointId]/[token]
    api/webhooks/cal
    api/webhooks/email-events/[provider]
    api/webhooks/email-unsubscribe
    api/webhooks/email/[provider]
  `,
  cron: `
    api/cron/automations
    api/cron/bulk-operations
    api/cron/candidate-care
    api/cron/candidate-deletions
    api/cron/candidate-reconciliation
    api/cron/demo-reset
    api/cron/document-expiry
    api/cron/domain-events
    api/cron/email-outbox
    api/cron/esign-reconciliation
    api/cron/esign-reminders
    api/cron/evaluation-jobs
    api/cron/imports
    api/cron/interview-reminders
    api/cron/interview-sync
    api/cron/job-expiry
    api/cron/mail-reconciliation
    api/cron/mailbox-sync
    api/cron/offer-deadlines
    api/cron/resume-reading
    api/cron/retention-enforcement
    api/cron/scheduled-reports
    api/cron/task-reminders
    api/cron/team-digests
    api/cron/webhooks/dispatch
  `,
  // Anyone: health, public career API and assets. oauth/authorize only
  // validates the request and hands over to sign-in or the consent page.
  public: `
    api/health
    api/health/live
    api/health/ready
    api/pdfjs/[asset]
    api/public/v1/image/normalize
    api/public/v1/image/presign
    (public)/board/[workspaceSlug]/feed.xml
    (public)/jobs.xml
    api/public/v1/jobs
    api/public/v1/jobs/[slug]
    api/public/v1/jobs/[slug]/applications
    api/public/v1/resume/presign
    api/storage/image
    oauth/authorize
    .well-known/oauth-authorization-server
    .well-known/oauth-authorization-server/mcp
    .well-known/oauth-protected-resource
    .well-known/oauth-protected-resource/mcp
    .well-known/openid-configuration
    .well-known/openid-configuration/mcp
    docs/api
    embed/widget.js
  `,
} as const;

/**
 * Server code outside route handlers that reads the staff session itself. Each
 * either serves only the member's own account or a sign-in step; anything that
 * reaches workspace data must go through features/workspaces/context.
 */
const DIRECT_SESSION_READERS = `
  app/(onboarding)/onboarding/page.tsx
  app/change-password/page.tsx
  app/invite/[invitationId]/page.tsx
  app/join/[token]/page.tsx
  app/no-workspace/page.tsx
  app/setup-2fa/page.tsx
  features/onboarding/actions.ts
  features/onboarding/root-route.ts
  features/security/actions.ts
  features/security/session-actions.ts
  features/workspaces/actions.ts
  features/workspaces/context.ts
  proxy.ts
`;

const src = path.resolve(__dirname, "..");
const lines = (block: string) => block.split("\n").map((line) => line.trim()).filter(Boolean);
const files = readdirSync(src, { recursive: true, encoding: "utf8" })
  .map((file) => file.split(path.sep).join("/"))
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file));

/** `api/documents/[documentId]` as a request path the proxy would see. */
const requestPath = (route: string) =>
  // Route groups are folders, not part of the address.
  `/${route.replace(/\([^)]+\)\//g, "")}`.replace("[...key]", "workspaces/ws/documents/file.pdf").replace(/\[[^\]]+\]/g, "x1");

describe("route inventory", () => {
  const listed = Object.values(INVENTORY).flatMap(lines);

  it("has a decision for every route handler", () => {
    const routes = files
      .filter((file) => /^app\/.*\/route\.tsx?$/.test(file))
      .map((file) => file.replace(/^app\//, "").replace(/\/route\.tsx?$/, ""));
    expect(routes.filter((route) => !listed.includes(route))).toEqual([]);
    expect(listed.filter((route) => !routes.includes(route))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it.each(Object.entries(INVENTORY))("applies the policy the %s class calls for", (kind, block) => {
    const expected = kind === "staff" || kind === "staffOrPortal" ? "full" : kind === "staffSetup" ? "setup" : "none";
    for (const route of lines(block)) {
      expect(staffSessionPolicy(requestPath(route)), route).toBe(expected);
    }
  });

  it("names the routes that serve both sessions", () => {
    expect(STAFF_OR_PORTAL_PATHS).toEqual(lines(INVENTORY.staffOrPortal).map(requestPath));
  });

  it("has a second check in every staff handler, behind the proxy", () => {
    const own = /getWorkspaceContext(OrNull)?\(|require[A-Za-z]*Permission\(|requireDsarExport\(|refuseBlockedSession\(/;
    // A handler that only formats what a checked function returns.
    const delegated: Record<string, string> = {
      "(dashboard)/dashboard/candidates/import/[runId]/results.csv": "features/imports/results-file.ts",
      // Streams what the authorized data function builds.
      "api/candidates/[candidateId]/access-export": "features/privacy/access-export/access.ts",
    };
    const unchecked = [...lines(INVENTORY.staff), ...lines(INVENTORY.staffOrPortal), ...lines(INVENTORY.staffSetup)].filter(
      (route) =>
        !own.test(readFileSync(path.join(src, delegated[route] ?? `app/${route}/route.ts`), "utf8")),
    );
    expect(unchecked).toEqual([]);
  });

  it("knows every place that reads the staff session by itself", () => {
    const readers = files.filter(
      (file) => !/^app\/.*\/route\.ts$/.test(file) && readFileSync(path.join(src, file), "utf8").includes("auth.api.getSession("),
    );
    expect(readers.filter((file) => !lines(DIRECT_SESSION_READERS).includes(file))).toEqual([]);
  });

  it.each([
    ["/api/auth/sign-out", "none"],
    ["/api/auth/change-password", "setup"],
    ["/api/auth/two-factor/enable", "setup"],
    ["/api/auth/change-email", "setup"],
    ["/api/auth/sign-in/sso", "none"],
    ["/api/auth/sso/callback/idp", "none"],
    ["/api/auth/sso/saml2/sp/acs/idp", "none"],
    ["/api/auth/sso/register", "every-workspace"],
    ["/api/auth/sso/providers", "every-workspace"],
    ["/api/auth/organization/set-active", "none"],
    ["/api/auth/organization/accept-invitation", "none"],
    ["/api/auth/organization/invite-member", "every-workspace"],
    ["/api/auth/organization/get-full-organization", "every-workspace"],
    ["/api/something-new", "full"],
    ["/dashboard/candidates/import/run-1/results.csv", "full"],
    ["/dashboard/review/card", "full"],
    ["/dashboard/review", "none"],
    ["/uploads/workspaces/ws/images/logo.png", "none"],
    ["/uploads/logos/logo.png", "none"],
    ["/uploads/workspaces/ws/images%2F..%2Fresumes%2Fcv.pdf", "full"],
    ["/uploads/workspaces/ws/resumes/cv.pdf", "full"],
    ["/dashboard", "none"],
    ["/mcp", "none"],
  ])("%s is %s", (pathname, expected) => {
    expect(staffSessionPolicy(pathname)).toBe(expected);
  });
});
