import React from "react";

import { strict as assert } from "node:assert";
import { test } from "node:test";
import { render } from "@react-email/render";

import { emailLocales, emailTranslator } from "../src/i18n";
import { CustomTemplateEmail } from "../src/templates/CustomTemplateEmail";
import { InterviewReminder } from "../src/templates/InterviewReminder";
import { InterviewRescheduled } from "../src/templates/InterviewRescheduled";
import { InterviewScheduled } from "../src/templates/InterviewScheduled";
import { InterviewTeamNotice } from "../src/templates/InterviewTeamNotice";
import { meetingUrl } from "../src/templates/InterviewMeeting";

const MEET = "https://meet.example.com/abc-defg";
const common = {
  candidateName: "Ava",
  companyName: "Acme",
  jobTitle: "Engineer",
  interviewType: "Technical interview",
  when: "Tue, 12 Jan 2027, 9:30 AM (America/Santiago)",
  mode: "Video call",
  duration: "45 min",
};
const timed = { ...common, startIso: "2027-01-12T12:30:00Z", durationMins: 45 };

const candidateEmails = {
  scheduled: (location?: string, locale?: string) => <InterviewScheduled {...timed} location={location} locale={locale} />,
  rescheduled: (location?: string, locale?: string) => <InterviewRescheduled {...timed} location={location} locale={locale} />,
  reminder: (location?: string, locale?: string) => <InterviewReminder {...common} location={location} locale={locale} />,
};

test("only a complete http(s) address counts as a meeting link", () => {
  assert.equal(meetingUrl(` ${MEET} `), MEET);
  assert.equal(meetingUrl("http://meet.example.com/x"), "http://meet.example.com/x");
  for (const value of [undefined, null, "", "Office 4, Main St 12", "javascript:alert(1)", "data:text/html,x", "https://", `${MEET} (code 123)`]) {
    assert.equal(meetingUrl(value), null, String(value));
  }
});

for (const [name, build] of Object.entries(candidateEmails)) {
  for (const locale of emailLocales) {
    test(`the ${name} email has a join button in ${locale}`, async () => {
      const label = emailTranslator(locale)("interviewShared.join");
      const html = await render(build(MEET, locale));
      const button = html.match(new RegExp(`<a[^>]*href="${MEET}"[^>]*>(?:(?!</a>)[\\s\\S])*</a>`))?.[0] ?? "";
      assert.ok(button.includes(label), `no "${label}" button`);
      if (locale !== "en") assert.notEqual(label, emailTranslator("en")("interviewShared.join"));
    });
  }

  test(`the ${name} email shows a place, not a button, when there is no meeting link`, async () => {
    const html = await render(build("Office 4, Main St 12"));
    assert.ok(html.includes("Office 4, Main St 12"));
    assert.ok(!html.includes("Join the meeting"));
  });

  test(`the ${name} email never links an unsafe address`, async () => {
    const html = await render(build("javascript:alert(1)"));
    assert.ok(!/href="javascript:/.test(html));
  });

  test(`the ${name} email carries no data: link, in HTML or plain text`, async () => {
    const html = await render(build(MEET));
    const text = await render(build(MEET), { plainText: true });
    assert.ok(!html.includes("data:text/calendar"));
    assert.ok(!text.includes("data:text/calendar"));
    assert.ok(text.includes(MEET));
  });
}

test("a teammate can join from the interview notice, but not from a cancellation or a feedback request", async () => {
  const notice = (action: "scheduled" | "rescheduled" | "reminder" | "canceled" | "feedback_due") =>
    render(<InterviewTeamNotice {...common} action={action} location={MEET} candidateUrl="https://harly.example.com/c" />);
  for (const action of ["scheduled", "rescheduled", "reminder"] as const) {
    assert.ok((await notice(action)).includes("Join the meeting"), action);
  }
  for (const action of ["canceled", "feedback_due"] as const) {
    assert.ok(!(await notice(action)).includes("Join the meeting"), action);
  }
});

test("a custom invitation always states when, where and the recruiter's message", async () => {
  const interview = { when: common.when, location: "Office 4", candidateMessage: "Bring <b>ID</b>\nAsk for Sam" };
  const html = await render(
    <CustomTemplateEmail companyName="Acme" locale="de" bodyHtml="<p>Hallo Ava</p>" interview={interview} />,
  );
  assert.ok(html.includes(common.when));
  assert.ok(html.includes("Office 4"));
  assert.ok(html.includes("Wann") && html.includes("Wo"));
  assert.ok(html.includes("Bring &lt;b&gt;ID&lt;/b&gt;"));
  assert.ok(!html.includes("<b>ID</b>"));
  const text = await render(
    <CustomTemplateEmail companyName="Acme" bodyHtml="<p>Hi</p>" interview={interview} />,
    { plainText: true },
  );
  assert.ok(text.includes("Bring <b>ID</b>\nAsk for Sam"));
});

test("a custom invitation has a join button, and prints the address only once", async () => {
  const build = (bodyHtml: string) => (
    <CustomTemplateEmail companyName="Acme" bodyHtml={bodyHtml} interview={{ when: common.when, location: `${MEET}?a=1&b=2` }} />
  );
  const without = await render(build("<p>Hi Ava</p>"));
  assert.ok(without.includes("Join the meeting"));
  assert.ok(without.includes("Button not working?"));
  const withLink = await render(build(`<p>Join at ${MEET}?a=1&amp;b=2</p>`));
  assert.ok(withLink.includes("Join the meeting"));
  assert.ok(!withLink.includes("Button not working?"));
});

test("a custom template that is not an invitation gets no interview block", async () => {
  const html = await render(<CustomTemplateEmail companyName="Acme" bodyHtml="<p>Hi</p>" />);
  assert.ok(!html.includes("Interview details"));
});
