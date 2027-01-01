import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  insert: vi.fn(),
  values: vi.fn(),
  onConflictDoNothing: vi.fn(),
  returning: vi.fn(),
}));

vi.mock("@harly/db", () => ({
  db: { insert: mocks.insert },
  notifications: {
    workspaceId: "workspace_id",
    userId: "user_id",
    dedupeKey: "dedupe_key",
  },
}));

vi.mock("@/server/events/emit", () => ({
  emitRealtimeInvalidation: vi.fn(async () => undefined),
}));

import { writeNotices } from "@/features/comms/write";

describe("in-app notification persistence", () => {
  it("uses the workspace/user event key and reports only new rows", async () => {
    mocks.insert.mockReturnValue({ values: mocks.values });
    mocks.values.mockReturnValue({ onConflictDoNothing: mocks.onConflictDoNothing });
    mocks.onConflictDoNothing.mockReturnValue({ returning: mocks.returning });
    mocks.returning.mockResolvedValue([{ id: "notice-1" }]);
    const row = {
      workspaceId: "workspace-1",
      userId: "user-1",
      type: "email.received",
      title: "Candidate replied",
      dedupeKey: "email:message-1",
    };

    expect(await writeNotices([row])).toBe(1);

    expect(mocks.values).toHaveBeenCalledWith([row]);
    expect(mocks.onConflictDoNothing).toHaveBeenCalledWith({
      target: ["workspace_id", "user_id", "dedupe_key"],
    });
  });
});
