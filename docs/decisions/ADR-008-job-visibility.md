# ADR-008: Public and internal job visibility

## Status

Accepted. Implementation is in progress in this feature change; this record
captures the accepted behavior and implementation plan.

## Context

Harly currently models whether a job is a draft/open/closed, but has no separate
job-level public/internal visibility. `features/jobs/visibility.ts` is the
shared SQL predicate for the public job board, and publication date and closing
date are also part of that rule. The application form already serializes its
own field-visibility settings through `JobForm` as `FormData`, parsed in
`features/jobs/actions.ts`; it does not carry a job publication visibility
field. There is no generic mechanism that automatically carries arbitrary
workspace settings into a job form. The workspace default and job-level value
must be read, rendered, submitted, validated, and persisted explicitly.

The requested behavior is:

- Visibility is an independent property with values `public` and `internal`.
- A workspace setting supplies only the initial value for the visibility toggle
  on the dashboard's **new job creation** form. It does not set REST or MCP
  create defaults. Changing this setting later does not change existing jobs.
- A user may change visibility while editing an existing, including published,
  job. Changing an open job to internal immediately removes it from all public
  surfaces without changing its workflow status or ATS permissions.
- Internal jobs remain subject to all existing authenticated ATS authorization,
  workspace, role, department and job scope checks.
- Internal jobs must not appear through public career pages, direct public job
  or application links, public APIs, embed, search/index metadata, sitemap, or
  candidate job discovery/details in the portal. Candidates who applied before
  a job became internal retain access to their own application and linked offer
  and signing workflow.

## Decision

Add a persisted job visibility field and a workspace default visibility setting.
Use the job-level persisted value as the only authority for a job's exposure;
the workspace default is consulted only when initializing the visibility
control on a newly created dashboard job form. It does not affect REST or MCP
create requests. Changing the workspace default never changes existing jobs.
Existing rows must be backfilled as `public` to preserve current behavior.

Define the common public-job predicate as the conjunction of current rules
(open, not deleted, publication date reached, closing date not passed) and
`visibility = public`. Keep its in-memory equivalent aligned. Do not use this
public predicate to query authenticated ATS dashboards. The candidate portal's
job discovery and job details must apply public visibility, but access to a
candidate's own existing application, offer, and signing workflow remains
application-scoped when the job later becomes internal.

For compatibility, a REST or MCP create request that omits visibility uses the
legacy `public` value, regardless of the workspace setting. The dashboard's
new-job form starts with the workspace default and submits the selected value.
A job update that omits visibility leaves the stored value unchanged. Existing
public API/MCP clients therefore keep their current create behavior. New values
must be validated as a closed enum; invalid values fail closed with a
validation error.

Duplicating a job preserves its visibility. Restoring a trashed job preserves
its visibility while restoring it as a draft. The authenticated talent-pool job
picker may include internal jobs when the actor has the existing job
permission and scope; job visibility does not replace ATS access checks.

## Access matrix

| Surface | Public job | Internal job |
| --- | --- | --- |
| Dashboard / ATS | Existing permissions and scope | Same existing permissions and scope |
| Career page and public board | Included when current publication/date rules pass | Never returned or rendered |
| Public job URL / public apply URL | Resolves when public and open | Return the existing not-found behavior; do not reveal existence |
| Public REST API / publishable API key | Included by public query | Never returned, including by ID/slug |
| Embed widget | Included | Never returned |
| Sitemap / job structured data / SEO metadata | Included only if otherwise indexable | No URL, structured data or indexable response |
| Candidate portal job discovery/detail | Included if portal rules permit | Never returned |
| Existing applicant's own application/offer/signing flow | Available to that candidate under its existing application access | Remains available to that candidate when the job later becomes internal |
| MCP authenticated ATS tools | Existing permission/scope behavior | Existing permission/scope behavior; public URLs must be null |
| MCP/public career-page summary | Public jobs only | Must not count or link internal jobs |

## Architecture findings and implementation plan

Implement in the following sequence. Keep each step reviewable and run the
repository checks covering changed code during implementation.

### 1. Data model and compatibility

- Add a typed job visibility enum/value to `packages/db/src/schema.ts` and a
  workspace default visibility field on `workspaceSettings`.
