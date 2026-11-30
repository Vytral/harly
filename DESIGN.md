# Harly design reference

The rules for the admin product (dashboard, settings, focus pages). Values
live in `apps/web/src/app/globals.css`; when a value here and the CSS
disagree, the CSS wins and this file gets fixed. Candidate-facing surfaces
(career page, public job board, embed, portal) follow the workspace's own
theme and are out of scope.

Dense and purposeful: a recruiter should see the data they need at a glance,
without decoration. Harly keeps its own identity: warm paper canvas, white
cards, near-ink primary buttons and one chartreuse signal.

## Layout

- One page container, `--page-max: 1600px`. Gutters 24 px under 1280,
  32 px from 1280, 40 px from 1600. The header row, the sub-nav and `<main>`
  share it, so the logo, the page title and the table edge line up.
- Pages never set their own `max-w-[…px]`. Two opt-outs: `reading` (max
  760 px, single-column forms and settings detail) and `bleed` (inbox,
  pipeline board, builders).
- Detail pages: main `minmax(0,1fr)` + side column 360 px from 1280, stacked
  below.
- Vertical rhythm: 20 px between page blocks, 12 px between rows inside a
  card, 24 px from the header to the title.

## Shell

- Top row 64 px, the only sticky part. The sub-nav (48 px) scrolls away, has
  no section label and its links align with the content edge.
- Nav pills: icon 18 + label 14/500, active pill is white. A group icon
  differs from its first child's icon.
- One `CountBadge` (11 px, 18 px tall, chartreuse) for every nav and corner
  count. Nothing else uses chartreuse for counts.
- Header round buttons: 36 px, solid white at rest.
- Bottom centre is for toasts and the notification island; bottom right is
  for the AI launcher.

## Page header

One component, `components/ui/PageHeader.tsx`:

```
← Back to <parent>          13/500 soft ink (detail pages only)
<Title> [StatusPill]        28/36 display; inline status chip
<meta · meta · meta>        13 px soft ink (detail pages; optional on index)
                 [secondary] [secondary] [Primary] [⋯]
[Tabs]                      optional, underline
```

- Index pages: title + actions. No subtitle unless it carries data.
- At most one ink primary per region, at most two secondary actions, the
  rest in the `⋯` menu. On detail pages the primary is the next step for the
  current state.

## Type

Instrument Sans (self-hosted variable, 400–700). Eight sizes, three weights
(400, 500, 600):

| Utility | Size/line | Use |
| --- | --- | --- |
| `text-micro` | 11/14 | status chips, counters, kbd |
| `text-caption` | 12/16 | meta, column heads, help text |
| `text-small` | 13/18 | secondary row text, filters, menu hints, back link |
| `text-body` | 14/20 | body, buttons, inputs, primary row text |
| `text-title` | 15/20 | card titles, emphasised row names |
| `text-heading` | 18/24 | dialog and sheet titles, section headings |
| `text-page` | 28/36 display | page title |
| `text-hero` | 32/38 display | Home greeting only |

Sentence case everywhere. No `uppercase` except 11 px menu group labels.
Tracking only on display text. `tabular-nums` on every number column and KPI.

## Colour

| Token | Light | Role |
| --- | --- | --- |
| `--warm-paper` | `#f5f5f4` | App canvas |
| `--pure-snow` | `#ffffff` | Cards, popovers, dialogs, sheets |
| `--card-inset` | `#f6f6f4` | Rows, fields, tiles inside a card |
| `--row-wash` | `#f0f0ee` | Hover / selected rows |
| `--near-ink` | `#171717` | Primary text and primary buttons |
| `--soft-ink` | `#6a6a67` | Secondary text, labels (5.4:1) |
| `--faint-ink` | `#767672` | Empty values, tertiary meta (4.5:1) |
| `--quiet-mist` | `#9a9a96` | Placeholders and disabled state only |
| `--hairline` | `#ececea` | Borders that almost disappear |
| `--chartreuse-signal` | `#b8f04a` | Live signal: unread counts, live dot, nav badges |
| `--lime-wash` | `#f1fbdd` | Header glow, selected tint, progress track |

Canonical names only. The legacy aliases (`pine`, `clay`, `sage`, `lime`,
`rust`, `kraft`, `paper`, `ink`, `ink-soft`) are gone and
`components/ui/design-tokens.test.ts` keeps them out. No raw Tailwind palette
colours (`emerald-600`, `zinc-200`…) in admin code. No gradients except the
header glow.

## Status colour

Five tones, each with exactly one meaning. A status chip is always dot + text
(`StatusPill`), so it never relies on hue alone. Every feature asks
`lib/status-tone.ts` for the tone; no feature keeps its own colour map.

| Tone | Meaning | Chip |
| --- | --- | --- |
| `neutral` | not started, or ended without fault | `neutral-wash` / `neutral-ink` |
| `info` | in progress, waiting on someone else | `info-wash` / `info-ink` |
| `success` | live, or done well | `sage-wash` / `success-olive` |
| `warning` | needs **our** action soon | `warning-clay/10` / `warning-ink` |
| `danger` | failed, refused, overdue | `danger-rust/10` / `danger-ink` |

