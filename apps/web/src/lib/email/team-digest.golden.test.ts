/**
 * What a team digest says, in every language: subject and the text a reader
 * without images or styles gets.
 */
import { createElement } from "react";
import { describe, expect, it } from "vitest";

import {
  emailLocales,
  renderEmailText,
  TeamDigest,
  teamDigestSubject,
  type TeamDigestLine,
  type TeamDigestProps,
} from "@harly/emails";

const line = (change: Partial<TeamDigestLine>): TeamDigestLine => ({
  section: "jobs",
  type: "application.created",
  candidate: { name: "Ana Sample" },
  job: "Product Designer",
  actor: null,
  url: "https://ats.example.test/dashboard/candidates/1",
  count: 1,
  ...change,
});

const props = (locale: string, lines: TeamDigestLine[], more = 0): TeamDigestProps => ({
  locale,
  workspaceName: "Golden Co",
  lines,
  more,
  dashboardUrl: "https://ats.example.test/dashboard",
  preferencesUrl: "https://ats.example.test/account#notifications",
});

const mixed = [
  line({ section: "needsYou", type: "note.mentioned", actor: "Sam Sender", job: null }),
  line({ section: "jobs", count: 3 }),
  line({ section: "following", type: "offer.expiring", candidate: { name: null }, url: "https://ats.example.test/dashboard/candidates/2" }),
  line({ section: "other", type: "privacy.request", candidate: undefined, job: null, url: "https://ats.example.test/dashboard" }),
];

describe.each(emailLocales)("team digest in %s", (locale) => {
  it("reads as recorded", async () => {
    const value = props(locale, mixed, 2);
    expect(teamDigestSubject(value)).toMatchSnapshot("subject");
    expect(await renderEmailText(createElement(TeamDigest, value))).toMatchSnapshot("text");
  });

  it("names the mention and the applications in the subject", () => {
    expect([
      teamDigestSubject(props(locale, [mixed[0]!])),
      teamDigestSubject(props(locale, [line({}), line({ url: "u2" })])),
      teamDigestSubject(props(locale, [line({})])),
    ]).toMatchSnapshot();
  });
});
