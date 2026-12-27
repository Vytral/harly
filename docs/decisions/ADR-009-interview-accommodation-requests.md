# ADR-009: Requests for interview accommodations

## Status

Proposed. Not planned for 0.7.0, which only offers a contact channel that each
workspace configures.

## Context

Candidates may need an adjustment to take part in an interview: a sign language
interpreter, extra time, an accessible room. What they write can reveal health
or disability information, which many laws treat as sensitive data. Recording it
in the ATS is useful for coordination, and also creates a place where it can
leak or influence a decision.

## Decision for 0.7.0

Each workspace may publish a short text and one contact: an email address, a
phone number or a link. Harly shows it to candidates with an interview. Harly
does not ask for, receive or store the request.

## Proposal for a later version

- A request from the interview page, with a free text and an acknowledgement.
- Visible only to the owner of the application and the recruiters of the job.
  Interviewers and hiring managers do not see it. A dedicated permission if
  roles cannot express that.
- Whoever is responsible records the agreed adjustment, separately from the
  reason. Interviewers see only the adjustment they need to apply.
- Never sent to AI, webhooks, automations, search, logs, chat or exports to
  third parties. The notification email says that there is a request, not what
  it contains.
- Deleted on anonymization and erasure, and by default a set time after the
  hiring process ends. Included in the candidate's own export.
- Access is recorded in the audit log, without the content.

## Conditions before building it

1. The maintainer accepts that Harly stores data that may concern health.
2. Encryption at rest for the content, separate from the application.
3. Legal review of the notice shown to candidates and of the retention period.
4. A test that seeds a marker text and searches for it in every output.

## Alternatives

- **Contact channel only.** Chosen now: no sensitive data in Harly.
- **A free field in the application form.** Rejected: everybody who can read
  the application would see it, before the interview decision.
