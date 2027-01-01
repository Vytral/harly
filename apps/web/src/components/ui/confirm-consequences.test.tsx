import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

// Portals render nothing on the server: show the dialog body in place.
vi.mock("@/components/ui/alert-dialog", () => {
  const Pass = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    AlertDialog: Pass,
    AlertDialogContent: Pass,
    AlertDialogHeader: Pass,
    AlertDialogFooter: Pass,
    AlertDialogTitle: Pass,
    AlertDialogCancel: Pass,
    AlertDialogAction: Pass,
    AlertDialogDescription: ({ children, asChild }: { children: ReactNode; asChild?: boolean }) =>
      asChild ? <>{children}</> : <p data-description>{children}</p>,
  };
});

import { ConfirmDialog, type ConfirmOptions } from "./confirm-dialog";
import { render } from "./render-for-test";

const dialog = (options: Partial<ConfirmOptions>) =>
  render(<ConfirmDialog open onOpenChange={() => {}} onConfirm={() => {}} title="Cancel?" {...options} />);

describe("confirmation consequences", () => {
  it("lists them inside the description and states that it cannot be undone", () => {
    const html = dialog({
      description: "The job closes.",
      consequences: [{ text: "3 interviews will be cancelled", tone: "warning" }],
      reversible: false,
    });
    expect(html).toMatch(/<div[^>]*><p>The job closes\.<\/p><ul/);
    expect(html).toContain("3 interviews will be cancelled</span></li>");
    expect(html).toContain("This cannot be undone.");
  });

  it("leaves existing confirmations as they were", () => {
    const html = dialog({ description: "Plain.", reversible: true });
    expect(html).toContain("<p data-description");
    expect(html).not.toContain("<ul");
    expect(html).not.toContain("cannot be undone");
  });
});
