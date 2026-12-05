import { describe, expect, it } from "vitest";

import { htmlToPlainText } from "./html-text";

describe("htmlToPlainText", () => {
  it("keeps paragraph and line breaks and drops the markup", () => {
    expect(htmlToPlainText("<p>Hi Ava,</p><p>See you at 10<br>Bring a laptop</p>")).toBe(
      "Hi Ava,\nSee you at 10\nBring a laptop",
    );
  });

  it("decodes the common entities, ampersand last", () => {
    expect(htmlToPlainText("<p>Q&amp;A &lt;3 &amp;lt;</p>")).toBe("Q&A <3 &lt;");
  });

  it("drops style and script content", () => {
    expect(htmlToPlainText("<style>p{color:red}</style><p>Thanks</p>")).toBe("Thanks");
  });
});
