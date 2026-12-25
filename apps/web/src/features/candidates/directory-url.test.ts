import { describe, expect, it } from "vitest";

import { directorySearchParams } from "./directory-url";

describe("directorySearchParams", () => {
  it("moves to the page the pager asked for and keeps the filters", () => {
    expect(directorySearchParams("?dept=Sales", { key: "page", value: "2", query: "" })).toBe("dept=Sales&page=2");
    expect(directorySearchParams("?dept=Sales&page=2", { key: "page", value: "1", query: "" })).toBe("dept=Sales");
  });

  it("starts again at page 1 when a filter or the search changes", () => {
    expect(directorySearchParams("?page=3", { key: "dept", value: "Sales", query: "" })).toBe("dept=Sales");
    expect(directorySearchParams("?page=3", { key: "q", value: "ada", query: "ada" })).toBe("q=ada");
    expect(directorySearchParams("?q=ada&page=3", { key: "page", value: "4", query: "grace" })).toBe("q=grace");
  });

  it("keeps a search that was typed but not sent yet", () => {
    expect(directorySearchParams("", { key: "status", value: "active", query: " ada " })).toBe("q=ada&status=active");
  });

  it("drops defaults and cleared values", () => {
    expect(directorySearchParams("?q=ada&dept=Sales&sort=name", { key: "sort", value: "recent", query: "" })).toBe("dept=Sales");
    expect(directorySearchParams("?dept=Sales", { key: "dept", value: "__all__", query: "" })).toBe("");
  });
});
