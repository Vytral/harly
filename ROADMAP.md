# Roadmap

Where Harly is going. What already shipped is in the [changelog](CHANGELOG.md)
and the [documentation](https://docs.harly.dev); this page is only about what
comes next. Localization (Spanish, Brazilian Portuguese, German, French and
Dutch) and MCP client metadata compatibility shipped in 0.5.0.

_Last reviewed: 2026-11-18. Current release: 0.5.2._

Plans change as we learn. Work in progress is tracked in
[issues](https://github.com/Vytral/harly/issues) and
[milestones](https://github.com/Vytral/harly/milestones); ideas start in
[Discussions](https://github.com/Vytral/harly/discussions/categories/ideas).

## Next

Ordered roughly by priority. Each item is done when the stated outcome works
end to end, through the interface and the API.

- **Interview self-scheduling.** A recruiter proposes slots from interviewer
  availability, the candidate books one, and reminders go out through the
  normal email path.
- **Career-page custom domains.** Serve a careers site from a verified domain
  with automatic TLS, with draft and publish for page changes.
- **Rubric editor screens.** Creating and publishing versioned evaluation
  rubrics already works behind the scenes (server actions, schema and version
  gates). What remains is the dashboard editor: build, preview, version and
  publish a rubric without changing feedback recorded against an earlier
  version.
- **Requisitions and custom fields.** Custom candidate and job fields, job
  requisitions and offer approvals, with an auditable record of who approved
  what.
- **Import preview and merge.** Preview a CSV or ATS import, resume an
  interrupted one, and merge duplicates instead of creating them.
- **Reusable templates.** Versioned job, interview-kit, scorecard, pipeline and
  automation templates that a team applies to new jobs.
- **Saved views.** Per-user saved filters, report views and task queues.
- **Language defaults for emails.** A default language for candidate emails
  and messages at the workspace, job and offer level, so a French-speaking
  team doesn't have to set each candidate's language by hand.
- **Email and message settings.** One place to manage email defaults, default
  messages and templates, instead of spreading them across several settings
  screens.
- **Control over hiring emails.** One policy per workspace for whether a stage
  change emails the candidate, the same from the dashboard, the API and
  automations; per-person preferences and a daily digest for the team; and
  internal follow-up the candidate never sees.
  ([proposal](docs/decisions/ADR-008-hiring-email-policy.md))
- **Profile photo from the resume.** Extract the candidate's photo from the
  CV when it has one, and let the recruiter keep or remove it.
- **Wider API for automations.** More REST endpoints for tools like n8n and
  Zapier, starting with the job hiring team, so integrations can route and
  preprocess data themselves.
- **Volunteer programs.** Recruit and manage volunteers next to paid roles:
  volunteer openings, sign-ups, availability and onboarding, for associations
  and nonprofits that run on both.
- **More integrations.** Ready-made connections for the tools small teams and
  associations already use, such as more calendar, storage, messaging and
  automation providers.
- **Proactive AI briefs.** Stalled candidates, missing feedback and follow-ups,
  every suggestion grounded in workspace data and confirmed before it writes
  anything.

## Later

- **Integration SDK.** Stable contracts so community adapters for email,
  calendars, storage, notifications and imports can live outside the core.
- **Larger deployment profiles.** Tested guidance for external PostgreSQL,
  separate workers, object storage and load balancing.
- **Job-board distribution** through official provider APIs only.
- **Harly Cloud**, an optional hosted service. Self-hosting stays first-class
  and never depends on it.

## Not planned

- Payroll, benefits, time tracking or a full HRIS.
- A proprietary candidate database, or scraping LinkedIn, job boards or social
  networks.
- Hiring decisions made without a person reviewing them.
- Feature parity with every enterprise ATS. Harly is built first for small,
  technical, privacy-conscious teams.

## Principles

| Principle | What it means |
| --- | --- |
| Self-hosting is first-class | Core workflows never require a hosted Harly service or a paid AI provider. |
| AI proposes, people decide | Harly drafts, ranks and summarizes; it does not make hiring decisions on its own. |
| Integrations fail recoverably | A provider outage never loses the ATS record; retries and reconnects are features. |
| Provider terms are a boundary | Sourcing and publishing use authorized APIs only. |

## Suggesting something

Open an idea in [Discussions](https://github.com/Vytral/harly/discussions/categories/ideas)
with the problem you are trying to solve, who has it, and how you handle it
today. Agreed work becomes an issue in a milestone.
