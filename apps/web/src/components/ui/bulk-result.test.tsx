import { beforeEach, describe, expect, it, vi } from "vitest";

const { toast } = vi.hoisted(() => ({ toast: { success: vi.fn(), warning: vi.fn() } }));
vi.mock("sonner", () => ({ toast }));

import { bulkIds, bulkResult, isCompleteSuccess } from "./bulk-result";
import { BulkProgress, bulkResultCsv, reportBulk } from "./bulk-result-report";
import { render } from "./render-for-test";

const mixed = bulkResult(
  [
    { id: "1", label: "Synthetic One", status: "done" },
    { id: "2", label: "=HYPERLINK(1)", status: "skipped", reason: "Already rejected" },
    { id: "3", label: "", status: "failed", reason: "Not allowed" },
  ],
  3,
);

describe("bulk results", () => {
  beforeEach(() => vi.clearAllMocks());

  it("counts items and picks ids by status", () => {
    expect(mixed.counts).toEqual({ done: 1, skipped: 1, failed: 1 });
    expect(bulkIds(mixed, "failed", "skipped")).toEqual(["2", "3"]);
    expect(isCompleteSuccess(mixed)).toBe(false);
  });

  it("is not a success while some requested records are unaccounted for", () => {
    expect(isCompleteSuccess({ requested: 5, items: [], counts: { done: 4, skipped: 0, failed: 0 } })).toBe(false);
  });

  it("only offers the report when something was not done", () => {
    const open = vi.fn();
    const t = (key: string) => key;
    reportBulk(bulkResult([{ id: "1", label: "A", status: "done" }]), open, t);
    expect(toast.success).toHaveBeenCalledWith("allDone");
    reportBulk(mixed, open, t);
    const options = toast.warning.mock.calls[0]![1] as { action: { label: string; onClick(): void } };
    expect(options.action.label).toBe("viewDetails");
    options.action.onClick();
    expect(open).toHaveBeenCalledWith(mixed);
  });

  it("neutralizes formulas and never names a record outside the caller's scope", () => {
    const csv = bulkResultCsv(mixed, {
      header: ["Record", "Status", "Reason"],
      status: { done: "Done", skipped: "Skipped", failed: "Failed" },
      hidden: "Outside your access",
    });
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv).toContain("Outside your access,Failed,Not allowed");
  });

  it("exposes background progress to assistive technology", () => {
    const html = render(<BulkProgress label="Rejecting" done={120} total={198} onStop={() => {}} />);
    expect(html).toContain('<progress aria-label="Rejecting" aria-valuetext="120 of 198"');
    expect(html).toContain('role="status"');
    expect(html).toContain(">Stop<");
  });
});
