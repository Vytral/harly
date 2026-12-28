import { describe, expect, it, vi } from "vitest";

import { getNoMovementApplications } from "@/features/dashboard/widgets";

import { MyWork } from "./MyWork";

vi.mock("server-only", () => ({}));
vi.mock("next-intl/server", () => ({ getTranslations: vi.fn() }));
vi.mock("@/features/dashboard/widgets", () => ({ getNoMovementApplications: vi.fn(async () => null) }));
vi.mock("@/features/search/workspace-search", () => ({ resolveSearchActor: vi.fn(async () => ({})) }));
// Counts that never come back: whatever has started by then did not wait for them.
vi.mock("@/features/work/counts", () => ({ getWork: vi.fn(() => new Promise(() => {})) }));
vi.mock("./ForYouTodayCard", () => ({ ForYouTodayCard: () => null }));
vi.mock("./NoMovementCard", () => ({ NoMovementCard: () => null }));

describe("My work", () => {
  it("reads the stalled list without waiting for the counts", () => {
    void MyWork();
    expect(getNoMovementApplications).toHaveBeenCalled();
  });
});
