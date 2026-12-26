# ADR-008: Who gets an email when an application moves

## Status

Proposed, for 0.7.0. Nothing here is implemented. Findings verified in the code
of 0.6.4 on 2026-12-26.

## Context

Companies disagree on whether a candidate should hear about every step. Some
want each move announced, some never, and some only want their own team told.
Today the answer depends on who makes the move, and teammates cannot turn down
the emails they get.

### What the candidate gets today

| Trigger | Email to the candidate |
| --- | --- |
| Move in the dashboard | Only if the recruiter ticks "Email the candidate". The dialog appears on a forward move into a stage whose candidate updates are on, unticked |
| Move by REST, MCP or an automation | **Yes, by default**: on a forward move into a stage whose candidate updates are on. Quiet into an offer stage until an offer was sent |
| Rejection | Only when asked for, optionally delayed |
| Reactivation | Only when asked for |
| Hired or withdrawn | None from the move itself |
| Application received | Always |
| Interview scheduled, moved or canceled | Yes unless the caller opts out. The reminder is automatic |
| Offer and signature | Yes, part of the flow |

`candidateEmailKind` in `features/applications/transitions.ts` decides it, and
`automaticMoveNotification` in `features/pipeline/offer-stage-email.ts` adds the
offer rule.

### What the team gets today

- One email per new application to **every** active member of the job's hiring
  team, or to the owners when the job has no team (`loadHiringTeamRecipients`).
- Interview notices to each interviewer.
- Nothing by email when an application changes stage. It takes an automation.

### What already helps, and is hard to find

- Each stage has a candidate updates switch (`job_stages.email_config`).
- Each stage can have a public name, so "Committee review" can read "In review"
  in emails and in the portal.
- A member can have a sender identity, so an email can come from a person or
  from the workspace address (`lib/email/sender-identity.ts`).

### Problems

1. Every new stage is created with candidate updates **on** (column default).
   Connecting an automation or an API client starts emailing candidates without
   anybody choosing it.
2. The same move emails or not depending on where it is made.
3. No workspace-wide setting: each stage of each job has to be changed.
4. No per-person preference or digest. A busy job sends one email per
   application to each member of its team.
5. No built-in way to tell the team, and only the team, about a stage change.

## Proposal

In this order. Each step is useful alone.

1. **Workspace policy for stage emails.** `never`, `ask` or `automatic`. It
   applies equally to the dashboard, REST, MCP and automations. A job or a stage
   may override it. The API gets an explicit per-request choice, which wins.
2. **Quiet by default for new workspaces** (`ask`). Existing workspaces keep
   their exact behavior: the policy is stored when the workspace is created, not
   as a column default, because settings rows are also created lazily (the same
   approach as native signing in 0.6.4).
3. **Notification preferences per person.** For each kind of event: right away,
   daily digest or off. In-app notifications stay.
4. **Internal follow-up of stage changes.** Tell the application's owner, the
   job's team or given addresses. It never reaches the candidate and says so.
5. **Neutral sender.** Let a workspace send candidate emails as "Hiring team"
   whatever the sender identity of the member who acted.

## Rules to keep

- A delayed rejection must not be given away by any new email, digest or
  internal notice that the candidate can see.
- Notices to the team carry no more candidate data than the recipient's role
  and job scope allow. Given addresses outside the workspace need a decision.
- Transactional emails (offer, signature, interview changes) are not covered by
  `never`: the candidate needs them.

## Open questions for the maintainer

1. Should `never` also silence "application received"?
2. Should existing workspaces be offered the change to `ask` in the interface?
3. May internal follow-up go to addresses that are not members?
4. Does the digest replace the per-application email by default, or only when a
   member chooses it?

## Consequences

The policy and the preferences need a migration (additive). The API and MCP
contracts gain an optional field. The behavior of automations that rely on the
stage switch must stay the same in existing workspaces.
