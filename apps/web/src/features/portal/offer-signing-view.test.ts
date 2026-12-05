import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  dbSelect: vi.fn(),
  resolvePortalSession: vi.fn(),
  resolveMergedCandidateId: vi.fn(),
  freshEsignContext: vi.fn(),
  getSubmission: vi.fn(),
  signerSigningUrl: vi.fn(),
}));

vi.mock("next/headers", () => ({ cookies: mocks.cookies, headers: vi.fn() }));
vi.mock("drizzle-orm", () => ({
  and: vi.fn(),
  asc: vi.fn(),
  desc: vi.fn(),
  eq: vi.fn(),
  count: vi.fn(),
  gt: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
  sql: vi.fn(),
}));
vi.mock("@harly/db", () => ({
  db: { select: mocks.dbSelect },
  applications: {},
  jobs: {},
  offers: {},
  signatureRecipients: {},
  workspaceSettings: {},
  candidatePortalMagicLinks: {},
  member: {},
  organization: {},
  user: {},
}));
vi.mock("@/lib/portal-auth", () => ({
  PORTAL_SESSION_COOKIE: "portal-session",
  resolvePortalSession: mocks.resolvePortalSession,
}));
vi.mock("@/lib/portal-credentials", () => ({ findActiveCandidateByEmail: vi.fn() }));
vi.mock("@/features/jobs/config", () => ({ normalizeJobApplicationConfig: vi.fn() }));
vi.mock("@/features/jobs/visibility", () => ({ publicJobVisibilityConditions: vi.fn() }));
vi.mock("@/features/portal/application-validation", () => ({ validatePortalApplication: vi.fn() }));
vi.mock("@/features/applications/create-application", () => ({ createApplication: vi.fn() }));
vi.mock("@/features/applications/data", () => ({ getApplicationConflictMessage: vi.fn() }));
vi.mock("@/features/candidates/merged-pointer", () => ({
  resolveMergedCandidateId: mocks.resolveMergedCandidateId,
}));
vi.mock("@/features/offers/core", () => ({ offerHasExpired: () => false }));
vi.mock("@/lib/esign/client", () => ({
  freshEsignContext: mocks.freshEsignContext,
  getSubmission: mocks.getSubmission,
}));
vi.mock("@/lib/esign/offer-signing", () => ({ signerSigningUrl: mocks.signerSigningUrl }));
vi.mock("@/server/api/ratelimit", () => ({ clientIp: () => "1.1.1.1", enforceRateLimit: vi.fn() }));
vi.mock("@/lib/logger", () => ({ createLogger: () => ({ error: vi.fn(), warn: vi.fn() }) }));
vi.mock("@harly/emails", () => ({}));
vi.mock("@/lib/email", () => ({ getWorkspaceEmailSender: vi.fn() }));
vi.mock("@/i18n/server", () => ({
  getLocale: async () => "en",
  getTranslations: async () => (key: string) => key,
}));

import { createOfferSigningViewAction } from "./actions";

function query(value: unknown) {
  const builder: unknown = new Proxy(function () {}, {
    get(_target, property) {
      if (property === "then") return (resolve: (result: unknown) => void) => resolve(value);
      return () => builder;
    },
    apply() {
      return builder;
    },
  });
  return builder;
}

const SURVIVOR = "candidate-survivor";
const DUPLICATE = "candidate-duplicate";

function arrange(options: { recipientClientUserId: string | null; externalId: string }) {
  mocks.dbSelect
    .mockReturnValueOnce(
      query([
        {
          id: "offer-1",
          status: "sent",
          esignSubmissionId: "42",
          signatureEnvelopeRefId: "envelope-1",
          candidateId: SURVIVOR,
          expiresAt: null,
          applicationStatus: "active",
        },
      ]),
    )
    .mockReturnValueOnce(
      query([
        {
          providerRecipientId: "7",
          email: "dup@example.test",
          clientUserId: options.recipientClientUserId,
        },
      ]),
    );
  mocks.getSubmission.mockResolvedValue({
    id: 42,
    status: "pending",
    submitters: [
      { id: 7, email: "dup@example.test", external_id: options.externalId, embed_src: "x" },
    ],
  });
}

describe("createOfferSigningViewAction after a candidate merge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.dbSelect.mockReset();
    mocks.cookies.mockResolvedValue({ get: () => ({ value: "session-token" }) });
    mocks.resolvePortalSession.mockResolvedValue({
      workspaceId: "workspace_1",
      candidateId: SURVIVOR,
      email: "survivor@example.test",
    });
    mocks.freshEsignContext.mockResolvedValue({ baseUrl: "https://sign.example.invalid" });
    mocks.signerSigningUrl.mockImplementation((_base: string, signer: unknown) =>
      signer ? "https://sign.example.invalid/s/abc" : null,
    );
    mocks.resolveMergedCandidateId.mockImplementation(async (_w: string, id: string) =>
      id === DUPLICATE ? SURVIVOR : null,
    );
  });

  it("opens the signing page when the provider signer names the merged duplicate", async () => {
    arrange({ recipientClientUserId: DUPLICATE, externalId: DUPLICATE });

    const result = await createOfferSigningViewAction({ applicationId: "app-1" });

    expect(result).toEqual({ ok: true, signingUrl: "https://sign.example.invalid/s/abc" });
    expect(mocks.resolveMergedCandidateId).toHaveBeenCalledWith("workspace_1", DUPLICATE);
  });

  it("opens it when the local recipient was already re-pointed to the survivor", async () => {
    arrange({ recipientClientUserId: SURVIVOR, externalId: DUPLICATE });

    const result = await createOfferSigningViewAction({ applicationId: "app-1" });

    expect(result).toEqual({ ok: true, signingUrl: "https://sign.example.invalid/s/abc" });
  });

  it("still refuses a signer recorded for an unrelated candidate", async () => {
    arrange({ recipientClientUserId: "candidate-other", externalId: "candidate-other" });

    const result = await createOfferSigningViewAction({ applicationId: "app-1" });

    expect(result).toEqual({ ok: false, error: "esignUnavailable" });
  });

  it("does not need a merge lookup when the signer names the signed-in candidate", async () => {
    arrange({ recipientClientUserId: SURVIVOR, externalId: SURVIVOR });

    const result = await createOfferSigningViewAction({ applicationId: "app-1" });

    expect(result.ok).toBe(true);
    expect(mocks.resolveMergedCandidateId).not.toHaveBeenCalled();
  });
});
