import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";

import { emailLocales } from "../src/i18n";
import { renderEmailText } from "../src/sender";
import { JobAlertEmail, jobAlertEmailSubject } from "../src/templates/JobAlert";

const url = "https://jobs.example.test/c/token";

for (const locale of emailLocales) {
  test(`job alert emails read in ${locale}`, async () => {
    for (const variant of ["confirm", "manage", "digest"] as const) {
      const props = {
        variant,
        locale,
        companyName: "Acme",
        url,
        more: 3,
        boardUrl: "https://jobs.example.test/",
        jobs: [{ title: "Designer", detail: "Design · Berlin", url: "https://jobs.example.test/jobs/designer" }],
      };
      const subject = jobAlertEmailSubject(props);
      const text = await renderEmailText(<JobAlertEmail {...props} />);
      assert.ok(subject.includes("Acme"), subject);
      // A missing key would print its path.
      assert.doesNotMatch(`${subject}\n${text}`, /jobAlert\./);
      assert.ok(text.includes(url), text);
      assert.equal(text.includes("Designer"), variant === "digest");
      // The count says how many are new, listed or not.
      if (variant === "digest") assert.match(subject, /4/);
    }
  });
}
