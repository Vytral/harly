import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { Markdown } from "./markdown";

const html = (text: string, components?: Parameters<typeof Markdown>[0]["components"]) =>
  renderToStaticMarkup(<Markdown components={components}>{text}</Markdown>);

describe("Markdown written by a model", () => {
  it.each([
    ["an image", "See ![the chart](https://images.example.test/a.png?d=private)"],
    ["an image by reference", "See ![the chart][1]\n\n[1]: https://images.example.test/a.png?d=private"],
    ["an image inside a link", "[![the chart](https://images.example.test/a.png?d=private)](/dashboard)"],
    ["an image in a table", "| a |\n| --- |\n| ![the chart](//images.example.test/a.png?d=private) |"],
    ["HTML", 'the chart <img src="https://images.example.test/a.png?d=private"> <iframe src="https://images.example.test/"></iframe>'],
  ])("loads nothing by itself from %s", (_label, text) => {
    // Also when the caller brings components of its own.
    for (const rendered of [html(text), html(text, { a: ({ children }) => <b>{children}</b> })]) {
      expect(rendered).toContain("the chart");
      expect(rendered).not.toMatch(/<(img|iframe|video|audio|object|embed|link|source)\b/i);
      expect(rendered).not.toMatch(/<[a-z][^>]*\s(src|srcset|background)=/i);
    }
  });

  it("keeps the rest of the format", () => {
    expect(html("**Bold** and [a job](/dashboard/jobs/1)")).toContain('<a href="/dashboard/jobs/1">a job</a>');
  });
});
