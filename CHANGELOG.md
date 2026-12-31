# Changelog

All notable changes to Harly are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Each version section is also the body of its GitHub Release: the release
workflow copies the section for the tag it publishes, so write it for
operators. How to cut a release is in [RELEASING.md](RELEASING.md). The
`@harly/cli` package has its own changelog in
[tooling/harly/CHANGELOG.md](tooling/harly/CHANGELOG.md).

## [Unreleased]

## [0.7.0] - 2026-12-31

A large feature release: the recruiter workspace, candidate portal, interview scheduling, evaluations, automations, imports and the API all grow. It has fifteen database migrations (`0172` to `0186`), which only add to the schema and run on start. Read what to do first and what changes by itself before upgrading.

### Before you upgrade

Back up the database and file storage first. If you come from 0.6.5 or earlier, read the notes for 0.6.6 as well. The same facts, with more detail, are in the [upgrade notes](https://docs.harly.dev/operations/upgrade-notes).

#### Do this first

- **Webhook delivery bodies older than 90 days are removed,** history from before the upgrade included. Set `WEBHOOK_DELIVERY_RETENTION_DAYS=0` before upgrading to keep them.
- **If you run your own scheduler,** add `POST /api/cron/imports` every 30 seconds, `bulk-operations` every 10 seconds, `team-digests` every 5 minutes and `candidate-care` every hour, keep `candidate-deletions` running, and allow `evaluation-jobs` 8 minutes. The bundled scheduler already does this.
- **Runs of automations from before the visual builder** that started less than three days ago finish after the upgrade and can write to candidates. To stop them, pause automations for the workspace before upgrading and cancel those runs before resuming.
- **Candidate links in email:** turn off click tracking in your email provider, and limit who can read proxy logs that record addresses.

#### What changes by itself

- **Candidate portals that are on:** the confirmation email and the repeated application notice carry a sign-in button, and candidates can replace their resume, state their availability and change their email. Withdrawing stays off until you turn it on.
- **Application form:** if your workspace can send email, candidates can save an unfinished application and get a link that works once; drafts and their files are deleted after 14 days. There is no switch.
- **Reports leave out imported people,** those from earlier CSV imports included: they are no longer in applications received, the funnel, sources, diversity or time to hire, so past figures can go down. If one is hired it still counts as a hire. Reports, their CSV and the scheduled email say how many are left out.
- **Automatic scores:** interviewers who still owe feedback no longer see the score of that application while blind feedback is on. People who can edit the job are exempt.
- **Every score shows its evidence coverage** as a separate figure, also in the API, MCP, webhooks and automations. Below half of the criteria weight there is no score and the reason is given.
- **Webhooks:** an endpoint with 20 deliveries given up in a row and no success for 72 hours is paused, also if it was already failing, and the people who manage integrations are told. "Pause" now keeps events for later; "Turn off" discards them.
- **Automations:** events from before an automation was published or resumed no longer run it. Needs attention starts with the failures already in your history, which you can clear together.
- **API keys and assistant connections** see only what their scopes cover, so a client may lose something it read before, such as a salary without `offers:read`. Keys that already have `automations:read` or `automations:write` start working on `GET /api/v1/automations` again, if their creator may manage automations.
- **Team email:** batch and digest choices already stored are now honoured, so workspaces created with hourly batches for new applications get that email in batches.
- **Notices you may get once:** upcoming interviews whose interviewer was removed, deactivated or suspended, and each integration that is already broken.
- **Outlook notification emails start arriving.** They were addressed to a calendar id before.
- **On phones,** the main sections move to a bar at the bottom of the screen.
- The portal's "Last update" date now reflects only what the candidate can see, so it can show an older date than before; `updatedAt` in the API and webhooks is unchanged.

#### What runs once after upgrading

- Database indexes are built in one step; with 200,000 candidates this took about 2 seconds, during which new applications wait.
- The scheduler links emails queued by earlier versions to their candidates, about 100 minutes for a million emails. Emails that name only an address are not linked.
- The `candidate-deletions` job prepares skills and employers for search, about 10,000 candidates a minute.
- Activity dates are filled in the background; lists may be slower for a few minutes.
- Allow about 450 MB of free database space for every 200,000 candidates.

#### What needs a setting or a permission

- **Full export of a candidate:** the new permission `dsar:export` belongs to owners and admins. If you have edited and saved the Admin role, add it there.
- **Off until you turn them on** in existing workspaces: candidate messages and requests about offers, withdrawal from the portal, job alerts, the job feed, the candidate survey, consent to stay in the talent pool, strict blind feedback, the stage email rule, team notices at a stage and reading interviewers' calendars. A workspace's first calendar connection turns calendar reading on and says so.

#### What cannot be undone

- The removal of old webhook delivery bodies.
- The first scheduler run deletes what candidates wrote on interview invitations that expired or were withdrawn more than 90 days ago, and their time zone.
- Deactivating a member deletes their private calendar feed, busy times and reserved times. A reactivated member adds the feed again; suspending keeps it.
- Old-builder automation runs left unfinished for more than three days are ended without acting. You can run them again from Needs attention.

#### Before going back to 0.6

- **Do not only change the image.** While 0.7 is still running, use `harly downgrade check` and `harly downgrade prepare`, or **Settings → Updates → Going back to 0.6** on managed platforms. `harly downgrade restore` and `discard` are also available, and upgrading again restores what was held. [Full steps](https://docs.harly.dev/self-hosting/operations#going-back-from-0-7-to-0-6).
- Go back to **0.6.6**, not to an earlier 0.6, which lacks its security fixes.
- Send the rejections that are still waiting: 0.6 stops reminding those candidates of their interviews, which could give the decision away.
- Pause integrations that send `notifyCandidate: false`: 0.6 ignores the field and could email candidates.
- Preparing also switches off the stage emails that "Never send" was stopping. Rejections cannot be switched off that way: 0.6 emails the candidate when the API or a workflow rejects without `sendEmail: false`.
- Unsubscribe webhook endpoints from the new events and disable automations that use new triggers. Links sent to candidates by 0.7 stop working on 0.6.

### Added

#### Candidates, career page and portal

- **Candidate portal messages:** candidates ask the team questions from their application and read the answers in the same conversation as email. The portal can also say what happens next and by when, per stage, once you set it.
- **Self-service:** candidates can withdraw an application (also from a link in the confirmation email, with or without the portal), replace their resume, state their availability, change their email with confirmation, and choose their language.
- New applicants open their application from the confirmation email with a single-use link, without a password. Someone who applies again to the same job is told their first application is already there, even with the portal off.
- **Offer requests:** candidates can ask a question, ask for more time or say they want to accept an offer without electronic signature; the team answers on the offer or under **Offers → Candidate requests**, also through REST and MCP, and the candidate gets a portal notice and an email in their language. An offer is accepted only when somebody who may record decisions confirms it.
- **Keep me in mind:** set a consent duration under **Settings → Privacy & legal** and candidates can agree to be contacted about later roles, renew or withdraw. A valid consent stops automatic retention from anonymizing the person.
- **Candidate survey:** three questions after an application ends, kept apart from any person, shown in Reports and `GET /api/v1/candidate-survey/summary` only for finished months and groups of five or more.
- **Job alerts:** people leave their email on the career page and get a weekly email about matching roles, after confirming the address, with one-click changes and unsubscribe. Subscribing makes nobody a candidate; it is on in new workspaces and the form needs email to be set up.
- **Application form:** it keeps what was typed through a reload or a lost connection, shows upload progress and offline state, and fills in a signed-in candidate's profile and resume. Candidates review details read from a resume, can have it read without AI, and are asked to reload if the questions or privacy text change meanwhile.
- **Accommodation contact:** a text and one email, phone or web address, shown on the application form and the interview preparation page. Harly takes no requests and stores nothing about who needs what.
- **Career page drafts:** save changes without touching the live page, preview them through a private link that lasts 24 hours, then publish or discard. Logo, colours and other brand settings still apply at once.
- When an application ends, the portal shows other open roles, job alerts and a way to delete one's data. The confirmation email and the success message say how soon to expect an answer, where you set a response time.
- A switch under **Settings → Email** for the email that confirms an application, on as before; the repeated application notice is still sent.
- Interview notices in the portal open the preparation page, including those already sent. The file a candidate downloads from the portal includes their answers about interviews.
- **Job feed in XML** for boards that accept one, turned on under **Settings → Hiring process**; it carries exactly what the career page shows.

#### Applications, pipeline and search

- **Review sessions** go through a stage or a filtered list with the keyboard. Rejections wait 10 minutes by default (configurable, 0 sends at once), so they can be undone.
- **Follow-ups:** a date and a note on an application, with a reminder as soon as the candidate replies. Also in REST and MCP.
- **Actions on many people:** move, reject, set the owner, tag, add to the talent pool or email up to 10,000, including everyone who matches a filter. You review first, see progress, can stop, see why each person was left out, and can undo moves and rejections until an email has gone out; owners and admins can do this for others' actions, which is audited.
- **Search** also matches tags, notes, skills, employers and job titles and says why, lets you act on a result and opens saved views. **Saved views** can be shared, duplicated and set as default, now also for Tasks and Talent pool, and never show more than the reader may see.
- **Talent pool** filters by consent, job, status, last contact and referrals, with background actions; likely duplicate candidates are listed with the reason, and a merge shows what stays, moves and is lost first.
- **Home** has "For you today", "To approve" views for jobs and offers, "Waiting on me" in the inbox and your interviews today.
- After a job is published without scoring criteria, its page asks what will be scored.

#### Interviews and scheduling

- **One scheduling dialog:** book a time while seeing who is free, offer specific held times, or let the candidate choose; also from the pipeline list and review sessions.
- **Self-scheduling by link or portal,** in the candidate's time zone, without an account or calendar provider. Candidates can move or cancel within your rules (otherwise they can write to the team), and the team sees who changed what and why; invitations can be resent, changed, extended and revoked.
- Booking links remind candidates, expire and tell the sender, and finish video links or emails left undone. The team is told when a candidate needs other times, and invitations show when the person changed stage or the job closed.
- **A preparation page** in the portal for each interview: time, format, link or directions, add to calendar, confirm, move or cancel.
- **Interview types** (length, people, rules, with a default per job or stage) and **availability** per person (weekly hours, time off, daily and weekly limits, with workspace defaults).
- **Interview kits:** which criteria each interview covers, with questions and minutes, a coverage view and a page beside the resume. A word list points out questions that may touch age, family, health or origin; it is not a legal check.
- **Calendars:** Harly can leave out times when interviewers are busy in Google or Outlook (only busy times are read, and each member can refuse) or in a private ICS address they add (only start and end times are read), stored encrypted and not available on Cloudflare Workers (`HARLY_ALLOW_PRIVATE_CALENDAR_FEEDS` allows private networks).
- **Outlook Calendar** can receive interview events instead of Google (beta, not checked against a real Microsoft tenant).

#### Scoring and evaluation

- **Scoring criteria per job,** with drafts, versions, private criteria, suggestions and previews. Text that could repeat a private criterion is withheld from emails, automations, exports and members without access to the job, and Harly AI and MCP refuse to send it.
- Each verdict shows its evidence; a person can confirm or change it with a note, and the reviewed score appears beside the automatic one. With published criteria a verdict is kept only if its quote supports it, usually one more AI request per evaluation (`HARLY_AI_SUPPORT_CHECK=off` skips it). Missing information is never counted against a candidate.
- Scorecards can rate each published criterion, including "did not assess"; existing scorecards stay as they are. **Strict blind feedback** (under **Settings → Hiring process**) also hides the automatic score from people who can edit the job while they owe feedback.
- **Re-evaluate** a job after publishing criteria, with estimate, progress, pause and cancel; publishing never starts it. Scores show when a newer resume arrived.
- **Compare up to four candidates** criterion by criterion and record a decision with its reason, also when rejecting or drafting an offer, and through MCP; it moves nobody.
- **How evaluations behave,** a report on coverage, weak verdicts, agreement with interviewers and corrections. Figures about fewer than five people are hidden, and it is no finding of bias or its absence.
- Candidates can see how their application is reviewed and ask for a person to review it, in the portal of jobs that show the AI notice. The notice can be drafted from your settings, with every version kept; review it, Harly does not state that it meets any law.
- Warnings when a resume or answer holds instructions to an AI, hidden or lookalike characters or keyword stuffing. The warning alone changes nothing, but such a passage does not count as evidence for a published criterion.
- **AI usage and limits** under **Settings → AI:** tokens by month, feature, model and job, a test with made-up data and a monthly limit, with notices at 80% and 100%. At the limit evaluations use the rules and say so, and other AI features explain why they stopped. Without a limit nothing changes.

#### Automations

- **Guided recipes,** ten ready to use, replace the starter templates; automations you already have are not changed.
- **New starts:** 14 more events (offers, no-shows, tasks, job changes and others), a candidate's message, a due task or follow-up, undelivered email, interview bookings and invitations, and time triggers such as days in a stage or an overdue task, with a preview of what is due and a choice of whether to run again; they need no new scheduled job.
- **New steps and conditions:** assign an owner, request feedback, notify the team, send a scheduling link, wait until a date (up to 180 days), choose whether a move emails the candidate, and conditions on owner, dates, upcoming interview, language, score status and coverage, with a warning when one can never match. People are told only about records they can open, without offer terms or private criteria they may not see.
- **See what happened:** an Activity tab with every run and step, a Needs attention tab, retry (up to 100 at once, with the current version if you changed it) refused when it could repeat something done, a failed run retried only once, mark failures as dealt with, and "Why didn't it run?" for one candidate.
- **Test without doing anything:** what each step would do and why, on a past event, a candidate or sample data. A test never calls the AI and hides what you may not see.
- **Alerts and approvals:** one notice when runs keep failing or an outcome is unknown, and notices to approvers, who no longer need permission to manage automations and decide under `/dashboard/approvals`.
- Change who an automation runs as (with a warning when that member has left, is suspended or can no longer do its steps), edit its limits, compare versions, duplicate, export and import (imports arrive as drafts without record ids, addresses or secrets, and cannot be published while something is missing), and keep secrets for steps encrypted under **Settings → API & webhooks**.

#### Email, notifications and the team

- **A communication log** on each candidate: what was sent, what is waiting (which you can cancel) and what was not sent and why, also read-only in REST and MCP. The candidate's own download does not include it.
- **Candidate emails** under **Settings → Email:** ask, send automatically or never send stage updates, per workspace, job or stage, with a wait, sender name and preview. New workspaces start with "Ask", which sends none for API, MCP and automation moves that do not request it.
- **Notification preferences** under **Account**, by category, with batches, digests, quiet hours and time zone, workspace defaults, follow and mute (muting does not silence mentions, assignments, feedback requests or approvals), optional email for mentions not read within five minutes, and a Notifications page. Harly AI and MCP can read and change your own settings.
- **Tell the team when somebody reaches a stage:** name the owner, hiring team, roles or members; each gets a notice and an email by their preferences (one per person for a bulk move), only if they may see the candidate; emails need the `team-digests` job. Also in REST and MCP.
- Notices for a finished re-evaluation, all requested feedback being in, and an import that is ready to review.
- **Feedback** in Tasks: what you owe and asked for, reminders, requests for up to 50 applications at once and shared reviews.
- **Teams channel notifications** through a Workflows webhook; a workspace keeps Teams or Discord. Not available on Cloudflare Workers.

#### Imports

- **Background imports** that survive restarts, with pause, resume, cancel and retry without duplicates, a preview of every row, results as CSV, history and undo for 30 days of records nobody touched. CSV files hold up to 50,000 rows (20 MB) and ATS imports 50,000 people, with optional resumes; broken or repeating source data stops or is skipped.
- **Greenhouse (beta)** with Harvest v3 credentials: profiles, experience, education and optional resumes into one job. Not tried with a real account; stages, history and notes are not imported.
- Source credentials are stored encrypted for 72 hours at most, requests go only to each provider's addresses and answer sizes are limited.

#### API, MCP and webhooks

- **More webhook events,** chosen per endpoint; existing endpoints get none of them until selected. Endpoints can be limited to jobs or departments, rotate secrets with both signatures for a while, and have a searchable delivery log with replay and a catalogue of events.
- **REST and MCP:** candidates with the dashboard's filters and `search`, more filters on applications and tasks, outstanding feedback and reminders, hiring decisions, imports, an application's evaluation (private criteria only for keys with `jobs:read` whose creator may see them), availability and talent pool consent, scoring criteria, job stage `candidateNextStep` and `candidateResponseDays`, and interview invitations with free times and types.
- **Email control over the API:** `notifyCandidate` (`true`, `false` or `"policy"`) says whether a change emails the candidate, and jobs' and stages' email rules, move previews and cancelling a waiting email are available. Without `notifyCandidate`, responses are as before.
- **Automations over the API and MCP:** read, compare, export, import, test, explain, retry, cancel and acknowledge runs and change the run-as member. Creating, editing and deleting over the API stay withdrawn.
- Three n8n example workflows, and an OpenAPI file with named objects and every webhook event and scope.

#### Cloudflare Workers

- **AI works on Workers** with the official endpoint of OpenAI, Anthropic, Google, xAI, OpenRouter, Groq, DeepSeek, Mistral, Together AI, Fireworks and Cerebras, and "Connect with OpenRouter" and imports from other systems no longer fail there. Azure OpenAI, Ollama, OpenAI-compatible servers and custom endpoints still need Docker or a VPS; a workspace set up with one shows why AI is unavailable.

#### Privacy, data and operations

- **Full export of one candidate** for a formal access request: somebody reviews every entry, leaves out what concerns others with a reason and downloads one archive, all audited. It does not by itself make an answer legally complete.
- **Legal holds:** **Settings → Privacy & legal** lists released holds awaiting a decision and holds whose documents were since erased.
- **Unfinished permanent deletions** show in the trash with the reason and **Try again**; for a disconnected provider, whoever may delete can confirm they removed the entries by hand, which is audited. Roles limited to some jobs see these for their own people.
- A documentation page on what scheduling keeps, for how long and where it goes.
- Settings, Integrations shows each integration's status, what to do, a Test that writes to nobody and recent activity; whoever can repair one is told once when it starts failing.
- Setup asks whether to turn on the candidate portal; existing workspaces with it off see a notice they can dismiss.
- A way back to 0.6 without losing data (`harly downgrade`).

### Changed

#### Interface and settings

- A card on the board is a real link: Enter opens it and Space no longer does.
- Automations that start each other stop after 50 runs of one chain in 24 hours, and the run says so. What a person does, such as completing a task or signing, always starts a new chain.
- Inbound webhooks with JSON nested more than 32 levels are refused with `400`.
- **Large workspaces are much faster.** Measured with 200,000 candidates: the pipeline of a job with 20,000 people opens in 0.2 seconds instead of 2.5, Documents in 0.1 instead of 3.8, and a candidate in 0.2 instead of 0.5. Calendar, dashboard and candidate lists are faster too. Pages send only the texts they use: career, application and portal pages are about 90% lighter than in 0.6, and dashboard pages about the same.
- **Settings are regrouped** into Workspace, Hiring, Communication, Candidates, Connections and System, with new names (General, Signatures, API & webhooks, Privacy & legal) and old links forwarded. The delivery log has its own page, team defaults are under **Settings → Notifications**, and hiring notices and self-identification moved to Privacy & legal.
- People who manage interviews can set up interview types without permission to edit settings, so coordinators now see **Settings**.
- Settings search finds every setting in all six languages, also from the command menu.
- **On phones** More holds Reports, the career page, templates, automations, documents and Settings, by permission; on tablets Settings is in the header. The dashboard no longer waits for counts and notifications.
- Candidate lists, pipeline, Tasks, Talent pool and jobs are filtered and paged on the server, take several values per filter and keep old links and saved views; the jobs list keeps its filters in the address.
- The pipeline list, people, members and delivery log use the candidates table; in the pipeline list `Space` no longer opens a row and changing the stage tab clears the selection.
- Side panels behave the same everywhere and ask before discarding changes. Deleting a role, a sign-in provider or a saved signature, turning off a portal sign-in method and disconnecting an integration now ask first.
- Darker secondary text, error red and avatar colours (lighter in dark mode) for readability; a compact cookie notice that Escape closes; German uses "du" and Dutch "je" everywhere.
- "Add evaluation" opens your saved scorecard, dragging a card moves only that card, "Mark all as read" leaves newer items unread, and "Today" follows your time zone. In the career page builder Cmd/Ctrl+S saves a draft; **Publish** is separate.

#### Behaviour

- **"Never send" is an upper limit:** no job or stage can be looser than the level above it, from any surface (`stage_email_rule_not_allowed`), and waiting stage emails it covers are not sent. Looser rules already saved have no effect, which settings and the stage editor say; with "Ask" or "Never send", API and MCP moves that do not ask for an email send none. It also stops rejection emails over the API, MCP and in workflows: the application is rejected without one, and a request that asks for it gets 422 `stage_emails_disabled`. Rejections made by a person in Harly, written messages and interview, offer and sign-in emails are not affected.
- **Legal holds:** lifting one lets retention apply again, after showing what would happen and waiting 24 hours. Holds released by earlier versions keep protecting until confirmed under **Settings → Privacy & legal**.
- **Permissions in automations:** publishing a change to an automation that runs as another member needs the author, approver or publisher to be able to do its steps, and a suspended member or one who cannot open the record cannot decide an approval.
- **Pausing automations** returns at once; no new action starts, but one already started can still send its email. Events skipped while paused are recorded with the reason.
- **Duplicating a job** copies stages and rules, questions, document requirements, kits and criteria (as a draft) and says what it leaves out.
- **Merging** retires scores that no longer match the combined profile, keeping them in history. Merging is refused during a legal hold, a bulk action, a waiting rejection email or two interviews at the same time.
- **Withdrawing an application** closes the document requests waiting on the candidate, and feedback reminders stop when an application is hired, rejected or withdrawn. Email and digest users now also get reminders for feedback asked from a profile.
- **Team messages** about a candidate only reach people who can see that candidate, checked again when sent; bulk actions notify once (webhooks and automations still get every change), and bulk email skips anyone whose rejection has not reached them yet.
- **Bulk email from the candidates list and the talent pool** skips people whose consent expired or was withdrawn when they have no active application; those never asked are still emailed. Left-out recipients appear as cancelled in the delivery log.
- **Imports** start no automations or webhooks unless you turn that on, and imported people are not counted as new applicants until moved. **Import candidates** is now a page. Before starting, it warns that people you permanently erased cannot be recognized and would be created again.
- Extending an offer is refused if the application stops being active; scheduling by hand warns when an interviewer is busy; times held for candidates count toward interview limits.
- The portal's application form is the public one, so sections a job requires are required there too. Password-only portal sign-in is refused without outgoing email, and only one workspace per installation can have the portal.
- Automatic evaluation can be on without an AI provider and then uses the rules. The assistant explains scores by criteria and never ranks candidates or advises whom to reject (`candidates_compare` in MCP keeps your order). The starting rejection email no longer promises to keep the profile.
- Anonymized people no longer appear in the review queue, stalled lists or offer approvals.
- Integrations: each has one **Test**, limited to five per ten minutes; the Microsoft Teams test sends no email; email, mailbox and Discord problems appear with the others, and connection changes are audited. Scorecard rating anchors show only to members who can view jobs.
- Emails about a self-booked interview link to change or cancel it, in the candidate's last chosen time zone.
- **Cloudflare Workers:** the Worker is about 53 MiB, below the 64 MiB upload limit, with nothing removed.
- The report-only Content-Security-Policy lists where pictures may come from, per your storage settings; it blocks nothing.
- Dependencies updated, including Next.js 16.5, AI SDK 7.1, Better Auth 1.7.31, nodemailer 10.6.11, sanitize-html 2.19 and SimpleWebAuthn 14.2.

### Removed

- The Greenhouse import with a Harvest v1 API key, which no longer worked. Use the Harvest v3 import.

### Fixed

#### Candidates and applications

- Merging duplicates no longer fails with an error when one of them books an interview or is moved at the same moment.
- Retrying an automation run that started more than about 24 days ago finishes it. Its steps ran, but the run stayed as running and was later marked as expired.
- **Cloudflare Workers:** automations started by an inbound webhook with a payload schema work. They were refused, because Workers cannot run the generated check.
- Several pages, such as jobs, apply and some settings, no longer redraw after opening when your time zone or language differs from the server's. Task due dates show the right day everywhere: west of UTC the dashboard could show the day before.
- **Accessibility:** controls, editors and file fields that screen readers announced without a name have one; the calendar, board, full-screen editors and review session can be followed with a keyboard and a screen reader; warning labels and inactive tabs are easier to read.
- **One event that cannot be processed no longer holds up the automations and live updates of the others.** It is tried again less and less often, and an automation it should have started shows a failed run with the reason.
- **Webhook endpoints limited to some jobs or departments** no longer receive offer, task and import events of other jobs.
- A candidate who edits their profile in the portal now notifies integrations and automations.
- A rejection the candidate has not been told about can no longer be inferred from missing reminders, cancelled interviews, portal dates or an archived stage, and archiving that stage no longer counts as a move in reports.
- An evaluation that finishes after two records were merged stays with the person kept. Deleting a candidate also removes their copies in automations, AI chats, the API and queued email.
- Removed members no longer loop between two pages; removing one signs them out and offers to replace the shared invite link.
- People imported from Ashby, Greenhouse, JOIN, Lever or Workable are labelled so, past imports included, instead of "CSV import".
- The pinned candidate header hides name, photo and phone while identities are hidden.
- Structured data of public jobs holds the whole text, marks direct application, and has valid remote countries and logos.

#### Interviews and integrations

- Editing an interview no longer turns observers into interviewers or overwrites a simultaneous change, a late replacement video link reaches the candidate, and moving an interview no longer leaves a second Zoom meeting behind.
- Removing every guest clears the Google Calendar guest list, and calls to Teams, Google and Cal.com end after 10 seconds without a missing meeting blocking a deletion.
- Saving Discord or Telegram notifications with more than 20 events no longer fails. The MCP description of `applications_move_stage` states the real email rules.

#### Automations

- A large burst of runs can no longer make Harly stop responding (installations using automations since 0.2.0).
- An event delivered while all automations were being resumed no longer runs, an event delivered twice or a delayed run counts once against the per-minute limit, and runs no longer wait when the database clock is ahead.
- Two simultaneous approvals both count and the first of several no longer errors; the version history opens again in the Versions tab; an automation that cannot be read no longer blocks others; `task.created` from the dashboard includes the candidate, application and job.

#### Interface

- Failed saves in Settings and Account keep what you typed and leaving with unsaved changes asks first.
- The Documents page loads 50 at a time, so very large libraries no longer exhaust memory; slow file storage can no longer stall a deletion or anonymization.
- ⌘K opens the first result of the new search; lists no longer scroll sideways on tablets and keep keyboard focus; on phones, closing a panel returns focus; printing and dark-mode pages drop menus and print light.
- "Jobs to approve" no longer counts offers, "Assign to job" keeps the selection when cancelled, role selectors have accessible names, editors are not downloaded until opened, dates and reduced-motion onboarding no longer flash, the legal hold notice says it also prevents deletion and anonymization, and source figures on Reports are spaced on phones.
- **Cloudflare Workers:** notices, emails, chat and calendar posts and automation triggers are no longer lost after a response is sent, and a scheduled job that fails silently is recorded.
- `harly init` no longer accepts an address the app refuses to start with; see the CLI changelog.

### Security

- Signing pages send `Referrer-Policy: no-referrer` and `Cache-Control: no-store` as response headers, like the other personal links.
- **Cloudflare Workers:** pages opened from a secret link send `Referrer-Policy: no-referrer` and are not stored by caches, as in Docker.
- **Review without names:** new team notices and queued team emails are stored without the candidate's name, instead of only hiding it when shown. Those stored earlier are still hidden when shown. Emails that an automation sends to a teammate are hidden when sent, as before.
- **Cal.com candidates are no longer added to Harly's calendar event** on edit or retry, which sent them a second invitation with the interviewers' addresses. Events that already include them drop them at the next edit.
- **Review without names** now covers the bell, the Notifications page (old notices too), the API, MCP, email to the team, and Slack, Discord, Teams, Telegram, Outlook and Zoom posts.
- Automation runs, approvals and notifications no longer show names or text about people or records you cannot open, or that were deleted or anonymized; failed steps store no query values or addresses.
- Anonymizing or deleting a person removes their name and address from saved view names and from delivery notices that quote their address.
- Changing a candidate's email asks for the password or a recent sign-in, signs them out everywhere and revokes pending links. Candidate links are single-use, expire and are stored hashed.

## [0.6.6] - 2026-12-28

A security release. Please update as soon as you can, and read the first point under Changed before upgrading. It has no database migrations.

### Security

- Workspace security settings are enforced more consistently for signed-in members, including on downloads, data requests and workspace administration. Update as soon as possible.
- The AI assistant handles the content of messages more strictly. Its answers show images as text, and the tasks it lists link only to pages of Harly.
- A resume or an email can no longer stall or stop the server. PDF and Word files are opened in a separate process that is stopped when it needs too much memory or time, and text from outside is processed within fixed limits. This limits resources only: it is not a protection against the content of a file.

### Changed

- **Before upgrading, if you use an IP allowlist behind a reverse proxy,** check that `TRUSTED_PROXY_IPS` is right: the rules under Settings → Security now apply to every request of a signed-in member. The access control page of the documentation explains how an owner gets back in.
- **On upgrading**, the scheduler reads once every resume stored in the last seven days that has no extracted details (sample data left out). If AI is configured, that is one call to your provider for each of them.
- The scheduler must be running, as before; it now also reads the resumes that were left waiting. If you run Harly from source, build it with `pnpm build`.
- A resume or document that exceeds the new limits is kept and can be downloaded, and its candidate page says it could not be read. This also happens to Word files with an unusually large amount of text or formatting. Resumes in the old `.doc` format are accepted but their text is not read, as in earlier versions: ask for PDF or `.docx` if you need it. Resumes left unread by a restart or a burst of uploads are read later by the scheduler, five a minute, at most twice each, for up to seven days.

### Fixed

- **Members with an authenticator app can sign in with their password.** The sign-in page now asks for the code, or one of the backup codes. Earlier versions did not, so the sign-in could not be finished.

## [0.6.5] - 2026-12-28

This patch protects signed documents and completes the anonymization of candidates by data retention. It also keeps internal mail out of the data candidates download, stops automations from revealing a rejection early, and repairs automation conditions that never matched. Upgrading from 0.6.4 requires no new database migrations. **Back up your database and file storage before upgrading if data retention is, or ever was, turned on.**

### Changed

- The `retention-enforcement` job may take up to two minutes on large workspaces. If you call the scheduled jobs yourself, allow it that long.
- **Data retention no longer deletes signed documents.** A document that anyone signed, or that belongs to an accepted offer, is kept with its files and signature record and renamed "Retained document". It still identifies the person. Unsigned documents are deleted, and signature requests still open are closed. Signed documents that an earlier version already deleted cannot be recovered.
- Data retention removes much more about an anonymized candidate: what your team wrote about them, their tags, AI chats and automation data. In AI chats about several people, only the messages that may concern them are removed. Scores, ratings, criterion names, offer title, salary and equity, dates, outcomes and authors are kept. This cannot be undone. Candidates that earlier versions already anonymized are cleaned after the upgrade, also where retention has since been turned off.
- Data retention leaves candidates alone who have a document that was ever under a legal hold, released or not.
- A candidate's own data download counts mail as theirs when it was written in Harly, or sent from or to their profile or application address, an address their offers were sent to for signature, or one they signed in with to download their data. An address of your team never counts, their profile address included: users and former members, invited people, the addresses the workspace sends and receives with, and anything at your own mail domain. Mail from other addresses, and mail that only had them in copy, is left out.
- Consent records, the audit log, signature records, data request notes and the email suppression list are not cleared by data retention.

### Fixed

- **A candidate with a Zoom interview can be deleted for good, and the meeting is deleted with them.** Zoom was never asked, so the deletion was always refused. If Zoom does not answer or its connection has expired, nothing of the candidate is deleted and Harly says what to check; trying again continues where it stopped. A meeting that no longer exists in Zoom does not stop it. If Zoom was disconnected, reconnect it to delete.
- **Cloudflare Workers:** the Worker fits under Cloudflare's 64 MiB upload limit again, whatever folder it is built in. 0.6.4 exceeded it from almost any folder, so it could not be uploaded. Build with `pnpm --filter web build:workers`, which now rewrites the bundle as its last step; no setting or feature changes. Docker is not affected.
- A Zoom request that gets no answer ends after 15 seconds, and a meeting created while its candidate was being moved to the trash is not left behind in Zoom.
- **Deleting a candidate for good works again after they signed, declined or were sent an offer in Harly.** It was refused with "Could not reach the external signature provider". Files are now erased last, when nothing can refuse the deletion any more.
- **Resuming automations no longer runs what happened during the pause.** With all automations of the workspace paused, every event was kept and ran at once on resuming, although the screen says otherwise; with a single automation paused, the events of the last minute did. What had already started before the pause still goes on. The exception is an automation from before the visual builder that was not published again since: a run of it that has waited more than five minutes may stay "running" without continuing, as in earlier versions. Publish the automation again so that this does not happen to its next runs. Runs that 0.6.4 or earlier kept during a pause that is still active are cancelled on resuming.
- An automation no longer acts on something that happened shortly before it was published. An event can wait up to a minute for the scheduler, so publishing "when a candidate is rejected, send an email" could write to somebody rejected just before.
- **Data retention now keeps a signed document through every pass when its signature request was voided on 0.2.x.** Before, a second pass could delete the document and its file.
- **Data retention now archives an anonymized candidate's open DocuSeal requests, including offers,** and retries while DocuSeal cannot be reached. A request voided or withdrawn in Harly is no longer marked pending again by what DocuSeal reports. If it was signed before the archive, the signed copy is saved. Requests for documents that 0.6.4 or earlier already deleted must be [archived by hand](https://docs.harly.dev/security/privacy#signed-documents).
- **Privacy: anonymization now also clears copies that carry the id of a duplicate merged into the candidate,** which kept the duplicate's name and email. Candidates already anonymized are cleaned after the upgrade.
- **Data retention, permanent deletion and legal holds now cover native offer letters,** including replaced ones. Before, retention and deletion left unsigned letters with the candidate's name and pay, and their files, and a legal hold on a letter did not protect the candidate. Candidates already anonymized are cleaned after the upgrade. Letters left by earlier permanent deletions [have to be found and deleted by hand](https://docs.harly.dev/security/privacy#signed-documents).
- Candidates that data retention may not touch because of a legal hold no longer fill every run, which stopped retention for everybody else.
- Data retention stays fast with many candidates and legal holds, and a run no longer starts more work than it has time for.
- A voided DocuSeal request that no longer exists at DocuSeal is treated as closed instead of failing on every run.
- An AI chat message sent where a removed one was is no longer stored as "removed".
- **Privacy: more server errors are logged without the values they held,** including failed referrals, bulk applications, AI agent actions and sign-in emails.
- **Cloudflare Workers:** Harly answers again. Since 0.6.0 the sign-in page, the dashboard, the career site and parts of the API failed with error 500, because the code that takes a photo from a resume loads an image library that Workers does not have. That one feature is not available on Workers and its setting says so; candidates keep their initials or an uploaded photo. Docker is not affected.
- While a rejection email is waiting to be sent, automations started by that rejection hold every action the candidate could notice until the email is out.
- **Privacy: a candidate's own data download no longer includes what your team wrote to each other.** Mail between teammates kept in the candidate's conversation, files your team uploaded and your team's tags were included. The download now holds the mail sent from or to an address known as the candidate's, the files they provided and the resume of each application, and says how many messages and files were left out. A formal access request can cover more than this download: the [privacy guide](https://docs.harly.dev/security/privacy#data-subject-requests-dsars) explains how to answer one. Your team's own exports still include tags.
- AI provider failures are recorded for every supported provider, so a refused key or an unknown model shows in Settings and on the dashboard, once, until it works again. Before, most providers failed without any notice. Only the status and the provider's error codes are kept.
- **Privacy: a failed AI call no longer writes candidate data to the server log.** The error held the whole request, which could include a candidate's resume, and sometimes the model's answer. Only the status and the provider's error codes are logged now. **Check your old logs before you upgrade,** because upgrading deletes the container's log: [how to find and handle them](https://docs.harly.dev/self-hosting/operations#candidate-data-in-logs-from-0-6-4-and-earlier).
- Database errors no longer write the values that were being saved to the server log.
- Automation conditions on the stage, tags, source and job level work. The builder's presets and one starter template used fields that no record had, so they never matched. **Published automations keep behaving as before:** open the ones the builder marks, accept the replacement and publish them again.
- The screening starter template acts on the stage's type, so it also works with renamed stages.

## [0.6.4] - 2026-12-26

This patch is about reliability: it repairs imports, candidate and interview emails, the candidate portal, offer documents, DocuSeal and Slack delivery, and automations. Upgrading from 0.6.3 requires no new database migrations. Read **Changed** before upgrading if you use automations that reject on a score, or data retention.

### Changed

- Automations can no longer reject an applicant, or erase their data, from an evaluation score or recommendation without a person's approval. **Check your workflows before upgrading:** the ones that do this now stop with `SCORE_REJECTION_NEEDS_APPROVAL` until you add an approval step after the score. The starter template that rejected low-scoring juniors now tags them and creates a review task.
- Data retention also clears an anonymized candidate's cover letter, answers, application snapshot, rejection note, messages, synced mail, portal access and queued copies. Candidates that earlier versions already anonymized are cleaned automatically in the background after the upgrade, also where retention has since been turned off. This cannot be undone.
- New installations deliver offers through native signing, so candidates can sign in the portal. Existing workspaces keep their current setting. With native signing, offers sent through the API need a signature field placed first.
- Bulk moves on the pipeline need every selected application to be active. Reactivate rejected or withdrawn ones first; dragging a single card is unchanged.
- API, MCP and automation moves into an offer stage no longer email the candidate until an offer has been sent.
- Interview emails have a "Join the meeting" button. The "Download .ics" link is gone; the calendar file is still attached.

### Fixed

- Links in the application form can be typed without `https://`, as the examples show. A link the server would refuse is now listed with the other problems.
- Bulk applicant assignment now requires an explicit owner choice before saving, so opening the dialog can no longer accidentally remove owners.
- An import from Workable, Ashby, Lever or JOIN that stops part way reports what was saved, what was already there and how many candidates were not processed. Running it again adds only the missing ones.
- Imports from Ashby read candidates again and show the reason when Ashby refuses a request.
- Imports from Workable read full profiles, including skills, and continue past the first page.
- An import in which no candidate could be read now fails and says why. It used to end as a success with nothing imported.
- Imports from JOIN keep LinkedIn, GitHub and website links.
- The Greenhouse import says why it no longer works: Greenhouse removed the API it uses, Harvest v1, on August 31, 2026. Export your candidates from Greenhouse as a CSV file and import that instead.
- The import drawer locks its fields while an import runs and ignores responses from an import you closed.
- Resume uploads now track the selected file, the candidate portal honors job-level resume settings, and hosted application confirmations link to the portal when available.
- Submitting an incomplete application lists everything that is missing next to the button, in the candidate's language, and moves to the first problem. The form used to look as if the button did nothing. A required resume and phone number are now marked with an asterisk.
- The Google Calendar link in interview emails saves the correct hour in every time zone.
- Custom interview and offer templates use the candidate's language. Every custom interview invitation now includes the date, time and time zone, the place or meeting link, and your message to the candidate.
- Interview emails to interviewers use the email language each teammate saved in their account.
- "Review application" in the new-application email opens that application instead of the candidates list.
- Default stage names in candidate emails are translated.
- Saving an email template saves every language you changed, and names any that could not be saved.
- Save, Discard and "Send me a test" in the email template editor can be reached on a phone. They used to be cut off.
- Candidate profiles fit a phone screen, so the edge and close button of their dialogs are no longer cut off.
- The Outlook setup steps list the permissions Harly requests: `Calendars.ReadWrite` and `OnlineMeetings.ReadWrite`.
- Email settings no longer say that Harly sends from a shared address when no provider is configured.
- When a rejection email is delayed, the candidate portal waits for it too. It used to show the rejection at once. Undoing the rejection in time puts the application back in its stage. If you cancel the email instead, the portal keeps showing the application as in progress.
- Rejecting with a delayed email is refused while the candidate has a sent offer: the offer has to be withdrawn at once, which would give the decision away. Reject without a delay, or withdraw the offer first.
- Applying again to the same job while a delayed rejection waits no longer creates a second application.
- The cancellation email no longer offers a new interview time when the application is closed.
- Offer letters and other documents Harly generates or fills in are readable again. Most letters were invisible. Documents generated before this update keep their original file, so withdraw and send again any pending offer whose letter cannot be read. New files are about 1.2 MB larger, because the whole font is included.
- A delayed rejection no longer cancels the candidate's interviews ahead of its email, which gave the decision away. They are canceled once the candidate has been told, and undoing the rejection before that keeps them. They cannot be edited meanwhile. Interviews that start before the email is due, or within an hour after it, are still canceled at once.
- Automations start right away when the database server's clock is slightly ahead of the app's. They used to be refused and left for the next scheduler run.
- Automatic evaluations interrupted by a restart or crash resume instead of staying in progress forever.
- The candidate portal finds pending offers, documents, signatures and interviews in every open application, nearest deadline first. It only looked at the five newest and could say there was nothing to do.
- Confirming or asking to move an interview from the portal no longer reports success when the interview was cancelled or moved in the meantime.
- The portal keeps cancelled interviews in the history and dates each event by when it happened.
- While a DocuSeal signature is being confirmed, the portal no longer lets the candidate sign again or decline.
- DocuSeal webhooks are no longer refused with "Invalid signature". The `X-DocuSeal-Secret` header has to be set in DocuSeal's webhook settings.
- Several copies of the same DocuSeal completion arriving at once no longer return errors.
- Harly says when a DocuSeal edition cannot create signature requests, and leaves the offer as a draft. Sending offers and documents needs DocuSeal Pro; the open-source image that Harly bundles cannot do it. Native signing does not need DocuSeal.
- The documentation no longer suggests `http://docuseal:3000` as the DocuSeal address, which Harly refuses. It has to be a public HTTPS address.
- Candidates who open a portal link while signed out, such as "Review offer" in an email, return to that page after signing in.
- Pipeline bulk actions say how many applications they accept (100, or 200 for owner changes) before you submit, and let you keep only that many selected. The board and the list offer the same actions for the same selection and explain why one is unavailable.
- Interview availability is checked again when the panel changes, warns about candidate double bookings when editing, ignores outdated responses, and says when it could not be checked.
- Slow webhook endpoints no longer hold up the others or push a dispatch run past the scheduler's timeout.
- A slow, failing or rate-limiting Slack no longer delays or stops outgoing webhooks. Slack requests time out after 10 seconds, and failed messages are retried from the queue.
- A webhook endpoint that answers with a NUL byte no longer receives the same delivery over and over.

### Security

- Portal sign-in accepts only portal pages as a return address. Passkey sign-in could redirect to another site.

## [0.6.3] - 2026-12-26

This patch repairs new installations and invite links, which could not create accounts since 0.6.0, and fixes the candidates directory, Inbox, automations, interview reminders and email delivery. Upgrading from 0.6.2 requires no new database migrations.

### Changed

- Rejecting, withdrawing or hiring now cancels that application's upcoming interviews. The candidate and the interviewers get the usual cancellation email, even when you chose not to send a rejection email, and calendar events and video meetings are removed. Interviews whose time has passed still wait for you to mark them as completed or no-show.
- The candidates search covers the whole directory as you type, without pressing Enter.

### Fixed

- **New installations and invite links work again.** The sign-up page failed with an error on every visit since 0.6.0, so the first owner could not create an account after entering the setup token, and people with a shareable invite link could not join.
- Finishing onboarding shows the "ready" screen with the suggested next steps, for owners and invited members. It used to jump straight to the dashboard.
- In the job editor, **Publish** always appears on the last step. After jumping or scrolling there quickly, or in a tall window, the editor could stay on the step before.
- **Next** and **Previous** in the candidates directory change the page. They used to reload the first page, so only the first 50 candidates could be reached.
- A candidates search or filter without results keeps the search box and filters and says that nobody matches, instead of "No candidates yet".
- **Load more** in the Inbox shows older conversations. The list always stopped at 40.
- Interview reminders are no longer sent for applications that were rejected, withdrawn or hired, including those closed before this upgrade.
- Emails are retried when the SMTP server is down or drops the connection before the message is handed over. They used to be marked as failed for good, without telling anyone. When the connection is lost during the handover, Harly still does not send the message again, because it could arrive twice, but now alerts the sender and admins.
- Automations run for every candidate when several people apply to, or are moved in, the same job within 30 seconds. All but the first could be skipped.
- One malformed email no longer stops the connected mailbox from importing the messages after it.
- The candidates CSV export respects "My candidates" and "No movement". It used to include everyone else as well.

### Security

- The automation editor's candidate, interview, job and stage pickers, and its preview and test run, only show records inside the member's role scope. Members limited to certain jobs could see the names and email addresses of other candidates.
- Updated the HTML parsing library `domutils` to 4.1.2, which fixes published denial-of-service advisories for deeply nested HTML.
- The container image includes Alpine's fix for a high-severity `busybox` vulnerability (CVE-2026-124747).

## [0.6.2] - 2026-12-10

This patch restores visual consistency across the recruiting dashboard and makes demo verification recoverable when it fails or stalls. Upgrading from 0.6.1 requires no new database migrations.

### Fixed

- The public demo shows an error and a retry action when browser verification fails or stalls.
- Restored consistent display-title tracking, hairline icon tiles, and quieter search fields across the dashboard. The Jobs list shows its result count once.
- Restored single-chevron selects and the original card title tracking. The candidate directory uses the softer search field and the same label sizing across desktop filters. Fresh and reseeded demo workspaces use Harly’s original illustrated portraits.

## [0.6.1] - 2026-12-07

This release adds plain text and JSON Resume uploads for candidates and recruiters. Upgrading from 0.6.0 requires no new database migrations.

### Added

- **Plain text and JSON Resume uploads.** Candidates and recruiters can now upload `.txt` (`text/plain`) and [JSON Resume](https://jsonresume.org/) (`.json`) files alongside PDF, DOC, and DOCX. Uploaded `.json` files are validated against the JSON Resume structure, and JSON Resume files are mapped directly into candidate autofill fields and structured profile details (summary, skills, work experience, and education).

## [0.6.0] - 2026-12-04

This release reworks the hiring flow end to end: every way of moving, rejecting, hiring, scheduling or making an offer now follows the same rules, each action is available only at the step where it makes sense, candidates can reply to every email, and offers have a full lifecycle. It adds voluntary self-identification and hiring notices (with Canadian rules), records where career site applicants come from, and lets ChatGPT connect over MCP again. The interface keeps the look of 0.5.3, with pages that use the full width of the screen and redesigned settings. Three database migrations (`0169` to `0171`) run automatically on start; take a backup first (`harly backup`).

**Breaking for API and automation users:** hiring now needs an accepted offer or an explicit reason, and offers can only be created at an Offer stage. See Changed.

### Added

- **Where applicants come from.** Career site applications record their source from the link the candidate followed: `utm_source` (or `source`, `ref`, `gh_src`) in the job link, otherwise the external site they came from, such as a Google search. LinkedIn, Indeed, Google, ChatGPT, WhatsApp, Computrabajo and about 30 other sites are recognized in any spelling; other values are kept as written. Campaign details are kept with the application. Previously every career site application was recorded as "Career page". Reports show a logo or icon for every source, including unknown ones.
- **Connect with OpenRouter.** In Settings → AI, choose OpenRouter and select Connect with OpenRouter to sign in and let Harly store a key for your own OpenRouter account instead of pasting one. Usage is billed to your OpenRouter credits, the key is stored encrypted like any other, and no new environment variable is needed. Harly still cannot use ChatGPT or Claude consumer subscriptions.
- **Voluntary self-identification.** Settings → Hiring can add optional equal-opportunity questions to the application form, with the official wording for the United States, the United Kingdom or Canada, or your own questions. Every question has an "I don't wish to answer" choice, answers are stored apart from the application, never shown to the people who evaluate it and never used in scoring, and Reports shows them only in aggregate, hiding groups smaller than five people. Each job can turn them off.
- **Hiring notices.** Equal opportunity, pay transparency and AI-in-hiring notices can be shown on job pages, the application form or both, set for the workspace and switched off per job. Screening question templates cover common eligibility questions such as work authorisation and sponsorship.
- **Hiring in Canada.** Settings → Hiring now has Canadian templates for the hiring notices (Ontario, British Columbia, Prince Edward Island, New Brunswick and Québec, with French texts for Québec) and two new notices, accommodation and privacy. Jobs in Canada get non-blocking reminders in the job editor about the posting rules in force on 2026-12-04: pay range (Ontario, British Columbia, Prince Edward Island, New Brunswick), pay history questions, Ontario's AI statement, existing-vacancy statement, Canadian experience and accommodation rules, and Québec's French and privacy rules. The Canada self-identification question set is also shown in French, with the official French definitions of the Employment Equity Act, when the career site is in French. The reminders and templates are not legal advice; see Hiring in Canada in the jobs documentation for each rule and what stays with you.
- Try Harly on Cloudflare Workers without a container using the opt-in Workers and Supabase preview.
- Deploy Harly on Cloudflare Containers from a Git-connected Worker, with managed PostgreSQL and private S3-compatible storage.
- Self-host Harly on a VPS behind Cloudflare Tunnel using Docker Compose, with bundled PostgreSQL or a managed PostgreSQL endpoint such as Supabase in session mode.
- Recruiters can now add, edit and remove a candidate's work experience from the candidate edit panel. Previously work experience could only be set through the API, the application form or an import, and the dashboard only displayed it (#149).
- **Job overview.** Selecting a job opens a summary with its status, hired vs openings, active applications, applications past their stage's time limit, the pipeline by stage, upcoming interviews, open offers, recent activity and the hiring team. The editor moved to "Edit job"; old links open the overview.
- **Job lifecycle.** Jobs can be sent for approval from the editor: the approver approves (which publishes) or rejects with a reason, and the requester can withdraw or change the approver. Closing a job asks why (filled, cancelled, on hold, other) and can reject the remaining candidates in one step. Jobs have openings and close themselves as filled when hires reach them. Jobs whose apply-until date passes close automatically and notify the hiring team. Jobs can be duplicated from the list, and pay can be hourly.
- **Offers.** Offers can require approval before they are sent (Settings → Integrations → Harly Sign); any change to the terms needs a new approval. Offers expire at their respond-by date, the hiring team is warned 48 hours before, candidates get reminders, and recruiters can extend the deadline or re-issue a closed offer. Candidates see the offer in the portal on every delivery channel and can decline it with a reason. Offer letters can use your document templates (new variables `offer_title`, `offer_equity`, `offer_notes`), run over several pages, render any script and use the candidate's language for dates and money.
- **Offers inbox** under Hiring → Offers: every offer on the jobs you can see, with status, approval state and respond-by date, filterable by status, "Expiring soon", job and owner.
- **Interviews.** Panel interviews (several interviewers, one candidate invitation, a warning when the candidate is double-booked). Interviewers get their own email with a calendar file whatever video tool is used. Reminders about 24 hours ahead for candidates and interviewers. Candidates can confirm or ask for a new time from the portal. No-shows can be recorded, and interviews that ended without being closed are listed on the dashboard. A "Message for the candidate" field, separate from internal notes. The calendar has a week view and shows your own interviews by default.
- **Feedback.** Each interviewer sees the feedback they owe in their review queue, with in-app and email reminders when it is overdue. Recruiters can request feedback on an application from any teammate. Feedback is blind by default (others' scorecards stay hidden until you submit yours); turn it off in Settings.
- **Candidates and pipeline.** Applications have an owner (the job's recruiter by default), shown on cards and lists, with a "My candidates" filter. Each stage can have a time limit (SLA); applications past it are flagged, filterable as "No movement" and listed in a Home widget. Duplicate candidates can be merged with a preview and a choice per conflicting field. Saved views for the candidates directory and pipeline. "Add follow-up" creates a task from the candidate profile, and task owners are reminded when a task is due. Notes can be edited and deleted by their author and admins.
- **Resume photos as avatars.** When a candidate applies with a PDF or Word resume that contains their portrait and has no photo yet, Harly now uses that portrait as their avatar. The image is picked on your server (first page of a PDF, pictures in the body of a Word file), cropped square and stored like any uploaded photo, and nothing is sent to third parties. It is on by default, including for existing workspaces, and owners and admins can turn it off in Settings → Hiring → Use the photo in the resume. Recruiters can remove or replace any photo. It adds a database migration that runs automatically on start.
- **Candidate profile.** The profile works on one application at a time, picked in the header and kept in the page address. The main action is the application's next step (see Step-aware actions); a menu lists every stage. A rejection shows Undo, which reopens the application without emailing the candidate.
- **Rejections.** Rejection emails can be held back 1, 4, 24 or 72 hours and are cancelled if the application is reopened first.
- **Email.** Candidate replies are no longer lost: every candidate email has a Reply-To that reaches the team, and a reply that can't be matched to an application is kept as an unlinked Inbox thread. The team is notified of replies from the provider webhook and from the connected mailbox. Resend bounce and spam-complaint handling (set `RESEND_WEBHOOK_SECRET` and point a Resend webhook at `/api/webhooks/email-events/resend`): affected emails are marked, the sender and admins are alerted, and the address goes onto a suppression list (Settings → Email). Bulk email has a preview, is queued and retried, and carries an unsubscribe link. Email templates have per-language versions, version history and "Send me a test". Stages can have a "Shown to candidates as" name used in the portal and in every candidate email.
- **Candidate portal.** Notifications are shown in the candidate's language. Erasure requests notify owners and admins and send the candidate an acknowledgement.
- **Embed widget.** `data-apply="inline"` applies inside the widget, and every question type is supported.
- **API, webhooks and automations.** `POST /api/v1/applications/{id}/reject` accepts `{ reasonCode, note, sendEmail, templateId, emailDelayHours }`. `PATCH /api/v1/applications/{id}` sets the owner, and stages accept `slaDays`. New offer approval and deadline endpoints and the `offers:approve` scope. New events `application.withdrawn`, `offer.created`, `offer.sent`, `offer.accepted`, `offer.declined`, `offer.withdrawn`, `offer.expired`, `scorecard.submitted` and `interview.no_show`, and workflow triggers for `application.withdrawn`, `offer.accepted`, `offer.declined` and `scorecard.submitted`. Automations `move_stage` and `set_status` accept `toStageId`/`toStageKind`, a rejection reason and `sendEmail`, also in the builder. New MCP tools for offer approval and deadlines, `applications_set_owner`, and interview fields for panels and candidate messages.
- **Step-aware actions.** The candidate page, pipeline and candidates list show only the actions an application allows at its step, and the header shows the real next step (record an interview outcome, create or send the offer, record the candidate's decision, hire). Actions that are not available yet explain why. "Move to Offer and draft offer" is in the stage menu at the interview stage. "Hire without an offer" asks for a reason, which is kept in the timeline. Pending offer approvals can be approved or rejected from the Offers inbox.
- New scheduler jobs: `task-reminders`, `offer-deadlines`, `interview-reminders` and `job-expiry`. They run inside the bundled scheduler; operators with a custom scheduler should add them (see Operations).
- **Settings › Hiring** groups blind feedback, rejection reasons and Gravatar. Integrations configured on the server show a setup guide with the variables to set.
- **Career site language.** Choose the career site's language in the career page builder (Template → Language). The career page, job pages, application form and its validation, legal pages, cookie banner and embed widget use it for every visitor. Existing career pages stay English; starting text for new or reset pages comes in the chosen language.
- The staff sign-in and invite-only sign-up screens show "Looking for a job? See open positions" when the career page is published.
- Dashboard stage moves can email the candidate on request: choosing a stage that suggests an update email asks first, with "Email the candidate" off by default; board drops offer "Email candidate" on the confirmation toast; bulk moves have a checkbox.
- "Not a duplicate" on the duplicate-candidate alert remembers the decision for that pair, and it can be undone from the candidate page.
- "Portal access link" in the candidate ⋯ menu jumps to the one-time candidate portal link.

### Changed

- **One set of rules for every decision.** Moving a candidate into a Hired or Rejected stage is now a decision everywhere: the board and bulk actions open the rejection dialog or a hire confirmation, and the API and automations need the hire or reject permission. Hiring from any surface, including an accepted offer, withdraws the candidate's other active applications and closes their open offers, and pending signature requests are voided. Rejecting or withdrawing an application closes its open offers.
- Stage-update emails are sent only on forward moves into stages with candidate emails turned on, and are re-checked at send time. Reopening an application no longer emails the candidate unless asked.
- Webhooks, workflows and the realtime feed receive the same event payload whatever caused the change, and `application.status_changed` is emitted for every status change.
- A job with active applications, interviews or offers can't be moved to the trash; a trashed job is closed and restores as a draft. Saving a published job never unpublishes it; unpublishing is a separate, confirmed action. Apply-until keeps the job open through the end of that day in the workspace time zone. Drafts, closed and expired jobs accept no applications from any channel.
- Every application, whatever its channel (career page, portal, public API, REST, MCP, pool, import, manual add), is created the same way: the same duplicate rule (an active or hired application blocks, a rejected one doesn't), scoring, consent, emails and `application.created` payload. The candidate's language is captured when they apply.
- A privacy notice is shown on every application form and consent is recorded even when legal pages aren't configured. Applications keep the question wording the candidate saw.
- The offer respond-by date must be on or before the start date (the rule was inverted) and ends at midnight in the workspace time zone. The new-offer form starts from the job's title and pay range. Every offer decision notifies the hiring team, including signatures. Currency must be an ISO 4217 code.
- Interview notes are internal only and are never sent to candidates, calendars or the portal. Editing an interview only contacts the candidate and providers when the time, length, format, place, link or interviewers change. Submitting feedback needs the "Submit interview feedback" permission and an interviewer or hiring-team role.
- The candidates directory filters match any of a candidate's applications, and actions ask which application when there are several. Search matches first and last name in any order. Board filters stay in the address. Rejecting, hiring or withdrawing in the review queue moves to the next candidate.
- Failed candidate emails are retried over about nine hours and alert the sender and admins when they finally fail. All composer email uses one sending path and carries a plain-text part.
- Portal magic links are only sent to existing candidates. Workspace invitation emails report when they fail to send.
- Navigation: Hiring has Jobs, Pipeline, Offers and Inbox; Work has Tasks, Review queue and Calendar. The Home "Approvals waiting" card lists job and offer approvals waiting on you. One English term per concept across the app ("job", "application").
- The public API answers a duplicate application like a first one and uses 404, 409 and 422 for other refusals. `DELETE /api/v1/jobs/{id}` returns 409 while the job has active work. Invalid `status` filters return 422.
- Deleting a candidate through the API needs the new `candidates:delete` scope; `candidates:write` no longer allows it. Creating a job through the API needs `jobs:create`, setting a job open needs `jobs:publish`, and closing needs `jobs:write`. Recreate integration keys that relied on the old scopes.
- SCIM provisioning maps custom roles by key and refuses unknown roles instead of assigning recruiter.
- The `mail.received` webhook event is removed; it never fired.
- **Breaking (API and automations): hiring needs an accepted offer.** REST `POST /api/v1/applications/{id}/hire` and moves into a Hired stage, MCP `applications_set_status`, and the `set_status` and `move_stage` automation steps answer 422 `offer_required` when the application has no accepted offer. Send `withoutOfferReason` to hire anyway; the reason is kept in the timeline and in the `application.hired` webhook as `hiredWithoutOffer.reason`. Accepting an offer still hires as before.
- **Offers can only be created at an Offer stage** (or a custom stage after it), for an active application with no open offer, from every surface. REST answers 409 with `offer_stage_required`, `offer_already_open` or `application_not_active`.
- Interview feedback opens once the interview has ended; canceled interviews and no-shows take none. Feedback can't be requested on closed applications. The candidate portal shows the Offer step only once an offer reaches the candidate, and an expired offer can no longer be declined from the portal.
- Anonymous applications are limited to 3 per address per hour and 300 per job per hour, and anonymous AI resume parsing falls back to the built-in parser after 300 parses per workspace per day. Re-applying with the email of a trashed profile starts a new profile instead of reviving the old one.
- Inbound email without a reply token is linked to a candidate by sender only when Postmark or Resend report a passing SPF, DKIM or DMARC result; otherwise it arrives as an unlinked Inbox thread.
- Short-lived signed tokens (upload links, OAuth state, signing sessions) use a derived key, so tokens in flight during the upgrade stop working and must be requested again.
- SCIM refuses to deactivate, demote or change the email of a workspace owner. Regex conditions in workflows are limited in length and nesting. Career-page rich text keeps only YouTube, Vimeo and Loom embeds.
- Dependencies updated to current releases, including Next.js 16.4.6, React 19.3, AI SDK 7 with its provider packages, Better Auth 1.7.29, react-email 6, Motion 14, Slack SDK 8, imapflow 2 and SimpleWebAuthn 14. Passkey registration prefers an ML-DSA-44 key where the runtime supports it. Node.js 22 and the supported PostgreSQL versions are unchanged.
- Employment type, workplace and application source are translated everywhere, and job details read "Engineering · Remote (Americas) · Full-time" without repeating "Remote".
- New jobs can be published from the last step of the job editor.
- Evaluate opens as a centred dialog, and the interview dialog uses a calendar picker and a time menu.
- Settings use one save model: single switches save immediately; grouped fields have Save and Discard, enabled only when something changed. Lists such as rejection reasons are denser.
- Account language settings moved to a Preferences tab and save as soon as you pick them.
- In the candidate portal, candidates see step names from each stage's meaning or its public name, never internal stage names.
- Career pages: the public job page no longer repeats sections the description already covers and hides scoring keywords; phones get a sticky Apply button and compact job facts; the call-to-action text is readable on any brand colour, which comes from the company brand colour unless the career page overrides it.
- **Public addresses.** The workspace served at the root of `HARLY_URL` has its career page at `/`, jobs at `/jobs/<slug>` and applications at `/apply/<slug>`. Copied links, shares, emails, the API (`hostedJobUrl`, `hostedApplyUrl`, `boardUrl`), MCP and the sitemap use these addresses. Old `/board/<slug>/...` links of that workspace redirect permanently (308) with their query string; other workspaces keep `/board/<slug>`. Public jobs API responses include `language` and `ui`, and public application validation is in the career site's language.
- **Stage moves are quiet by default.** Moving a candidate in the dashboard or through Harly's assistant no longer emails them unless you choose to. The stage setting is now "Suggest emailing candidates when they move here". Moves by REST API keys, MCP tools and automations still email on a forward move into a stage with candidate updates on, as before.
- "Remove Harly branding" now hides "Powered by Harly" on the career page, job pages, application form, candidate portal and its sign-in screens, legal pages and emails. The cookie notice no longer names Harly.
- `AI_ENCRYPTION_KEY` is optional: without it, stored secrets are encrypted with a key derived from `BETTER_AUTH_SECRET`. Settings warn about encryption only when no usable key exists, for example a malformed `AI_ENCRYPTION_KEY`.
- Stage time limits are called plazo / prazo / Frist / délai / termijn in the translated interfaces instead of "SLA". Team roles are translated.
- Workspace security policies (IP allowlist, email domain, session risk, required 2FA) now also apply to `/account` and `/people`.
- Duplicate detection needs the same email, phone, LinkedIn or GitHub profile, or the same first and last name; people who only share a first or last name are no longer flagged, and each suggestion says why it matched. The MCP `candidates_find_duplicates` tool follows the same rule and returns a confidence and reason.
- **Gravatar is on by default**, so candidates who have a Gravatar profile show their picture instead of initials. This applies to new workspaces and to existing workspaces that have never saved a workspace setting; workspaces whose settings were saved before keep their current choice. Owners and admins can turn it on or off in Settings → Hiring.
- On phones, the candidate page's decision bar wraps so "Move to …" is never cut off, and the empty automatic-evaluation row no longer truncates its text.
- **Wider pages.** Dashboard pages use the full width of the screen up to 1600 px instead of 1280 px.
- The candidate page keeps its previous layout, now at full width: header card with the decision bar (stage stepper, Evaluate, Move to stage and the next step), a Details card and an Activity feed. The automatic evaluation is a visible primary button again, and the Evaluation tab shows the team's feedback first, then the automatic evaluation.
- Creating an offer no longer points you to a letter template: the Offers tab has one "Create offer" button and a letter template is optional. Offer action buttons share one style.
- Scheduling an interview opens a centred dialog instead of a side drawer.
- People appear with their photo on the candidate page and pipeline cards (candidates, owners, interviewers, authors), and menus, selects, popovers and tooltips animate closed as well as open.

### Fixed

- Candidates can sign in to the portal with an emailed link again. Since 0.5.2 the confirmation step refused the sign-in in browsers that send an opaque origin for that page (Chrome, Edge and other Chromium browsers), so candidates were returned to the sign-in page with an invalid-link error.
- Hiring several applications at once no longer records two hires for one candidate. A bulk hire that includes more than one application of the same candidate is refused with a clear error and nothing is changed; hire the intended application, which withdraws the others.
- Candidate offer reminders no longer stop for newer offers once many older sent offers have used up their reminders or have reminders turned off.
- Merging duplicate candidates no longer blocks an offer sent for e-signature through DocuSeal: the surviving candidate can open the signing page from the portal, and the offer's signer record moves with it.
- ChatGPT can connect to Harly's MCP server again. ChatGPT now identifies itself with a client metadata document that prefers `private_key_jwt` but also offers `none`; Harly rejected it as an unverifiable app. Harly now accepts a client whose `token_endpoint_auth_methods_supported` includes `none`. If ChatGPT still shows the error, remove the Harly connector in ChatGPT and add it again.
- Moving a candidate into a Rejected stage no longer rejects silently, without a reason and with an automatic email.
- Feedback on one interview no longer overwrites another, and feedback submitted from the dashboard clears the review queue.
- Calendar syncs no longer retry forever or recreate events for cancelled or past interviews. Rescheduling through the API or AI no longer resets the duration to 45 minutes or drops the video link. Phone-to-video changes get a link with Google Calendar connected. Interviews can't be scheduled on closed applications. Queued interview emails are not sent after a cancellation. The Outlook calendar permission scope is corrected.
- A signed offer letter always matches the offer terms. Portal signing records consent, IP and browser. A signature that arrives after expiry or for a withdrawn offer no longer retries every minute; the recruiter is told instead. Withdrawing an offer no longer fails when DocuSeal is slow, and decisions cancel the open signature request.
- Document requests can't overwrite an accepted upload, keep cancelled requests in history, version re-uploads and remind candidates when due.
- The pipeline board no longer shows candidates in the trash. Hired candidates can't be moved to the trash. Bulk trash and restore are audited. Status and stage labels are translated consistently.
- Emails that failed to send are no longer recorded as sent, identical messages sent on purpose are no longer deduplicated, mailbox sync no longer skips mail arriving mid-sync or merges unrelated threads, and linking an Inbox thread respects role scope.
- Dashboard job creation no longer creates jobs the creator can't see or duplicate drafts. Hiring team changes save the role, keep at least one recruiter and notify the person added. The public API no longer exposes internal keywords. Resumes upload to the right workspace on multi-workspace installs, and a renamed zip is no longer accepted as a resume. Departments differing only in case are merged.
- Lost webhooks between commit and delivery are recovered automatically. The OpenAPI document reports the real version.
- The navigation no longer runs under the create button at tablet widths, and the cookie banner no longer covers the portal sign-in button on phones.
- Inbound email attachments are no longer dropped on local storage, and the per-recipient portal magic-link limit now applies.
- Drafts in the Offers inbox no longer show a respond-by date, and completed tasks no longer show red overdue dates.
- The Jobs list total reads "8 jobs" instead of "Total 8 8 items".
- The navigation bar no longer disappears, and the page no longer freezes or jumps, when a menu, select or dialog is opened while the page is scrolled down.
- Sign-in pages no longer log hydration and script errors when a password manager such as Keeper adds its icons to the form. The language selector on sign-in, portal and onboarding screens is a compact menu instead of a stretched native list.
- Members who still hold the legacy `member` role show and act as Recruiter; their role select is no longer blank and role counts are correct. Previously they had no permissions at all.
- The candidate portal honours "Show hiring team" and no longer shows interviewer names and photos when it is off.
- Every teammate in the Team directory opens a profile, including people without a username.
- Search engines could not read robots.txt or the sitemap (both redirected to the staff sign-in) and could index the sign-in and sign-up pages, so people arriving from search landed on the staff sign-in. Those pages now send `noindex`, robots.txt lets crawlers see it, and unknown public addresses show the career site's 404 instead of the sign-in. Already indexed sign-in pages drop out after Google recrawls them; request removal in Google Search Console to speed it up.
- The career page's canonical URL, social previews and job structured data use the public address, and public pages no longer fall back to Harly's product description in search results.
- Regenerating an automatic evaluation with nothing changed no longer adds another timeline entry, each entry carries the stored score, and fast repeated clicks run one evaluation.
- The Playful career template shows the icons recruiters pick for chips and overview facts, and its value artwork, again.
- Filter menus no longer list a raw "__all__" option next to "All". The offers inbox counts only sent offers as expiring soon.
- Replying from a candidate's Communication tab continues the same thread with a "Re:" subject instead of opening a blank email; replies carry the headers mail clients thread by and can be answered later from the Inbox. Messages you sent no longer show as unread, HTML-only replies are no longer stored blank, emails to addresses that differ only in letter case appear in the conversation, and mail sent from the connected mailbox's own address counts as sent by the team.

### Removed

- The "For you today" card on Home, the job page's "Job actions" card, the internal account id on the Account page, and scoring keywords on public job pages.
- The "Use an older passkey" sign-in option and its email-based passkey lookup; passkey sign-in without an email keeps working.

### Security

- REST API keys act as the member who created them: their current permissions and role scope apply to every request, out-of-scope records answer 404, and a key stops working when its creator is removed or suspended.
- Automations check the workflow creator's role scope before every action, and automation emails can only go to the candidate concerned or a workspace member.
- Internal interview notes were included in candidate emails, calendar invitations and Google events; they no longer are.
- Interview availability, sync retries and scorecard submission check permissions and job scope.
- Magic links no longer let anyone create candidate records by entering an email address.
- Merging a duplicate erases its profile data and keeps consent and privacy records on the surviving candidate.
- Cal.com, inbound email and DocuSeal webhook secrets are stored encrypted. Existing secrets keep working and are re-encrypted the next time the integration is saved. Webhook endpoints are throttled per address, cap the body size and answer an unknown workspace and a bad signature the same way; replayed Cal.com deliveries are ignored.
- Invitations require proof of control of the invited mailbox. Password sign-in locks for 15 minutes after 10 failed attempts on one account.
- Workspace IMAP and SMTP servers, for the connected mailbox and for outbound email, must not be private or internal addresses, and every connection goes to the validated address. Set `HARLY_ALLOW_PRIVATE_MAIL_HOSTS=true` if your mail server is internal; workspaces that already send through one will fail until you do.
- AI provider calls refuse hosts that resolve to internal addresses unless `HARLY_ALLOW_LOCAL_LLM=1`, and candidate-provided text is fenced off from model instructions. Workflow `http_request` actions can no longer leak workspace secrets through candidate-controlled text.
- `/uploads` serves only verified images and sends every other file as a download; DOCX uploads are checked for zip bombs; unreferenced anonymous uploads are cleaned up by the `candidate-reconciliation` job. Harly sends a baseline Content-Security-Policy and a report-only script policy.
- The hosted application form answers an email that already applied like any other, so it can't be used to check who applied. Portal magic-link responses no longer reveal through timing whether an address is known.
- Offer reminder emails respect the suppression list. Replies sent through the connected mailbox check the suppression list and are sanitized.
- Role scope and permissions: the candidate merge preview hides applications on jobs you can't open; offer terms are left out of generated documents for members who can't manage offers; scorecard counts in MCP `candidates_compare` follow blind feedback; the AI assistant lists only your own upcoming interviews unless you can manage interviews; in-app automation alerts only go to members who can open the candidate; mentions, the talent pool, new mailbox threads and scorecards follow role scope; revoking an API key with broader access than your own is refused.
- The portal "Add to calendar" file can no longer be given extra entries through an interview's location, and repeated reschedule requests no longer notify the hiring team each time. Native signing caps codes and attempts per recipient.
- Recipient and sender addresses are redacted in structured logs. Release workflows use pinned actions and least-privilege tokens.
- Next.js is updated to 16.4.6, fixing the advisories reported against 16.4.1, and the unused, deprecated `@better-auth/cli` is removed. A full dependency audit reports no known vulnerabilities.
- Stored secrets (AI provider keys, mailbox and SMTP credentials, integration tokens, webhook secrets) are encrypted even without `AI_ENCRYPTION_KEY`, with a dedicated key derived from `BETTER_AUTH_SECRET` (HKDF). Setting `AI_ENCRYPTION_KEY` later keeps every stored credential readable and new secrets use it. If you rely on the derived key, rotating `BETTER_AUTH_SECRET` makes stored secrets unreadable: set `AI_ENCRYPTION_KEY` first.

## [0.5.3] - 2026-11-22

This patch release fixes connecting Claude and other MCP apps, makes the AI answer in the language of your jobs and candidates, and fixes invitations, application emails, resume parsing from public applications and the Deploy to DigitalOcean button. No migrations.

### Fixed

- The "Invite teammates" sheet no longer reports "Done" when no invitation was sent. It now shows an error (or a warning when only some invitations went out) with the reason, and keeps the rejected rows in the form so you can fix them. Toast details are also readable again on the dark toast background (#139).
- Invited teammates can join with Google (or any other sign-in provider the workspace has enabled) straight from the invitation page, instead of having to create a password first. The password form only shows when password sign-in is enabled. An invited person who signs in from the login page without opening the invitation email now joins the workspace directly, and after signing in from an invitation the invitation is accepted without a second click (#137).
- The "new application" email now goes to the job's hiring team, the same people who get the in-app notification. Jobs without a hiring team keep the previous behavior and email the workspace owners. Only active members receive it (#126).
- Resumes sent with an application through the career page or `POST /api/public/v1/jobs/{slug}/applications` are now parsed like a dashboard upload: the AI structured parse when AI is configured, the heuristic parse otherwise. Previously their summary, skills, experience and education stayed empty (#123).
- Outgoing requests that Harly checks against private networks failed on Node.js 20 and later with "Invalid IP address: undefined". This broke connecting Claude and other MCP apps that publish a client metadata document (the consent page showed `client_metadata_unverifiable`), and requests to Cal.com, DocuSeal, outgoing webhooks and logo downloads. Requests now go to the validated address again (#136).
- AI features answer in the language of the content they work on instead of defaulting to English: candidate scoring, interview questions, briefs and scorecards follow the job posting; resume summaries follow the resume; email drafts and replies follow the conversation; job drafts follow what the recruiter wrote (#135).
- The "Deploy to DigitalOcean" button works. DigitalOcean reads the button spec only from `.do/deploy.template.yaml` (nested under `spec:`) and accepts one service plus a dev database, so the button now deploys a trial install that runs migrations, the scheduler and the web server in one container. For production, deploy the full topology from `deploy/digitalocean/app.template.yaml` or `harly deploy digitalocean prepare`.
- DigitalOcean App Platform: the scheduler worker in `deploy/digitalocean/app.template.yaml` could not reach the web service, so scheduled jobs (email delivery, webhooks, evaluations) never ran. It now uses `HARLY_INTERNAL_URL=${web.PRIVATE_URL}`. If you deployed from this template, add that variable to your scheduler component.

### Changed

- Dutch (nl-NL) interface translations updated.

## [0.5.2] - 2026-11-18

This patch release fixes Harly AI with Anthropic models and makes the candidate portal reachable in the public demo. No migrations.

### Fixed

- Harly AI with Anthropic models failed with "tools.N.custom: For 'integer' type, properties maximum, minimum are not supported". Tools are now sent to Anthropic without strict mode, which also rejected more than 20 strict tools per request; Harly still validates every tool call against its own schema.
- Public demo: the candidate portal sign-in page has an "Explore as a sample candidate" button that opens the portal as a seeded candidate of your demo workspace (or sends you to the demo entry first), and the sandbox careers preview links to the portal. Previously the only way in was a card on a candidate's profile.
- Public demo: the careers page introduction is back to its short original text, and the hero subheading is empty again.

## [0.5.1] - 2026-11-18

This release fixes the findings of a security and correctness audit. It adds
one database migration (new indexes, a nullable document version column and a
job slug index that ignores trashed jobs), applied by `harly update` as usual.
Before upgrading, check three things: API keys created by members who have
since left the workspace stop working and must be re-issued; production
secrets made of repeated or low-variety characters are now rejected at
startup; and deployments that relied on the `X-Forwarded-Peer` header must
list their extra proxy hops in `TRUSTED_PROXY_IPS`.

It also removes the anonymous install telemetry, fixes talent pool assignment, adds the Claude 5.5 and Fable 5.x models, and polishes the public demo, the career page templates and the candidate portal sign-in.

### Security

- Automation emails and workspace email templates now HTML-escape candidate-controlled values (names, job titles, links) and sanitize the final HTML, so a candidate can no longer inject links or markup into emails sent to others. Queued automation emails are sanitized again at delivery.
- Mailbox replies and new messages composed in the editor are sanitized server-side before sending.
- Updating, archiving, assigning, marking read, replying to and linking mailbox threads, and AI thread summaries and reply suggestions, now respect the member's role scope, like the Inbox reads do.
- The inbound email webhook caps request size (413), and answers an unknown workspace the same way as a bad signature.
- Inviting someone who is already a workspace member (single or bulk) no longer changes their role. Previously an owner could be demoted to viewer by inviting their email.
- The client IP used for IP allowlists, rate limits and audit logs no longer trusts the client-settable `X-Forwarded-Peer` header. Harly reads `X-Forwarded-For` from the right, skipping addresses listed in `TRUSTED_PROXY_IPS`. If you relied on `X-Forwarded-Peer`, list your extra proxy hops in `TRUSTED_PROXY_IPS` instead.
- Server actions posted from `/settings/security` are no longer exempt from forced 2FA, required-passkey and forced-password-change checks, and the IP allowlist and email-domain policy now also apply to the security pages.
- Reauthentication tokens are single-use. Deleting a passkey, adding one when you already have one, creating SCIM tokens and registering SSO providers now require a fresh passkey confirmation.
- Session risk detection compares the real browser and operating system instead of the constant "Mozilla" prefix, and is enabled by default when no setting exists, matching the settings page.
- The people profile lookup only returns active members of your workspace, and profile links (LinkedIn, GitHub, website) must be http(s).
- Demo mode now also blocks magic-link and passkey sign-in.
- The passkey sign-in compatibility lookup no longer reveals whether an email has an account.
- Role resolution fails closed when a member's role cannot be determined.
- Publishable API keys (`pk_`) only list and read jobs that are public on the career page, with public fields only, and can no longer apply to draft or closed jobs.
- API keys stop working when the member who created them is removed or deactivated, or their account was deleted. Re-issue such keys from an active account.
- Automations no longer run with the permissions of a deactivated or suspended workflow creator.
- `GET /api/v1/activity-events` requires a key created by a member whose role is not limited to specific jobs, matching the MCP activity tool.
- API key and webhook management enforce `integrations:manage` and the matching API scope in the data layer, not only at their call sites.
- MCP OAuth: a client that requests only `offline_access` or `openid` style scopes gets a minimal read set (`candidates:read`, `jobs:read`) instead of every scope.
- Assigning candidates from the Talent Pool to a job checks the caller's job and candidate access, so restricted roles can no longer assign out-of-scope candidates or assign to out-of-scope jobs.
- The "possible duplicates" banner on a candidate page no longer shows candidates outside the viewer's role scope.
- Trashing, restoring and permanently deleting a single candidate respect role scope. DSAR erasure and the deletion worker are unaffected.
- Talent Pool reads require `candidates:view` and the open-job picker requires `jobs:view`.
- Candidate LinkedIn, GitHub and website links are limited to http and https in the dashboard, REST API and candidate portal (the REST API used to accept any scheme; the dashboard used to require https and now also accepts http).
- Candidate portal sign-in links are no longer consumed when the link is merely opened, so email scanners can no longer burn them. Opening the link shows a confirmation page and sign-in happens when the candidate selects the button. Links already sent keep working.
- The public job page no longer sends internal job columns (workspace id, creator, evaluation mode, application and board configuration) to the browser.
- The portal's presigned-upload routes are rate limited per candidate and return 400 instead of 500 on malformed JSON.
- CAPTCHA verification times out after 5 seconds and fails closed when the provider is unreachable or returns an unreadable reply.
- Portal rate-limit keys no longer fall back to a fixed built-in secret in production.
- The dependency audit ignores [GHSA-fc5q-39xc-vjpf](https://github.com/advisories/GHSA-fc5q-39xc-vjpf) (ReDoS in `picomatch` 4.0.7) until a patched version exists. `picomatch` only reaches the install through test tooling (`vitest`, an optional peer of `better-auth`), never runs in a Harly server, and is only given glob patterns written by developers.

### Added

- Claude Sonnet 5.5, Opus 5.5, Haiku 5.5, Fable 5.1 and Fable 5.2 are in the Anthropic model list in **Settings → AI**.
- Failed AI provider calls are now recorded. **Settings → AI** shows the last error, and the dashboard lists AI under the integrations that need attention, instead of features silently falling back to their non-AI path. Saving new AI settings clears the recorded error.
- **Test connection** in **Settings → AI** also checks structured output, which resume parsing, scoring, job generation and other AI features need. A model that answers plain text but rejects structured output now fails the test with the provider's reason.

- Public demo: a "View as candidate" card on sample candidates opens the candidate portal signed in as that candidate, with no email or login. It only works when `DEMO_MODE=true`, inside the visitor's own sandbox and for its seeded candidates. Demo data now enables the candidate portal and includes pending document requests.

### Changed

- Production secrets (`BETTER_AUTH_SECRET`, `AI_ENCRYPTION_KEY`, `STORAGE_UPLOAD_SECRET`, `CRON_SECRET`, `HARLY_SETUP_SECRET`) must be at least 32 random-looking characters. Repeated or low-variety values such as `aaaa...` are rejected at startup. Values from the `harly` CLI and `openssl rand -base64 32` or `-hex 32` are accepted.
- Duplicate SCIM `POST /Users` now returns `409 Conflict`, as does a POST whose email belongs to an account outside the workspace. Identity providers that re-POST existing users will see the conflict.
- `GET /api/reports/advanced` accepts only `days=30`, `90` or `365` (default 90), the ranges the Reports page offers, and returns 400 otherwise.
- The withdrawn Automations HTTP API (`/api/v1/automations`) answers `410 Gone` in the standard error envelope and is no longer listed in the OpenAPI document.
- `compose.yaml` forwards OAuth credentials, `TRUSTED_PROXY_IPS`, `RATE_LIMIT_STORE`, `LOG_LEVEL`, `NATIVE_SIGN_SESSION_SECRET`, retention, Turnstile, database pool and email settings to the app, scheduler and migrate services, and includes the `docuseal` service under the `esign` profile. It no longer sets the deprecated `NEXT_PUBLIC_APP_URL` and `BETTER_AUTH_URL` aliases; if you set only those in `.env`, set `HARLY_URL` instead.
- `.env.example` and the configuration reference cover every environment variable Harly reads. The `EMAIL_FROM` example uses a reserved domain and the `LOG_LEVEL` default is documented as `info`.
- Added indexes on foreign keys of evaluation jobs, mail threads, mail messages and candidate messages to speed up deletes and lookups.
- Turborepo passes runtime secrets and optional integration settings through to tasks started via `turbo`.
- The candidate portal sign-in page now matches the staff sign-in page and only shows the methods enabled under portal settings. Candidates see one email field at most: a password field, a sign-in link button, or a switch between the two when both are enabled. Social providers appear as round buttons, and passkey and social buttons sit above the email form. The access code entry is a small link. After a sign-in link is sent, the form shows a "Check your inbox" confirmation.

### Fixed

- Concurrent inbound deliveries of the same email no longer break attachment saving.
- Failed emails in the delivery log show the real, sanitized provider error instead of "No configured workspace email sender".
- Inbound attachment links in a candidate conversation open the right file. The legacy download route writes an audit event and sends `X-Content-Type-Options: nosniff`.
- Interview calendar invites use a stable UID per interview with DTSTAMP, SEQUENCE and METHOD:REQUEST, so reschedules update the same calendar entry, and cancellations send METHOD:CANCEL. The `.ics` file is now attached to interview emails.
- Outbound messages record the sender address actually used (per-recruiter identity or workspace sender) instead of `EMAIL_FROM`.
- The inbound email webhook returns 5xx for transient failures so providers retry, and 400 only for unusable payloads.
- Resend inbound attachments that cannot be fetched or are too large are logged instead of dropped silently.
- The shareable invite link page lets new people create an account (`/signup?invite=...`) and join. Joining through a link is recorded as `member.joined` in the audit log.
- SCIM `userName` filters match exactly (case-insensitive) instead of treating `%` and `_` as wildcards. `externalId eq` is supported and other filters return `400 invalidFilter`. PUT and PATCH update the member in the URL, PATCH accepts `"True"`/`"False"` for `active`, and the ServiceProviderConfig no longer claims sorting support.
- An inbound automation webhook whose duplicate receipt disappears mid-request returns an error instead of a fake duplicate with an empty event id.
- `limit` query values such as `10abc` or `1.5` are rejected instead of silently truncated.
- Replayed idempotent API responses carry the `Idempotent-Replayed: true` header.
- Evaluations saved from the candidate page go through the same writer as the REST API, keep their criteria, and show the real permission error instead of "Unable to save evaluation".
- PATCH on a job validates salary rules (minimum not above maximum, currency and period required) against the stored values, not only the fields in the request.
- The hidden honeypot field now exists on the hosted apply form, the portal apply form and the embed widget, so simple bots that fill it are rejected.
- The sitemap no longer lists jobs that are scheduled for the future or past their closing date.
- When no email sender is configured in production, requesting a portal sign-in link reports a failure and logs it instead of claiming the email was sent.
- A database failure during portal rate limiting is no longer shown to candidates as "too many attempts".
- The public API and the public site always pick the same workspace when no API key is sent.
- The root job page (`/jobs/<slug>`) includes JobPosting structured data, like the board job page.
- The legal page browser title no longer contains a stray comma.
- Accepting or declining an offer behaves the same from the dashboard, the REST API and the MCP tools: the application is locked first, an accepted offer is refused unless the application is still active, and the offer's `updatedAt` is always refreshed.
- Interview calendar and video events created from the REST API and the dashboard edit form use the same time zone as the candidate's invite email instead of always UTC: the zone supplied with the request, then the scheduler's profile zone, then the workspace time zone, then UTC. Reschedules and cancellations keep the original invite's zone.
- Private resume downloads in workspaces with more than 5,000 candidate files no longer go through a truncated lookup.
- Failed deletions of document and saved-signature files from storage are logged with the storage key, so orphaned objects can be cleaned up.
- "Candidates tracked" on Reports, and the "Jobs to approve" and "Jobs at risk" cards on the dashboard, no longer count sample records from "Load sample data".
- Source conversion on Reports is cohort-based (applications received in the window and how many of them were hired), so it can no longer exceed 100%.
- A legacy hire with no stage history is dated by its application date instead of its last-edited time, so editing an old record no longer moves it into a newer reporting window.
- "Jobs at risk" on the dashboard shows the most severe jobs first.
- "Interviews today" on the dashboard no longer counts canceled interviews.
- Scheduled reports run at the same local time in the workspace time zone, without drift across daylight-saving changes, and a late cron tick no longer shifts the schedule.
- A failing scheduled report is retried with a growing delay (15 minutes up to 12 hours) instead of once a day, and after 5 failed runs in a row its creator gets an in-app notification.
- `POST /api/reports/schedules` returns 400 for a malformed JSON body instead of a server error.
- Downloading an older version of a document serves it with the MIME type it was uploaded with. Versions created before this release fall back to the document's type.
- Trashed jobs no longer reserve their URL slug, and restoring a trashed job whose slug was taken by a newer job brings it back under a fresh unique slug instead of failing.
- Moving a candidate on the pipeline board no longer fails with "Unable to move" when someone changes a stage's type at the same moment: a move that Postgres aborts as a deadlock victim is now retried.
- **Assign to job** from the talent pool failed with a database error (`42P10`) on every attempt. It works again.
- AI features that return structured data (resume parsing, job generation, candidate scoring and others) failed with Claude Sonnet 5.5, Opus 5.5 and Fable 5.1 and newer and fell back to their non-AI path. Harly now uses the provider's native structured output for these models (`@ai-sdk/anthropic` 3.0.143).


- Candidate headers show email addresses and phone numbers directly, and avatar initials scale proportionally to their frames.

- Profile photos stay centered in their avatar frames. Replaced the Seedface dependency with lightweight initials when a photo is unavailable.

- Demo and first-run example data use coherent candidate profiles, fictional contact details, local portraits and downloadable PDF resumes. First-run data includes evaluations for candidates who have advanced past application review; demo timelines include candidates who need follow-up. Example content no longer repeats “Sample” throughout the recruiter experience, while the workspace disclosure and safe removal remain available.
- Demo resumes use the configured storage provider, including S3.
- The public demo (`DEMO_MODE=true`) starts in English for every visitor, whatever the browser language, until the visitor picks another language. Email language settings in the demo now read in English too.
- The interface language on the account page sits in a titled card with a description and a Save button, matching the email language card below it.

- Demo and first-run example jobs have complete descriptions (role and team, responsibilities, requirements, nice-to-haves, benefits, work model and hiring process). The demo career page, terms of service, privacy policy, cookie policy and candidate notice use fuller fictional copy with `.example` contact addresses.
- The cookie banner on public pages now closes cleanly when you accept, choose necessary only, save preferences or press the close button, and stays closed on later pages and reloads. Closing it with the X now records a necessary-only choice. The exit animation is skipped when reduced motion is requested.
- The Playful career page template now uses its rounded corners on job detail and application pages too, including when the page was saved with sharp corners from another template.
- The two-part badge in the Playful template hero now has an even inset around the inner pill and keeps its shape with long translated text.

### Removed

- The anonymous install telemetry collector (`apps/telemetry`) and its documentation page. Harly and its CLI no longer send any usage data.

## [0.5.0] - 2026-11-10

Harly now speaks six languages. The web app and the interview emails are
translated into Spanish, French, German, Brazilian Portuguese and Dutch, with
English as the source language. There are no database migrations and nothing
to configure; run `harly update` as usual.

### Added

- The web app is available in English, Spanish, French, German, Brazilian
  Portuguese and Dutch. Harly picks the language from the browser, and each
  person can change it in Settings → Account or on the sign-in and onboarding
  screens. Interview emails go out in the candidate's language. Translations
  are managed through Crowdin (`crowdin.yml`); see `CONTRIBUTING.md`.
- Notifications, default pipeline stage names, duplicate-candidate prompts and
  the built-in email, job and document templates show in the viewer's language.

### Changed

- GitHub Releases now carry the full changelog section for their version,
  and `@harly/cli` versions get their own `cli-vX.Y.Z` release with the CLI
  changelog. Earlier releases were updated to match.
- The README and documentation use the globally installed CLI
  (`npm install -g @harly/cli`, then `harly <command>`); `npx @harly/cli`
  still works for one-off use.
- The first-run Home is quieter: no "Your workspace is ready" label, no icon
  on the primary button, and the optional AI card no longer uses a robot icon.
  The sparkle icon is gone from "For you today".
- The account menu shows the version the instance is actually running (read
  at request time) instead of the version baked in at build time, and hides
  "Organization settings" from members without settings access.

### Fixed

- The job editor form now uses the full width on narrow windows, scrolls from
  anywhere on the page, and no longer loads the live preview unless there is
  room to show it.
- MCP clients that publish a client metadata document listing grant types or
  response types the server does not issue (for example Claude and VS Code)
  can connect again. The document still has to include `authorization_code` and
  `code`.

## [0.4.0] - 2026-11-08

A release that makes a fresh installation usable without a mail provider, an AI
provider or any other external service, and gives candidates and recruiters
more ways to sign in. Contains two database migrations (`0165`, `0166`); run
`pnpm db:migrate` (the container image does it for you). The CLI is
`@harly/cli` 0.7.0.

### Added

- Candidate portal sign-in methods. Owners and admins choose which ones are on
  in Settings → Candidate Portal: password, access code, magic link, OAuth
  (Google, GitHub, LinkedIn) and passkeys. A method is offered only when it is
  enabled and its requirements exist (magic link needs outgoing email, OAuth
  needs credentials), and at least one usable method always remains. New
  installations start with password and access code, which need nothing
  external; existing ones keep the methods they already used.
- Password accounts for candidates (scrypt, progressive lockout, session
  rotation), set up after proving access through a sign-in provider, magic link
  or a recruiter-issued access or password setup link. Unverified registration
  cannot reserve another person's email and gain access to future applications.
  Account recovery does not need email: one-time recovery
  codes shown once, and reset or access links a recruiter issues from the
  candidate's record. With email configured, candidates can also request a
  reset link.
- In-app candidate notifications for offers, so a candidate sees an offer in the
  portal even when email is off or fails.
- Permissions `candidates:reject`, `candidates:export` and `offers:decide`.
  Rejecting, deleting and exporting candidates are now separate permissions, and
  recording a candidate's answer to an offer is separate from approving it.
- Built-in roles `viewer`, `interviewer`, `coordinator` and `sourcer`.
- More AI providers: Groq, DeepSeek, Mistral, Together AI, Fireworks AI,
  Cerebras, Azure OpenAI, Ollama and a generic OpenAI-compatible provider.
- A searchable model picker fed by models.dev, with a bundled copy that works
  offline. Set `HARLY_MODELS_DEV=0` to never contact it.
- API key scopes `jobs:publish`, `jobs:delete`, `applications:reject`,
  `applications:hire` and `offers:decide`. The older `*:write` scopes still
  cover them, so existing keys keep working.
- `HARLY_ORG_NAME`: optional organization name that `harly init` writes to
  `.env` and the onboarding wizard uses as the default.
- A telemetry collector (`apps/telemetry`) for the CLI's opt-in, anonymous
  install statistics.

### Changed

- Webhooks and the embed widget in Settings → Developers & API are redesigned:
  endpoint status, grouped events, signature verification examples, test
  events, delivery history, and an embed configurator with a live preview and
  copy-ready snippets.
- The job form preview follows what you edit, and shows the public page only
  once the job is published.
- The first-run dashboard has a welcome state with next steps, the setup
  checklist is aligned, and the onboarding wizard is shorter and every step is
  optional.
- Harly AI buttons, the chat launcher and its shortcut, command palette entries
  and AI panels stay hidden until an AI provider is configured and usable.
- The Gravatar setting sits under Identity on small screens.
- The custom AI endpoint now works: hosted providers accept their own host,
  OpenAI-compatible and Ollama accept any public https host, and local or LAN
  hosts need `HARLY_ALLOW_LOCAL_LLM=1`. Errors explain which rule applied.
- The sign-in screens follow the device's light or dark mode instead of being
  forced to light.
- "Draft for me" in the job description is now "Insert outline".

### Fixed

- Published jobs keep the same readable-content requirements when edited in
  the dashboard or through the API. The API can publish jobs whose content is
  in sections, and empty HTML or nonbreaking spaces do not count as content.
- Saving Ollama with its default endpoint checks whether local connections
  are allowed before enabling AI.
- The fullscreen automation builder can open Harly AI when a provider is
  configured; it no longer reads an unavailable dashboard context.
- The bundled OpenAPI documents match the current contracts, including the
  finer API key scopes and title-only job drafts.
- A job could not be created on a new instance. Only the title is required; the
  description, education, keywords and a teammate are optional. Publishing a
  job still needs a description or at least one section, in the app and in the
  API.
- Revealing a field or adding a section in the job form scrolled the page and
  left it blank, and the preview left a large gap under the form.
- The embed widget never rendered because of a reference error in its loader.
- Connecting Claude or ChatGPT over MCP failed with an unknown application:
  automatic app registration is a separate switch from "any MCP app", the
  setting was read from a single workspace, the registration rate limit was too
  low for shared addresses, and the browser origins of claude.ai and chatgpt.com
  were refused. Errors now say what failed.
- Offers could not be sent without an email provider; they are now marked as
  sent and the recruiter shares the portal link.
- A failing confirmation email no longer fails an application that was already
  saved, and `skills` and `experienceYears` are stored.
- Bulk deleting candidates ignored a role's job assignment, a hiring manager
  received offer details, and a person's jobs listed deleted and unassigned jobs.
- Restoring or permanently deleting a job ignored a role's job assignment.
- The AI Model and API key fields were filled with the owner's email or a saved
  password by browser password managers. Secret fields now use a masked text
  input that password managers ignore.
- Forgot password said a link was sent when no email provider was configured.
- The three candidate OAuth callbacks always ended in a sign-in failure.
- The setup checklist and sample-data controls no longer break the card layout.

### Upgrade notes

- Run the database migrations. `0166` keeps custom roles working: roles with
  `candidates:edit` gain `candidates:reject`, roles with `offers:manage` or
  `offers:approve` gain `offers:decide`, and roles with `candidates:view` gain
  `candidates:export`. Remove `candidates:export` from roles that should not
  download candidate data.
- Hiring managers no longer export the candidate directory.
- Existing installations keep their `.env` and `compose.yaml`. To prefill the
  company name on a new deployment, set `HARLY_ORG_NAME`.

## [0.3.3] - 2026-11-04

A patch release for Harly AI on OpenAI reasoning models and the public demo.
No database migrations.

### Fixed

- Chat follow-ups failed on OpenAI reasoning models (such as `gpt-6-*`) with
  "function_call was provided without its required 'reasoning' item": earlier
  turns now replay tool calls inline instead of as stored item references.
- AI scoring fell back to Harly's built-in rules on those models because
  `temperature` was sent to a model that rejects it.
- Harly AI cards (`presentUi`) no longer flicker while they stream: finished
  blocks stay on screen while the next one arrives.
- Replies follow the language of the latest message only.
- `harly init` now writes a `compose.yaml` that forwards the `DEMO_*` settings
  and the database pool sizes; an empty `DEMO_CDN_URL` falls back to the CDN.

### Upgrade notes

- Existing CLI installations keep their `compose.yaml`. On a demo instance, add
  the `DEMO_*` lines to its `x-env` block by hand (see the generated template).

## [0.3.2] - 2026-11-04

A patch release for the public demo and scheduler reliability. No database
migrations.

### Fixed

- Harly AI was off in every demo visitor sandbox: sandboxes have their own
  workspace id, so the `DEMO_WORKSPACE_ID` pin rejected them. Live sandboxes now
  use the platform demo key, with the same per-IP and daily limits.
- `compose.yaml` did not pass `DEMO_AI_API_KEY`, `DEMO_AI_MODEL`,
  `DEMO_AI_DAILY_REQUEST_LIMIT`, `DEMO_SANDBOX_TTL_MINUTES` or
  `DEMO_SANDBOX_MAX_ACTIVE` to the containers, so setting them in `.env` had no
  effect.
- In demo mode the scheduler no longer runs `automations` and `domain-events`,
  which the demo refuses by design and which logged a failed run every few
  seconds. Normal installations are unchanged.
- Cron and mailbox-sync advisory locks now use small dedicated connection
  pools (`HARLY_DB_LOCK_POOL_MAX`, default 20, and
  `HARLY_DB_MAILBOX_LOCK_POOL_MAX`, default 4), forwarded by `compose.yaml`
  along with `HARLY_DB_POOL_MAX`. Holding them on the main pool
  let enough overlapping jobs take every connection while their own queries
  waited for one.
- A demo visitor's entry purges at most three expired sandboxes before its own
  is created; the `demo-reset` cron still purges the full backlog.

### Changed

- The demo seed includes AI evaluations for most applications, so scores and
  recommendations show on first load. Two new applicants stay unscored so
  visitors can try scoring.

### Upgrade notes

- Demo instances: set `DEMO_WORKSPACE_ID` to the demo template workspace id.
  Without it `demo-reset` refuses to run (HTTP 503) and never purges expired
  sandboxes.

## [0.3.1] - 2026-11-01

A patch release with fixes for the public demo, career page polish and a
mobile layout pass. No database migrations.

### Fixed

- Signing failed on the server with `DOMMatrix is not defined`; pdfjs now loads
  without it.
- Settings pages no longer grow wider than a phone screen; the settings tabs
  scroll inside their own row.
- Grids, dialogs and popovers across the app fit 360px screens, menus that only
  appeared on hover are visible on touch, and inputs use 16px on phones so iOS
  does not zoom.

### Changed

- Career page templates: restrained motion on job lists and buttons (respects
  reduced motion), a redesigned Showcase hero, and distinct colors per template
  in the picker. Join shows its headline by default and the full intro.
- The demo seeds two signable sample documents (an NDA and an offer letter) and
  sample legal pages, shown only in demo mode and only where a workspace has
  written none.

## [0.3.0] - 2026-11-01

A feature release: a redesigned product, an MCP server so AI agents can work in
Harly, an in-app updater, native e-signature and document generation, and a
rebuilt career page builder. **It contains database migrations
(`0159`–`0164`) and a few behavior changes.** Read
[the upgrade notes](https://docs.harly.dev/operations/upgrade-notes#upgrading-to-0-3-0) before upgrading an
existing installation. All migrations are additive.

### Added

- **A new look.** A lime and Instrument Sans design system with a pill header,
  a "+" create menu, redesigned People, Hiring, Work, Reports and More pages,
  unified dialogs, confirmations and toasts, a candidate header with a decision
  bar, restrained motion, and loading skeletons that match every redesigned
  page.
- **AI agents over MCP.** Harly serves a Model Context Protocol endpoint at
  `/mcp` with a built-in OAuth 2.1 authorization server (PKCE, dynamic client
  registration, client metadata documents, short-lived rotating tokens, a
  consent screen). Claude, ChatGPT, Cursor, VS Code and other clients connect
  from **Settings → AI agents** and act with the connecting person's own role,
  scope and permissions through more than 200 tools across candidates, jobs,
  messages, interviews, offers, documents, tasks, reports, automations and
  settings. Read and write scopes are separate, every call is audited and rate
  limited, and a workspace can switch MCP off, restrict it to known clients,
  and revoke any connection. See [Connect AI agents](apps/docs/developers/mcp.mdx)
  and [ADR-007](docs/decisions/ADR-007-mcp-server-architecture.md).
- **`mcp:use` and `mcp:manage` permissions.** `mcp:use` lets a member connect
  an agent; `mcp:manage` controls the workspace policy and all connections.
  Owners, admins, recruiters and hiring managers hold `mcp:use` by default;
  owners and admins hold `mcp:manage`.
- **Update from the app.** **Settings → Updates** shows the running and latest
  stable version with release notes, installs an update on request, and can
  install patch or minor releases automatically inside a window you choose. The
  web container never gets Docker access: a host updater
  (`harly updater install-service`) carries out the request, backs up first,
  and rolls back if the update fails. `HARLY_DISABLE_UPDATE_CHECK` turns the
  release check off for air-gapped hosts.
- **Career page builder.** A rebuilt builder with a true-width device preview,
  an unsaved-changes guard, avatar uploads for gallery and testimonials, CTA
  and "How we hire" editors, value icons, per-template controls, contrast
  warnings with a one-click fix, field-level validation, Live and Unpublished
  states and Cmd+S. New **Showcase** template, and polished existing templates
  with accessible contrast, sanitized rich text and consistent type. Playful
  keeps its original look.
- **Candidate portal redesign.** Applications show a stage progress rail, the
  next step the candidate needs to take, interviews with add-to-calendar, a
  clearer activity timeline, empty states and footer.
- **Recruiting inbox redesign.** A unified conversation list with filters, a
  thread reader with candidate context, an actions panel, a faster new-thread
  composer with templates, and a rebuilt mail composer.
- **Documents and native e-signature.** Generate a document from a template for
  a candidate; a rebuilt document page with one state-driven primary action,
  per-signer status (remind, copy link, void with an impact warning, signed
  copy and certificate), versions with per-version downloads, a readable
  timeline, and a hub with sorting, status filters and drop-to-upload. The
  signer experience is branded and works on a phone, with an explicit consent
  step stamped by the server, decline with a reason, a signed-copy receipt by
  email, OTP resend, and date fields that default to today. Preparing a
  document or an offer for signature is one signer-first dialog.
- **Rejection reasons.** A per-workspace reason catalog (seven defaults),
  an internal note, and control over whether and how the rejection email is
  sent, from every reject entry point.
- **Review queue.** `/dashboard/candidates?queue=review` lists the reviews
  waiting on you; the candidate pager follows the list you came from and
  advances automatically in queue mode.
- **Harly AI.** A redesigned panel, an always-visible launcher, brandable
  assistant name, rich answer blocks, and keyboard shortcuts.
- **Command line.** `@harly/cli` **0.6.0**: `harly status`, grouped help,
  typo suggestions, an opt-in global install, and `harly updater`. See
  [the CLI changelog](tooling/harly/CHANGELOG.md).

### Changed

- **Harly AI uses far fewer tokens.** Tool routing, a cacheable system prompt
  and compacted history cut a full turn from about 225,000 to about 27,000
  prompt tokens in our measurement, with sharper answers: no narration between
  tool calls, one reply after the last tool.
- **AI scoring is evidence-backed.** Quotes are verified against the resume and
  answers and dropped when they cannot be found; a job's candidates share one
  published rubric; the resume and answers are passed to the model as delimited
  data; names and locations stay out of the prompt. Scores that the model
  returns malformed are salvaged instead of falling back to rules, the card says
  when rules were used, and bulk scoring no longer re-scores the same
  applications.
- **Rejecting asks for a reason.** The reject dialog requires one. REST and AI
  callers that omit it record "Other" and keep sending the email.
- **E-signature reminders** are measured from the current signer's invite and
  follow workspace settings (default: every 3 days, at most 3 reminders).
  Earlier signing links keep working after a re-invite, and a void keeps
  signatures already given.
- The Harly AI launcher and notifications share one bottom surface.

### Fixed

- PDF resumes lose no line breaks, so the rules parser finds roles, education
  and skills again. Cyrillic, CJK and Arabic resumes are legible, file types are
  checked by content, extraction has a timeout and a page cap, and dates such as
  `03/2020 - 05/2022` and English, Spanish, Portuguese, French and German month
  names parse. Duplicate detection ignores accents and uses phone and LinkedIn.
- AI evaluations keep their own criteria and verified coverage instead of the
  rules engine's, and the gap count no longer pushes a good score down a band.
- Pipeline ranking compares the real rules version.
- iOS format detection no longer breaks hydration on candidate pages.
- Harly works over plain HTTP on a LAN (development) without crypto-only APIs.
- Dropping a card on Reject on the board asks for the reason.
- The Refer trigger on a candidate profile renders on the client.
- Home counts and links reflect the real data.

### Security

- The MCP server and its OAuth endpoints are rate limited, accept only
  audience-bound tokens that are stored as hashes, validate redirect URIs,
  refuse cross-origin browser calls unless allowed, and re-check membership,
  `mcp:use` and the user's current permissions on every call.
- The in-app updater cannot be used to install an arbitrary version: the host
  updater re-reads the stable channel and the web app never receives Docker
  access. Its token is derived from `CRON_SECRET` and never leaves the host.
- Signing links and OTP verification were hardened (server-stamped consent,
  rotated tokens remembered, per-signer expiry).
- With local storage, `/uploads/*` serves only public images and logos.
  Signed PDFs, offer letters, saved signatures, documents and resumes were
  reachable by URL alone; they now go only through their permission-checked
  routes.
- The realtime stream sends event names only, so members no longer receive
  candidate data outside their role.
- Candidate portal sign-in with Google or LinkedIn requires a verified email.
- The login page redirects only to same-origin paths after sign-in.
- Mailbox attachment downloads respect the member's thread scope.
- The SSRF guard also blocks private addresses written as NAT64 or 6to4.
- Anonymous JSON endpoints cap the request body size, and the metrics token
  is compared in constant time.
- Interview sync retries run only on the server and are no longer exposed as
  server actions.
- Dependency overrides for `tar`, `follow-redirects`, `brace-expansion` and
  `fast-copy`.

### Migrations

`0159`–`0164` add rejection reasons and the application rejection columns
(`0159`); the signer experience, signing consent and reminder columns, with a
backfill of invite timestamps (`0160`; documents signed before 0.3.0 keep no
consent timestamp, because none was recorded); an envelope-to-document
reference with a backfill (`0161`); a `date` signature field type (`0162`); the
in-app updater tables (`0163`); and MCP clients, grants, tokens, codes and
workspace settings (`0164`). They are additive and safe on a live 0.2.4
installation. `0162` widens an existing `CHECK` constraint. Rolling back to the
0.2.4 image after using documents with date fields is not supported without
restoring a backup.

### Operators

- New optional variables: `HARLY_RELEASE_MANIFEST_URL`,
  `HARLY_DISABLE_UPDATE_CHECK`, `MCP_ALLOWED_ORIGINS`. Existing installations
  must add them to their `compose.yaml` to use them; see the upgrade notes.
- The optional DocuSeal service is pinned to `3.3.4` (`HARLY_DOCUSEAL_VERSION`)
  instead of `latest`. `THIRD_PARTY_NOTICES.md` lists weak-copyleft dependencies.
- The `Caddyfile` limits request bodies to 30 MB and no longer compresses or
  buffers `/mcp`. Installations that keep their own proxy configuration must
  do the same.
- With local storage, links that pointed straight at a document, offer letter
  or signature under `/uploads/` stop working. Use the links Harly shows in the
  app instead.

## [0.2.4] - 2026-10-30

A feature release that makes the hiring pipeline, reports, search, email and
role-based access trustworthy. **It contains database migrations
(`0153`–`0158`) and a few deliberate behavior changes.** Read
[the upgrade notes](https://docs.harly.dev/operations/upgrade-notes#upgrading-to-0-2-4) before upgrading an
existing installation.

### Added

- **Stage kinds and a complete stage lifecycle.** Every pipeline stage now has
  an explicit kind (applied, screening, interview, offer, hired, rejected,
  withdrawn or custom) instead of being recognised by its name. Stages can be
  renamed freely, and added, reordered, reclassified, merged into another
  stage and archived from a new stage editor on the board and the job page.
  Archiving keeps history and never loses an application. The same operations
  are available over REST (`/api/v1/jobs/{id}/stages`).
- **Canonical hiring metrics.** Reports, the dashboard and the API now share
  one definition of hires, time to hire, offer acceptance and the funnel, dated
  by the transition into the hired stage and bucketed in the workspace time
  zone. Diversity figures are suppressed below five people.
- **Search v2.** The command palette searches candidates, jobs, applications,
  tasks and interviews with partial and multi-word matching, respects each
  user's permissions and role scope, remembers recent results on the device and
  explains empty and loading states.
- **Reliable email.** An accepted message is never sent twice; unknown SMTP
  outcomes are surfaced instead of retried blindly; every outbound email has a
  durable event key so legitimate repeats are delivered and retries are not;
  the delivery log explains failures and supports retry; interview emails keep
  the correct time zone, including across daylight-saving changes.
- **Integration health.** Google Calendar, Outlook, Zoom, Slack, Telegram,
  DocuSeal and other connections report connected, degraded or needs-reconnect
  from real provider responses, with credentials and personal data kept out of
  stored errors and logs. The panels and meeting-provider choice follow that
  state.
- **A guided first hour.** A setup checklist, removable sample data that never
  deletes real records, and a seed guard that refuses to wipe a populated
  workspace.
- **Dark mode that follows the system** without a flash of the wrong theme,
  with readable portal, upload and public job surfaces; a keyboard-operable
  account menu; restored focus indicators; announced form errors; shared empty
  states, status pills and motion tokens that respect reduced motion.
- **AI anonymization covers chat.** With anonymization on, Harly AI chat tool
  results are redacted before they reach the model (names, contact details and
  identifying free text), in addition to scoring and evaluation prompts.
- Workspace setting to show Gravatar pictures (off by default).
- `dsar:manage` now controls consent and audit-log exports.
- API authorization documentation (`Developers → API authorization`).

### Changed

- **Gravatar is opt-in.** New and existing workspaces no longer request
  Gravatar pictures until an administrator turns the setting on in Settings.
- **Consent report and audit-log exports require `dsar:manage`** (audit-log
  export also requires `security:manage`) instead of the owner/admin role.
  Owners and admins keep access; the default recruiter role also holds
  `dsar:manage`; custom roles gain it only when granted.
- Roles limited to specific jobs, departments or regions now see only in-scope
  data everywhere (board, jobs, interviews, talent pool, inbox, tasks, candidate
  profiles, AI tools). Reports are not available to such roles yet; scheduled
  reports run only while their creator still has unrestricted reports access.
- Search recents are stored per user and workspace (id, name and link only),
  expire after 30 days and are cleared on sign-out.
- Publishable (browser) API keys can only create applications; moving,
  rejecting or hiring requires a secret key. Creating an API key now requires
  the creator to hold the permissions behind each requested scope.
- A hire withdraws the candidate's other applications through the normal
  withdrawal path (stage history, events and webhooks), including hires from
  native e-signature.
- Migrations take a bounded lock wait (`HARLY_MIGRATION_LOCK_TIMEOUT_MS`,
  default 30000 ms; `0` disables).

### Fixed

- The integration health API no longer returns the DocuSeal webhook secret.
- Hires created through offer acceptance now carry stage history, so they are
  counted in reports.
- Daylight-saving day boundaries, monthly report schedules and diversity
  thresholds in reports.
- Race conditions between archiving, moving and re-classifying stages.
- Existing members are no longer sent through onboarding from the root page.
- Many smaller defects found by independent review; see the upgrade notes.

### Security

- Closed several cases where role-scoped users could read or modify data
  outside their scope (including documents and their attachments, notes, tags,
  bulk email, tasks, offers, trash and automation steps), and the publishable-key hire/reject/move path above.
- Search no longer logs query text, and AI tool results are redacted when
  anonymization is on.

### Migrations

`0153`–`0158` add stage kind and archive columns with a guarded backfill,
integration health, sample data tracking, checklist state, workspace time zone,
guarded `pg_trgm` search indexes (skipped with a notice where the extension is
not available), a database guard that refuses placing an application in an
archived stage, and `workspace_settings.gravatar_enabled`. They are additive and
safe to run on a live installation of 0.2.x; rolling back to a 0.2.x image
after archiving stages is not supported.

## [0.2.3] - 2026-10-29

A compatible release focused on the public demo. No database migration is
required. Operators of the public demo may set two optional variables,
`DEMO_SANDBOX_TTL_MINUTES` and `DEMO_SANDBOX_MAX_ACTIVE`; normal installations
are unaffected.

### Added

- Per-visitor demo sandboxes. Entering the demo now provisions a private
  account and a private copy of the sample workspace that expires after a few
  hours (default 4, at most 40 alive at once), so visitors can change anything
  they are allowed to without affecting anyone else.
- A style picker on the demo landing page. Visitors preview the four
  career-page templates in place and open their sandbox with the one they chose.
- Inside a sandbox, visitors can edit and publish the careers page, edit board
  branding, manage custom roles, and change seeded teammates' roles and access.
  The public sandbox board shows a "demo sandbox preview" label and is never
  indexed by search engines.

### Changed

- The demo entry page and its brand panel describe the sandbox, and no longer
  suggest that automations can be built and executed in the demo.
- `/api/demo/enter` is rate limited more tightly (3 per minute and 12 per hour
  per IP) because each entry seeds a workspace.
- The root site of a demo instance uses `DEMO_WORKSPACE_ID` when set instead of
  assuming the oldest workspace is the public one.
- `demo-reset` also deletes expired sandboxes.

### Fixed

- Demo sandbox cleanup deletes exactly the account minted for the sandbox and
  its sessions, never a shared seeded teammate, and removes uploaded files from
  S3-compatible storage as well as local disk.
- Concurrent demo entries can no longer exceed `DEMO_SANDBOX_MAX_ACTIVE`.

### Security

- Demo sessions are only valid while they point at a live sandbox, enforced in
  the shared workspace resolver used by every page, action and API route, so an
  expired sandbox or an old shared-account cookie cannot keep writing.
- Update `better-auth` and `@better-auth/sso` to 1.7.7, which fixes advisories
  covering OAuth state reuse as a magic link, OAuth proxy account takeover, and
  device login approval.
- Identity, credential, integration, API-key and outbound-delivery actions stay
  disabled in the demo. Dashboard sessions that do not point at a live sandbox,
  such as cookies from the old shared account, are redirected to the entry page.

## [0.2.2] - 2026-10-27

A compatible release focused on verification, recovery, and daily recruiting
workflows. No database migration or new runtime configuration is required.

### Changed

- Require the complete browser E2E suite, documentation validation, link and
  accessibility checks, and a disposable CLI backup/restore drill in CI. Tagged
  releases run these same checks before publishing.
- Block HIGH and CRITICAL image vulnerabilities, including unfixed findings,
  in CI and before publication. No severity exception is configured.
- Build and run the container image on `node:22-alpine` instead of
  `node:22-bookworm-slim`. The runtime only needs Node, and the Debian base
  carried 57 unfixed HIGH and CRITICAL OS findings. Native modules such as
  Sharp are installed for musl in the build stage.

### Fixed

- Include the PDF.js browser module and worker in standalone images so the
  native signature-field editor can load PDFs in production.
- Selecting an empty calendar day now opens its agenda with scheduling guidance.
- Candidate rows no longer add an interactive container around the profile
  link, selection checkbox, and action menu. Pressing Enter on a row's checkbox
  or action menu no longer opens the candidate profile. Open a profile from the
  candidate name, which retains keyboard focus; clicking elsewhere in the row no
  longer navigates.
- The candidates All tab and result summary count every matching candidate,
  not only the current page, and use the singular form for one result.
- Candidate and job search fields have accessible names, and the public
  application phone field supports browser autofill.
- Pipeline bulk selection explicitly identifies the visible results it affects.
- Empty reports link to the pipeline, candidates, or jobs when the user's
  permissions allow it, and explain when time-to-hire data becomes available.

### Security

- Update Next.js, DOMPurify, Nodemailer, Sharp, validation and integration
  dependencies to patched releases, with a regenerated lockfile and no audit
  suppression. Keep Zod overrides within its existing major version.
  Nodemailer moves from major 9 to 10, and an override applies 10.1.4 to the
  mailbox dependencies (`imapflow`, `mailparser`) as well.

The release manifest and embedded CLI metadata continue to identify the last
published image until the release workflow publishes and records the new digest.

## [0.2.1] - 2026-09-29

A patch release focused on the public demo: a working entry redirect, a
tidier first impression, a platform-funded Harly AI with spend limits, and a
tighter lockdown. It also ships image normalization for uploads and a static
Automations tour. No migrations.

### Added

- Harly AI in the public demo. When `DEMO_MODE=true` and `DEMO_AI_API_KEY` is
  set, AI resolves from the environment (`DEMO_AI_MODEL`, default
  `gpt-6-luna`) instead of the workspace key the reseed wipes. Nothing reads
  these variables outside demo mode.
- Demo AI budgets on the existing `rate_limit_buckets` table, so restarts do
  not reset them: 6 chat requests per minute and 60 per day per IP, plus an
  instance-wide daily ceiling (`DEMO_AI_DAILY_REQUEST_LIMIT`, default 300).
  Chat spends a slot per turn only after the request passes validation and the
  other limits. Once exhausted, chat says so and every other AI surface falls
  back to its non-AI path.
- The demo seed assigns tasks to the demo account and to every teammate, linked
  to real candidates, jobs, and applications, so Home's "My tasks" is populated.
- Image normalization for uploaded logos and images (`/api/storage/image`,
  `/api/storage/image/normalize`, `/api/public/v1/image/normalize`): input is
  converted to PNG/WebP with pixel and dimension limits, and logo padding is
  trimmed.
- A static Automations page for the demo that mirrors the real manager layout
  with sample recipes and no workspace reads or builder links.

### Changed

- Inbox opens the most recent conversation by default, and selecting a person
  with a single conversation opens it directly instead of a one-row list.
- The jobs list shows "N candidates" inline and draws the active share inside
  the volume bar, replacing the separate "Candidates · N active" line.
- In demo mode, Home hides "Recommended next steps" and Inbox hides the "not
  connected" email banners, since setup is locked there.
- Demo chat runs with a smaller step and output budget and a system note, and
  drops automation, outbound-email, and bulk-scoring tools.
- Chat errors show the server's message instead of a raw JSON body.
- `/enter` copy no longer uses em dashes.
- The profile menu's "Star on GitHub" badge shows the release version from the
  root `package.json`, inlined at build time, instead of a hardcoded `v0.1.0`.

### Fixed

- The Postgres rate limiter (`RATE_LIMIT_STORE=database` and the demo AI
  budgets) now counts with a single atomic upsert. Concurrent first hits of a
  window could each be admitted while only one was recorded.
- `/enter` redirected to `http://0.0.0.0:<port>/dashboard` behind a reverse
  proxy after the Turnstile check. Both redirects now use the configured public
  origin.

### Security

- Demo lockdown now also covers onboarding profile and branding writes, the
  workspace 2FA policy, mail unification, workspace name, logo and board
  branding, the public career page, legal and retention settings, and the
  external ATS importers (Greenhouse, Workable, Ashby, Lever, Join).
- The demo reseed resets `require2fa`, `mailUnificationEnabled`,
  `acquisitionSource`, the owner's `onboardingRole`, and forces AI auto-score
  and duplicate checks off.
- Confirming a demo-blocked agent write tool is refused server-side, even if
  the call is crafted by hand.
- Public job applications on a demo instance parse resumes without AI, so
  anonymous traffic cannot spend the demo key.
- `fast-uri` is pinned to 3.1.7 (GHSA-qw65-cvwx-89v3, GHSA-58mr-gqgx-xq4g).
- Image normalization never deletes the source when conversion fails. The public
  normalize route only accepts keys from the public apply upload area and
  consumes that temporary upload, so a key cannot be resubmitted to pile up
  copies. `/api/storage/image/normalize` accepts workspace sessions only.

### Upgrading

No migrations. Demo instances only: to enable Harly AI, set `DEMO_AI_API_KEY`
(a restricted OpenAI key with Responses and Embeddings write access, in a
project with a hard monthly budget) and optionally `DEMO_AI_MODEL` and
`DEMO_AI_DAILY_REQUEST_LIMIT`, then restart. Run `pnpm db:seed:demo`, or wait
for the next scheduled reset, to load the new demo tasks.

## [0.2.0] - 2026-09-25

The public demo, a deterministic candidate evaluator, a rebuilt automation
runtime, and native multi-signer e-sign. This release adds nine migrations, four
of which rewrite existing rows — read "Upgrading" at the end of this section
before you start.

### Added

#### Demo

- A public demo built on a preconfigured Syntrix workspace, entered through a
  new `/enter` flow, seeded with jobs, candidates, activity, branding, and
  career page configuration.
- Demo lockdown: sensitive mutations are refused, external egress becomes a
  no-op so nothing reaches a real provider, and a reset flow restores the
  workspace to its intended state.
- Demo-aware navigation, session handling, and a one-per-browser notice in the
  Dynamic Island.

#### Harly Algorithm v4

- A deterministic candidate evaluation engine that scores candidates against
  job requirements and structured criteria without calling an AI provider. The
  same candidate and criteria produce the same result.
- Structured scorecards with criterion-level results and supporting evidence,
  knockout criteria, evaluation gates, and snapshot metadata that preserves the
  context each evaluation used.
- Wired into application auto-scoring and the existing evaluation workflows.

#### Automations

- A new workflow runtime: run admission, scheduling, execution policies, leases,
  due-run handling, simulation, permissions, and run recovery.
- Cron and webhook triggers, with a dedicated webhook ingress for workflows.
- Workflow definition and versioning, plan compilation, and resource resolution.
- Anti-loop protection and run admission controls.
- Pending approvals and approval policies.
- A far larger builder: validation, workflow outline, dry runs, run timelines,
  save states, and additional editing tools.
- Harly AI automation proposals.

#### Documents and native e-sign

- Document template management and editing, and document generation from
  workflows.
- Document actions inside Automations, with signature recipient configuration
  for automated workflows.
- Native multi-signer signing, vector signatures, saved signature improvements,
  and better field placement and PDF rendering.
- Candidate-facing and public signing flows, signing reminders, and document
  expiration handling.

### Changed

- Stable version tags publish `ghcr.io/vytral/harly:<version>` and move
  `ghcr.io/vytral/harly:latest` to that same digest. Prerelease tags publish
  only their own version tag.
- Pushes to `main` no longer publish an image.
- `:latest` and the release manifest that `harly update` reads only ever move
  forward, and which version owns them is recomputed under a lock at the moment
  they are written. Deciding it before the image build left a stale answer that
  a 40-minute build could invalidate, so two releases tagged close together
  could settle on the older one. Tagging a support patch on an older line leaves
  both untouched; install it with `--to`.
- The container image is built and scanned before it is pushed. A blocking
  vulnerability now keeps the image out of the registry instead of only
  skipping the release that announces it.
- The tagged commit is linted, typechecked, built, and tested before anything
  is published. Tags previously bypassed CI entirely.
- The GitHub Release is published after the release manifest lands on `main`,
  so the notes never tell an operator to run `harly update` for a version the
  manifest cannot yet serve.
- Database connections are bounded and time-limited. The pool defaults to 10
  connections per process, drops idle connections after 30s, fails fast after
  10s when the database is unreachable, and recycles connections every 30
  minutes. Override with `HARLY_DB_POOL_MAX`, `HARLY_DB_IDLE_TIMEOUT`,
  `HARLY_DB_CONNECT_TIMEOUT`, and `HARLY_DB_MAX_LIFETIME`. A small managed
  Postgres plan previously ran out of connections with no way to size the pool.
- Upgraded `next` to `16.3.5` and `sharp` to `0.35.4`. A production dependency
  audit no longer reports the high and critical findings it did before.

### Fixed

- Migrations take a Postgres advisory lock. Two instances migrating at once —
  a rolling deploy, an init container per replica, or an overlapping redeploy —
  previously ran the same DDL concurrently with no coordination. The second
  process now waits, applies nothing, and exits cleanly.
- Passkey login issues a usable session. The route wrote the raw session token
  into the cookie, but Better Auth only accepts a signed one, so a successful
  WebAuthn assertion still landed back on the login page.
- `db:verify-migrations` accepts migrations that have not been applied yet. It
  required the journal and the database to match exactly, which made the
  prescribed pre-upgrade check fail precisely when there was something to
  upgrade. The applied history is still verified hash by hash, and a database
  ahead of the checkout is still an error.
- Magic-link login is only offered when it can actually deliver. An SMTP host
  without a port advertised the method while the mail transport refused to
  build, leaving a workspace that allows only magic link with no way in.
- The release workflow can publish its GitHub Release at all. It ran `gh`
  without a checkout and without `GH_REPO`, so every release would have failed
  to resolve the repository.
- The release commit is rebased and retried if `main` moved while the image was
  building. A single rejected push previously left the image published and the
  manifest stale, which pinned `harly update` to the previous version.
- The release refuses to sync deployment assets when the tag is not on `main`,
  rather than generating them from templates that were never released.
- The `.next` build cache is no longer shared between architectures in a
  multi-platform build, which mixed amd64 and arm64 artifacts in one cache.
- Auth submit buttons and the AI provider tool adapter no longer break
  `tsc --noEmit`.

### Security

- Demo mode cannot mutate sensitive state or reach an external provider.
- Automation effects are gated behind workspace pause, and reservations and
  provider capacity are claimed atomically.
- Workflow approval requires an independent approver.

### Upgrading

This release adds nine migrations, `0143` through `0151`. Four of them change
existing rows, so **take a backup first** — `harly update` writes one before it
starts.

- `0143` deletes duplicate `member` rows before adding a unique index on
  `(organization_id, user_id)`. It keeps `status = 'active'` first, then the most
  recently updated. A workspace where the same user was somehow a member twice
  with different roles keeps one of them.
- `0144` withdraws duplicate draft and sent offers for the same application, and
  deletes duplicate `scorecards`, keeping the newest per
  `(workspace, application, author, stage)`. If two evaluators' rows collapsed
  into one tuple, the older scorecard and its comments are gone.
- `0144` and `0149` then add partial unique indexes on `offers`, `applications`,
  `candidates`, and `scorecards`. If existing data still violates them after the
  deduplication above, the migration fails and the whole upgrade rolls back —
  nothing is half-applied, but the upgrade does not complete.
- `0150` adds the refund receipt table, which the automation cleanup now prunes.

If you are coming from the published `0.1.0-beta.2` image rather than from
`main`, you also pick up everything between `0069` and `0142`. That range
includes `0097`, which removes the DocuSign integration: the
`docusign_webhook_events` table, every stored DocuSign credential, and
`offers.docusign_envelope_id`. Native e-sign replaces it. Export what you need
before upgrading.

Migrations run in a single transaction, so a failure rolls back cleanly, but the
upgrade holds locks until it commits. On managed Postgres, check that
`statement_timeout` and `idle_in_transaction_session_timeout` are high enough to
let it finish.

[Unreleased]: https://github.com/Vytral/harly/compare/v0.7.0...HEAD
[0.7.0]: https://github.com/Vytral/harly/releases/tag/v0.7.0
[0.6.6]: https://github.com/Vytral/harly/releases/tag/v0.6.6
[0.6.5]: https://github.com/Vytral/harly/releases/tag/v0.6.5
[0.6.4]: https://github.com/Vytral/harly/releases/tag/v0.6.4
[0.6.3]: https://github.com/Vytral/harly/releases/tag/v0.6.3
[0.6.2]: https://github.com/Vytral/harly/releases/tag/v0.6.2
[0.6.1]: https://github.com/Vytral/harly/releases/tag/v0.6.1
[0.6.0]: https://github.com/Vytral/harly/releases/tag/v0.6.0
[0.5.3]: https://github.com/Vytral/harly/releases/tag/v0.5.3
[0.5.2]: https://github.com/Vytral/harly/releases/tag/v0.5.2
[0.5.1]: https://github.com/Vytral/harly/releases/tag/v0.5.1
[0.5.0]: https://github.com/Vytral/harly/releases/tag/v0.5.0
[0.4.0]: https://github.com/Vytral/harly/releases/tag/v0.4.0
[0.3.3]: https://github.com/Vytral/harly/releases/tag/v0.3.3
[0.3.2]: https://github.com/Vytral/harly/releases/tag/v0.3.2
[0.3.1]: https://github.com/Vytral/harly/releases/tag/v0.3.1
[0.3.0]: https://github.com/Vytral/harly/releases/tag/v0.3.0
[0.2.4]: https://github.com/Vytral/harly/releases/tag/v0.2.4
[0.2.3]: https://github.com/Vytral/harly/releases/tag/v0.2.3
[0.2.2]: https://github.com/Vytral/harly/releases/tag/v0.2.2
[0.2.1]: https://github.com/Vytral/harly/releases/tag/v0.2.1
[0.2.0]: https://github.com/Vytral/harly/releases/tag/v0.2.0
