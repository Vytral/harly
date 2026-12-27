import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { defineServerSlot, prepareSlots, renderSlots, type Slot } from "./slots";

type Context = { allowed: boolean };
const say = (text: string) => {
  const Section = () => <i>{text}</i>;
  return Section;
};

describe("client slots", () => {
  const slots: Slot<"a" | "b", Context>[] = [
    { id: "late", region: "a", order: 20, Component: say("late") },
    { id: "early", region: "a", order: 10, Component: say("early") },
    { id: "guarded", region: "a", order: 15, isVisible: ({ allowed }) => allowed, Component: say("guarded") },
    { id: "other", region: "b", order: 1, Component: say("other") },
  ];
  const html = (context: Context) => renderToStaticMarkup(<>{renderSlots(slots, "a", context)}</>);

  it("renders one region in order, leaving hidden sections out", () => {
    expect(html({ allowed: true })).toBe("<i>early</i><i>guarded</i><i>late</i>");
    expect(html({ allowed: false })).toBe("<i>early</i><i>late</i>");
  });
});

describe("server slots", () => {
  it("does not load a hidden section and drops one without content", async () => {
    const hiddenLoad = vi.fn(async () => 1);
    const region = await prepareSlots(
      [
        defineServerSlot<"a", Context, number>({ id: "hidden", region: "a", order: 1, isVisible: ({ allowed }) => allowed, load: hiddenLoad, Component: say("hidden") }),
        defineServerSlot<"a", Context, number>({ id: "empty", region: "a", order: 2, load: async () => 0, hasContent: (count) => count > 0, Component: say("empty") }),
        defineServerSlot<"a", Context>({ id: "shown", region: "a", order: 3, Component: say("shown") }),
      ],
      { allowed: false },
    );

    expect(renderToStaticMarkup(<>{region("a")}</>)).toBe("<i>shown</i>");
    expect(hiddenLoad).not.toHaveBeenCalled();
  });

  it("starts every loader before any has finished", async () => {
    const started: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slot = (id: string) =>
      defineServerSlot<"a", Context, void>({
        id,
        region: "a",
        order: 1,
        load: async () => {
          started.push(id);
          await gate;
        },
        Component: say(id),
      });
    const pending = prepareSlots([slot("one"), slot("two")], { allowed: true });
    await Promise.resolve();
    expect(started).toEqual(["one", "two"]);
    release();
    await pending;
  });
});
