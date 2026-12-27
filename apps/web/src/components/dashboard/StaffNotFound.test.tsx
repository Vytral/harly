import { isValidElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/components/dashboard/OpenSearchButton", () => ({ OpenSearchButton: () => null }));

import NotFound from "@/app/(fullscreen)/dashboard/not-found";

import { StaffNotFound } from "./StaffNotFound";

/** Every element that is not plain markup, i.e. a component the payload would have to reference. */
function components(node: ReactNode): unknown[] {
  if (Array.isArray(node)) return node.flatMap(components);
  if (!isValidElement<{ children?: ReactNode }>(node)) return [];
  const own = typeof node.type === "string" || typeof node.type === "symbol" ? [] : [node.type];
  return [...own, ...components(node.props.children)];
}

describe("the not-found page of the editors", () => {
  // It is sent with the prefetch of every editor, so a component here makes each
  // link to an editor download that editor's JavaScript.
  it("is plain markup", async () => {
    const page = NotFound();
    expect(page.type).toBe(StaffNotFound);
    expect(components(await StaffNotFound(page.props))).toEqual([]);
  });
});
