import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authenticate: vi.fn(),
  create: vi.fn(),
  list: vi.fn(),
  actor: vi.fn(),
  reserve: vi.fn(),
  complete: vi.fn(),
  getRequestRateLimit: vi.fn(() => null),
}));

vi.mock("@/features/jobs/service", () => ({
  createJobForApi: mocks.create,
  listJobsForApi: mocks.list,
  serializeJobForKey: (
    job: Record<string, unknown>,
    keyType: "publishable" | "secret",
  ) => {
    if (keyType === "secret") return job;
    const rest = { ...job };
    delete rest.keywords;
    delete rest.createdAt;
    delete rest.updatedAt;
    return rest;
  },
  serializeJob: (job: {
    id: string;
    title: string;
    slug: string;
    status: string;
    visibility: "public" | "internal";
    department?: string | null;
    location?: string | null;
    employmentType: string;
    workplaceType: string;
    description: string;
    requirements?: string | null;
    benefits?: string | null;
    keywords?: string[];
    salaryMin?: number | null;
    salaryMax?: number | null;
    currency?: string | null;
    salaryPeriod?: string | null;
    publishedAt?: string | null;
    createdAt?: string | Date;
    updatedAt?: string | Date;
  }) => ({
    id: job.id,
    title: job.title,
    slug: job.slug,
    status: job.status,
    visibility: job.visibility,
    department: job.department ?? null,
    location: job.location ?? null,
    employmentType: job.employmentType,
    workplaceType: job.workplaceType,
    description: job.description,
    contentSections: [],
    requirements: job.requirements ?? null,
    benefits: job.benefits ?? null,
    keywords: job.keywords ?? [],
    salaryMin: job.salaryMin ?? null,
    salaryMax: job.salaryMax ?? null,
    currency: job.currency ?? null,
    salaryPeriod: job.salaryPeriod ?? null,
    validThrough: null,
    openings: 1,
    closedAt: null,
    closedReason: null,
    publishedAt: job.publishedAt ?? null,
    createdAt: job.createdAt ?? "2026-01-10T14:00:00.000Z",
    updatedAt: job.updatedAt ?? "2026-01-10T14:00:00.000Z",
  }),
}));

vi.mock("@/server/api/auth", () => ({
  requireOperation: vi.fn(),
  authenticateApiKey: mocks.authenticate,
  hasApiScope: (scopes: string[], scope: string) => scopes.includes(scope),
  getRequestRateLimit: mocks.getRequestRateLimit,
}));
vi.mock("@/server/api/actor", () => ({
  resolveWorkspaceActorUserId: mocks.actor,
}));
vi.mock("@/server/api/idempotency", () => ({
  reserveIdempotencyKey: mocks.reserve,
  releaseIdempotencyReservation: vi.fn(async () => undefined),
}));

import { GET, POST } from "./route";
import {
  listJobsContract,
  createJobContract,
  validateRouteResponse,
} from "@/server/api/contracts";

