# Held-rejection secrecy harness

While a rejection email is held back, the candidate must see exactly what a
candidate with an application still in progress sees. The harness builds two
identical workspaces, rejects one application with a delayed email through
`transitionApplications`, and compares every registered surface of the two,
path by path. Once the notice is due, surfaces that should tell must differ, so
a surface that returns nothing useful fails too.

```bash
pnpm --filter web exec vitest run src/test-support/secrecy/registry.test.ts   # no database
RUN_PIPELINE_STAGE_INTEGRATION=1 pnpm --filter web exec vitest run src/test-support/secrecy
```

The second command needs a migrated Postgres. CI's integration step picks the
suite up by name (`.integration.test`).

## Register a surface

Add it to a file in `surfaces/` (a new file is listed in `surfaces/index.ts`):

```ts
defineSurface({
  name: "portal messages",
  covers: { routes: ["(portal)/portal/messages/page.tsx"] },
  reveals: "after",
  observe: async () => (await import("@/app/(portal)/portal/messages/page")).default(),
});
```

- `covers` is what `registry.test.ts` checks: routes under `src/app`, server
  actions, candidate email kinds and candidate-visible automation actions.
- `observe` returns whatever the candidate could notice: a React tree (props
  are compared, async server components are run), a `Response` turned into data
  with `response()`, or an action result with what it changed. Import product
  code inside the function.
- `reveals`: `after` (differs once the notice is due), `swept` (only once the
  cron jobs behind the notice ran) or `never`.
- `acts: true` for anything that writes. Those run after the reading surfaces.
- `heldOnly: true` for a slow surface that never reveals. Each variant and phase
  builds new twins and reads every other surface, so keep `observe` cheap; the
  whole suite takes 40 to 50 seconds on its own.

If it needs rows the twin worlds do not have, add them in `worlds.ts` with dates
derived from `base`, and register their ids with `id()`. A new way of holding a
rejection is a new entry in `variants.ts`.

A surface that cannot carry application state goes in `exempt.ts` with the
reason.

## What it compares

Ids, workspace names and moments written during the run are normalised. Seeded
dates, order, `updatedAt`, HTTP status and headers, error texts, email props,
calendar files and the presence of actions are compared as they are.

Differences that are accepted are listed per variant in `variants.ts` (`known`),
each with its reason.

## Not covered here (needs a browser)

- What client components draw from their props, including the calendar file the
  portal builds in the browser and the signing page.
- Headers, redirects and caching added by the proxy and by Next.js.
- Passkey and OAuth ceremonies.
- Response times. Portal reads run one extra query for a rejected application.

`interview.rescheduled` is registered with the other interview emails (same
delivery function) but no variant queues one.