- Follow `packages/db/AGENTS.md`: schema first, generate the migration with
  `pnpm db:generate`, do not hand-write migration SQL or edit an applied
  migration. The additive migration backfills all current jobs and workspace
  defaults to `public`, and sets a safe database default where appropriate.
- Update DB inferred types, shared validators and fixtures using the schema.
- Reads without a workspace settings row resolve to `public`; a missing row
  does not change job behavior.
- Do not retroactively derive visibility from status, template choice, or
  publication history. Existing rows become public so currently published jobs
  stay visible; existing drafts remain drafts and therefore remain publicly
  hidden by the status predicate.

### 2. Workspace default setting

- Add an owner/admin-managed field to the existing hiring settings area
  (`apps/web/src/app/(dashboard)/settings/hiring/page.tsx`) and its settings
  action/module under `apps/web/src/features/workspaces/`. Use existing
  workspace settings authorization and persistence patterns.
- Add English message-catalog strings and accessible labels/help text. Describe
  this as the starting value for the dashboard's new-job visibility toggle;
  changing it does not update existing jobs or set REST/MCP create defaults.
- The save action must validate the enum and must not update any row in `jobs`.

### 3. Job form and server persistence

- Add `visibility` to the job domain validation/schema and form values. In
  `features/jobs/JobForm.tsx`, render an accessible public/internal toggle or
  radio control. On new-job load, pass the workspace default as the initial
  value. On edit load, use the job's saved value instead; do not re-read the
  workspace default as an edit default.
- Explicitly include the field in `FormData`, `parseJobFormData()` and
  `jobFormSchema` in `features/jobs/actions.ts`. This is explicit plumbing; the
  existing FormData mechanism transports submitted fields but does not
  automatically populate this one.
- Persist on `createJob()` and `updateJob()` in `features/jobs/data.ts`.
  Use the workspace default to initialize the dashboard form, while REST and
  MCP creation that omits visibility retains the legacy `public` value.
  Omission on update means unchanged. Ensure
  toggling an open job to internal does not change status, `publishedAt`,
  applications, candidate history, or authorization scope.
- Keep publish/unpublish/close status operations orthogonal to visibility.
  Publishing an internal job leaves it internal; changing an internal job to
  public does not silently alter status. A draft can be assigned either
  visibility before publication.
- Duplicate preserves the source visibility; restore preserves saved visibility
  while returning the job to a draft. Do not let these paths silently fall
  through to a workspace default.

### 4. Every write and publication interface

- Dashboard create/edit and status rail: `features/jobs/actions.ts`,
  `features/jobs/status.ts`, `features/jobs/data.ts`, `features/jobs/lifecycle.ts`.
- REST v1: `features/jobs/service.ts`, `app/api/v1/jobs/**`, API schemas,
  serializers and route tests. Accept/return visibility on create, update and
  detail/list where the API contract exposes job properties. Omitted create
  value retains the legacy `public` value; omitted update leaves it unchanged.
- MCP: `lib/mcp/tools/jobs.ts`, `lib/mcp/tools/jobs/queries.ts` and
  `lib/mcp/tools/jobs/helpers.ts`. Add visibility to create/update tool schemas
  and output; omitted create visibility retains the legacy `public` value.
  Preserve existing permission checks. Make returned public/apply
  URLs null for internal jobs and describe publication versus visibility
  separately in tool descriptions.
- Approval: `features/jobs/approval.ts` and approval lifecycle tests. Approval
  publishes the job without overriding its selected visibility. A pending
  approval must retain the visibility chosen on the job; recheck current
  permissions and lifecycle rules at decision time.
- Audit all other write paths (AI actions, sample/import/duplicate tools and
  direct service callers) for complete initialization and update semantics.

### 5. Public read boundary and cache invalidation

- Extend `features/jobs/visibility.ts` SQL predicate and in-memory helper to
  require public visibility. Keep SQL and row-level logic equivalent.
- Audit its consumers and public-specific queries in
  `features/jobs/data.ts`, `features/jobs/service.ts`, public board/career page
  routes, `app/api/v1/jobs/**`, `app/embed/widget.js/route.ts`,
  `app/sitemap.ts`, and `app/(public)/apply/**` plus board apply routes.
- Direct slug/ID reads must use the same public predicate and return a
  non-enumerating not-found response for internal jobs. Public application
  creation must independently verify the job is public and open at submission
  time; hiding the form alone is insufficient.