describe("Jobs Domain Contract & Route Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("GET /api/v1/jobs", () => {
    it("returns paginated jobs list conforming strictly to the contract response schema", async () => {
      mocks.authenticate.mockResolvedValue({
        workspaceId: "ws-1",
        keyId: "key-1",
        type: "secret",
        scopes: ["jobs:read"],
      });

      const mockJob = {
        id: "123e4567-e89b-12d3-a456-426614174000",
        title: "Senior Developer",
        slug: "senior-developer",
        status: "open",
        visibility: "public",
        department: "Engineering",
        location: "Remote",
        employmentType: "full_time",
        workplaceType: "remote",
        description: "Great role",
        contentSections: [],
        requirements: null,
        benefits: null,
        keywords: ["react"],
        salaryMin: null,
        salaryMax: null,
        currency: null,
        salaryPeriod: null,
        validThrough: null,
        openings: 1,
        closedAt: null,
        closedReason: null,
        publishedAt: "2026-01-10T14:00:00.000Z",
        createdAt: new Date("2026-01-10T14:00:00.000Z"),
        updatedAt: new Date("2026-01-10T14:00:00.000Z"),
      };

      mocks.list.mockResolvedValue([mockJob]);

      const response = await GET(
        new Request("https://example.test/api/v1/jobs"),
      );

      // Validate response against the contract schema automatically
      const body = await validateRouteResponse(listJobsContract, response, 200);

      expect(body.data).toHaveLength(1);
      expect(body.data[0].title).toBe("Senior Developer");
      expect(mocks.authenticate).toHaveBeenCalledWith(
        expect.anything(),
        listJobsContract.auth?.scopes?.[0],
      );
    });
  });

  describe("GET /api/v1/jobs with a publishable key", () => {
    it("asks only for public jobs and omits internal fields", async () => {
      mocks.authenticate.mockResolvedValue({
        workspaceId: "ws-1",
        keyId: "key-pk",
        type: "publishable",
        scopes: ["jobs:read"],
      });
      mocks.list.mockResolvedValue([
        {
          id: "123e4567-e89b-12d3-a456-426614174000",
          title: "Designer",
          visibility: "public",
          keywords: ["internal"],
          createdAt: new Date("2026-01-10T14:00:00.000Z"),
          updatedAt: new Date("2026-01-10T14:00:00.000Z"),
        },
      ]);

      const response = await GET(
        new Request("https://example.test/api/v1/jobs?status=draft"),
      );
      const body = await response.json();

      expect(mocks.list).toHaveBeenCalledWith(
        expect.objectContaining({ publicOnly: true, status: undefined }),
      );
      expect(body.data[0]).not.toHaveProperty("keywords");
      expect(body.data[0]).not.toHaveProperty("updatedAt");
    });

    it("does not restrict secret keys", async () => {
      mocks.authenticate.mockResolvedValue({
        workspaceId: "ws-1",
        keyId: "key-sk",
        type: "secret",
        scopes: ["jobs:read"],
      });
      mocks.list.mockResolvedValue([]);
      await GET(new Request("https://example.test/api/v1/jobs?status=draft"));
      expect(mocks.list).toHaveBeenCalledWith(
        expect.objectContaining({ publicOnly: false, status: "draft" }),
      );
    });
  });

  describe("POST /api/v1/jobs", () => {
    it("creates a job and verifies response adheres to createJobRoute schema", async () => {
      mocks.authenticate.mockResolvedValue({
        workspaceId: "ws-1",
        keyId: "key-1",
        createdById: "user-1",
        type: "secret",
        scopes: ["jobs:write"],
      });
      mocks.actor.mockResolvedValue("user-1");
      mocks.reserve.mockResolvedValue({
        kind: "reserved",
        key: "idempotency-1",
        complete: mocks.complete,
      });

      const createdJob = {
        id: "123e4567-e89b-12d3-a456-426614174000",
        title: "Staff Engineer",
        slug: "staff-engineer",
        status: "draft",
        visibility: "public",
        department: "Engineering",
        location: "Santiago",
        employmentType: "full_time",
        workplaceType: "onsite",
        description: "Role details",
        requirements: "TypeScript",
        benefits: "Insurance",
        keywords: ["ts"],
        salaryMin: 5000000,
        salaryMax: 7000000,
        currency: "CLP",
        salaryPeriod: "monthly",
        publishedAt: null,
        createdAt: "2026-01-10T14:00:00.000Z",
        updatedAt: "2026-01-10T14:00:00.000Z",
      };

      mocks.create.mockResolvedValue(createdJob);

      const response = await POST(
        new Request("https://example.test/api/v1/jobs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: "Staff Engineer",
            description: "Role details",
            employmentType: "full_time",
            workplaceType: "onsite",
          }),
        }),
      );

      // Validate response against contract schema
      const body = await validateRouteResponse(
        createJobContract,
        response,
        201,
      );
      expect(body.data.id).toBe("123e4567-e89b-12d3-a456-426614174000");
      expect(body.data.visibility).toBe("public");
      expect(mocks.authenticate).toHaveBeenCalledWith(
        expect.anything(),
        createJobContract.auth?.scopes?.[0],
      );
    });
  });
});
