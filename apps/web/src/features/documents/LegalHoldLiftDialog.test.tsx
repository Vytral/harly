import { afterEach, describe, expect, it, vi } from "vitest";

const content = vi.hoisted(() => ({ props: {} as Record<string, (event: unknown) => void> }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("./actions", () => ({}));
vi.mock("@/components/ui/dialog", () => {
  const Plain = ({ children }: { children: React.ReactNode }) => <div>{children}</div>;
  return {
    Dialog: Plain,
    DialogDescription: Plain,
    DialogFooter: Plain,
    DialogHeader: Plain,
    DialogTitle: Plain,
    DialogContent: ({ children, ...props }: { children: React.ReactNode }) => {
      content.props = props as never;
      return <div>{children}</div>;
    },
  };
});

import { render } from "@/components/ui/render-for-test";

import { LegalHoldLiftDialog } from "./LegalHoldLiftDialog";

// No DOM here: these check what the dialog tells Radix to do with focus.
describe("focus in the release dialog", () => {
  afterEach(() => vi.unstubAllGlobals());

  function open() {
    const button = { focus: vi.fn() };
    vi.stubGlobal("document", { activeElement: button });
    render(<LegalHoldLiftDialog holdId="h1" holdReason="Audit" onOpenChange={() => {}} />);
    return button;
  }

  it("starts on the dialog, not on the field below the warning", () => {
    open();
    const dialog = { focus: vi.fn() };
    const preventDefault = vi.fn();
    content.props.onOpenAutoFocus?.({ preventDefault, currentTarget: dialog });
    expect(preventDefault).toHaveBeenCalled();
    expect(dialog.focus).toHaveBeenCalled();
  });

  it("goes back to the button that opened it", () => {
    const button = open();
    const preventDefault = vi.fn();
    content.props.onCloseAutoFocus?.({ preventDefault });
    expect(preventDefault).toHaveBeenCalled();
    expect(button.focus).toHaveBeenCalled();
  });
});