- Audit `features/portal/**` and `app/(portal)/portal/jobs/**`. Although the
  portal requires authentication, job discovery and job details are
  candidate-facing, not ATS surfaces; filter internal jobs from discovery,
  detail, application creation and counts. Preserve application-scoped access
  for candidates who applied before the job became internal, including their
  own application and linked offer/signing workflow.
- Audit `features/career-page/seo.ts` and all Open Graph/JSON-LD metadata paths:
  internal jobs must not generate metadata or structured data. Update revalidate
  paths/tags when visibility changes so a cached public response cannot survive
  a public-to-internal change.
- Review global search and candidate-facing discovery for any unauthenticated
  read paths. Keep ATS search and recruiter workflows behind current scope
  checks.
- Do not assume the shared predicate covers MCP: `lib/mcp/tools/jobs/helpers.ts`
  has a duplicate in-memory/public-link helper and must be aligned.

### 6. Talent pool access

The authenticated talent-pool job picker remains scoped by the actor's existing
job permissions and scope, and does not apply the public-job visibility
predicate. Internal jobs are eligible for internal matching when the actor can
access the job. Do not weaken candidate or job access checks.

### 7. Verification and release artifacts

Required implementation tests:

- Migration/backfill: pre-existing jobs are public; missing workspace setting
  reads as public; existing workspaces retain public behavior.
- Form defaults: dashboard new-job form uses workspace default; editing uses
  persisted job value; changing workspace default leaves existing job values
  unchanged.
- Create/update contracts: omitted REST/MCP create visibility remains public;
  dashboard creation starts from the workspace default; absent update visibility
  is unchanged; explicit values persist; invalid values
  reject; public/internal toggles on open jobs preserve status and applications.
- Lifecycle: publish and approval do not force visibility; unpublish/close are
  independent; duplicate/restore semantics match the chosen rules.
- Public boundary matrix: board/list/detail, direct public URL, apply GET and
  POST, public REST list/detail, embed, sitemap, SEO/JSON-LD and candidate job
  discovery/details all exclude internal jobs. Include non-enumerating detail
  behavior and cache revalidation after public-to-internal updates. Verify that
  candidates who applied before the change retain their own application and
  linked offer/signing access.
- Authenticated boundary: authorized ATS dashboard/API/MCP paths still return
  internal jobs according to existing permission and scope rules; unauthorized
  and out-of-scope access remains denied. MCP public links are null for
  internal jobs.
- Talent pool: tests that internal jobs remain eligible for in-scope matching
  and out-of-scope access remains denied.

Update `CHANGELOG.md` in the same implementation change. Update user/operator
documentation in `apps/docs` (not new Markdown guides under `docs/`), including
workspace default semantics and public/internal behavior. Add translations for
all UI text. Run targeted feature tests, then repository lint/typecheck and
relevant tests; run migration checks against an isolated database. Do not claim
browser, deployment, or public-host acceptance based only on unit tests.

## Security, accessibility and operational considerations

- Treat this as a confidentiality boundary. Enforce it in server-side queries
  and mutations, not only in UI visibility or `noindex` metadata.
- Do not reveal whether an internal job exists from unauthenticated URL/API
  responses, error variants, timing-sensitive lookup paths, or public counts.
- The workspace default is not an authorization setting and does not change
  ATS access. Preserve permission guards and scoped data functions on every
  authenticated route.
- The visibility control must be keyboard operable, have a programmatic label,
  announce its selected state, and explain the practical effect of internal
  visibility. Do not encode state by color alone.
- Existing routes may be cached; invalidate all relevant paths/tags on a
  visibility update. Check that internal content is not present in static
  metadata or cached payloads.
- Ensure logs, analytics and audit events record the visibility transition
  without adding candidate or job description content to metadata.

## Implementation review item

- Recheck all public surfaces, including any alternative host/slug routes and
  cache tags added during implementation. Internal visibility must be applied
  consistently at each unauthenticated or candidate-facing read boundary.

## Consequences

This adds a durable visibility dimension and requires all write paths to
preserve it. Public output is centrally constrained by a shared predicate,
with explicit audits for duplicate helpers and candidate-facing routes. The
workspace default initializes only the dashboard's new-job visibility toggle;
it does not alter existing jobs or set REST/MCP request defaults. This enables
teams to work on internal roles without exposing them through public job
discovery while retaining existing ATS permissions and application-scoped
access for candidates who already applied.