Chartreuse is not a status.

| Entity | neutral | info | success | warning | danger |
| --- | --- | --- | --- | --- | --- |
| Job | draft, closed, archived | — | open | pending approval | — |
| Application outcome | withdrawn | active: no chip, the stage shows it | hired | — | rejected |
| Stage (by `kind`) | applied…: text, no chip | offer | hired | — | rejected |
| Offer | draft, withdrawn, expired | sent, awaiting approval, approved | accepted | expiring within 3 days | declined, rejected |
| Interview | canceled | scheduled | completed | needs closing, needs scheduling | no-show |
| Scorecard | not started | in progress | submitted | due within a day | overdue |
| Task status | to do, canceled | in progress | done | due today | overdue |
| Task priority | low | medium | — | high | urgent |
| Document / signature | unsigned, voided, archived, waived | pending, invited, waiting | signed, accepted | submitted (needs our review) | declined, expired |
| Integration / setting | not configured | — | connected | needs attention | failed |

Priority and due date never both use colour on the same row.

## Shape and depth

- Four radii: 8 (checkbox, chip inside an input, small tile), 10 (buttons,
  inputs, menu items, inner rows), 16 (cards, dialogs, sheets), full (pills,
  avatars, status chips). `rounded-lg` is 10 px; `rounded-xl/2xl/3xl` are 16.
- Cards: white, `--radius-card`, `--shadow-card` ring, no border, padding 20
  (16 dense). The section title is always inside the card, without an icon.
- Popovers, dialogs and sheets use `--shadow-float`. Nothing else has a
  shadow.
- Spacing on a 4 px base: 4, 8, 12, 16, 20, 24, 32, 48. Half steps only inside
  controls and chips.

## Components (one of each)

| Concern | Component |
| --- | --- |
| Status chip | `StatusPill` (tone, size, dot) |
| Taxonomy tag | `Badge` (`tag`, `outline`, `secondary`) |
| KPI | `StatTile` (`kind="status"` clickable filter, or `kind="metric"`); no icons, tiles sit on the canvas without a wrapper card |
| Card | `Card` + `CardHeader` (`title`, `count`, `action`) |
| Table | `components/ui/data-table` (`DataTableCard`, `FilterBar`, `FilterChip`, `SearchPill`, `TotalLine`, `dataTable` classes) |
| Tabs | `Tabs` (underline, optional count) for views; `SegmentedControl` for the presentation of the same data |
| Overlay | `Dialog`, `Sheet`, `ConfirmDialog`; `SubjectRow` at the top of candidate-scoped overlays |
| Empty | `EmptyState` (`variant="page"` or `"inline"`) |
| Fields | `Input`, `Select`, `DatePicker`, `TimeSelect`, `FileDropzone`; no native date, time, file or select controls |
| Page header | `PageHeader` |

## Tables and filters

- Column heads: sentence case, 12/500 soft ink on a `card-inset` band.
- Row heights: 48 (single-line lists, menus), 56 (table rows), 64 (rows with
  an avatar and a second line).
- One filter chip: white, 1 px `mist-border`, label + value + chevron; active
  shows the value in ink. Sort sits on the right. A status set with more
  than five values goes into one chip with a menu or into stat tiles, never a
  row of zero-count pills.
- The total line reads "8 jobs", never repeats the number.
- Repeated per-row information becomes a column or a filter, not a chip on
  every row.

## Overlays

- **Dialog** (centred, 400/480/640): confirmations, decisions with up to five
  fields (reject, move stage, quick evaluation, close job). The title names
  the object.
- **Sheet** (right, 480; 560 for two-column rows): create or edit forms with
  six or more fields where the page behind gives context. Sticky footer with
  Cancel and the primary on the right.
- **Focus page** (full screen, right-side stepper): multi-step or long flows
  (create job, offer builder, import).

## Density

- A card holds at least two data points or an action. A single number or
  sentence goes inline in a parent card.
- KPI rows: 4–5 tiles, zero-value tiles muted and not clickable.
- A section with nothing to show and no action is hidden or collapsed into a
  one-line summary.
- The first data row of an index page starts within 420 px of the top at
  1440×900.

## Icons

- An icon earns its place when it (a) is the only label (icon button with a
  tooltip and `aria-label`), (b) is a brand or file-type mark, (c) encodes a
  state the text does not (video, phone, onsite), or (d) is a nav item.
- Never: in card titles, before every label in detail rows, repeated on every
  table row, on KPI tiles, sparkles/wands/rockets/brains as "AI" markers, spot
  illustrations in popovers or small widgets, gradients or blur blobs.
- Lucide, stroke 1.75, sizes 14/16/18. AI features use the Harly AI mark.

## Motion

Durations 100/150/220/350 ms, ease-out `cubic-bezier(0.16,1,0.3,1)`. Motion
explains change (open/close, reorder, appear); nothing loops for decoration;
`prefers-reduced-motion` collapses it.

## Accessibility

Status never by colour alone (dot + text). Visible focus on every control.
Text contrast at least 4.5:1. Icon-only buttons have an `aria-label` and a
tooltip.
