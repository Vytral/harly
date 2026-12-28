import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "../../../../messages/en.json";

vi.mock("../rubric-actions", () => ({}));
vi.mock("./actions", () => ({}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));

import { CriteriaEditor } from "./CriteriaEditor";

const render = (implicit: unknown[]) =>
  renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <CriteriaEditor
        jobId="j"
        initial={{ published: null, draft: null, versions: [], implicit, questions: [] } as never}
        canEdit
        canReadApplications
        aiConfigured={false}
      />
    </NextIntlClientProvider>,
  );
const text = en.features.criteriaEditor.empty;

describe("empty criteria list", () => {
  it("says what is missing when the job gives nothing to derive", () => {
    const html = render([]);
    expect(html).toContain(text.bodyNothingDerived.slice(0, 40));
    expect(html).not.toContain("criteria it derives");
  });

  it("introduces the derived criteria when there are some", () => {
    const html = render([{ key: "crit:skill:go", label: "Go", type: "skill", importance: "preferred", weight: 50 }]);
    expect(html).toContain("criteria it derives");
  });
});
